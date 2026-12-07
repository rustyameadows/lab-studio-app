import { esc, q } from "./ui.js";
import { swatchProfile, profileRequest } from "./print-profiles.js";

function decode(buffer) {
  const n = new DataView(buffer).getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n)));
  const colors = [];
  for (const ch of meta.channels)
    colors[ch.id] = [1, 3, 5].map((i) => parseInt(ch.color.slice(i, i + 2), 16));
  return { meta, colors, paths: new Float32Array(buffer, 4 + n) };
}

export function slicePanel(workspace, canvas, state, recipe) {
  const button = q("#design-slice", workspace),
    panel = q("#design-slice-panel", workspace);
  const header = q(".design-panel-head h2", workspace);
  const stage = q("#design-model", workspace),
    editLabel = stage.getAttribute("aria-label");
  const profile = q(".slice-profile", panel),
    message = q(".slice-message", panel);
  const controls = q(".slice-result", panel),
    layer = q("#slice-layer", panel),
    range = q("#slice-range", panel);
  const single = q('[value="single"]', panel),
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
  function renderLayer() {
    const { layers } = cached.meta,
      current = layers[level];
    range.value = layer.value = level + 1;
    q("#slice-height", panel).textContent = Number(current.z.toFixed(3)) + " mm";
    range.setAttribute(
      "aria-valuetext",
      `Layer ${level + 1} of ${layers.length}, ${current.z} millimeters`,
    );
    for (const row of legend.children)
      row.classList.toggle("inactive", !current.tools.includes(+row.dataset.channel));
    canvas.showSlice(cached, level, single.checked);
  }
  function show() {
    message.hidden = true;
    controls.hidden = false;
    const { layers, channels, seconds } = cached.meta;
    level = Math.min(layers.length - 1, Math.max(0, level));
    range.max = layer.max = layers.length;
    q("#slice-total", panel).textContent = "/ " + layers.length;
    const mins = Math.ceil(seconds / 60);
    q("#slice-time", panel).textContent = mins
      ? (mins >= 60 ? Math.floor(mins / 60) + " h " : "") + (mins % 60) + " min estimated"
      : "";
    legend.innerHTML = channels
      .map(
        (c) =>
          `<li data-channel="${c.id}"><i style="background:${esc(c.color)}"></i>${esc(c.name || c.material || "Filament " + c.id)}</li>`,
      )
      .join("");
    renderLayer();
  }
  function status(text, retry = false) {
    message.hidden = false;
    controls.hidden = true;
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
    level = +range.value - 1;
    renderLayer();
  };
  layer.onchange = () => {
    if (layer.value && layer.checkValidity()) level = layer.valueAsNumber - 1;
    renderLayer();
  };
  q(".slice-views", panel).onchange = renderLayer;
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
    <fieldset class="slice-views"><legend>View</legend><div>
      <label><input type="radio" name="slice-view" value="stack" checked><span>Build up</span></label>
      <label><input type="radio" name="slice-view" value="single"><span>Single layer</span></label></div></fieldset>
    <section class="slice-layer-control"><div><label for="slice-layer">Layer</label><output id="slice-height"></output></div>
      <div class="slice-layer-number"><input type="number" id="slice-layer" min="1" step="1"><span id="slice-total"></span></div>
      <input type="range" id="slice-range" aria-label="Preview layer" min="1" step="1"></section>
    <section><h3>Filaments</h3><ul class="slice-filaments"></ul></section>
    <p id="slice-time"></p>
  </div></div>`;
