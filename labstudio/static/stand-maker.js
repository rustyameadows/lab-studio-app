import { canvasFor, mountModels, paintedPose, rgb, textColor } from "./gallery.js";
import { swatchMesh } from "./models.js";
import { kitSamples, swatchShapes } from "./swatch-dialogs.js";
import { api, esc, modal, notice, q } from "./ui.js";

export function openStandMaker(state, download) {
  const house = state.house, shape = swatchShapes(state)[house.style];
  const initial = state.stand;
  const samples = kitSamples(state.filaments, state.filaments.find(f => f.id === state.selected));
  const palette = [rgb("#494949"), ...samples.map(s => rgb(s.color))];
  const accent = textColor(house);
  if (accent) palette.push(rgb(accent));
  modal("Stand maker", `<form id="stand-maker">
    <div class="dialog-body">
      <div class="stand-preview-head"><strong>${esc(shape.name)}</strong>
        <label><span id="stand-fill-label">Preview fill</span>
          <select name="fill" aria-labelledby="stand-fill-label"><option value="full">Full</option><option value="half">Half full</option><option value="empty">Empty</option></select></label></div>
      <div class="stand-stage"></div>
      <p class="stand-measure" aria-live="polite"></p>
      <div class="stand-controls">
        <label><span id="stand-layout-label">Layout</span><select name="layout" required aria-labelledby="stand-layout-label"><option value="strip">Strip</option><option value="radial">Radial</option><option value="stacked">Stacked</option></select></label>
        <label><span id="stand-capacity-label">Capacity</span><select name="capacity" required aria-labelledby="stand-capacity-label">
          <option value="6">6 swatches</option><option value="12">12 swatches</option><option value="24">24 swatches</option><option value="48">48 swatches</option></select></label>
        <label data-control="stacks"><span id="stand-wells-label">Stacks</span><select name="stacks" aria-labelledby="stand-wells-label"></select></label>
        <label data-control="spacing">Slot spacing (mm)<input name="spacing_mm" type="number" min="2" max="15" step="0.1" required></label>
        <label>Fit clearance (mm)<input name="clearance_mm" type="number" min="0.2" max="2" step="0.1" required></label>
      </div>
      <p class="hint" id="stand-legacy" hidden></p>
      <p class="error" role="alert"></p>
    </div>
    <div class="dialog-foot"><button id="save-stand" class="secondary" type="submit">Save settings</button>
      <div class="bench-actions"><button id="stand-file" class="${state.slicer ? "secondary" : "primary"}" type="button">Download STL</button>
      ${state.slicer ? '<button id="stand-slicer" type="button" class="primary">Open in slicer</button>' : ""}</div></div></form>`);
  const form = q("#stand-maker"), controls = form.elements;
  const layout = controls.layout, stage = q(".stand-stage",form);
  const measure = q(".stand-measure",form), error = q(".error",form);
  const save = q("#save-stand",form), file = q("#stand-file",form), slicer = q("#stand-slicer",form);
  let version = initial.version, saved = {...initial};
  let stop, timer, revision = 0, ready = false, busy = false, lastLayout;
  const poses = {};
  const gaps = {strip: 4, radial: 1.2, [initial.layout]: initial.spacing_mm};
  let previousLayout = initial.layout;
  const total = style => style.count * (style.layout === "stacked" ? style.stacks : 1);
  const capacities = Array.from(controls.capacity.options, option => Number(option.value));
  controls.capacity.value = capacities.find(n => n >= total(initial)) || 48;
  for (const key of ["layout","spacing_mm","clearance_mm"]) controls.namedItem(key).value = initial[key];
  let previousCapacity;
  function settings() {
    const data = {layout: layout.value, capacity: Number(controls.capacity.value),
      spacing_mm: controls.spacing_mm.disabled ? Math.max(2, saved.spacing_mm) : controls.spacing_mm.valueAsNumber,
      clearance_mm: controls.clearance_mm.valueAsNumber};
    if (layout.value === "stacked") data.stacks = Number(controls.stacks.value);
    return data;
  }
  function payload() { return {stand: settings(), house_version: house.version}; }
  function buttons() {
    const values = settings();
    const baseline = {...saved, capacity: total(saved)};
    const legacy = q("#stand-legacy", form);
    legacy.hidden = capacities.includes(baseline.capacity);
    if (!legacy.hidden) legacy.textContent = `Your saved stand holds ${baseline.capacity} swatches. Saving adopts the selected preset.`;
    save.disabled = busy || !ready || Object.keys(values).every(k => values[k] === baseline[k]);
    file.disabled = busy || !ready;
    if (slicer) slicer.disabled = busy || !ready;
  }
  function changed() {
    const serial = ++revision, stacked = layout.value === "stacked";
    const radial = layout.value === "radial";
    if (previousLayout !== layout.value) {
      if (previousLayout !== "stacked" && controls.spacing_mm.validity.valid) gaps[previousLayout] = controls.spacing_mm.valueAsNumber;
      controls.spacing_mm.value = gaps[layout.value] ?? gaps.strip;
      previousLayout = layout.value;
    }
    const capacity = Number(controls.capacity.value);
    if (capacity !== previousCapacity) {
      const wells = [1, 2, 3, 4].filter(k => capacity % k === 0);
      controls.stacks.replaceChildren(...wells.map(k => new Option(String(k), String(k))));
      controls.stacks.value = previousCapacity === undefined && initial.layout === "stacked"
        && total(initial) === capacity ? initial.stacks : Math.max(1, capacity / 12);
      previousCapacity = capacity;
    }
    controls.spacing_mm.min = radial ? "1.2" : "2";
    clearTimeout(timer);
    q("[data-control=stacks]",form).hidden = !stacked;
    q("[data-control=spacing]",form).hidden = stacked;
    controls.stacks.disabled = !stacked;
    controls.spacing_mm.disabled = stacked;
    ready = false;
    buttons();
    error.textContent = "";
    if (!form.checkValidity()) {
      const invalid = form.querySelector(":invalid");
      measure.textContent = invalid.validationMessage;
      return;
    }
    measure.textContent = "Updating preview…";
    const fill = controls.fill.value;
    const layoutName = layout.selectedOptions[0]?.textContent;
    if (!layoutName) return;
    const request = {...payload(), fill, filament_ids: fill === "empty" ? [] : samples.map(s => s.id)};
    timer = setTimeout(async () => {
      try {
        const res = await api("previews/stand","POST",request);
        const dimensions = res.headers.get("X-Stand-Size").split(",").map(v => Number(Number(v).toFixed(1)));
        const buffer = await res.arrayBuffer();
        if (serial !== revision || !form.isConnected) return;
        const mesh = swatchMesh(buffer, true, Number(res.headers.get("X-Stand-Preview-Radius")));
        const pose = paintedPose(q("canvas",stage));
        if (lastLayout && pose) poses[lastLayout] = pose;
        stop?.();
        lastLayout = request.stand.layout;
        stage.innerHTML = canvasFor(0, "#494949", layoutName + " stand for " + shape.name);
        stop = mountModels(stage, "swatches", [], {pose:poses[lastLayout] || [-0.56, radial ? 1.32 : stacked ? 0.75 : 0.58, 0], palette, loadMesh:() => mesh});
        const count = request.stand.capacity;
        const filled = fill === "empty" ? 0 : fill === "half" ? Math.ceil(count / 2) : count;
        const occupancy = stacked ? `${filled} of ${count} swatches · ${request.stand.stacks} ${request.stand.stacks === 1 ? "stack" : "stacks"} of ${count / request.stand.stacks}`
          : `${filled} of ${count} slots filled`;
        const size = radial ? `Ø ${dimensions[0]} × ${dimensions[2]} mm` : dimensions.join(" × ") + " mm";
        measure.textContent = size + " · " + occupancy;
        ready = true;
      } catch (e) {
        if (serial !== revision || !form.isConnected) return;
        error.textContent = e.message;
        measure.textContent = "";
      }
      buttons();
    }, 120);
  }
  form.oninput = changed;
  async function run(action) {
    if (busy || !ready) return;
    busy = true; buttons(); error.textContent = "";
    try { await action(); }
    catch (e) { if (form.isConnected) error.textContent = e.message; }
    finally { busy = false; if (form.isConnected) buttons(); }
  }
  form.onsubmit = ev => {
    ev.preventDefault();
    run(async () => {
      saved = await (await api("stand-style","PUT",{...settings(),version})).json();
      version = saved.version;
      state.stand = saved;
      notice("Stand settings saved.");
    });
  };
  file.onclick = () => run(() => download(file,"stand",payload(),"swatch-stand.stl",error));
  if (slicer) slicer.onclick = () => run(async () => {
    const result = await (await api("slicer","POST",{kind:"stand", ...payload()})).json();
    notice("Opened in " + result.name + ".");
  });
  q("#dialog").addEventListener("close", () => { revision++; clearTimeout(timer); stop?.(); }, {once:true});
  changed();
}
