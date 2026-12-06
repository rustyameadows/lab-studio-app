import { api, esc, modal, q } from "./ui.js";
import { colorPanel, mountColorEditor } from "./surface-colors.js";
import { mountSurfaceViewport } from "./surface-viewport.js";

import { roles, rolesFor, isRelief, weaveColors } from "./surface-weave.js";
import { mountLinePainter, painterPanel } from "./line-painter.js";
import { drawRepeat } from "./layered-check.js";
import { rgb } from "./gallery.js";
import { selectedShape, sampleSize, dimensions, resolvedSize } from "./surface-shapes.js";

export const kinds = {
  smooth: "Smooth",
  bumps: "Rounded bumps",
  stipple: "Stipple",
  ribs: "Parallel ribs",
  knurl: "Diamond knurl",
  weave: "Basket weave",
  layered_check: "Layered check",
};

const parameters = [
  {
    key: "edge_layers",
    label: "Layers per edge",
    unit: "layers",
    min: 1,
    max: 39,
    step: 1,
  },
  {
    key: "crossing_layers",
    label: "Crossing lines",
    unit: "layers",
    min: 2,
    max: 78,
    step: 1,
  },
  {
    key: "band_width",
    label: "Ribbon width",
    unit: "%",
    min: 40,
    max: 92,
    step: 1,
  },
  {
    key: "height",
    label: "Relief",
    unit: "mm",
    min: 0.12,
    max: 1.8,
    step: 0.01,
  },
  { key: "pitch", label: "Pitch", unit: "mm", min: 1.2, max: 10, step: 0.05 },
  {
    key: "angle",
    label: "Orientation",
    unit: "°",
    min: -180,
    max: 180,
    step: 1,
  },
];

function parameter({ key, label, unit, min, max, step }, value) {
  return `<div class="cad-parameter" data-parameter="${key}">
    <div class="cad-param-head"><label for="cad-${key}">${label}</label>
      <span class="cad-readout"><input id="cad-${key}" name="${key}" type="number"
        aria-label="${label} (${unit})" min="${min}" max="${max}" step="${unit === "layers" ? 1 : ".001"}" required value="${value}"><span>${unit}</span></span></div>
    <input type="range" aria-label="${label} slider" data-range="${key}" min="${min}" max="${max}" step="${step}" value="${value}">
  </div>`;
}

function guidanceField(name, label, value, min, max) {
  return `<label>${label}<span class="cad-readout"><input name="${name}" type="number"
    min="${min}" max="${max}" step=".001" required value="${value}"><span>mm</span></span></label>`;
}

const viewport = `<section class="cad-drawing" aria-label="Surface preview">
  <div class="sc-shape" hidden><div class="sc-history"><button type="button" data-undo-color disabled aria-label="Undo color edit" title="Undo color edit">↶</button>
      <button type="button" data-redo-color disabled aria-label="Redo color edit" title="Redo color edit">↷</button></div></div>
  <div class="cad-stage">
    <span class="cad-pick-help" hidden>Click a region · Drag to orbit</span>
    <canvas aria-hidden="true" class="cad-grid"></canvas>
    <div class="cad-object" tabindex="0" role="group" aria-label="3D surface. Drag or use the arrow keys to orbit. Scroll, pinch, or use plus and minus to zoom."></div>
    <canvas class="cad-probe" aria-hidden="true"></canvas>
    <select class="cad-camera" name="camera" aria-label="Camera view">
      <option value="iso">Isometric</option><option value="top">Top</option>
      <option value="front">Front</option><option value="orbit" hidden>Orbit</option>
    </select>
    <span class="cad-size"></span><span class="cad-view-status" role="status"></span>
    <div class="cad-zoom" aria-label="Zoom controls"><button type="button" data-zoom="out" aria-label="Zoom out">−</button>
    <button type="button" data-fit aria-label="Fit to view" title="Fit to view">100%</button>
    <button type="button" data-zoom="in" aria-label="Zoom in">+</button></div>
  </div>
  <figure class="cad-section"><figcaption><strong>Center section</strong><span class="cad-reading">X · 42 mm</span></figcaption>
    <div class="cad-trace"><canvas tabindex="0" role="slider" aria-label="Measure center section" aria-valuemin="0" aria-valuemax="42" aria-valuenow="21"></canvas>
      <span aria-hidden="true">1.8 mm<br>0</span></div></figure>
  <figure class="check-proof" hidden><canvas class="check-repeat" role="img" aria-label="One full print repeat"></canvas>
  <figcaption><strong>Print layers</strong><span></span></figcaption><button type="button" class="secondary" data-paint>Paint lines</button></figure>
</section>`;

export function editProfile(profile, refresh, filaments, mode = "") {
  const edit = Boolean(profile.id);
  const initial = {
    edge_layers: 4,
    crossing_layers:
      (profile.band_layers ?? 39) - 2 * (profile.edge_layers ?? 4),
    band_width: 60,
    ...profile,
    height: profile.height || 0.6,
  };
  modal(
    edit ? "Surface editor" : "New surface profile",
    `<form id="surface-editor">
    <div class="cad-workspace">${viewport}<section class="cad-inspector" aria-label="Profile parameters">
      <surface-shape class="cad-field"></surface-shape>
      <label class="cad-field">Profile name<input type="text" name="name" maxlength="72" required value="${esc(profile.name)}"></label>
      <label class="cad-field">Texture<select name="kind" aria-label="Texture">${Object.entries(
        kinds,
      )
        .map(
          ([k, v]) =>
            `<option value="${k}" ${k === profile.kind ? "selected" : ""}>${v}</option>`,
        )
        .join("")}</select></label>
      <button type="button" class="secondary sc-entry" data-edit-colors hidden><span aria-hidden="true"><i></i><i></i><i></i></span>Edit colors</button>
      <label class="cad-field check-layer" hidden>Print layer height<select name="check_layer">${[
        0.12,
        0.16,
        0.2,
        0.24,
        0.28,
        ...(profile.kind === "layered_check" ? [profile.layer] : []),
      ]
        .filter((v, i, l) => l.indexOf(v) === i)
        .sort((a, b) => a - b)
        .map(
          (v) =>
            `<option value="${v}" ${v === (profile.kind === "layered_check" ? profile.layer : 0.2) ? "selected" : ""}>${v.toFixed(2)} mm</option>`,
        )
        .join("")}</select></label>
      <div class="cad-parameters">${parameters.map((p) => parameter(p, initial[p.key])).join("")}</div>

      <label class="cad-field" data-seed hidden>Pattern seed<input type="number" name="seed" min="0" max="65535" step="1" required value="${profile.seed}"></label>
      <details class="cad-details"><summary>Print settings and notes</summary>
        <div class="cad-guidance">
          ${guidanceField("nozzle", "Nozzle", profile.nozzle, 0.2, 1.2)}
          ${guidanceField("layer", "Layer height", profile.layer, 0.05, 0.6)}
          ${guidanceField("wall", "Minimum wall", profile.wall, 0.4, 6)}
        </div>
        <label class="cad-field">Description<textarea name="description" maxlength="800" rows="2">${esc(profile.description)}</textarea></label>
        <label class="cad-field">Notes<textarea name="notes" maxlength="1600" rows="2">${esc(profile.notes)}</textarea></label>
      </details>
    </section>${colorPanel}${painterPanel}</div>
    <div class="dialog-foot"><button type="button" class="secondary cancel">Cancel</button>
      <p class="error" role="alert"></p>${edit ? '<button type="button" class="secondary" data-save-copy hidden>Save as copy</button>' : ""}<button class="primary" type="submit">Save profile</button></div></form>`,
  );
  const form = q("#surface-editor"),
    dialog = q("#dialog"),
    fields = form.elements;
  const colorPane = q(".surface-colors",form);
  const colorEditor = mountColorEditor(colorPane, profile, filaments, update);
  const scene = mountSurfaceViewport(form, index => colorEditor.select(index));
  const paintPanel = q(".line-painter", form),
    inspector = q(".cad-inspector", form);
  const painter = mountLinePainter(
    paintPanel,
    profile.line_paint || {},
    update,
  );
  const shapePicker = q("surface-shape",form);
  const colorEntry = q("[data-edit-colors]",form);
  function openColors(open) {
    inspector.hidden = open;
    colorPane.hidden = !open;
    const shapeBar = q(".sc-shape",form);
    shapeBar.hidden = !open;
    q("#dialog-title").textContent = open ? (fields.name.value || "New surface") + " · Edit colors" :
      edit ? "Surface editor" : "New surface profile";
    if (open) shapeBar.prepend(shapePicker);
    else inspector.prepend(shapePicker);
    q("[data-paint]",form).hidden = open;
    q(".cad-pick-help",form).hidden = !open;
    update();
    (open ? q('[data-region][aria-pressed="true"]',colorPane) : colorEntry)?.focus({preventScroll:true});
  }
  colorEntry.onclick = () => openColors(true);
  q("[data-color-done]",colorPane).onclick = () => openColors(false);
  function openPaint(open) {
    paintPanel.hidden = !open;
    inspector.hidden = open;
    q("[data-paint]", form).hidden = open;
    update();
    (open ? q("[data-zone]", paintPanel) : q("[data-paint]", form)).focus({
      preventScroll: true,
    });
  }
  q("[data-paint]", form).onclick = () => openPaint(true);
  q("[data-done]", paintPanel).onclick = () => openPaint(false);
  let closed = false;
  dialog.addEventListener(
    "close",
    () => {
      closed = true;
      scene.dispose();
      painter.dispose();
    },
    { once: true },
  );
  function showControls() {
    const smooth = fields.kind.value === "smooth",
      random = fields.kind.value === "stipple";
    q(".cad-parameters", form).hidden = smooth;
    for (const { key } of parameters) {
      fields.namedItem(key).disabled = smooth;
      q(`[data-range="${key}"]`, form).disabled = smooth;
    }
    const layered = fields.kind.value === "layered_check";
    const woven = fields.kind.value === "weave";
    if (edit) q("[data-save-copy]", form).hidden = !rolesFor({kind:fields.kind.value}).length;
    for (const key of ["angle", "height", "crossing_layers", "edge_layers"]) {
      const hidden = key.endsWith("_layers") ? !layered : layered;
      q(`[data-parameter="${key}"]`, form).hidden = hidden;
      fields[key].disabled = smooth || hidden;
    }
    q('[for="cad-pitch"]', form).textContent = layered
      ? "Column width"
      : "Pitch";
    colorEntry.hidden = !rolesFor({kind:fields.kind.value}).length;
    q(".check-layer", form).hidden = !layered;
    fields.layer.closest("label").hidden = layered;
    fields.layer.disabled = layered;
    q(".check-proof", form).hidden = !layered;
    q(".cad-section", form).hidden = layered;
    q('[data-parameter="band_width"]', form).hidden = !woven;
    fields.band_width.disabled = !woven;
    q("[data-seed]", form).hidden = !random;
    fields.seed.disabled = !random;
  }
  function readBindings() {
    return colorEditor.bindingsFor(fields.kind.value);
  }
  function update() {
    if (fields.kind.value === "layered_check") {
      const crossing = fields.crossing_layers.valueAsNumber;
      const edges = fields.edge_layers.valueAsNumber;
      for (const [key, max] of [
        ["edge_layers", Math.floor((80 - crossing) / 2)],
        ["crossing_layers", 80 - 2 * edges],
      ]) {
        if (!Number.isFinite(max) || max < Number(fields[key].min)) continue;
        const range = q(`[data-range="${key}"]`, form);
        fields[key].max = range.max = max;
        syncRange(range, fields[key].value);
      }
    }
    const smooth = fields.kind.value === "smooth";
    const geometry = {
      shape: selectedShape(),
      ...sampleSize(),
      kind: fields.kind.value,
      seed: initial.seed,
    };
    for (const { key } of parameters) {
      const input = fields.namedItem(key);
      if (!smooth && !input.validity.valid) return;
      geometry[key] =
        input.validity.valid && Number.isFinite(input.valueAsNumber)
          ? input.valueAsNumber
          : initial[key];
    }
    if (rolesFor(geometry).length) {
      const bindings = readBindings();
      const colors = weaveColors({ kind: geometry.kind, bindings }, filaments);
      geometry.pickRegions = !colorPane.hidden;
      geometry.colors = (colors || (geometry.pickRegions ? Array(3).fill("#9C9B97") : null))?.map(rgb);
      if (isRelief(geometry.kind)) geometry.color_stops = [...colorEditor.stops];
      if (!colorPane.hidden) colorEditor.update(geometry, colors);
      if (geometry.kind === "layered_check") {
        geometry.band_layers =
          geometry.crossing_layers + 2 * geometry.edge_layers;
        geometry.height = 0;
        geometry.layer = Number(fields.check_layer.value);
        const proof = q(".check-proof", form);
        geometry.line_paint = painter.paint;
        const names = roles.map(
          ([key], i) =>
            filaments.find((f) => f.id === bindings[key])?.name ||
            ["White", "Orange", "Blue"][i],
        );
        painter.update(geometry, colors, names);
        drawRepeat(q(".check-repeat", proof), geometry, colors);
        const inside = geometry.band_layers - 2 * geometry.edge_layers;
        q("figcaption span", proof).textContent =
          `${inside} crossing lines · ${geometry.edge_layers} layers per edge (${(geometry.edge_layers * geometry.layer).toFixed(2)} mm) · ${geometry.layer.toFixed(2)} mm per line`;
      }
      colorEntry
        .querySelectorAll("i")
        .forEach((dot, i) => (dot.style.backgroundColor = colors?.[i] || "#9C9B97"));
    }
    if (smooth) geometry.height = 0;
    if (geometry.kind === "stipple") {
      if (!fields.seed.validity.valid) return;
      geometry.seed = fields.seed.valueAsNumber;
    }
    geometry.layer = geometry.kind==="layered_check" ? geometry.layer : Number(fields.layer.value)||initial.layer;
    Object.assign(geometry, resolvedSize(geometry));
    q("surface-shape",form).setProfile(geometry);
    q(".cad-size",form).textContent = dimensions(geometry.shape, geometry);
    scene.setRecipe(geometry);
  }
  q("surface-shape", form).addEventListener("shapechange", update);
  function syncRange(range, value) {
    range.value = value;
    const fraction =
      (range.valueAsNumber - Number(range.min)) /
      (Number(range.max) - Number(range.min));
    range.style.setProperty(
      "--fill",
      (Number.isFinite(fraction) ? fraction * 100 : 100) + "%",
    );
  }
  form.addEventListener("input", (event) => {
    const input = event.target;
    if (input.dataset.range) {
      fields.namedItem(input.dataset.range).value = input.value;
      syncRange(input, input.value);
    } else if (parameters.some((p) => p.key === input.name)) {
      if (input.validity.valid)
        syncRange(q(`[data-range="${input.name}"]`, form), input.value);
    } else if (input.name === "kind") {
      if (
        input.value === "weave" &&
        profile.kind !== "weave" &&
        !form.dataset.triedWeave
      ) {
        form.dataset.triedWeave = "1";
        for (const [name, value] of [
          ["pitch", 6],
          ["height", 1.2],
        ]) {
          fields[name].value = value;
          syncRange(q(`[data-range="${name}"]`, form), value);
        }
      }
      if (
        input.value === "layered_check" &&
        profile.kind !== "layered_check" &&
        !form.dataset.triedCheck
      ) {
        form.dataset.triedCheck = "1";
        fields.pitch.value = 7.8;
        syncRange(q('[data-range="pitch"]', form), fields.pitch.value);
      }
      showControls();
    } else if (
      input.name !== "seed" &&
      input.name !== "check_layer" &&
      input.name !== "layer" &&
      !rolesFor({kind:fields.kind.value}).some(([key]) => key === input.name)
    )
      return;
    update();
  });
  for (const { key } of parameters)
    syncRange(q(`[data-range="${key}"]`, form), initial[key]);
  showControls();
  update();
  if (mode === "paint") openPaint(true);
  if (mode === "colors") openColors(true);
  q(".cancel", form).onclick = () => dialog.close();
  form.addEventListener(
    "invalid",
    (event) => {
      if (inspector.hidden && inspector.contains(event.target)) {
        if (!colorPane.hidden) openColors(false); else openPaint(false);
      }
      const details = event.target.closest("details");
      if (details) details.open = true;
    },
    true,
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    persist(false);
  };
  if (edit) q("[data-save-copy]", form).onclick = () => {
    if (form.reportValidity()) persist(true);
  };
  async function persist(copy) {
    const save = q("button.primary", form);
    if (save.disabled) return;
    const data = { ...profile, kind: fields.kind.value };
    for (const key of ["name", "notes", "description"])
      data[key] = fields.namedItem(key).value;
    for (const key of [
      "height",
      "pitch",
      "angle",
      "seed",
      "nozzle",
      "layer",
      "wall",
    ]) {
      const v = fields.namedItem(key).valueAsNumber;
      const el = fields.namedItem(key);
      const inRange =
        Number.isFinite(v) && v >= Number(el.min) && v <= Number(el.max);
      data[key] = inRange ? v : initial[key];
    }
    data.bindings = readBindings();
    if (isRelief(data.kind)) data.color_stops = [...colorEditor.stops];
    else delete data.color_stops;
    if (data.kind === "weave") {
      data.band_width = fields.band_width.valueAsNumber;
    }
    if (data.kind === "layered_check") {
      data.line_paint = painter.paint;
      data.edge_layers = fields.edge_layers.valueAsNumber;
      data.band_layers =
        fields.crossing_layers.valueAsNumber + 2 * data.edge_layers;
      data.layer = Number(fields.check_layer.value);
      data.height = 0;
      data.angle = 0;
    }
    if (data.kind === "smooth") data.height = 0;
    if (copy && data.name.trim() === profile.name)
      data.name = profile.name.slice(0, 67) + " copy";
    save.disabled = true;
    try {
      const res = await api(
        "surfaces/profiles" + (edit && !copy ? "/" + profile.id : ""),
        edit && !copy ? "PUT" : "POST",
        data,
      );
      const saved = await res.json();
      if (closed || !dialog.open || !form.isConnected) return;
      dialog.close();
      if (edit && !copy) refresh();
      else location.hash = "surfaces/" + saved.id;
    } catch (error) {
      q(".error", form).textContent = error.message;
    } finally {
      save.disabled = false;
    }
  }
}
