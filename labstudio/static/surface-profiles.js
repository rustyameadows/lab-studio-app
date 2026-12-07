import { api, esc, header, modal, notice, q } from "./ui.js";
import { canvasFor, mountModels, paintedPose, rgb } from "./gallery.js";
import { sizeOf } from "./sample-dimensions.js";
import { selectedShape, shapes, gallerySolid, previewRadius, dimensions, sampleSize, resolvedSize } from "./surface-shapes.js";
import { roles, rolesFor, isRelief, unassignedLabel, weaveColors, nearestFilament } from "./surface-weave.js";
import { swatchMesh } from "./models.js";
import { editProfile, kinds } from "./surface-editor.js";
import { saveResponse } from "./download.js";
import { profileChoice, profileRequest, swatchProfile } from "./print-profiles.js";
import { fileImage, photoCanvas } from "./photos.js";

const root = "surfaces/";
const json = async (path, method, data) => (await api(root + path, method, data)).json();
const cache = new Map();
const neutral = "#9C9B97";
const back = (url, label) => `<a class="surface-back" href="#${url}">← ${label}</a>`;
const isCheck = p => p.kind === "layered_check";
const usesFilaments = p => rolesFor(p).length > 0;
const settings = p => isCheck(p) ? `Flush · ${p.band_layers} layers per band` : p.kind === "smooth" ? "0 mm relief" : `${p.height} mm relief · ${p.pitch} mm pitch`;

// Both the gallery and interactive editor render the physical mesh used for export.
class SurfaceModel extends HTMLElement {
  show(recipe, color = neutral, interactive = false, tileRequest = null) {
    const shape = tileRequest?.shape || selectedShape();
    recipe = {...recipe,...resolvedSize(recipe,tileRequest ? sizeOf(tileRequest) : sampleSize())};
    const key = tileRequest?.code || JSON.stringify([shape,recipe.sample_height_mm,recipe.sample_width_mm,recipe.sample_depth_mm,recipe.sample_diameter_mm,recipe.kind, recipe.height, recipe.pitch, recipe.angle, recipe.seed, recipe.band_width,recipe.layer,recipe.band_layers,recipe.edge_layers,recipe.color_stops,recipe.line_paint,Boolean(recipe.colors)]);
    const colors = usesFilaments(recipe) ? recipe.colors : null;
    const paletteKey = JSON.stringify(colors);
    if (key === this.key && color === this.color && paletteKey === this.paletteKey) return;
    this.paletteKey = paletteKey;
    const previous = paintedPose(q("canvas", this));
    const userTurned = previous?.some((v,i) => Math.abs(v-this.openingPose[i]) > .001);
    this.openingPose = shape === "tile" && isCheck(recipe) ? [-.27,.16,0] : shape === "tile" ? [-.33,-.44,-.08] : [-.6,.26,0];
    const pose = userTurned ? previous : this.openingPose;
    this.stop?.();
    this.key = key;
    this.color = color;
    this.innerHTML = canvasFor(0, color, interactive ? recipe.name + " surface" : "");
    const loadMesh = async () => {
      if (!cache.has(key)) {
        if (cache.size >= 12) cache.delete(cache.keys().next().value);
        const pending = !tileRequest && (colors || shape !== "tile" || Object.keys(sampleSize()).length) ? gallerySolid(recipe, shape)
          : api(root+(tileRequest ? "tile-preview" : "preview"), "POST", tileRequest || recipe)
            .then(r => r.arrayBuffer()).then(buffer => {
              const mesh = swatchMesh(buffer, false, previewRadius(shape,recipe));
              if (shape !== "tile" || isCheck(recipe)) {
                // Printed solids stand on Z; gallery canvases use Y as vertical.
                for (let i=0; i<mesh.length; i+=7) {
                  const y=mesh[i+1], ny=mesh[i+4];
                  mesh[i+1]=mesh[i+2]; mesh[i+2]=-y;
                  mesh[i+4]=mesh[i+5]; mesh[i+5]=-ny;
                  if (!colors) mesh[i+6]=8;
                }
              }
              return mesh;
            });
        cache.set(key, pending);
        pending.catch(() => { if (cache.get(key) === pending) cache.delete(key); });
      }
      try { return await cache.get(key); }
      catch (error) {
        if (this.isConnected && this.key === key) this.textContent = error.message;
        throw error;
      }
    };
    this.stop = mountModels(this, "swatches", [], {pose, loadMesh, swatch:{fields:[]}, palette:colors ? colors.map(rgb) : shape === "tile" ? undefined : [rgb(color)], orbitCard: this.closest(".surface-card")});
  }
  disconnectedCallback() { this.stop?.(); this.key = null; }
}
customElements.define("surface-model", SurfaceModel);

function card(profile) {
  return `<a class="surface-card" href="#surfaces/${profile.id}"><surface-model></surface-model>
    <h2>${esc(profile.name)}</h2><small>${settings(profile)}</small></a>`;
}

export async function showSurfaces(state, id, mode = "") {
  const main = q("#main");
  const panel = document.createElement("section");
  main.replaceChildren(panel);
  try {
    if (!id) {
      const rows = await json("profiles");
      if (!panel.isConnected) return;
      panel.innerHTML = header("Surface library", `<div class="bench-actions"><a class="secondary" href="#surfaces/patterns">Pattern designer</a><surface-shape></surface-shape>${state.filaments.length ? '<button class="secondary" id="finish-sampler">Compare finishes</button>' : ""}<button class="primary" id="add-surface">New profile</button></div>`) +
        `<div class="surface-grid">${rows.map(card).join("")}</div>`;
      const preview = () => panel.querySelectorAll("surface-model").forEach((model,i) => model.show({...rows[i],colors:weaveColors(rows[i],state.filaments)}));
      q("surface-shape", panel).addEventListener("shapechange", preview);
      preview();
      const sampler=q("#finish-sampler",panel);
      if(sampler) sampler.onclick=()=>compareFinishes(rows,state);
      q("#add-surface",panel).onclick = () => editProfile({...(rows.find(p => p.kind === "ribs") || rows[0]), name:"", notes:"", description:"", id:null}, () => showSurfaces(state,id),state.filaments);
      return;
    }
    const profile = await json("profiles/"+id);
    if (!panel.isConnected) return;
    panel.innerHTML = back("surfaces","Surface library") + header(profile.name, '<div class="bench-actions"><surface-shape></surface-shape>'+(isCheck(profile)?'<a class="secondary" href="#surfaces/patterns/from/'+id+'">Open in pattern designer</a>':'<button class="secondary" id="apply-surface">Apply to STL</button>')+(usesFilaments(profile)?'<button class="secondary" id="edit-surface-colors">Edit colors</button>':'')+'<button class="secondary" id="edit-surface">Edit profile</button></div>') +
      `<div class="surface-detail"><div class="surface-hero"><surface-model></surface-model></div>
      <section class="surface-recipe"><h2>Print recipe</h2><p>${esc(profile.description)}</p>
      <dl>${[["Texture",kinds[profile.kind]],...(isCheck(profile) ? [["Column width",profile.pitch+" mm"],["Layers per band",profile.band_layers],["Each border",`${profile.edge_layers} layers · ${(profile.edge_layers*profile.layer).toFixed(2)} mm`],["Relief","0 mm"]] : profile.kind === "smooth" ? [] : [["Relief",profile.height+" mm"],["Pitch",profile.pitch+" mm"],["Orientation",profile.angle+"°"]]),
        ...(usesFilaments(profile) && (!isRelief(profile.kind) || Object.keys(profile.bindings || {}).length) ? [...(profile.kind==="weave"?[["Ribbon width",profile.band_width+"%"]]:[]),...rolesFor(profile).map(([key,label],i)=>[label,
          state.filaments.find(f=>f.id===profile.bindings?.[key])?.name || (profile.bindings?.[key]?"Missing filament":unassignedLabel(profile,i))])] : []),
        ...(profile.kind === "stipple" ? [["Seed",profile.seed]] : []),["Suggested nozzle",profile.nozzle+" mm"],["Layer height",profile.layer+" mm"],["Minimum wall",profile.wall+" mm"],["Revision",profile.revision]].map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(String(v))}</dd></div>`).join("")}</dl>
      ${profile.notes ? `<p>${esc(profile.notes)}</p>` : ""}</section></div>
      <section class="surface-plate"><h2>Test plate</h2><div class="surface-controls"></div><div class="surface-variants"></div>
      <div class="surface-export"></div></section><section class="surface-history"></section>`;
    q("surface-shape",panel).setProfile(profile);
    const colors = weaveColors(profile,state.filaments);
    const preview = () => q("surface-model",panel).show({...profile,colors}, neutral, true);
    q("surface-shape", panel).addEventListener("shapechange", preview);
    preview();
    if (!isCheck(profile)) q("#apply-surface",panel).onclick = () => applyToPart(profile,state);
    q("#edit-surface",panel).onclick = () => editProfile(profile, () => showSurfaces(state,id),state.filaments);
    const colorsButton = q("#edit-surface-colors", panel);
    if (colorsButton) colorsButton.onclick = () => editProfile(profile, () => showSurfaces(state,id), state.filaments, "colors");
    if ((mode === "paint" && isCheck(profile)) || (mode === "colors" && usesFilaments(profile)))
      editProfile(profile, () => showSurfaces(state,id), state.filaments, mode);
    const history = () => showHistory(q(".surface-history",panel),id);
    await Promise.all([testPlate(panel,profile,state,history), history()]);
  } catch (error) { if (panel.isConnected) panel.textContent = error.message; }
}

function field(label, name, value, options = "") {
  return `<label>${label}<input name="${name}" value="${esc(value)}" ${options}></label>`;
}

async function testPlate(panel, p, state, history) {
  const spools = state.filaments;
  const controls=q(".surface-controls",panel), variants=q(".surface-variants",panel), actions=q(".surface-export",panel);
  if (!spools.length) { controls.innerHTML='<a href="#library">Add a filament to prepare a test plate</a>'; return; }
  const options = spools.map(f=>`<option value="${f.id}">${esc([f.name,f.brand,f.material].filter(Boolean).join(" · "))}</option>`).join("");
  controls.innerHTML = `<label>Plate<select name="mode"><option value="single">One swatch</option>
    ${p.kind!=="smooth" && !isCheck(p) ? '<option value="relief">Compare relief</option>' : ""}
    ${spools.length>1 ? '<option value="filaments">Compare filaments</option>' : ""}</select></label>
    <label>${rolesFor(p)[0]?.[1] || "Filament"}<color-select><select name="first">${options}</select></color-select></label>
    ${usesFilaments(p) ? rolesFor(p).slice(1).map(([key,label],i)=>`<label>${label}<color-select><select name="${key}_id">${isRelief(p.kind)?`<option value="0">${unassignedLabel(p,i+1)}</option>`:""}${options}</select></color-select></label>`).join(""):""}<div class="surface-extras"></div>${profileChoice(state.preferences,"",["P1S","P2S"])}`;
  if (isCheck(p)) {
    for (const machine of ["P1S","P2S"]) {
      const option = controls.querySelector(`[name="project_profile"] option[value="${machine}"]`);
      if (option) option.textContent = `${machine} · ${p.layer.toFixed(2)} mm`;
    }
  }
  actions.innerHTML='<small></small><button class="primary">Download 3MF</button>';
  const exportButton=q("button",actions), mode=q('[name="mode"]',controls), first=q('[name="first"]',controls), extras=q(".surface-extras",controls);
  if (usesFilaments(p)) {
    const pla = spools.filter(f=>f.material.toUpperCase().startsWith("PLA"));
    for (const [key,,example] of rolesFor(p)) {
      const select = key==="ground" ? first : q(`[name="${key}_id"]`,controls);
      const ground = spools.find(f=>String(f.id)===first.value);
      const family = key==="ground" ? pla : spools.filter(f=>f.material===ground?.material);
      const saved = p.bindings?.[key];
      select.value = saved || (isRelief(p.kind) ? (key==="ground" ? first.value : "0") : nearestFilament(family.length ? family : spools,example).id);
      if (saved && !select.value) {
        select.add(new Option("Choose a replacement", "", true,true),0);
      }
    }
  }
  let serial=0, current=null, profilePicked=false, presets;
  const profileMenu=q('[name="project_profile"]',controls);
  if (profileMenu) profileMenu.addEventListener("change",()=>{profilePicked=true;});
  function extraChoices() {
    if (mode.value !== "filaments") { extras.replaceChildren(); return; }
    const others = spools.filter(s=>s.id !== Number(first.value));
    extras.innerHTML = '<label>Second filament<color-select><select name="second">'+options+'</select></color-select></label>'+
      (others.length>1 ? '<label>Third filament<color-select><select name="third"><option value="">None</option>'+options+'</select></color-select></label>' : '');
    q('[name="second"]',extras).value=others[0].id;
  }
  async function update() {
    const ticket=++serial;
    current=null; exportButton.disabled=true;
    const ids=[Number(first.value),...Array.from(extras.querySelectorAll("select")).map(s=>Number(s.value)).filter(Boolean)];
    const shape=selectedShape();
    const data={id:p.id,revision:p.revision,mode:mode.value,filaments:ids,shape,...sampleSize()};
    let parentColor = spools.find(f => f.id === Number(first.value))?.color || "";
    for (const [role] of rolesFor(p).slice(1)) {
      const key = role + "_id", select = q(`[name="${key}"]`,controls), value = select.value;
      const inherited = select.querySelector('option[value="0"]');
      if (inherited) inherited.dataset.colors = parentColor;
      parentColor = spools.find(f => f.id === Number(value))?.color || parentColor;
      data[key] = value === "" ? null : Number(value);
    }
    q("small",actions).textContent = isCheck(p) ? `${dimensions(shape,p,data)} · Print with ${p.layer} mm first and subsequent layers` : shape === "tile" ? dimensions(shape,p,data)+" · Identification engraved on the back"
      : dimensions(shape,p,data) + " · Sample code engraved underneath";
    variants.replaceChildren();
    try {
      const tiles=await json("plan","POST",data);
      if (!panel.isConnected || serial!==ticket) return;
      if (profileMenu && !profilePicked && isRelief(p.kind)) {
        const preferred = state.devices.find(d=>d.accessory==="ams-2-pro") || state.devices[0];
        let machine = "";
        if (preferred && tiles.some(t=>t.accents)) {
          presets ??= api("process-presets").then(r=>r.json()).catch(()=>null);
          const available = await presets;
          if (!panel.isConnected || serial!==ticket) return;
          if (available?.project_export && available.machines[preferred.model]?.length) machine = preferred.model;
        }
        if (!profilePicked) profileMenu.value = machine;
      }
      current={...data,expected_codes:tiles.map(t=>t.code)};
      variants.innerHTML=tiles.map(t=>`<figure><surface-model></surface-model><figcaption><strong>${esc(t.filament.name)}</strong><small>${isCheck(t.profile)?t.profile.layer+" mm layers":t.height+" mm relief"}</small></figcaption></figure>`).join("");
      variants.querySelectorAll("surface-model").forEach((model,i)=>model.show({...p,height:tiles[i].height,colors:tiles[i].yarns ? [tiles[i].filament.color,tiles[i].yarns.warp.color,tiles[i].yarns.weft.color] : tiles[i].accents ? [tiles[i].filament.color,tiles[i].accents.relief.color,tiles[i].accents.crest.color] : null},tiles[i].filament.color,true,{...data,code:tiles[i].code}));
      exportButton.disabled=false;
    } catch(error) { if(serial===ticket) variants.textContent=error.message; }
  }
  q("surface-shape", panel).addEventListener("shapechange", update);
  controls.onchange=e=>{if(e.target.name==="project_profile") return; if(e.target===mode || e.target===first) extraChoices(); update();};
  exportButton.onclick=async()=> {
    if (!current || !q("sample-dimensions",panel).valid()) return;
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
  el.innerHTML="<h2>Prepared samples</h2>"+tiles.map(t=>`<article><div><strong>${esc(t.filament.name)} · ${isCheck(t.profile)?t.profile.layer+" mm layers":t.height+" mm"}</strong>
    <small>${t.accents ? rolesFor(t.profile).slice(1).map(([key,label])=>esc(label)+" · "+esc(t.accents[key].name)).join(" · ")+" · " : ""}${t.yarns ? esc(t.yarns.warp.name)+(isCheck(t.profile)?" column · ":" warp · ")+esc(t.yarns.weft.name)+(isCheck(t.profile)?" band · ":" weft · ") : ""}${shapes[t.shape || "tile"].name}${Object.keys(t).some(k=>k.startsWith("sample_")) ? " · "+dimensions(t.shape || "tile",t.profile,t) : ""} · ${t.code} · Revision ${t.profile.revision}</small></div><button class="secondary" data-code="${t.code}">Record print</button>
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

function applyToPart(p, state) {
  const colored = isRelief(p.kind) && Object.keys(p.bindings || {}).length > 0;
  modal("Apply to STL", `<form id="surface-part"><div class="dialog-body surface-fields">
    <label class="surface-wide">Part STL (mm)<input name="file" type="file" accept=".stl" required></label>
    ${colored ? `<label>Base filament<color-select><select name="filament_id" required>${state.filaments.map(f=>`<option value="${f.id}" ${f.id===p.bindings.ground?"selected":""}>${esc([f.name,f.material].join(" · "))}</option>`).join("")}</select></color-select></label><div data-print-profile></div>` : ""}
    <label class="surface-wide">Flat face<select name="face">${["top","bottom","front","back","left","right"].map(f=>`<option value="${f}">${f[0].toUpperCase()+f.slice(1)}</option>`).join("")}</select></label>
    ${field("Width (mm)","width",30,'type="number" min="2" max="80" step=".1" required')}
    ${field("Height (mm)","height",30,'type="number" min="2" max="80" step=".1" required')}
    ${field("Right of center (mm)","offset_u",0,'type="number" min="-1000" max="1000" step=".1" required')}
    ${field("Above center (mm)","offset_v",0,'type="number" min="-1000" max="1000" step=".1" required')}
    <p class="surface-wide">Place the rectangle on a flat outer face with at least ${colored ? Math.max(.8,p.wall) : p.wall} mm of solid backing.</p>
    ${p.kind==="weave" ? '<p class="surface-wide">STL carries the relief in one material. Use the test plate for a multicolor 3MF.</p>' : ""}
    <p class="surface-wide" role="alert"></p></div><div class="dialog-foot"><button type="button" class="secondary cancel">Cancel</button><button class="primary">Download textured ${colored?"3MF":"STL"}</button></div></form>`);
  const form=q("#surface-part"); q(".cancel",form).onclick=()=>q("#dialog").close();
  if (colored) swatchProfile(q("[data-print-profile]",form),state,true);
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
      if (colored) Object.assign(data,{format:"3mf",filament_id:Number(form.elements.filament_id.value)},profileRequest(form,state.preferences));
      const result=await api(root+"apply","POST",data);
      await saveResponse(result,file.name.replace(/\.stl$/i,"")+"-"+p.name+(colored?".3mf":".stl"),false);
      q("#dialog").close();
    } catch(error){q('[role="alert"]',form).textContent=error.message;}
    finally{button.disabled=false;}
  };
}

function compareFinishes(profiles,state) {
  modal("Compare finishes",`<form id="surface-sampler"><div class="dialog-body"><surface-shape></surface-shape>
    <label class="field">Filament<color-select><select name="filament">${state.filaments.map(f=>`<option value="${f.id}">${esc([f.name,f.brand,f.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></color-select></label>
    <fieldset class="finish-choices"><legend>Finishes</legend>${profiles.map((p,i)=>`<label><surface-model></surface-model><span><input type="checkbox" name="finish" value="${p.id}" ${i<6?"checked":""}>${esc(p.name)}</span></label>`).join("")}</fieldset>
    ${profileChoice(state.preferences,"",["P1S","P2S"])}<p role="alert"></p></div><div class="dialog-foot">
    <button class="secondary cancel" type="button">Cancel</button><button class="primary">Download 3MF</button></div></form>`);
  const form=q("#surface-sampler"), button=q(".primary",form);
  const selected=()=>[...form.querySelectorAll('[name="finish"]:checked')].map(el=>profiles.find(p=>p.id===Number(el.value)));
  const update=()=>{
    const filament=state.filaments.find(f=>f.id===Number(form.elements.filament.value));
    form.querySelectorAll("surface-model").forEach((model,i)=>{
      const profile = profiles[i];
      let colors = null;
      if (isRelief(profile.kind) && (profile.bindings?.relief || profile.bindings?.crest)) {
        colors = weaveColors({...profile,bindings:{...profile.bindings,ground:filament.id}},state.filaments);
      } else if (profile.kind==="weave" || isCheck(profile)) {
        colors = roles.map(([key]) => (key==="ground" ? filament :
          state.filaments.find(f=>f.id===profile.bindings?.[key]) || filament).color);
      }
      model.show({...profile,colors},filament.color);
    });
    const rows=selected(); button.disabled=!rows.length || rows.length>6;
    q('[role="alert"]',form).textContent=rows.length>6?"Choose up to six finishes for one plate.":"";
  };
  q("surface-shape",form).addEventListener("shapechange",update);
  update(); form.onchange=update;
  q(".cancel",form).onclick=()=>q("#dialog").close();
  form.onsubmit=async event=>{
    event.preventDefault(); button.disabled=true;button.textContent="Preparing…";
    try {
      const data={mode:"profiles",shape:selectedShape(),...sampleSize(),profiles:selected().map(({id,revision})=>({id,revision})),
        filaments:[Number(form.elements.filament.value)],...profileRequest(form,state.preferences)};
      await saveResponse(await api(root+"plate","POST",data),"surface-sampler.3mf");
      q("#dialog").close();
    }catch(error){q('[role="alert"]',form).textContent=error.message;}
    finally{button.disabled=false;button.textContent="Download 3MF";}
  };
}
