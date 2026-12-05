import { canvasFor, mountModels, paintedPose } from "./gallery.js";
import { swatchMesh } from "./models.js";
import { api, esc, idLabel, modal, notice, q } from "./ui.js";

export const shapes = {
  medallion: { name: "Medallion", footprint: "Ø 44 mm" },
  viewfinder: { name: "Viewfinder", footprint: "48 × 60 mm" },
  tile: { name: "Tile", footprint: "42 × 42 mm" },
  capsule: { name: "Capsule", footprint: "62 × 28 mm" },
};

const markings = [
  { name: "None", label: false, sticker: false },
  { name: "Raised filament ID", label: true, sticker: false },
  { name: "Sticker recess · 24 × 10 mm", label: false, sticker: true },
  { name: "Raised ID + sticker recess", label: true, sticker: true },
];

function markingRow(style) {
  return `<div class="swatch-setting"><label for="swatch-marking">Marking</label><select id="swatch-marking" name="marking">${markings.map((m, index) =>
    `<option value="${index}" ${m.label === style.label && m.sticker === style.sticker ? "selected" : ""}>${m.name}</option>`
  ).join("")}</select></div>`;
}

function rgb(color) {
  return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);
}

// Use distinct library filaments first, with sample colors for any empty slots.
function kitSamples(rows, front) {
  const references = ["#498bd3", "#79c9a5", "#ebcb48", "#e75947", "#cf8fad", "#9977c7"];
  const byColor = new Map(rows.map(row => [row.color.toLowerCase(), row]));
  return references.map((color, index) => {
    const target = rgb(color);
    const distance = key => rgb(key).reduce((sum, v, i) => sum + (v - target[i]) ** 2, 0);
    const nearest = index === 0 && front ? front.color.toLowerCase() :
      [...byColor.keys()].sort((a, b) => distance(a) - distance(b))[0];
    const row = index === 0 && front ? front : byColor.get(nearest);
    byColor.delete(nearest);
    return { color: row?.color || color, text: row ? idLabel(row.id) : "SAMPLE" };
  });
}

function previewMesh(type, data) {
  return api("previews/" + type, "POST", data).then(r => r.arrayBuffer()).then(buf => swatchMesh(buf, type === "kit"));
}

export function editStyle(state, download, saved, refresh, draft = state.house, stand = false) {
  const row = state.filaments.find(s => s.id === state.selected);
  const version = draft.version;
  const samples = kitSamples(state.filaments, row);
  const palette = ["#484b4d", ...samples.map(s => s.color)].map(rgb);
  modal("Swatch style", `<form id="house-form"><div class="dialog-body">
    <div class="shape-heading"><b id="shape-heading">Shape</b>
      <label class="stand-toggle"><input type="checkbox" name="stand" ${stand ? "checked" : ""}>Show stand</label></div>
    <fieldset class="house-shapes" aria-labelledby="shape-heading"><div>
    ${Object.entries(shapes).map(([key, shape]) => `<div class="shape-option">
      <div class="shape-stage"></div>
      <label><input type="radio" name="style" value="${key}" ${draft.style === key ? "checked" : ""}>
      <b>${shape.name}</b><small>${shape.footprint}</small></label></div>`).join("")}
    </div></fieldset>
    ${markingRow(draft)}<p class="error" role="alert"></p></div>
    <div class="dialog-foot"><button class="secondary" type="button" id="cancel-house">Cancel</button>
      <button type="button" class="text-action" id="style-compare">Print comparison</button>
      <button class="primary" type="submit">Save swatch style</button></div></form>`);
  const form = q("#house-form"), fields = form.elements;
  const cards = [...form.querySelectorAll(".shape-option")].map(option => ({
    stage: q(".shape-stage", option), style: q("input", option).value, poses: {},
  }));
  const cache = new Map();
  function values() {
    const { label, sticker } = markings[fields.marking.value];
    return { style: fields.style.value, label, sticker, version };
  }
  function render() {
    const kit = fields.stand.checked;
    const mode = kit ? "kit" : "single";
    const { label, sticker } = values();
    for (const card of cards) {
      const { stage, style } = card;
      const oldCanvas = q("canvas", stage);
      const lastPose = oldCanvas && paintedPose(oldCanvas);
      if (lastPose) card.poses[card.mode] = lastPose;
      card.stop?.();
      const name = shapes[style].name + (kit ? " stand with six swatches" : " preview");
      // A fresh canvas prevents a late result from painting the previous mode.
      stage.innerHTML = canvasFor(row?.id || 0, row?.color || "#adadad", name);
      const options = { style, label, sticker };
      const view = { pose: card.poses[mode] || (kit ? [-0.78, 0.54, 0] : [-0.36, -0.81, -0.08]), swatch: options };
      if (kit) {
        view.palette = palette;
        const key = JSON.stringify(options);
        view.loadMesh = () => {
          if (!cache.has(key)) cache.set(key, previewMesh("kit", { ...options, texts: samples.map(s => s.text) })
            .catch(error => { cache.delete(key); throw error; }));
          return cache.get(key);
        };
      }
      card.mode = mode;
      card.stop = mountModels(stage, "swatches", row ? [row] : [], view);
    }
  }
  function stop() {
    cards.forEach(card => card.stop?.());
    cache.clear();
    q("#dialog").removeEventListener("close", stop);
  }
  q("#dialog").addEventListener("close", stop, { once: true });
  form.onclick = event => {
    const option = event.target.closest(".shape-option");
    if (option && !event.target.closest("label")) q("input", option).click();
  };
  form.onchange = event => {
    if (event.target === fields.stand || event.target === fields.marking) render();
  };
  q("#cancel-house").onclick = () => q("#dialog").close();
  q("#style-compare").onclick = () => {
    const draft = values(), stand = fields.stand.checked;
    stop();
    printComparison(state, download, draft, () => editStyle(state, download, saved, refresh, draft, stand));
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const button = q("[type=submit]", form);
    if (button.disabled) return;
    button.disabled = true;
    try {
      const next = await (await api("swatch-style", "PUT", values())).json();
      if (form.isConnected) q("#dialog").close();
      saved(next);
    } catch (error) {
      q(".error", form).textContent = error.message;
      await refresh().catch(() => {});
    } finally { button.disabled = false; }
  };
  render();
}

export function printComparison(state, download, style = state.house, back) {
  const initial = state.filaments.find(s => s.id === state.selected) || state.filaments[0];
  modal("Print comparison", `<form id="comparison-form"><div class="dialog-body">
    <div class="swatch-setting"><label for="plate-filament">Filament</label><select id="plate-filament" name="filament">${state.filaments.map(s =>
      `<option value="${s.id}" ${s.id === initial?.id ? "selected" : ""}>${esc([s.name, s.material, s.brand].filter(Boolean).join(" · "))} · ${idLabel(s.id)}</option>`
    ).join("") || '<option value="0">Sample filament</option>'}</select></div>
    <fieldset class="plate-shapes"><legend>Shapes on plate</legend>${Object.entries(shapes).map(([key, s]) =>
      `<label><input type="checkbox" name="shape" value="${key}" checked>${s.name}</label>`).join("")}</fieldset>
    <div class="plate-preview"></div>
    ${markingRow(style)}
    <p class="error" role="alert"></p></div><div class="dialog-foot">
    <button type="button" class="secondary" id="leave-comparison">${back ? "Back" : "Close"}</button>
    <div class="bench-actions"><button type="button" class="secondary" id="download-plate">Download 3MF</button>
    <button type="button" class="primary" id="open-plate" hidden>Open in slicer</button></div></div></form>`);
  const form = q("#comparison-form"), stage = q(".plate-preview", form);
  const file = q("#download-plate"), slicer = q("#open-plate");
  let unmount;
  function chosen() {
    const { label, sticker } = markings[form.elements.marking.value];
    return { filament_id: Number(form.elements.filament.value), version: style.version, label, sticker,
      shapes: [...form.querySelectorAll("[name=shape]:checked")].map(input => input.value) };
  }
  function render() {
    const data = chosen();
    const pose = paintedPose(q("canvas", stage)) || [-0.08, -0.34, 0];
    unmount?.();
    file.dataset.empty = String(!data.shapes.length);
    file.disabled = !data.shapes.length || Boolean(file.dataset.downloading);
    slicer.disabled = !data.shapes.length || Boolean(slicer.dataset.busy);
    if (!data.shapes.length) {
      stage.innerHTML = "<p>Choose a shape to add to the plate.</p>";
      return;
    }
    const row = state.filaments.find(s => s.id === data.filament_id);
    stage.innerHTML = canvasFor(data.filament_id, row?.color || "#adadad", "Comparison plate");
    unmount = mountModels(stage, "swatches", [], { pose, loadMesh: () => previewMesh("comparison", data) });
  }
  const stop = () => { unmount?.(); q("#dialog").removeEventListener("close", stop); };
  q("#dialog").addEventListener("close", stop, { once: true });
  q("#leave-comparison").onclick = () => { if (back) { stop(); back(); } else q("#dialog").close(); };
  form.onchange = render;
  form.onsubmit = event => event.preventDefault();
  file.onclick = () => {
    const data = chosen();
    download(file, "comparison", data, (data.filament_id ? idLabel(data.filament_id) : "SAMPLE") + "-comparison.3mf", q(".error", form));
  };
  slicer.hidden = !state.slicer;
  if (!state.slicer) api("slicer").then(r => r.json()).then(({name}) => { slicer.hidden = !name; }).catch(() => {});
  slicer.onclick = async () => {
    slicer.dataset.busy = "true";
    slicer.disabled = true;
    try {
      const result = await (await api("slicer", "POST", chosen())).json();
      notice("Opened in " + result.name + " on the studio host.");
    } catch (error) { q(".error", form).textContent = error.message; }
    finally { delete slicer.dataset.busy; slicer.disabled = !chosen().shapes.length; }
  };
  render();
}
