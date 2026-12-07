import { canvasFor, mountModels, paintedPose, rgb, textColor } from "./gallery.js";
import { swatchProfile, profileRequest } from "./print-profiles.js";
import { swatchMesh } from "./models.js";
import { api, esc, idLabel, modal, notice, q } from "./ui.js";

const builtins = {
  medallion: { name: "Medallion", footprint: "Ø 44 mm" },
  viewfinder: { name: "Viewfinder", footprint: "48 × 60 mm" },
  tile: { name: "Tile", footprint: "42 × 42 mm" },
  capsule: { name: "Capsule", footprint: "62 × 28 mm" },
};

const mm = n => Number(n.toFixed(2));

export function swatchShapes(state) {
  const shapes = { ...builtins };
  for (const {id, name, width, depth, thickness} of state["custom-swatches"]) {
    shapes[id] = { name, footprint: `${mm(width)} × ${mm(depth)} mm`, thickness: mm(thickness),
      custom: true };
  }
  return shapes;
}

async function importFile(file, sidecar) {
  if (file.size > 2 * 1024 * 1024) throw new Error("Choose an STL up to 2 MiB.");
  const reader = new FileReader();
  const encoded = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(new Error("Could not read the file."));
    reader.readAsDataURL(file);
  });
  if (sidecar?.size > 4096) throw new Error("Use a .swatch.json file up to 4 KiB.");
  const template = sidecar ? JSON.parse(await sidecar.text()) : undefined;
  return (await api("custom-swatches", "POST", { template,
    name: file.name.replace(/\.stl$/i, ""), stl_base64: encoded,
  })).json();
}

const markingNames = { brand: "Brand", material: "Material line", color: "Color name", id: "Filament ID" };

function markingRow(style, filaments, sampleColor) {
  const fields = style.fields || (style.label ? ["id"] : []);
  return `<div class="swatch-markings"><fieldset><legend>Lettering</legend><div class="mark-options">
    ${Object.entries(markingNames).map(([key, name]) => `<label><input type="checkbox" name="mark" value="${key}" ${fields.includes(key) ? "checked" : ""}>${name}</label>`).join("")}
    </div></fieldset><div class="mark-placement">
      <label><span id="face-label">Face</span> <select name="mark_face" aria-labelledby="face-label"><option value="front">Front · top</option><option value="back" ${style.mark_face === "back" ? "selected" : ""}>Back · build plate</option></select></label>
      <label><span id="relief-label">Relief</span> <select name="mark_relief" aria-labelledby="relief-label"><option value="raised">Raised</option><option value="recessed" ${style.mark_relief === "recessed" ? "selected" : ""}>Recessed</option><option value="channel" ${style.mark_relief === "channel" ? "selected" : ""}>Recessed channel</option></select></label>
    </div><label class="swatch-setting text-filament" ${fields.length ? "" : "hidden"}>Text filament
      <color-select><select name="text_filament"><option value="same" data-colors="${esc(sampleColor)}">Same as swatch</option>
      <option value="slicer" ${style.text_filament === "slicer" ? "selected" : ""}>Choose in slicer</option>
      ${filaments.map(row => `<option value="${row.id}" ${style.text_filament === row.id ? "selected" : ""}>${esc([row.name, row.material, row.brand].filter(Boolean).join(" · "))} · ${idLabel(row.id)}</option>`).join("")}</select></color-select></label>
    <small class="text-filament-help" hidden></small>
    <label class="recess-option"><input type="checkbox" name="sticker" ${style.sticker ? "checked" : ""}>Sticker recess <small>24 × 10 mm</small></label>
    </div><div class="marking-proof" aria-live="polite"></div>`;
}

function currentMarking(form) {
  const fields = [...form.querySelectorAll("[name=mark]:checked")].map(input => input.value);
  const sticker = form.elements.sticker.checked;
  const choice = form.elements.text_filament.value;
  return { mark_face:form.elements.mark_face.value, mark_relief:form.elements.mark_relief.value, fields, label: fields.length > 0, sticker, text_filament: Number(choice) || choice };
}

// The host returns the very same fitted lines it sends to the mesh generator.
function markingProof(form, shapes) {
  const box = q(".marking-proof", form);
  let lastKey, result, revision = 0;
  return async (filamentId, styles, marks) => {
    const request = ++revision;
    box.replaceChildren();
    if (!styles.length || !marks.fields.length) return;
    const data = { filament_id: filamentId, ...marks, shapes: styles };
    const key = JSON.stringify(data);
    if (key !== lastKey) {
      lastKey = key;
      result = api("previews/markings", "POST", data).then(r => r.json());
    }
    try {
      const layouts = await result;
      if (request !== revision || !box.isConnected) return;
      const groups = new Map();
      for (const style of styles) {
        const layout = layouts[style], k = JSON.stringify(layout);
        if (!groups.has(k)) groups.set(k, { layout, names: [] });
        groups.get(k).names.push(shapes[style].name);
      }
      box.innerHTML = [...groups.values()].map(({layout, names}) => {
        if (layout.error) return `<p class="error">${esc(names.join(" / "))} · ${esc(layout.error)}</p>`;
        const notes = [];
        if (layout.shortened) notes.push("Shortened to fit");
        if (layout.missing.length) notes.push("Missing " + layout.missing.map(f => markingNames[f].toLowerCase()).join(", "));
        return `<div><small>${groups.size === 1 ? "Printed marking" : esc(names.join(" / "))}</small>
          <samp>${layout.lines.map(esc).join("<br>") || "No lettering"}</samp>
          ${notes.length ? `<small>${esc(notes.join(" · "))}</small>` : ""}</div>`;
      }).join("");
    } catch (error) {
      if (request === revision) { lastKey = null; box.textContent = error.message; }
    }
  };
}

// Use distinct library filaments first, with sample colors for any empty slots.
export function kitSamples(rows, front) {
  const references = ["#498bd3", "#79c9a5", "#ebcb48", "#e75947", "#cf8fad", "#9977c7"];
  const byColor = new Map(rows.map(row => [row.color.toLowerCase(), row]));
  return references.map((color, index) => {
    const target = rgb(color);
    const distance = key => rgb(key).reduce((sum, v, i) => sum + (v - target[i]) ** 2, 0);
    const nearest = index === 0 && front ? front.color.toLowerCase() :
      [...byColor.keys()].sort((a, b) => distance(a) - distance(b))[0];
    const row = index === 0 && front ? front : byColor.get(nearest);
    byColor.delete(nearest);
    return { color: row?.color || color, id: row?.id || 0 };
  });
}

function previewMesh(type, data) {
  return api("previews/" + type, "POST", data).then(async response =>
    swatchMesh(await response.arrayBuffer(), type === "stand" || type === "kit",
      Number(response.headers.get("X-Stand-Preview-Radius"))));
}

export function editStyle(state, download, saved, refresh, draft = state.house, stand = false) {
  const row = state.filaments.find(s => s.id === state.selected);
  const shapes = swatchShapes(state);
  let version = draft.version;
  const {version: standVersion, ...standOptions} = state.stand;
  const samples = kitSamples(state.filaments, row);
  const palette = ["#484b4d", ...samples.map(s => s.color)].map(rgb);
  modal("Swatch style", `<form id="house-form"><div class="dialog-body">
    <div class="shape-heading"><b id="shape-heading">Shape</b>
      <label class="stand-toggle"><input type="checkbox" name="stand" ${stand ? "checked" : ""}>Show stand</label></div>
    <fieldset class="house-shapes" aria-labelledby="shape-heading"><div>
    ${Object.entries(shapes).map(([key, shape]) => `<div class="shape-option">
      <div class="shape-stage"></div>
      <label><input type="radio" name="style" value="${key}" ${draft.style === key ? "checked" : ""}>
      <b>${esc(shape.name)}</b><small>${shape.footprint}</small></label></div>`).join("")}
    </div></fieldset>
    <div class="shape-import"><button id="import-stl" class="secondary" type="button">Import STL…</button>
      <input type="file" name="models" accept=".stl,.json" multiple hidden>
      <span>Leave a flat face for lettering. <a href="/swatch-guide.html" target="_blank" rel="noopener">File guide</a></span></div>
    ${markingRow(draft, state.filaments, row?.color || "#adadad")}<p class="error" role="alert"></p></div>
    <div class="dialog-foot">
      <button type="button" class="secondary" id="style-compare">Print comparison</button>
      <button class="primary" type="submit">Save swatch style</button></div></form>`);
  const form = q("#house-form"), fields = form.elements;
  const cards = [...form.querySelectorAll(".shape-option")].map(option => ({
    stage: q(".shape-stage", option), style: q("input", option).value, poses: {},
  }));
  const cache = new Map();
  const proof = markingProof(form, shapes);
  function values() {
    return { style: fields.style.value, ...currentMarking(form), version };
  }
  function showMarkings() {
    const custom = shapes[fields.style.value].custom;
    q(".recess-option", form).hidden = Boolean(custom);
    proof(row?.id || 0, [fields.style.value], currentMarking(form));
  }
  function render() {
    const marks = currentMarking(form);
    q(".mark-placement", form).hidden = !marks.fields.length;
    const recessed = marks.mark_relief === "recessed";
    fields.text_filament.options[0].textContent = recessed ? "Unfilled engraving" : "Same as swatch";
    q(".text-filament", form).hidden = !marks.fields.length;
    const help = q(".text-filament-help", form);
    const channel = marks.mark_relief === "channel";
    help.hidden = !marks.fields.length || (!channel && marks.text_filament === "same");
    help.textContent = channel
      ? "The letters stand in an open pocket, level with the swatch face."
      : recessed
      ? "The second filament fills the letters flush with the surface."
      : "In Bambu Studio, choose the filaments for Body and Raised text under Objects.";
    showMarkings();
    for (const card of cards) {
      const { stage, style } = card;
      const kit = fields.stand.checked;
      const mode = kit ? "kit" : marks.mark_face;
      const oldCanvas = q("canvas", stage);
      const lastPose = oldCanvas && paintedPose(oldCanvas);
      if (lastPose) card.poses[card.mode] = lastPose;
      card.stop?.();
      const name = shapes[style].name + (kit ? " stand with swatches" : " preview");
      // A fresh canvas prevents a late result from painting the previous mode.
      stage.innerHTML = canvasFor(row?.id || 0, row?.color || "#adadad", name);
      const options = { style, ...marks };
      if (shapes[style].custom) options.area_version = state["custom-swatches"].find(s => s.id === style)?.version;
      const view = { pose: card.poses[mode] || (kit ? [-0.78, standOptions.layout === "radial" ? 1.32 : 0.54, 0] : [marks.mark_face === "back" ? Math.PI - 0.28 : -0.36, -0.55, -0.05]), swatch: options };
      if (kit) {
        const accent = textColor(marks);
        view.palette = accent ? [...palette, rgb(accent)] : palette;
        const key = JSON.stringify(options);
        view.loadMesh = () => {
          if (!cache.has(key)) {
            if (cache.size >= 8) cache.delete(cache.keys().next().value);
            cache.set(key, previewMesh("stand", { ...options, stand: standOptions, filament_ids: samples.map(s => s.id) })
              .catch(error => { cache.delete(key); throw error; }));
          }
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
    if (event.target.name === "style") showMarkings();
    else if (event.target !== fields.models) render();
  };
  const upload = q("#import-stl", form);
  upload.onclick = () => fields.models.click();
  fields.models.onchange = async () => {
    const files = [...fields.models.files];
    if (!files.length) return;
    upload.disabled = true;
    const failures = [];
    let added;
    try {
      const models = files.filter(file => /\.stl$/i.test(file.name));
      const companions = new Map(files.filter(f => /\.swatch\.json$/i.test(f.name)).map(f => [f.name.toLowerCase(),f]));
      for (const file of files.filter(f => !models.includes(f))) {
        if (!models.some(m => m.name.replace(/\.stl$/i,".swatch.json").toLowerCase() === file.name.toLowerCase()))
          failures.push("Select " + file.name + " together with its matching STL.");
      }
      for (const file of models) {
        try {
          added = await importFile(file, companions.get(file.name.replace(/\.stl$/i,".swatch.json").toLowerCase()));
          if (added.previous_style_version === version) {
            version++;
            if (state.house.version === added.previous_style_version) {
              state.house = { ...state.house, version };
              await refresh();
            }
          }
          state["custom-swatches"] = [...state["custom-swatches"].filter(s => s.id !== added.id), added];
        } catch (error) { failures.push(file.name + " — " + error.message); }
      }
      if (!form.isConnected || !q("#dialog").open) return;
      if (added) {
        const draft = { ...values(), style: added.id };
        const stand = fields.stand.checked;
        stop();
        editStyle(state, download, saved, refresh, draft, stand);
        q("#house-form input:checked[name=style]").focus();
      }
      q("#house-form .error").textContent = failures.join(" ");
    } finally { upload.disabled = false; fields.models.value = ""; }
  };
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
      await refresh().catch(() => {});
      if (form.isConnected) q(".error", form).textContent = error.message;
    } finally { button.disabled = false; }
  };
  render();
}

function printComparison(state, download, style, back) {
  const shapes = swatchShapes(state);
  const initialShapes = shapes[style.style].custom ? [style.style] : Object.keys(builtins);
  const initial = state.filaments.find(s => s.id === state.selected) || state.filaments[0];
  modal("Print comparison", `<form id="comparison-form"><div class="dialog-body">
    <div class="swatch-setting"><label for="plate-filament">Filament</label><color-select><select id="plate-filament" name="filament">${state.filaments.map(s =>
      `<option value="${s.id}" ${s.id === initial?.id ? "selected" : ""}>${esc([s.name, s.material, s.brand].filter(Boolean).join(" · "))} · ${idLabel(s.id)}</option>`
    ).join("") || '<option value="0">Sample filament</option>'}</select></color-select></div>
    <fieldset class="plate-shapes"><legend>Shapes on plate</legend>${Object.entries(shapes).map(([key, s]) =>
      `<label><input type="checkbox" name="shape" value="${key}" ${initialShapes.includes(key) ? "checked" : ""}>${esc(s.name)}</label>`).join("")}</fieldset>
    <div class="swatch-profile"></div>
    <div class="plate-preview"></div>
    <div class="marking-proof" aria-live="polite"></div>
    <p class="error" role="alert"></p></div><div class="dialog-foot">
    <button type="button" class="secondary" id="leave-comparison">Back</button>
    <div class="bench-actions"><button type="button" class="primary" id="download-plate">Download 3MF</button>
    <button type="button" class="primary" id="open-plate" hidden>Open in slicer</button></div></div></form>`);
  const form = q("#comparison-form"), stage = q(".plate-preview", form);
  const file = q("#download-plate"), slicer = q("#open-plate");
  const profileReady = swatchProfile(q(".swatch-profile", form), state, Boolean(style.fields.length && style.text_filament !== "same"));
  let unmount;
  const proof = markingProof(form, shapes);
  function chosen() {
    return { filament_id: Number(form.elements.filament.value), version: style.version, fields: style.fields, label: style.label, sticker: style.sticker, text_filament: style.text_filament, mark_face:style.mark_face, mark_relief:style.mark_relief,
      shapes: [...form.querySelectorAll("[name=shape]:checked")].map(input => input.value) };
  }
  function render() {
    const data = chosen();
    proof(data.filament_id, data.shapes, data);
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
    unmount = mountModels(stage, "swatches", [], { pose, swatch: data, loadMesh: () => previewMesh("comparison", data) });
  }
  const stop = () => { unmount?.(); q("#dialog").removeEventListener("close", stop); };
  q("#dialog").addEventListener("close", stop, { once: true });
  q("#leave-comparison").onclick = () => { stop(); back(); q("#style-compare").focus(); };
  form.onchange = event => { if (event.target.name !== "project_profile") render(); };
  form.onsubmit = event => event.preventDefault();
  file.onclick = async () => {
    await profileReady;
    const data = {...chosen(), ...profileRequest(form, state.preferences)};
    download(file, "comparison", data, (data.filament_id ? idLabel(data.filament_id) : "SAMPLE") + "-comparison.3mf", q(".error", form));
  };
  function showSlicer(name) {
    slicer.hidden = !name;
    file.className = name ? "secondary" : "primary";
  }
  showSlicer(state.slicer);
  if (!state.slicer) api("slicer").then(r => r.json()).then(({name}) => showSlicer(name)).catch(() => {});
  slicer.onclick = async () => {
    slicer.dataset.busy = "true";
    slicer.disabled = true;
    try {
      await profileReady;
      const result = await (await api("slicer", "POST", {...chosen(), ...profileRequest(form, state.preferences)})).json();
      notice("Opened in " + result.name + " on the studio host.");
    } catch (error) { q(".error", form).textContent = error.message; }
    finally { delete slicer.dataset.busy; slicer.disabled = !chosen().shapes.length; }
  };
  render();
}
