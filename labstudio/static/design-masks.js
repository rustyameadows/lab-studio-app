import { api, esc, icon, notice } from "./ui.js";
import { bindStudy } from "./pattern-gallery.js";
import { scoreForColor } from "./pattern-designer.js";
import { connected, designMasks, faceOwners, modifyBoundary, normalsFor, packRanges } from "./mask-paint.js";
import { readMaskSource } from "./mask-source.js";
import { maskViewport } from "./mask-viewport.js";

const option=(value,label,selected)=>`<option value="${esc(value)}" ${String(value)===String(selected)?"selected":""}>${esc(label)}</option>`;
const ref=p=>p.id+"@"+p.revision;
const clone=value=>JSON.parse(JSON.stringify(value));
const suggestedColors=["#5E96BE","#D2854E","#8C9A72","#9E79A3","#BEAC6B","#538D89","#B76D77"];
function newMask(name,filament) {
  return {id:crypto.randomUUID(),name,filament,surface:"",pattern:"",ranges:[]};
}

// Use the rendered assembly for visibility and the selected part's canonical faces for painting.
function occludingMesh(mesh, part) {
  if(part===null)return null;
  const groups=mesh.groups.filter(g=>g.part!==part);
  if(!groups.length)return null;
  const faces=new Uint32Array(groups.reduce((n,g)=>n+g.count,0));
  let at=0;
  for(const g of groups) { faces.set(mesh.indices.subarray(g.offset,g.offset+g.count),at); at+=g.count; }
  const points=new Float32Array(mesh.vertices.length/2);
  for(let i=0,j=0;i<mesh.vertices.length;i+=6,j+=3) {
    points[j]=mesh.vertices[i];points[j+1]=mesh.vertices[i+1];points[j+2]=mesh.vertices[i+2];
  }
  return {points,faces};
}

export function openSurfaceMasks({doc,filaments=[],surfaces=[],patterns=[],studies=[],apply,selectedId,camera,initialTool,
    stage,pane,part=null,changePart,onClose,onTool,focusField}) {
  const workspace=stage.closest(".design-workspace");
  const stored=part===null?doc.surface_masks:doc.part_masks?.[part];
  const controls=document.createElement("section");
  controls.className="mask-content";
  controls.setAttribute("aria-label","Surface paint controls");
  controls.innerHTML=`<div class="mask-scroll">${part===null?"":`<label class="mask-part">Painting part<select id="mask-part">${doc.part_names.map((n,i)=>option(i,n,part)).join("")}</select></label>`}
    <aside aria-label="Mask inspector"></aside></div>
    <footer><p role="status" class="mask-message"></p><button class="secondary" id="mask-cancel">Cancel</button>
      <button class="primary" id="mask-apply" disabled>Apply paint</button></footer>`;
  const surface=document.createElement("div");
  surface.className="mask-stage";
  surface.innerHTML=`<canvas aria-hidden="true"></canvas><canvas tabindex="0" aria-label="Paint visible faces"></canvas>
    <span class="mask-hover" hidden></span><span class="mask-stage-note" role="status">Loading source faces…</span>`;
  pane.before(controls);
  stage.append(surface);
  workspace.setAttribute("data-painting","");
  const heading=workspace.querySelector(".design-panel-head h2");
  heading.textContent="Surface paint";
  const $=selector=>controls.querySelector(selector)||surface.querySelector(selector);
  let viewport,closed=false,chooseTool,commit,hasEdits=()=>false;
  let requestedTool=initialTool;
  function close(){
    if(closed)return;
    closed=true;viewport?.dispose();controls.remove();surface.remove();
    workspace.removeAttribute("data-painting");workspace.removeAttribute("data-mask-isolate");heading.textContent="Inspector";onClose();
  }
  function finish(){
    if(hasEdits())return commit();
    close();return true;
  }
  $("#mask-cancel").onclick=close;
  if(part!==null)$("#mask-part").onchange=e=>{const next=Number(e.target.value);e.target.value=part;changePart(next,requestedTool||"brush");};
  const url="design/objects/"+encodeURIComponent(doc.form);
  async function load() {
   try {
    let topology=await readMaskSource(doc,stored?.detail || 0,part), detail=topology.detail||0;
    if(closed)return;
    if(stored && topology.topology!==stored.topology) {
      $(".mask-stage-note").textContent = "";
      $(".mask-message").textContent = "The source topology changed. Restore the original mesh or remove the invalid masks.";
      const remove=document.createElement("button");
      remove.className="secondary";remove.textContent="Remove invalid masks";
      remove.onclick=()=>{apply(null,doc.pattern_specs);close();};
      $("footer").insertBefore(remove,$("#mask-cancel"));
      return;
    }
    let {points,faces,neighbors}=topology, normals=null,regionCount=faces.length/3;
    const library=new Map(filaments.map(f=>[f.id,f])), base=doc.regions[part??0].filament;
    const defaultInk=filaments.find(f=>f.id!==base)?.id ?? base;
    const authored=topology.reference_regions?.length ? topology.reference_regions.map(g=>({...newMask(g.name,base),...g})) : null;
    let groups=clone(stored?.regions || authored || [newMask("Mask 1",defaultInk)]),
      specs=clone(doc.pattern_specs||{}),owners=faceOwners(groups,regionCount),
      active=Math.max(0,groups.findIndex(g=>g.id===selectedId)),tool=requestedTool || (groups.some(g=>g.ranges.length)?"select":"brush"),subtract=false,
      radius=12,angle=28,backfaces=false,isolate=false,previewLabels=false,pending=null,sequence=0;
    const originalGroups=clone(stored?.regions || authored || []);
    const originalSpecs=clone(specs);
    const originalDetail=detail;
    let originalOwners=originalGroups.length?faceOwners(originalGroups,regionCount):null;
    if(["brush","lasso","fill"].includes(requestedTool) && !selectedId && groups.some(g=>g.ranges.length) && groups.length<48){
      groups.push(newMask("Paint "+(groups.length+1),defaultInk));
      active=groups.length-1;
    }
    const history=[],future=[];
    chooseTool=t=>{tool=t;render();viewport?.redraw();};
    let start=null, proposal=null, previewOwners=null, busy=false, nGroups=8;
    function syncRanges() {
      const ranges=packRanges(owners,groups.length);
      groups.forEach((g,i)=>{g.ranges=ranges[i];});
    }
    function snapshot() {
      syncRanges();
      return JSON.stringify({groups,specs,active,detail});
    }
    function restore(raw) {
      const copy=JSON.parse(raw);
      groups=copy.groups;expandRanges(groups,detail-copy.detail);specs=copy.specs;active=copy.active;owners=faceOwners(groups,regionCount);
      proposal=null;render();viewport.requestView();
    }
    function begin(){start=snapshot();}
    function end(){
      if(start && start!==snapshot()){history.push(start);if(history.length>36)history.shift();future.length=0;}
      start=null;render();if(isolate)viewport.requestView();else viewport.redraw();
    }
    function mutate(fn){begin();fn();end();}
    function travel(from,to){
      if(!from.length)return;
      to.push(snapshot());restore(from.pop());
    }
    const colorFor=(g,i)=>previewLabels ? suggestedColors[i%suggestedColors.length] :
      library.get(specs[g.pattern]?.palette?.[0] ?? g.filament)?.color || "#B5B2AA";
    let originalIndex=[];
    function state(){
      if(proposal) return {owners:previewOwners,active:-1,tool:"orbit",radius,isolate:false,showAll:true,
        colors:["#C4C0B8",...proposal.regions.map((_g,i)=>suggestedColors[i%suggestedColors.length])]};
      return {owners,active,tool,radius,isolate,originalOwners,originalIndex,showAll:isolate || previewLabels,
      colors:[library.get(base)?.color||"#C4C0B8",...groups.map(colorFor)]};}
    function selectFace(center) {
      if(busy)return;
      const owner=owners[center];
      if(owner<0){message("This face is unassigned. Choose Brush to paint it into a mask.");return;}
      active=owner;message("");render();viewport.redraw();
    }
    function expandRanges(items,levels) {
      if(!levels)return;
      const stride=4**levels;
      for(const g of items)g.ranges=g.ranges.map(([lo,hi])=>[lo*stride,(hi+1)*stride-1]);
    }
    function hover(owner) {
      const label=$(".mask-hover");label.textContent=groups[owner]?.name||"";label.hidden=!label.textContent;
    }
    function mount() {
      viewport=maskViewport(surface.querySelector("canvas"),surface.querySelector("canvas:last-of-type"),points,faces,{
        state,begin,end,apply:pick,select:selectFace,hover,neighbors,camera,cornerNormals:topology.cornerNormals,
        blockers:mesh=>occludingMesh(mesh,part)});
    }
    async function refineDetail() {
      if(busy || detail>=topology.max_detail)return;
      busy=true;render();message("Refining paint faces…");
      try {
        const next=await readMaskSource(doc,detail+1,part);
        if(closed)return;
        if(next.base_topology!==(topology.base_topology||topology.topology) || next.faces.length!==faces.length*4)
          throw Error("The source mesh changed. Reopen Paint surface.");
        syncRanges();expandRanges(groups,1);viewport.dispose();
        topology=next;detail=next.detail;points=next.points;faces=next.faces;neighbors=next.neighbors;
        normals=null;regionCount=faces.length/3;owners=faceOwners(groups,regionCount);
        if(originalGroups.length){const expanded=clone(originalGroups);expandRanges(expanded,detail-originalDetail);originalOwners=faceOwners(expanded,regionCount);}
        mount();message("");
      } catch(err) {message(err.message);} finally {busy=false;if(!closed)render();}
    }
    const maxLayer=Math.max(1,Math.ceil(doc.height/doc.layer-1e-8));
    let firstLayer=1,lastLayer=Math.min(5,maxLayer),layerScope="active";
    function selectLayers() {
      if(groups.length>=48){message("Use up to 48 masks.");return;}
      const first=$("#mask-first-layer"), last=$("#mask-last-layer");
      if(!first.reportValidity() || !last.reportValidity())return;
      firstLayer=+first.value;lastLayer=+last.value;layerScope=$("#mask-layer-scope").value;
      if(firstLayer>lastLayer){message("The last layer must be at or above the first.");return;}
      const visible=layerScope==="visible"?viewport.visibleFaces():null;
      if(layerScope==="visible" && !visible){message("Wait for the view to finish rotating, then select the layers.");return;}
      const selected=[];
      for(let i=0;i<faces.length;i+=3){
        const face=i/3;
        if(layerScope==="active" && owners[face]!==active || visible && !visible.has(face))continue;
        const height=doc.height/2+(points[3*faces[i]+2]+points[3*faces[i+1]+2]+points[3*faces[i+2]+2])/3;
        const layer=Math.max(1,Math.min(maxLayer,Math.ceil(height/doc.layer-1e-7)));
        if(layer>=firstLayer && layer<=lastLayer)selected.push(face);
      }
      if(!selected.length){message("No face centers fall in these layers. Widen the range or refine the mesh.");return;}
      mutate(()=>{
        const g=groups[active], name=(layerScope==="active"?g.name+" · ":"")+"Layers "+firstLayer+"–"+lastLayer;
        groups.push({...newMask(name,layerScope==="active"?g.filament:base),...(layerScope==="active"?{surface:g.surface,pattern:g.pattern,surface_settings:clone(g.surface_settings||{})}:{} )});
        active=groups.length-1;for(const face of selected)owners[face]=active;
        tool="select";isolate=false;
      });
      message(selected.length.toLocaleString()+" faces in layers "+firstLayer+"–"+lastLayer+".");
    }
    function pick(hit,center,visible){
      if(busy || active<0 || !groups[active])return;
      if(tool==="split") {
        if(owners[center]!==active || groups.length>=48) return;
        const island=connected(center,neighbors,(_from,n)=>owners[n]===active);
        if(island.size===owners.reduce((a,x)=>a+ +(x===active),0)) {
          message("This mask has one connected island. Paint part of it into a new mask to split it.");return;
        }
        const g=groups[active];groups.push({...clone(g),id:crypto.randomUUID(),name:g.name+" island",ranges:[]});
        active=groups.length-1;hit=island;tool="brush";
      } else if(tool==="fill") {
        normals??=normalsFor(points,faces);
        const cosine=Math.cos(angle*Math.PI/180);
        hit=connected(center,neighbors,(from,n)=>{
          if(!backfaces && !visible.has(n))return false;
          const a=3*from,b=3*n;
          return normals[a]*normals[b]+normals[a+1]*normals[b+1]+normals[a+2]*normals[b+2]>=cosine;
        });
      }
      for(const id of hit || []) {
        if(!subtract) owners[id]=active;
        else if(owners[id]===active)owners[id]=-1;
      }
      viewport.redraw();
    }
    function message(text){$(".mask-message").textContent=text;}
    function render(){
      // Existing paint, patterned bands and finishes are already visible in the main renderer.
      // Overlay only changed faces, cursor feedback or an explicit isolation/label preview.
      originalIndex=groups.map(g=>originalGroups.findIndex(r=>r.id===g.id && r.filament===g.filament &&
        r.pattern===g.pattern && r.surface===g.surface &&
        JSON.stringify(originalSpecs[r.pattern])===JSON.stringify(specs[g.pattern])));
      requestedTool=tool;onTool(tool);
      workspace.toggleAttribute("data-mask-isolate",isolate);
      const g=groups[active], groupOptions=groups.map((g,i)=>option(i,g.name,active)).join("");
      let count=0;for(const n of owners)if(n===active)count++;
      const gestureHint={select:"Click a surface to select",split:"Click a disconnected island",lasso:"Start on the model and draw around faces",
        fill:"Click a surface to fill",brush:"Drag on the model to paint"};
      $(".mask-stage-note").textContent=tool==="orbit" ? "Drag to orbit · Scroll to zoom" : gestureHint[tool]+" · Drag the background to orbit";
      const selectedPattern=g && (specs[g.pattern]||patterns.find(p=>ref(p)===g.pattern));
      $("aside").innerHTML=`<section><div class="mask-row"><h3>Surface masks</h3>
        <button id="mask-undo" title="Undo mask edit" aria-label="Undo mask edit" ${history.length?"":"disabled"}>${icon("undo",16)}</button>
        <button id="mask-redo" title="Redo mask edit" aria-label="Redo mask edit" ${future.length?"":"disabled"}>${icon("redo",16)}</button></div>
        <div class="mask-chooser"><select id="mask-selected" aria-label="Selected surface mask">${groupOptions||'<option>No masks</option>'}</select>
        <button id="mask-new" title="New mask" aria-label="New mask" ${groups.length>=48?"disabled":""}>${icon("plus",16)}</button></div>
        ${g?`<label>Name<input id="mask-name" maxlength="64" value="${esc(g.name)}"></label>
        <div class="mask-count">${count.toLocaleString()} of ${regionCount.toLocaleString()} faces</div>`:""}
      </section>${g?`<section><h3>Print treatment</h3><label>Filament<color-select><select id="mask-filament" aria-label="Mask filament">${option(0,"Unassigned",g.filament)}${filaments.map(f=>option(f.id,f.name,g.filament)).join("")}</select></color-select></label>
        <label>Surface<select id="mask-surface">${option("","Smooth",g.surface)}${surfaces.filter(p=>p.kind!=="layered_check").map(p=>option(ref(p),p.name,g.surface)).join("")}${g.surface && !surfaces.some(p=>ref(p)===g.surface)?option(g.surface,"Saved finish",g.surface):""}</select></label>
        <label>Print pattern<select id="mask-pattern">${option("","Solid",g.pattern)}${patterns.map(p=>option(ref(p),p.name,g.pattern)).join("")}
          ${studies.filter(s=>s.inks.length<=filaments.length).map(s=>option("study-"+s.slug,s.name,g.pattern)).join("")}
          ${g.pattern && !patterns.some(p=>ref(p)===g.pattern) && !studies.some(s=>"study-"+s.slug===g.pattern)?option(g.pattern,selectedPattern?.name || "Saved pattern",g.pattern):""}</select></label>
          ${selectedPattern?.palette.map((id,i)=>`<label>Ink ${i+1}<color-select><select data-mask-ink="${i}">${filaments.map(f=>option(f.id,f.name,id)).join("")}</select></color-select></label>`).join("")||""}</section><section><h3>Paint</h3><div class="mask-buttons" role="group" aria-label="Paint tool">
        ${["select","orbit","brush"].map(t=>`<button data-tool="${t}" aria-pressed="${tool===t}">${t==="select"?"Pick mask":t==="brush"?"Face brush":"Orbit"}</button>`).join("")}</div>
        <div class="mask-buttons" role="group" aria-label="Brush operation" ${["brush","fill","lasso"].includes(tool)?"":"hidden"}><button id="mask-add" aria-pressed="${!subtract}">Add</button><button id="mask-erase" aria-pressed="${subtract}">Subtract</button></div>
        ${tool==="brush"?`<label>Brush radius <output>${radius} px</output><input type="range" id="mask-radius" min="1" max="60" value="${radius}"></label>`:""}
        ${tool==="fill"?`<label>Edge angle <output>${angle}°</output><input type="range" id="mask-angle" min="1" max="90" value="${angle}"></label>
         <label class="mask-check"><input id="mask-backfaces" type="checkbox" ${backfaces?"checked":""}>Fill hidden faces</label>`:""}
        ${["brush","fill","lasso"].includes(tool)?`<div class="mask-resolution"><span>Paint detail <strong>${detail+1}</strong></span><button id="mask-finer" ${busy || detail>=topology.max_detail?"disabled":""}>Refine mesh</button>
        <small>${regionCount.toLocaleString()} faces${topology.face_edge_p95_mm!=null?` · 95% of source edges ≤ ${Number(topology.face_edge_p95_mm).toFixed(2)} mm`:""}</small></div>`:""}
        <div class="mask-buttons"><button id="mask-grow">Grow</button><button id="mask-shrink">Shrink</button><button id="mask-isolate" aria-pressed="${isolate}">Isolate</button></div>
        <details><summary>Select print layers</summary><div class="mask-layers">
        <label>First layer<input required id="mask-first-layer" type="number" min="1" max="${maxLayer}" value="${firstLayer}"></label>
        <label>Last layer<input required id="mask-last-layer" type="number" min="1" max="${maxLayer}" value="${lastLayer}"></label></div>
        <label>Selection scope<select id="mask-layer-scope">${option("active","Active mask",layerScope)}${option("visible","Visible model",layerScope)}${option("whole","Whole model",layerScope)}</select></label>
        <p>Includes face centers at ${esc(doc.layer)} mm per layer. For an exact planar cut, use height bands.</p>
        <button id="mask-select-layers">Create layer mask</button></details>
        <details><summary>Refine selection</summary><div class="mask-buttons">
        <button id="mask-invert">Invert</button><button id="mask-clear">Clear</button><button id="mask-split">Split island</button><button id="mask-delete">Delete mask</button></div>
        ${groups.length>1?`<label>Merge into<select id="mask-merge"><option value="">Choose mask…</option>${groups.map((r,i)=>i===active?"":option(i,r.name,"")).join("")}</select></label>`:""}</details>
      </section>`:""}
        <section><h3>Local suggestions</h3><label>Group by<select id="mask-method">${doc.form==="fused-monster"?option("reference","Demo reference labels",pending||"reference"):""}${option("creases","Connected creases",pending)}${option("height","Height",pending)}</select></label>
          <label id="mask-group-count-label" ${(pending|| (doc.form==="fused-monster"?"reference":"creases"))==="reference"?"hidden":""}>Maximum groups
            <input type="number" id="mask-group-count" min="2" max="16" value="${nGroups}"></label>
          <button id="mask-suggest" ${busy?"disabled":""}>${busy?"Grouping faces…":"Preview suggestions"}</button>
          ${proposal?`<p>${proposal.regions.length} groups · replaces the current mask layout</p><div class="mask-buttons"><button id="mask-use">Use groups</button><button id="mask-dismiss">Discard</button></div>`:""}
          <label class="mask-check"><input id="mask-label-colors" type="checkbox" ${previewLabels?"checked":""}>Show region colors</label></section>`;
      if(proposal) for(const section of [...$("aside").children].slice(0,-1))
        section.querySelectorAll("input,select,button").forEach(el=>el.disabled=true);
      if(busy)$("aside").querySelectorAll("input,select,button").forEach(el=>el.disabled=true);
      $("#mask-apply").disabled=!!proposal || busy;
      bind();
    }
    function bind(){
      const on=(id,event,fn)=>{const el=$(id);if(el)el[event]=fn;};
      on("#mask-selected","onchange",e=>{active=+e.target.value;render();if(isolate)viewport.requestView();else viewport.redraw();});
      on("#mask-finer","onclick",refineDetail);
      on("#mask-select-layers","onclick",selectLayers);
      on("#mask-new","onclick",()=>mutate(()=>{groups.push(newMask("Mask "+(groups.length+1),defaultInk));active=groups.length-1;tool="brush";subtract=false;if(isolate){isolate=false;viewport.requestView();}}));
      on("#mask-name","onchange",e=>mutate(()=>groups[active].name=e.target.value.trim() || "Untitled mask"));
      on("#mask-isolate","onclick",()=>{isolate=!isolate;render();viewport.requestView();});
      on("#mask-label-colors","onchange",e=>{previewLabels=e.target.checked;viewport.redraw();});
      on("#mask-undo","onclick",()=>travel(history,future));on("#mask-redo","onclick",()=>travel(future,history));
      for(const b of controls.querySelectorAll("[data-tool]"))b.onclick=()=>{tool=b.dataset.tool;render();};
      on("#mask-grow","onclick",()=>mutate(()=>modifyBoundary(owners,active,neighbors,true)));
      on("#mask-shrink","onclick",()=>mutate(()=>modifyBoundary(owners,active,neighbors,false)));
      on("#mask-add","onclick",()=>{subtract=false;render();});on("#mask-erase","onclick",()=>{subtract=true;render();});
      on("#mask-radius","oninput",e=>{radius=+e.target.value;e.target.parentElement.querySelector("output").textContent=radius+" px";});
      on("#mask-angle","oninput",e=>{angle=+e.target.value;e.target.parentElement.querySelector("output").textContent=angle+"°";});
      on("#mask-backfaces","onchange",e=>{backfaces=e.target.checked;});
      on("#mask-invert","onclick",()=>mutate(()=>{for(let i=0;i<owners.length;i++){if(owners[i]<0)owners[i]=active;else if(owners[i]===active)owners[i]=-1;}}));
      on("#mask-clear","onclick",()=>mutate(()=>{for(let i=0;i<owners.length;i++)if(owners[i]===active)owners[i]=-1;}));
      on("#mask-split","onclick",()=>{tool="split";subtract=false;render();});
      function remove(target) {
        const prev=active;groups.splice(prev,1);
        for(let i=0;i<owners.length;i++) {if(owners[i]===prev)owners[i]=target;if(owners[i]>prev)owners[i]--;}
        active=Math.max(0,Math.min(groups.length-1,target<0?prev:target-(target>prev)));
      }
      on("#mask-delete","onclick",()=>mutate(()=>remove(-1)));
      on("#mask-merge","onchange",e=>{if(e.target.value!=="")mutate(()=>remove(+e.target.value));});
      on("#mask-filament","onchange",e=>mutate(()=>{groups[active].filament=+e.target.value;previewLabels=false;}));
      on("#mask-surface","onchange",e=>mutate(()=>{groups[active].surface=e.target.value;delete groups[active].surface_settings;}));
      on("#mask-pattern","onchange",e=>{
        const key=e.target.value,study=studies.find(s=>"study-"+s.slug===key);
        const spec=specs[key]|| (study ? bindStudy(study,filaments,scoreForColor):patterns.find(p=>ref(p)===key));
        if(spec?.palette.some(id=>!id)){message("This pattern needs more compatible owned spools.");render();return;}
        mutate(()=>{groups[active].pattern=key;if(spec)specs[key]=clone(spec);});
      });
      controls.querySelectorAll("[data-mask-ink]").forEach(el=>el.onchange=()=>mutate(()=>{
        const region=groups[active], spec=clone(specs[region.pattern]||patterns.find(p=>ref(p)===region.pattern)), index=+el.dataset.maskInk, id=+el.value;
        const other=spec.palette.indexOf(id);if(other>=0)spec.palette[other]=spec.palette[index];spec.palette[index]=id;
        const shared=doc.regions.some(r=>r.pattern===region.pattern) ||
          groups.some(r=>r!==region && r.pattern===region.pattern) ||
          designMasks(doc).some(m=>m.part!==part && m.region.pattern===region.pattern);
        if(shared || !region.pattern.startsWith("study-mask-")) region.pattern="study-mask-"+crypto.randomUUID();
        specs[region.pattern]=spec;
      }));
      on("#mask-method","onchange",e=>{pending=e.target.value;proposal=null;sequence++;render();viewport.requestView();});
      on("#mask-group-count","onchange",e=>{nGroups=Math.max(2,Math.min(16,Math.round(+e.target.value||8)));e.target.value=nGroups;});
      on("#mask-suggest","onclick",async()=>{
        const id=++sequence;pending=$("#mask-method").value;busy=true;proposal=null;render();message("");
        try{
          const result=await (await api(url+"/mask-suggestions","POST",{method:pending,count:nGroups,detail,shape:doc.monster_shape||"",...(part===null?{}:{part,width:doc.width,height:doc.height})})).json();
          if(closed||id!==sequence)return;
          if(result.topology!==topology.topology)throw Error("The mesh changed. Reopen Paint surface.");
          proposal=result;previewOwners=faceOwners(proposal.regions,regionCount);viewport.requestView();
        }catch(err){message(err.message);}finally{if(!closed){busy=false;render();}}
      });
      on("#mask-use","onclick",()=>mutate(()=>{
        groups=proposal.regions.map(g=>({...newMask(g.name,base),...g}));
        owners=faceOwners(groups,regionCount);active=0;proposal=null;previewLabels=true;isolate=false;tool="select";
      }));
      on("#mask-dismiss","onclick",()=>{proposal=null;render();viewport.requestView();});
    }
    mount();
    syncRanges();
    // Selecting a different mask is navigation. Only content changes need applying.
    const signature=()=>JSON.stringify([groups,specs,detail]);
    const initialContent=signature();
    hasEdits=()=>{syncRanges();return signature()!==initialContent;};
    $("#mask-apply").disabled=false;
    commit=()=>{
      if(busy || proposal){message("Finish the current selection first.");return false;}
      syncRanges();
      const raised=r=>r.surface && !surfaces.some(p=>ref(p)===r.surface && p.kind==="smooth");
      const painted=groups.filter(g=>g.ranges.length);
      if(part===null && painted.length && doc.regions.some(raised)) {
        message("Clear the underlying region relief first, then apply the finish directly to a mask.");return false;
      }
      if(part!==null && raised(doc.regions[part]) && painted.some(raised)) {
        message("This part already has a raised finish. Choose Smooth for the mask to paint over that finish.");return false;
      }
      if(hasEdits())apply(groups.length?{version:topology.version,...(detail?{detail}:{}),topology:topology.topology,regions:groups}:null,specs);
      close();return true;
    };
    $("#mask-apply").onclick=commit;
    render();
    if(focusField)controls.querySelector(focusField)?.focus();
  } catch(err) {
    if(!closed){$(".mask-stage-note").textContent="";$(".mask-message").textContent=err.message;notice(err.message);}
  }
  }
  load();
  return {part,close,finish,setTool(t){requestedTool=t;chooseTool?.(t);}};
}
