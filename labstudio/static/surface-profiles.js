import { api, esc, header, modal, notice, q } from "./ui.js";
import { canvasFor, mountModels, paintedPose } from "./gallery.js";
import { swatchMesh } from "./models.js";
import { saveResponse } from "./download.js";
import { profileChoice, profileRequest } from "./print-profiles.js";
import { fileImage, photoCanvas } from "./photos.js";

const root = "surfaces/";
const json = async (path, method, data) => (await api(root + path, method, data)).json();
const cache = new Map();
const neutral = "#9C9B97";
const kinds = {smooth:"Smooth", bumps:"Rounded bumps", stipple:"Stipple", ribs:"Parallel ribs", knurl:"Diamond knurl"};
const back = (url, label) => `<a class="surface-back" href="#${url}">← ${label}</a>`;
const settings = p => p.kind === "smooth" ? "Flat face" : `${p.height} mm relief · ${p.pitch} mm pitch`;

// Both the gallery and interactive editor render the physical mesh used for export.
class SurfaceModel extends HTMLElement {
  show(recipe, color = neutral, interactive = false, tileRequest = null) {
    const key = tileRequest?.code || JSON.stringify([recipe.kind, recipe.height, recipe.pitch, recipe.angle, recipe.seed]);
    if (key === this.key && color === this.color) return;
    const pose = paintedPose(q("canvas", this)) || [-.33, -.44, -.08];
    this.stop?.();
    this.key = key;
    this.color = color;
    this.innerHTML = canvasFor(0, color, interactive ? recipe.name + " surface" : "");
    const loadMesh = async () => {
      if (!cache.has(key)) {
        if (cache.size >= 12) cache.delete(cache.keys().next().value);
        const pending = api(root+(tileRequest ? "tile-preview" : "preview"), "POST", tileRequest || recipe).then(r => r.arrayBuffer()).then(b => swatchMesh(b));
        cache.set(key, pending);
        pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
      }
      try { return await cache.get(key); }
      catch (error) {
        if (this.isConnected && this.key === key) this.textContent = error.message;
        throw error;
      }
    };
    this.stop = mountModels(this, "swatches", [], {pose, loadMesh});
  }
  disconnectedCallback() { this.stop?.(); this.key = null; }
}
customElements.define("surface-model", SurfaceModel);

function card(profile) {
  return `<a class="surface-card" href="#bench/surfaces/${profile.id}"><surface-model></surface-model>
    <h2>${esc(profile.name)}</h2><small>${settings(profile)}</small></a>`;
}

export async function showSurfaces(state, id) {
  const main = q("#main");
  const panel = document.createElement("section");
  main.replaceChildren(panel);
  try {
    if (!id) {
      const rows = await json("profiles");
      if (!panel.isConnected) return;
      panel.innerHTML = back("bench","Swatch bench") + header("Surface profiles", `<div class="bench-actions">${state.filaments.length ? '<button class="secondary" id="finish-sampler">Compare finishes</button>' : ""}<button class="primary" id="add-surface">New profile</button></div>`) +
        `<div class="surface-grid">${rows.map(card).join("")}</div>`;
      panel.querySelectorAll("surface-model").forEach((model,i) => model.show(rows[i]));
      const sampler=q("#finish-sampler",panel);
      if(sampler) sampler.onclick=()=>compareFinishes(rows,state);
      q("#add-surface",panel).onclick = () => editProfile({...rows.find(p => p.kind === "ribs"), name:"", id:null}, () => showSurfaces(state,id));
      return;
    }
    const profile = await json("profiles/"+id);
    if (!panel.isConnected) return;
    panel.innerHTML = back("bench/surfaces","Surface profiles") + header(profile.name, '<div class="bench-actions"><button class="secondary" id="apply-surface">Apply to STL</button><button class="secondary" id="edit-surface">Edit profile</button></div>') +
      `<div class="surface-detail"><div class="surface-hero"><surface-model></surface-model></div>
      <section class="surface-recipe"><h2>Print recipe</h2><p>${esc(profile.description)}</p>
      <dl>${[["Texture",kinds[profile.kind]],...(profile.kind === "smooth" ? [] : [["Relief",profile.height+" mm"],["Pitch",profile.pitch+" mm"],["Orientation",profile.angle+"°"]]),
        ...(profile.kind === "stipple" ? [["Seed",profile.seed]] : []),["Suggested nozzle",profile.nozzle+" mm"],["Layer height",profile.layer+" mm"],["Minimum wall",profile.wall+" mm"],["Revision",profile.revision]].map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
      ${profile.notes ? `<p>${esc(profile.notes)}</p>` : ""}</section></div>
      <section class="surface-plate"><h2>Test plate</h2><div class="surface-controls"></div><div class="surface-variants"></div>
      <div class="surface-export"></div></section><section class="surface-history"></section>`;
    q("surface-model",panel).show(profile, neutral, true);
    q("#apply-surface",panel).onclick = () => applyToPart(profile);
    q("#edit-surface",panel).onclick = () => editProfile(profile, () => showSurfaces(state,id));
    const history = () => showHistory(q(".surface-history",panel),id);
    await Promise.all([testPlate(panel,profile,state,history), history()]);
  } catch (error) { if (panel.isConnected) panel.textContent = error.message; }
}

function field(label, name, value, options = "") {
  return `<label>${label}<input name="${name}" value="${esc(value)}" ${options}></label>`;
}

function editProfile(profile, refresh) {
  const edit = !!profile.id;
  modal(edit ? "Edit surface profile" : "New surface profile", `<form id="surface-editor">
    <div class="dialog-body"><div class="surface-editor-model"><surface-model></surface-model></div><div class="surface-fields">
    ${field("Name","name",profile.name,'maxlength="72" required')}<label>Texture<select name="kind">${Object.entries(kinds).map(([k,v])=>`<option value="${k}" ${k===profile.kind?"selected":""}>${v}</option>`).join("")}</select></label>
    ${field("Relief (mm)","height",profile.height || .6,'type="number" min=".12" max="1.8" step=".001" required')}
    ${field("Pitch (mm)","pitch",profile.pitch,'type="number" min="1.2" max="10" step=".001" required')}
    ${field("Orientation (°)","angle",profile.angle,'type="number" min="-180" max="180" step=".1" required')}
    ${field("Pattern seed","seed",profile.seed,'type="number" min="0" max="65535" step="1" required')}
    <label class="surface-wide">Description<input name="description" maxlength="800" value="${esc(profile.description)}"></label>
    ${field("Nozzle (mm)","nozzle",profile.nozzle,'type="number" min=".2" max="1.2" step=".01" required')}
    ${field("Layer (mm)","layer",profile.layer,'type="number" min=".05" max=".6" step=".01" required')}
    ${field("Minimum wall (mm)","wall",profile.wall,'type="number" min=".4" max="6" step=".01" required')}
    <label class="surface-wide">Notes<textarea name="notes" maxlength="1600">${esc(profile.notes)}</textarea></label></div><p role="alert"></p></div>
    <div class="dialog-foot"><button type="button" class="secondary cancel">Cancel</button><button class="primary" type="submit">Save profile</button></div></form>`);
  const form = q("#surface-editor"), els = form.elements;
  const draft = () => {
    const data = {...profile, ...Object.fromEntries(new FormData(form))};
    for (const k of ["height","pitch","angle","seed","nozzle","layer","wall"]) data[k] = Number(data[k]);
    if (data.kind === "smooth") data.height = 0;
    return data;
  };
  let timer;
  function preview() {
    for (const k of ["height","pitch","angle","seed"]) {
      const hidden = els.kind.value === "smooth" || (k === "seed" && els.kind.value !== "stipple");
      els[k].parentElement.hidden = hidden;
      els[k].disabled = hidden;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!form.isConnected || ["height","pitch","angle","seed"].some(k=>!els[k].validity.valid)) return;
      q("surface-model",form).show({...draft(), name:els.name.value || "Surface"}, neutral, true);
    },140);
  }
  form.oninput = preview;
  preview();
  q(".cancel",form).onclick = () => q("#dialog").close();
  form.onsubmit = async event => {
    event.preventDefault(); const button = q('[type="submit"]',form); button.disabled=true;
    try {
      const saved = await json("profiles"+(edit ? "/"+profile.id : ""),edit?"PUT":"POST",draft());
      q("#dialog").close();
      if (edit) refresh(); else location.hash = "bench/surfaces/"+saved.id;
    } catch (error) { q('[role="alert"]',form).textContent=error.message; }
    finally { button.disabled=false; }
  };
}

async function testPlate(panel, p, state, history) {
  const spools = state.filaments;
  const controls=q(".surface-controls",panel), variants=q(".surface-variants",panel), actions=q(".surface-export",panel);
  if (!spools.length) { controls.innerHTML='<a href="#library">Add a filament to prepare a test plate</a>'; return; }
  const options = spools.map(f=>`<option value="${f.id}">${esc([f.name,f.brand,f.material].filter(Boolean).join(" · "))}</option>`).join("");
  controls.innerHTML = `<label>Plate<select name="mode"><option value="single">One tile</option>
    ${p.kind!=="smooth" ? '<option value="relief">Compare relief</option>' : ""}
    ${spools.length>1 ? '<option value="filaments">Compare filaments</option>' : ""}</select></label>
    <label>Filament<select name="first">${options}</select></label><div class="surface-extras"></div>${profileChoice(state.preferences,"",["P1S","P2S"])}`;
  actions.innerHTML='<small>42 × 42 mm per tile · Identification engraved on the back</small><button class="primary">Download 3MF</button>';
  const exportButton=q("button",actions), mode=q('[name="mode"]',controls), first=q('[name="first"]',controls), extras=q(".surface-extras",controls);
  let serial=0, current=null;
  function extraChoices() {
    if (mode.value !== "filaments") { extras.replaceChildren(); return; }
    const others = spools.filter(s=>s.id !== Number(first.value));
    extras.innerHTML = '<label>Second filament<select name="second">'+options+'</select></label>'+
      (others.length>1 ? '<label>Third filament<select name="third"><option value="">None</option>'+options+'</select></label>' : '');
    q('[name="second"]',extras).value=others[0].id;
  }
  async function update() {
    const ticket=++serial;
    current=null; exportButton.disabled=true;
    const ids=[Number(first.value),...Array.from(extras.querySelectorAll("select")).map(s=>Number(s.value)).filter(Boolean)];
    const data={id:p.id,revision:p.revision,mode:mode.value,filaments:ids};
    try {
      const tiles=await json("plan","POST",data);
      if (!panel.isConnected || serial!==ticket) return;
      current={...data,expected_codes:tiles.map(t=>t.code)};
      variants.innerHTML=tiles.map(t=>`<figure><surface-model></surface-model><figcaption><strong>${esc(t.filament.name)}</strong><small>${t.height} mm relief</small></figcaption></figure>`).join("");
      variants.querySelectorAll("surface-model").forEach((model,i)=>model.show({...p,height:tiles[i].height},tiles[i].filament.color,true,{...data,code:tiles[i].code}));
      exportButton.disabled=false;
    } catch(error) { if(serial===ticket) variants.textContent=error.message; }
  }
  controls.onchange=e=>{if(e.target.name==="project_profile") return; if(e.target===mode || e.target===first) extraChoices(); update();};
  exportButton.onclick=async()=> {
    if (!current) return;
    const file={...current,...profileRequest(controls,state.preferences)}; exportButton.disabled=true; exportButton.textContent="Preparing…";
    try {
      await saveResponse(await api(root+"plate","POST",file),"surface-plate.3mf");
      await history();
    } catch(error) { notice(error.message); }
    finally { exportButton.disabled=!current; exportButton.textContent="Download 3MF"; }
  };
  await update();
}

async function showHistory(el, id) {
  const tiles = await json("profiles/"+id+"/samples");
  if (!el.isConnected || !tiles.length) return;
  el.innerHTML="<h2>Prepared samples</h2>"+tiles.map(t=>`<article><div><strong>${esc(t.filament.name)} · ${t.height} mm</strong>
    <small>${t.code} · Revision ${t.profile.revision}</small></div><button class="secondary" data-code="${t.code}">Record print</button>
    ${t.results.map(r=>`<div class="surface-result">${r.has_photo?`<img src="/api/v1/surfaces/results/${r.id}/photo" alt="Printed surface sample">`:""}
    <div><small>${esc(r.created.slice(0,10))}${r.favorite?" · Favorite":""}</small><p>${esc(r.notes)}</p></div></div>`).join("")}</article>`).join("");
  for (const button of el.querySelectorAll("button")) button.onclick=()=>recordPrint(button.dataset.code,()=>showHistory(el,id));
}

function recordPrint(code, refresh) {
  modal("Record print",`<form id="surface-observation"><div class="dialog-body surface-fields">
    <label class="surface-wide">Print notes<textarea name="notes" maxlength="2000"></textarea></label>
    <label class="surface-wide">Photo<input type="file" name="photo" accept="image/*"></label>
    <label class="toggle"><input type="checkbox" name="favorite">Favorite result</label><p role="alert"></p></div>
    <div class="dialog-foot"><button class="secondary cancel" type="button">Cancel</button><button class="primary">Save result</button></div></form>`);
  const form=q("#surface-observation"); q(".cancel",form).onclick=()=>q("#dialog").close();
  form.onsubmit=async e=>{
    e.preventDefault(); const button=q(".primary",form); button.disabled=true;
    try {
      const file=form.elements.photo.files[0];
      const photo=file?photoCanvas(await fileImage(file)).toDataURL("image/jpeg",.78):null;
      await json("tiles/"+code+"/results","POST",{notes:form.elements.notes.value,favorite:form.elements.favorite.checked,photo});
      q("#dialog").close(); await refresh();
    } catch(error){q('[role="alert"]',form).textContent=error.message;}
    finally{button.disabled=false;}
  };
}

function applyToPart(p) {
  modal("Apply to STL", `<form id="surface-part"><div class="dialog-body surface-fields">
    <label class="surface-wide">Part STL (mm)<input name="file" type="file" accept=".stl" required></label>
    <label class="surface-wide">Flat face<select name="face">${["top","bottom","front","back","left","right"].map(f=>`<option value="${f}">${f[0].toUpperCase()+f.slice(1)}</option>`).join("")}</select></label>
    ${field("Width (mm)","width",30,'type="number" min="2" max="80" step=".1" required')}
    ${field("Height (mm)","height",30,'type="number" min="2" max="80" step=".1" required')}
    ${field("Right of center (mm)","offset_u",0,'type="number" min="-1000" max="1000" step=".1" required')}
    ${field("Above center (mm)","offset_v",0,'type="number" min="-1000" max="1000" step=".1" required')}
    <p class="surface-wide">Place the rectangle on a flat outer face with at least ${p.wall} mm of solid backing.</p>
    <p class="surface-wide" role="alert"></p></div><div class="dialog-foot"><button type="button" class="secondary cancel">Cancel</button><button class="primary">Download textured STL</button></div></form>`);
  const form=q("#surface-part"); q(".cancel",form).onclick=()=>q("#dialog").close();
  form.onsubmit=async e=>{
    e.preventDefault(); const button=q(".primary",form); button.disabled=true;
    try {
      const file=form.elements.file.files[0];
      if(file.size>2*1024*1024) throw new Error("Choose an STL up to 2 MiB.");
      const encoded=await new Promise((resolve,reject)=>{
        const reader=new FileReader(); reader.onerror=()=>reject(new Error("Could not read this STL."));
        reader.onload=()=>resolve(reader.result.split(",")[1]); reader.readAsDataURL(file);
      });
      const data={id:p.id,revision:p.revision,face:form.elements.face.value,stl_base64:encoded};
      for(const key of ["width","height","offset_u","offset_v"]) data[key]=Number(form.elements[key].value);
      const result=await api(root+"apply","POST",data);
      await saveResponse(result,file.name.replace(/\.stl$/i,"")+"-"+p.name+".stl",false);
      q("#dialog").close();
    } catch(error){q('[role="alert"]',form).textContent=error.message;}
    finally{button.disabled=false;}
  };
}

function compareFinishes(profiles,state) {
  modal("Compare finishes",`<form id="surface-sampler"><div class="dialog-body">
    <label class="field">Filament<select name="filament">${state.filaments.map(f=>`<option value="${f.id}">${esc([f.name,f.brand,f.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></label>
    <fieldset class="finish-choices"><legend>Finishes</legend>${profiles.map((p,i)=>`<label><surface-model></surface-model><span><input type="checkbox" name="finish" value="${p.id}" ${i<6?"checked":""}>${esc(p.name)}</span></label>`).join("")}</fieldset>
    ${profileChoice(state.preferences,"",["P1S","P2S"])}<p role="alert"></p></div><div class="dialog-foot">
    <button class="secondary cancel" type="button">Cancel</button><button class="primary">Download 3MF</button></div></form>`);
  const form=q("#surface-sampler"), button=q(".primary",form);
  const selected=()=>[...form.querySelectorAll('[name="finish"]:checked')].map(el=>profiles.find(p=>p.id===Number(el.value)));
  const update=()=>{
    const filament=state.filaments.find(f=>f.id===Number(form.elements.filament.value));
    form.querySelectorAll("surface-model").forEach((m,i)=>m.show(profiles[i],filament.color));
    const rows=selected(); button.disabled=!rows.length || rows.length>6;
    q('[role="alert"]',form).textContent=rows.length>6?"Choose up to six finishes for one plate.":"";
  };
  update(); form.onchange=update;
  q(".cancel",form).onclick=()=>q("#dialog").close();
  form.onsubmit=async event=>{
    event.preventDefault(); button.disabled=true;button.textContent="Preparing…";
    try {
      const data={mode:"profiles",profiles:selected().map(({id,revision})=>({id,revision})),
        filaments:[Number(form.elements.filament.value)],...profileRequest(form,state.preferences)};
      await saveResponse(await api(root+"plate","POST",data),"surface-sampler.3mf");
      q("#dialog").close();
    }catch(error){q('[role="alert"]',form).textContent=error.message;}
    finally{button.disabled=false;button.textContent="Download 3MF";}
  };
}
