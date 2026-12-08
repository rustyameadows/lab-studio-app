import { download } from "./download.js";
import { api, esc, q, modal, notice } from "./ui.js";

function option(value, label, selected) {
  return `<option value="${esc(value)}" ${selected === value ? "selected" : ""}>${esc(label)}</option>`;
}

export function profileChoice(preferences, selected = "", machines = []) {
  const profiles = preferences.filter(p => p.print_profile);
  if (!profiles.length && !machines.length) return "";
  return `<label class="field"><span>Print profile</span><select aria-label="Print profile" name="project_profile">${option("", machines.length ? "Portable geometry" : "Slicer defaults", selected)}
    ${machines.map(m => option(m, m + " · Standard 0.20 mm", selected)).join("")}
    ${profiles.map(p => option(String(p.id), p.name + " · " + p.print_profile.machine, selected)).join("")}</select></label>`;
}

// Only two-material swatches need a printer project by default. The portable
// download remains available for slicers that read standard 3MF materials.
let swatchPresets;
export async function swatchProfile(container, state, multicolor, selected, onChange) {
  let machines = [];
  if (multicolor) {
    swatchPresets ??= api("process-presets").then(r => r.json()).catch(() => {
      swatchPresets = null;
      return {machines: {}};
    });
    const choices = await swatchPresets;
    if (choices.orca_preview) container.dataset.orcaPreview = "";
    if (choices.project_export) machines = ["P2S", "P1S"].filter(m => choices.machines[m]?.length);
  }
  const printers = state.devices.filter(d => machines.includes(d.model));
  const preferred = printers.find(d => d.accessory === "ams-2-pro") || printers[0];
  const value = selected ?? preferred?.model ?? machines[0] ?? "";
  container.innerHTML = profileChoice(state.preferences, value, machines);
  const menu = container.querySelector("select");
  if (menu) {
    if (machines.length) menu.dataset.portableOption = "true";
    menu.onchange = () => onChange?.(menu.value);
    onChange?.(menu.value, true);
  }
}

export function profileRequest(root, preferences) {
  const menu = q('[name="project_profile"]', root);
  const value = menu?.value;
  if (value === "" && menu.dataset.portableOption) return {portable: true};
  if (["P1S","P2S"].includes(value)) return {standard_machine:value};
  const id = Number(value);
  const p = preferences.find(p => p.id === id);
  return p ? {print_profile_id:id, print_profile_version:p.version} : {};
}

export function profileFields(p) {
  return `<label class="field"><span>Printer model</span><select aria-label="Printer model" name="machine">${["P1S","P2S"].map(m => option(m,m,p.machine || "P2S")).join("")}</select></label>
    <label class="field"><span>Build plate</span><select aria-label="Build plate" name="plate" required></select></label>
    <label class="field wide"><span>Bambu Studio process · 0.4 mm nozzle</span><select aria-label="Bambu Studio process · 0.4 mm nozzle" name="preset" required></select></label>
    <label class="field"><span>Layer height (mm)</span><input type="number" name="layer_height" min="0.05" max="0.32" step="0.01" placeholder="Use preset" value="${esc(p.layer_height ?? "")}"></label>
    <label class="field"><span>Supports</span><select aria-label="Supports" name="supports">${Object.entries({preset:"Use preset",off:"Off",normal:"Normal",tree:"Tree"}).map(([v,l]) => option(v,l,p.supports || "preset")).join("")}</select></label>`;
}

export async function fillPresets(form, initial) {
  const controls = form.elements;
  const choices = await (await api("process-presets")).json();
  controls.plate.innerHTML = choices.plates.map(v => option(v,v,initial.plate || "Textured PEI Plate")).join("");
  function processes() {
    const names = choices.machines[controls.machine.value];
    const wanted = controls.machine.value === initial.machine && names.includes(initial.preset)
      ? initial.preset : names.find(n => n.startsWith("0.20mm Standard"));
    controls.preset.innerHTML = names.length ? names.map(n => option(n,n,wanted)).join("")
      : option("", "Install Bambu Studio printer presets", "");
  }
  controls.machine.onchange = processes;
  processes();
}

export function prepareModel(profile, filaments, reopen) {
  modal("Prepare model", `<form id="profile-model"><div class="dialog-body">
    <p>${esc(profile.name)} · ${esc(profile.print_profile.machine)} · ${esc(profile.print_profile.plate)}</p>
    <label class="field"><span>STL model</span><input type="file" name="file" accept=".stl" required></label>
    <label class="field"><span>Filament</span><color-select><select aria-label="Filament" name="filament" required>${filaments.map(f => option(String(f.id),[f.name,f.brand,f.material].filter(Boolean).join(" · "))).join("")}</select></color-select></label>
    <p class="error" role="alert"></p></div><div class="dialog-foot"><button type="button" class="secondary" data-back>Back</button>
    <div class="bench-actions"><button hidden type="submit" value="open" class="secondary">Open in slicer</button>
    <button type="submit" class="primary">Download 3MF</button></div></div></form>`);
  const form = q("#profile-model");
  q("[data-back]", form).onclick = reopen;
  api("slicer").then(r=>r.json()).then(s=>{q('[value="open"]',form).hidden=!s.name;}).catch(()=>{});
  form.onsubmit = async e => {
    e.preventDefault();
    const file = form.elements.file.files[0], open = e.submitter?.value === "open", error=q(".error",form);
    if (file.size > 16*1024*1024) {error.textContent="Choose an STL up to 16 MiB.";return;}
    const submits = form.querySelectorAll('[type="submit"]');
    submits.forEach(b=>b.disabled=true); error.textContent="";
    try {
      const encoded = await new Promise((resolve,reject) => {
        const reader = new FileReader(); reader.onerror=()=>reject(Error("Could not read this STL."));
        reader.onload=()=>resolve(reader.result.split(",")[1]); reader.readAsDataURL(file);
      });
      const data={kind:"model", name:file.name.replace(/\.stl$/i,""), stl_base64:encoded, print_profile_id:profile.id,
        print_profile_version:profile.version, filament_id:Number(form.elements.filament.value)};
      if (open) {const r=await (await api("slicer","POST",data)).json();notice("Opened in "+r.name+".");}
      else await download(e.submitter,"model",data,"project.3mf",error);
    } catch(err) {error.textContent=err.message;}
    finally {submits.forEach(b=>b.disabled=false);}
  };
}
