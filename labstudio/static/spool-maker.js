import { canvasFor, mountGallery, paintedPose } from "./gallery.js";
import { swatchMesh } from "./models.js";
import { saveResponse } from "./download.js";
import { api, esc, header, modal, notice, q } from "./ui.js";

function prepare(design, state) {
  const printers = state.devices.filter(d => ["P1S", "P2S"].includes(d.model));
  const options = printers.length ? printers : ["P1S", "P2S"].map(model => ({name: model, model}));
  const filaments = state.filaments.filter(f => f.diameter_mm === 1.75);
  const preferred = filaments.find(f => f.material === "PETG") || filaments.find(f => f.material === "PLA");
  modal("Prepare " + design.name, `<form id="prepare-spool">
    <div class="dialog-body"><p>Two plates, one spool half per plate. Both print with the flat flange down.</p>
    <div class="spool-print-fields">
    <label><span id="spool-printer-label">Printer</span><select name="printer" aria-labelledby="spool-printer-label">${options.map((d, i) => `<option value="${i}">${esc(d.name)}</option>`).join("")}</select></label>
    <label><span id="spool-filament-label">Filament</span><color-select><select name="filament" aria-labelledby="spool-filament-label"><option value="0">Generic PLA</option>${filaments.map(f =>
      `<option value="${f.id}" ${f.id === preferred?.id ? "selected" : ""}>${esc([f.name, f.brand, f.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></color-select></label></div>
    <p class="error" role="alert"></p></div>
    <div class="dialog-foot"><button class="${printers.length ? 'secondary' : 'primary'}" type="submit" value="download">Download 3MF</button>
    <button hidden class="secondary" type="submit" value="open">Open in slicer</button>
    ${printers.length ? '<button class="primary" type="submit" value="queue">Add both to queue</button>' : ""}</div></form>`);
  const form = q("#prepare-spool"), dialog = q("#dialog");
  const open = q('[value="open"]', form);
  api("slicer").then(r => r.json()).then(({name}) => { open.hidden = !name; }).catch(() => {});
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.dataset.busy) return;
    const button = event.submitter || form.querySelector("button");
    const device = options[Number(form.elements.printer.value)];
    const data = {style: design.id, filament_id: Number(form.elements.filament.value)};
    const queue = button.value === "queue";
    const original = button.textContent;
    form.dataset.busy = "true";
    form.querySelectorAll("button,select").forEach(el => { el.disabled = true; });
    const error = q(".error", form);
    error.textContent = "";
    button.textContent = queue ? "Slicing both plates…" : "Preparing 3MF…";
    try {
      if (queue) {
        await api(`devices/${device.id}/queue/spool`, "POST", data);
        notice(design.name + " · Both plates queued for " + device.name);
        if (dialog.open && form.isConnected) {
          dialog.close();
          location.hash = "queue/" + device.id;
        }
      } else {
        const project = {...data, standard_machine: device.model};
        if (button.value === "open") {
          const result = await (await api("slicer", "POST", {...project, kind: "reusable-spool"})).json();
          notice("Opened in " + result.name + ".");
        } else {
          const res = await api("exports/reusable-spool", "POST", project);
          await saveResponse(res, design.name + "-R2.3mf");
        }
      }
    } catch (e) {
      if (form.isConnected && dialog.open) error.textContent = e.message;
      else notice(e.message);
    } finally {
      delete form.dataset.busy;
      button.textContent = original;
      form.querySelectorAll("button,select").forEach(el => { el.disabled = false; });
    }
  };
}

export async function showSpoolMaker(state) {
  const main = q("#main");
  main.innerHTML = '<a class="catalog-parent" href="#library">← Filament library</a>' +
    header("Spool maker") + '<section class="spool-maker" aria-label="Reusable spool"></section>';
  const page = q(".spool-maker");
  try {
    const {designs, can_prepare} = await (await api("spool-designs")).json();
    if (!page.isConnected) return;
    page.innerHTML = `<div class="spool-portrait"><div class="spool-model"></div>
      <div class="spool-views" role="group" aria-label="Model view">
        <button type="button" data-mode="assembled" aria-pressed="true">Assembled</button>
        <button type="button" data-mode="exploded" aria-pressed="false">Exploded</button></div></div>
      <div class="spool-spec"><fieldset><legend>Design</legend>${designs.map((d, i) =>
      `<label class="spool-choice"><input name="spool-style" type="radio" value="${esc(d.id)}" ${i === 0 ? "checked" : ""}>
        <span><strong>${esc(d.name)}</strong><small>${esc(d.description)}</small></span></label>`).join("")}</fieldset>
      <dl class="spool-dimensions"></dl><p>Sized for a notched refill core about 82 mm inside and 60 mm wide. Measure your core before printing.</p>
      <div class="spool-actions">${can_prepare ? '<button class="primary" type="button">Prepare plates</button>' : ''}
        <a class="${can_prepare ? 'secondary' : 'primary'}" download>Download STLs</a></div>
      <p><a id="spool-lock-test" download>Download lock test STL</a> · Both hubs on one plate</p>
      <details class="spool-assembly"><summary>Assembly</summary><p class="spool-instructions"></p></details></div>`;
    let current = designs[0], mode = "assembled", revision = 0;
    const stage = q(".spool-model", page), poses = {};
    async function showModel() {
      const version = ++revision;
      const res = await api(`spool-designs/${current.id}/${mode}`);
      const buffer = await res.arrayBuffer();
      if (!page.isConnected || version !== revision) return;
      const mesh = swatchMesh(buffer, true, mode === "exploded" ? 134 : 110);
      stage.innerHTML = canvasFor(0, "#676b70", current.name + " spool, " + mode);
      mountGallery(stage, "swatches", [], {
        pose: poses[mode] || [mode === "exploded" ? -1.04 : -0.66, -0.18, 0], loadMesh: () => mesh,
      });
    }
    function display() {
      q(".spool-dimensions", page).innerHTML = [
        ["Lock", "Rev " + current.revision + " · Press to release"], ["Rim diameter", "Ø " + current.diameter + " mm"], ["Assembled width", current.width + " mm"],
        ["Refill hub", "Ø " + current.hub + " × " + current.gap + " mm"],
      ].map(([key, value]) => `<div><dt>${key}</dt><dd>${esc(value)}</dd></div>`).join("");
      q(".spool-instructions", page).textContent = current.assembly;
      q("#spool-lock-test", page).href = "/api/v1/spool-designs/" + current.id + "/lock-test";
      q(".spool-actions a[download]", page).href = "/api/v1/spool-designs/" + current.id + "/kit";
      showModel().catch(e => { if (page.isConnected) notice(e.message); });
    }
    page.onchange = event => {
      if (event.target.name !== "spool-style") return;
      poses[mode] = paintedPose(q("canvas", stage));
      current = designs.find(d => d.id === event.target.value);
      display();
    };
    page.onclick = event => {
      const view = event.target.closest("[data-mode]");
      if (view && view.dataset.mode !== mode) {
        poses[mode] = paintedPose(q("canvas", stage));
        mode = view.dataset.mode;
        page.querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-pressed", String(b === view)));
        display();
      } else if (event.target.closest(".spool-actions button")) {
        prepare(current, state);
      }
    };
    display();
  } catch (e) {
    if (page.isConnected) page.textContent = e.message;
  }
}
