import { esc, q } from "./ui.js";
import { swatchProfile, profileRequest } from "./print-profiles.js";

function decode(buffer) {
  const n = new DataView(buffer).getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n)));
  const colors = [];
  for (const ch of meta.channels)
    colors[ch.id] = [1, 3, 5].map((i) => parseInt((ch.color || "#999999").slice(i, i + 2), 16));
  return { meta, colors, paths: new Float32Array(buffer, 4 + n) };
}

function printTime(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes + " min";
  const remainder = minutes % 60;
  return Math.floor(minutes / 60) + " h" + (remainder ? " " + remainder + " min" : "");
}

export function slicePanel(workspace, canvas, state, recipe) {
  const button = q("#design-slice", workspace),
    panel = q("#design-slice-panel", workspace);
  const header = q(".design-panel-head h2", workspace);
  const stage = q("#design-model", workspace),
    editLabel = stage.getAttribute("aria-label");
  const profile = q(".slice-profile", panel),
    message = q(".slice-message", panel);
  const controls = q(".slice-result", panel);
  const layer = q("#slice-layer", workspace),
    range = q("#slice-range", workspace);
  const toolpath = q("#slice-path", workspace),
    pathCount = q("#slice-path-count", workspace);
  const single = q('[value="single"]', workspace),
    legend = q(".slice-filaments", panel);
  let initialized,
    active = false,
    disposed = false,
    busy = false,
    cached,
    cacheKey,
    cachedRecipe,
    controller;
  let level = 0;
  const options = () => profileRequest(profile, state.preferences);
  function requestKey() {
    return JSON.stringify([recipe(), options()]);
  }
  // The path index is local to this layer. At zero, Build up still shows
  // the completed layers below; Single layer shows an empty build surface.
  let step = null;
  function renderPath() {
    const start = level ? cached.meta.layers[level - 1].end : 0;
    const count = cached.meta.layers[level].end - start;
    const shown = step ?? count;
    const end = start + shown;
    const tool = shown ? cached.paths[(end - 1) * 9 + 8] : null;
    toolpath.value = shown;
    pathCount.textContent = shown.toLocaleString() + " / " + count.toLocaleString();
    const channel = cached.meta.channels.find((c) => c.id === tool);
    const name = channel?.name || channel?.material;
    toolpath.setAttribute(
      "aria-valuetext",
      `Segment ${shown} of ${count}${name ? ", " + name : ""}`,
    );
    for (const row of legend.children) {
      row.querySelector(".slice-current").hidden = Number(row.dataset.channel) !== tool;
    }
    canvas.showSlice(cached, level, end, single.checked);
  }
  function renderLayer() {
    const { layers, channels } = cached.meta,
      current = layers[level];
    const start = level ? layers[level - 1].end : 0;
    const count = current.end - start;
    range.value = layer.value = level + 1;
    range.disabled = layers.length === 1;
    q("#slice-height", workspace).textContent = Number(current.z.toFixed(3)) + " mm";
    range.setAttribute(
      "aria-valuetext",
      `Layer ${level + 1} of ${layers.length}, ${current.z} millimeters`,
    );
    range.style.setProperty(
      "--filled",
      (layers.length > 1 ? (level / (layers.length - 1)) * 100 : 100) + "%",
    );
    toolpath.max = count;
    toolpath.disabled = count === 0;
    // Color the rail from ordered runs, including returns to an earlier filament.
    const runs = [];
    for (let i = start; i < current.end; ) {
      const id = cached.paths[i * 9 + 8],
        from = i++;
      while (i < current.end && cached.paths[i * 9 + 8] === id) i++;
      const color = channels.find((c) => c.id === id)?.color || "#999999";
      runs.push(`${color} ${((from - start) / count) * 100}% ${((i - start) / count) * 100}%`);
    }
    toolpath.style.setProperty(
      "--path-track",
      runs.length
        ? "linear-gradient(to right," + runs.join(",") + ")"
        : "linear-gradient(var(--grid-ink),var(--grid-ink))",
    );
    for (const row of legend.children)
      row.classList.toggle("inactive", !current.tools.includes(+row.dataset.channel));
    renderPath();
  }
  function show() {
    message.hidden = true;
    controls.hidden = false;
    workspace.dataset.sliceReady = "";
    const { layers, channels, seconds } = cached.meta;
    level = Math.min(layers.length - 1, Math.max(0, level));
    range.max = layer.max = layers.length;
    q("#slice-total", workspace).textContent = "/ " + layers.length;
    q("#slice-time", panel).textContent = printTime(seconds);
    const grams = (value) =>
      Number.isFinite(value) ? Number(value.toFixed(2)).toLocaleString() + " g" : "—";
    const total = channels.every((c) => Number.isFinite(c.grams))
      ? channels.reduce((sum, c) => sum + c.grams, 0)
      : null;
    q("#slice-weight", panel).textContent = grams(total);
    const usage = q(".slice-usage", panel);
    usage.hidden = !total;
    usage.innerHTML = total
      ? channels
          .filter((c) => c.grams > 0)
          .map((c) => `<i style="flex:${c.grams};background:${esc(c.color || "#999999")}"></i>`)
          .join("")
      : "";
    legend.innerHTML = channels
      .map(
        (c) =>
          `<li data-channel="${c.id}"><i style="background:${esc(c.color || "#999999")}"></i>
      <div><b>${esc(c.name || c.material || "Filament " + c.id)}</b><small>${esc(c.name ? c.material || "" : "")}<span class="slice-current" hidden>At cursor</span></small></div>
      <span class="slice-grams">${grams(c.grams)}</span></li>`,
      )
      .join("");
    renderLayer();
  }
  function status(text, retry = false) {
    message.hidden = false;
    controls.hidden = true;
    delete workspace.dataset.sliceReady;
    q("p", message).textContent = text;
    q("button", message).hidden = !retry;
  }
  async function build() {
    if (!active || disposed) return;
    if (!options().standard_machine && !options().print_profile_id) {
      status("Install Bambu Studio and its printer presets on the Studio host to preview layers.");
      return;
    }
    const key = requestKey();
    const source = JSON.stringify(recipe());
    if (key === cacheKey && cached) {
      show();
      return;
    }
    canvas.clearSlice();
    status("Slicing with Bambu Studio…");
    if (busy) return;
    busy = true;
    controller = new AbortController();
    try {
      const res = await fetch("/api/v1/design/slice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...recipe(), ...options() }),
        signal: controller.signal,
      });
      if (!res.ok) throw Error((await res.json()).error || "The slice could not be prepared.");
      const data = decode(await res.arrayBuffer());
      if (disposed || (active && key !== requestKey())) return;
      const height = cachedRecipe === source ? cached.meta.layers[level].z : null;
      step = null;
      cached = data;
      cacheKey = key;
      cachedRecipe = source;
      const { layers } = data.meta;
      level = layers.length - 1;
      if (height !== null) {
        for (let i = 0; i < layers.length; i++) {
          if (Math.abs(layers[i].z - height) < Math.abs(layers[level].z - height)) level = i;
        }
      }
      if (active && key === requestKey()) show();
    } catch (error) {
      if (active && !disposed && key === requestKey()) status(error.message, true);
    } finally {
      busy = false;
      if (active && !disposed && key !== requestKey()) build();
    }
  }
  function close() {
    if (!active) return;
    active = false;
    canvas.clearSlice();
    delete workspace.dataset.sliceReady;
    workspace.removeAttribute("data-slicing");
    header.textContent = "Inspector";
    stage.setAttribute("aria-label", editLabel);
    button.setAttribute("aria-pressed", "false");
    panel.hidden = true;
  }
  async function open() {
    if (active) {
      close();
      return;
    }
    active = true;
    workspace.setAttribute("data-slicing", "");
    button.setAttribute("aria-pressed", "true");
    header.textContent = "Slice preview";
    stage.setAttribute("aria-label", "Sliced extrusion paths. Drag or use arrow keys to rotate.");
    panel.hidden = false;
    status("Loading print profiles…");
    try {
      initialized ??= swatchProfile(profile, state, true).then(() => {
        const select = q("select", profile);
        select?.querySelector('option[value=""]')?.remove();
        if (select) {
          for (const option of select.options) {
            if (["P1S", "P2S"].includes(option.value))
              option.textContent = option.value + " · Standard";
          }
          select.onchange = build;
        }
      });
      await initialized;
      await build();
    } catch (error) {
      initialized = null;
      if (active) status(error.message, true);
    }
  }
  button.onclick = open;
  range.oninput = () => {
    step = null;
    level = +range.value - 1;
    renderLayer();
  };
  layer.onchange = () => {
    if (layer.value && layer.checkValidity() && level !== layer.valueAsNumber - 1) {
      step = null;
      level = layer.valueAsNumber - 1;
    }
    renderLayer();
  };
  toolpath.oninput = () => {
    step = toolpath.valueAsNumber;
    renderPath();
  };
  q(".slice-views", workspace).onchange = renderPath;
  q("button", message).onclick = () => {
    if (initialized) build();
    else {
      close();
      open();
    }
  };
  return {
    close,
    selectedProfile: () => (active ? q("select", profile)?.value : undefined),
    dispose() {
      disposed = true;
      controller?.abort();
    },
  };
}

export const sliceInspector = `<div id="design-slice-panel" hidden>
  <div class="slice-profile"></div>
  <div class="slice-message"><p role="status"></p><button class="secondary" type="button" hidden>Retry slice</button></div>
  <div class="slice-result" hidden>
    <section><h3>Plate estimate</h3><dl class="slice-estimate">
      <div><dt>Print time</dt><dd id="slice-time"></dd></div>
      <div><dt>Filament</dt><dd id="slice-weight"></dd></div>
    </dl></section>
    <section><h3>Filaments</h3><div class="slice-usage" aria-hidden="true"></div><ul class="slice-filaments"></ul></section>
  </div></div>`;

export const sliceRails = `<div class="slice-layer-rail">
  <label for="slice-layer">Layer</label><div class="slice-layer-number">
  <input type="number" id="slice-layer" min="1" step="1"><span id="slice-total"></span></div>
  <span id="slice-height"></span>
  <div class="slice-layer-track"><input type="range" id="slice-range" aria-label="Preview layer" aria-orientation="vertical" min="1" step="1"></div>
</div>
<div class="slice-path-rail">
  <fieldset class="slice-views"><legend class="sr-only">Slice view</legend>
    <label><input type="radio" name="slice-view" value="stack" checked><span>Build up</span></label>
    <label><input type="radio" name="slice-view" value="single"><span>Single layer</span></label></fieldset>
  <label for="slice-path">Toolpath</label>
  <input type="range" id="slice-path" min="0" step="1">
  <span id="slice-path-count"></span>
</div>`;
