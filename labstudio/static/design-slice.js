import { esc, notice, q } from "./ui.js";
import { purgeInspector, purgeStudio } from "./purge-studio.js";
import { paintControls, slicePainter } from "./slice-paint.js";
import { decodeSlice } from "./slice-renderer.js";
import { cloneStudio } from "./clone-studio.js";
import { explainSlice } from "./slice-insights.js";
import { slicePlayback } from "./slice-playback.js";
import { swatchProfile, profileRequest } from "./print-profiles.js";

function printTime(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes + " min";
  const remainder = minutes % 60;
  return Math.floor(minutes / 60) + " h" + (remainder ? " " + remainder + " min" : "");
}

// The ring and its legend use the same descending sequence of reported durations.
function renderFeatureTimes(details, featureSeconds) {
  const times = Object.entries(featureSeconds).filter(([, seconds]) => seconds > 0)
    .sort((a, b) => b[1] - a[1]);
  details.hidden = !times.length;
  if (!times.length) return;
  const colors = {
    Flush: "#2d6980", "Prime tower": "#cd8056", Travel: "#85aaa2", Undefined: "#8c82ac",
    "Outer wall": "#d5af5e", "Inner wall": "#648784", "Internal solid infill": "#b78194",
    Custom: "#8596b4", "Gap infill": "#a49d78", "Sparse infill": "#66768a",
    "Bottom surface": "#be9a85", "Top surface": "#90a7a9",
  };
  const total = times.reduce((sum, [, seconds]) => sum + seconds, 0);
  const stops = [];
  let elapsed = 0;
  const rows = times.map(([name, seconds], index) => {
    const color = colors[name] ?? `hsl(${(index * 137.5) % 360} 40% 51%)`;
    const start = 100 * elapsed / total;
    elapsed += seconds;
    stops.push(`${color} ${start}%`, `${color} ${100 * elapsed / total}%`);
    const label = name === "Flush" ? "Color-change purge" : name;
    const duration = seconds < 60 ? Math.max(1, Math.round(seconds)) + " s" : printTime(seconds);
    return `<div><dt><i style="background:${color}" aria-hidden="true"></i>${esc(label)}</dt><dd>${duration}</dd></div>`;
  });
  const chart = q(".slice-donut", details);
  chart.style.background = `conic-gradient(${stops.join(",")})`;
  q("figcaption", details).textContent = printTime(total) + " in reported features";
  q("strong", chart).textContent = Math.round(100 * times[0][1] / total) + "%";
  q("small", chart).textContent = times[0][0] === "Flush" ? "Color-change purge" : times[0][0];
  q("dl", details).innerHTML = rows.join("");
}

export function slicePanel(workspace, canvas, state, recipe, applyPaint, catalog) {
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
  const engine = q(".slice-engine select", panel);
  const profileOptions = () => ({...profileRequest(profile, state.preferences),
    ...(engine.value === "orca" ? {slice_engine: "orca"} : {})});
  const stockKey = () => JSON.stringify([recipe(), profileOptions()]);
  const purge = purgeStudio(q(".purge-studio", panel), build, printTime, next => {
    playback.pause();
    level = next;
    step = null;
    renderLayer();
  });
  const options = () => ({...profileOptions(), ...purge.options(stockKey())});
  function requestKey() {
    return JSON.stringify([recipe(), options()]);
  }
  // The path index is local to this layer. At zero, Build up still shows
  // the completed layers below; Single layer shows an empty build surface.
  let step = null, preserveHeight;
  const painter = slicePainter(workspace, state, recipe, async strokes => {
    preserveHeight = cached.meta.layers[level].z;
    applyPaint(strokes);
    await build();
  });
  const playback = slicePlayback(
    workspace,
    () => ({
      study: cached,
      level,
      end:
        step === null
          ? cached.meta.layers[level].end
          : (level ? cached.meta.layers[level - 1].end : 0) + step,
    }),
    (next, end) => {
      const shown = end - (next ? cached.meta.layers[next - 1].end : 0);
      if (next === level && shown === step) return;
      step = shown;
      if (next === level) renderPath();
      else {
        level = next;
        renderLayer();
      }
    },
    () => {
      q('[value="stack"]', workspace).checked = true;
      renderPath();
    },
  );
  function renderPath() {
    const start = level ? cached.meta.layers[level - 1].end : 0;
    const count = cached.meta.layers[level].end - start;
    const shown = step ?? count;
    const end = start + shown;
    const tool = shown ? cached.paths[(end - 1) * 9 + 8] : null;
    toolpath.value = shown;
    pathCount.firstElementChild.textContent = shown.toLocaleString();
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
    painter.update(level, end);
  }
  function renderLayer() {
    const { layers, channels } = cached.meta,
      current = layers[level];
    const start = level ? layers[level - 1].end : 0;
    const count = current.end - start;
    pathCount.lastElementChild.textContent = count.toLocaleString();
    const thickness = current.height ?? current.z - (level ? layers[level - 1].z : 0);
    q("#slice-thickness", workspace).textContent = thickness > 0 ? Number(thickness.toFixed(3)) + " mm thick" : "";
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
    q("#slice-play", workspace).disabled = !count && q("#slice-scope", workspace).value === "layer";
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
    q("#design-export", workspace).disabled = false;
    message.hidden = true;
    controls.hidden = false;
    workspace.dataset.sliceReady = "";
    workspace.toggleAttribute("data-slice-painted", Array.isArray(recipe().slice_paint));
    q("#slice-paint", workspace).disabled = !applyPaint || !state.filaments.length;
    const { layers, channels, seconds } = cached.meta;
    purge.show(cached.meta, stockKey(), recipe().height);
    level = Math.min(layers.length - 1, Math.max(0, level));
    range.max = layer.max = layers.length;
    q("#slice-total", workspace).textContent = "/ " + layers.length;
    q("#slice-time", panel).textContent = printTime(seconds);
    const nozzle = cached.meta.nozzle_mm;
    q("#slice-nozzle", workspace).textContent = nozzle > 0 ? nozzle + " mm nozzle" : "";
    const grams = (value) =>
      Number.isFinite(value) ? Number(value.toFixed(2)).toLocaleString() + " g" : "—";
    const total = channels.every((c) => Number.isFinite(c.grams))
      ? channels.reduce((sum, c) => sum + c.grams, 0)
      : null;
    q("#slice-weight", panel).textContent = grams(total);
    const { use = {}, changes, feature_seconds = {} } = cached.meta.breakdown || {};
    const uses = [
      ["model", cached.meta.has_bead ? "Objects + supports" : "Model + supports"],
      ["purge", "Color-change purge"],
      ["tower", "Prime tower"],
    ];
    const rows = Object.keys(use).length ? uses : [];
    const table = q(".slice-material", controls);
    table.hidden = rows.length === 0;
    q("tbody", table).innerHTML = rows
      .map(([role, label]) => {
        const { volume, grams: weight } = use[role] || {};
        return `<tr><th scope="row">${label}</th><td>${Number.isFinite(volume) ? Math.round(volume).toLocaleString() : "—"}</td><td>${grams(weight)}</td></tr>`;
      })
      .join("");
    const swaps = q(".slice-changes", panel);
    swaps.hidden = !Number.isFinite(changes);
    q("b", swaps).textContent = changes;
    renderFeatureTimes(q(".slice-timing", panel), feature_seconds);
    q(".slice-explanation ul", panel).innerHTML = explainSlice(cached.meta, printTime)
      .map(line => "<li>" + esc(line) + "</li>").join("");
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
    playback.pause(false);
    q("#design-export", workspace).disabled = Boolean(purge.options(stockKey()).purge_plan) || engine.value === "orca";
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
    purge.pending(stockKey());
    status("Slicing with " + (engine.value === "orca" ? "OrcaSlicer" : "Bambu Studio") + "…");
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
      const data = decodeSlice(await res.arrayBuffer());
      if (disposed || (active && key !== requestKey())) return;
      const height = preserveHeight ?? (cachedRecipe === source ? cached.meta.layers[level].z : null);
      preserveHeight = undefined;
      step = null;
      playback.reset();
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
      if (active && !disposed && key === requestKey()) {
        status(error.message, true);
        purge.failed();
      }
    } finally {
      busy = false;
      if (active && !disposed && key !== requestKey()) build();
    }
  }
  function close() {
    if (!active) return;
    active = false;
    painter.close();
    q("#design-export", workspace).disabled = false;
    playback.pause(false);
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
      if (painter.canExit()) close();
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
        engine.parentElement.hidden = !("orcaPreview" in profile.dataset);
        engine.onchange = build;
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
  const clones = cloneStudio(workspace, printTime, catalog);
  q(".clone-entry", panel).onclick = () => {
    if (!cached || cacheKey !== requestKey()) return;
    playback.pause(false);
    const settings = profileOptions();
    const constraint = purge.options(stockKey()).purge_plan ? "Restore the stock slice in Purge Studio to analyze clones." :
      engine.value === "orca" || cached.meta.machine !== "P2S" || cached.meta.nozzle_mm !== .4 ||
      cached.meta.channels.some(c => c.material !== "PLA") ? "Choose a Bambu Studio P2S profile with a 0.4 mm nozzle and PLA." :
      !cached.meta.layers.some(l => l.changes?.some(e => e.flush_mm > 0)) ? "This slice has no color-change flush to reclaim." : "";
    clones.open(cached, {...recipe(), ...settings}, constraint);
  };
  q("#slice-paint",workspace).onclick = () => {
    if (painter.active) { if (painter.canExit()) painter.close(); return; }
    if (!cached || cachedRecipe !== JSON.stringify(recipe())) return;
    playback.pause(false);
    single.checked = true;
    step = null;
    renderPath();
    try { painter.open(cached, level, cached.meta.layers[level].end); }
    catch (error) { notice(error.message); }
  };
  button.onclick = open;
  range.onpointerdown = layer.onfocus = toolpath.onpointerdown = () => playback.pause();
  range.oninput = () => {
    playback.pause();
    step = null;
    level = +range.value - 1;
    renderLayer();
  };
  layer.onchange = () => {
    playback.pause();
    if (layer.value && layer.checkValidity() && level !== layer.valueAsNumber - 1) {
      step = null;
      level = layer.valueAsNumber - 1;
    }
    renderLayer();
  };
  toolpath.oninput = () => {
    playback.pause();
    step = toolpath.valueAsNumber;
    renderPath();
  };
  q(".slice-views", workspace).onchange = () => {
    playback.pause();
    renderPath();
  };
  q("#slice-scope", workspace).addEventListener("change", renderLayer);
  q("button", message).onclick = () => {
    if (initialized) build();
    else {
      close();
      open();
    }
  };
  return {
    close,
    selectedEngine: () => active ? engine.value : "bambu",
    exportPlan: () => active && cached && cacheKey === requestKey() ? purge.options(stockKey()).purge_plan : null,
    selectedProfile: () => (active ? q("select", profile)?.value : undefined),
    dispose() {
      disposed = true;
      painter.dispose();
      clones.close();
      playback.dispose();
      controller?.abort();
    },
  };
}

export const sliceInspector = `<div id="design-slice-panel" hidden>
  <div class="slice-profile"></div>
  <label class="field slice-engine" hidden>Slicing engine<select><option value="bambu">Bambu Studio</option><option value="orca">OrcaSlicer</option></select></label>
  <div class="slice-message"><p role="status"></p><button class="secondary" type="button" hidden>Retry slice</button></div>
  ${paintControls}
  ${purgeInspector}
  <div class="slice-result" hidden>
    <button class="secondary clone-entry" type="button">Slice with clones <span aria-hidden="true">↗</span></button>
    <section><h3>Plate estimate</h3><dl class="slice-estimate">
      <div><dt>Print time</dt><dd id="slice-time"></dd></div>
      <div><dt>Total filament</dt><dd id="slice-weight"></dd></div>
    </dl>
    <table class="slice-material" title="Model and support weight comes from Bambu Studio. Purge and tower estimates use marked extrusions and the profile’s filament diameter and density." hidden><caption class="sr-only">Estimated material use. Purge and prime tower are estimated from marked extrusions.</caption>
      <thead><tr><th>Material use</th><th>mm³</th><th>Weight</th></tr></thead><tbody></tbody></table>
    <p class="slice-changes" hidden>Filament changes <b></b></p></section>
    <details class="slice-explanation"><summary>Explain this slice</summary><ul></ul></details>
    <section><h3>Filaments</h3><div class="slice-usage" aria-hidden="true"></div><ul class="slice-filaments"></ul></section>
    <details class="slice-timing" hidden><summary>Time by feature</summary>
      <figure><div class="slice-donut"><div><strong></strong><small></small></div></div><figcaption></figcaption></figure><dl></dl></details>
  </div></div>`;

export const sliceTransport = `<div class="slice-transport" role="group" aria-label="Preview playback">
    <button id="slice-play" type="button" aria-label="Play preview">Play</button>
    <select id="slice-scope" aria-label="Playback range"><option value="whole">Whole toolpath</option><option value="layer">Current layer</option><option value="buildup">Layer by layer</option></select>
    <select id="slice-speed" aria-label="Preview speed"><option value=".5">0.5×</option><option value="1">1×</option><option value="2">2×</option><option value="4" selected>4×</option></select>
</div>`;

export const sliceRails = `<div class="slice-tools">
  <fieldset class="slice-views"><legend class="sr-only">Slice view</legend>
    <label><input type="radio" name="slice-view" value="stack" checked><span>Build up</span></label>
    <label><input type="radio" name="slice-view" value="single"><span>Single layer</span></label></fieldset><button type="button" id="slice-paint" aria-pressed="false">Paint toolpaths</button>
</div><div class="slice-layer-rail">
  <label for="slice-layer">Layer</label><div class="slice-layer-number">
  <input type="number" id="slice-layer" min="1" step="1"><span id="slice-total"></span></div>
  <span class="slice-measure">Z <span id="slice-height"></span></span>
  <span class="slice-measure" id="slice-thickness"></span>
  <div class="slice-layer-track"><input type="range" id="slice-range" aria-label="Preview layer" aria-orientation="vertical" min="1" step="1"></div>
</div>
<div class="slice-path-rail">
  <div class="slice-path-readout"><label for="slice-path">Toolpath</label>
    <span id="slice-path-count"><b></b> / <span></span></span>
    <span class="slice-measure" id="slice-nozzle"></span></div>
  <input type="range" id="slice-path" min="0" step="1">
</div>`;
