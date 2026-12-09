import { api, esc, icon, notice } from "./ui.js";
import { bindStudy } from "./pattern-gallery.js";
import { scoreForColor } from "./pattern-designer.js";
import { connected, decodeArray, faceOwners, modifyBoundary, normalsFor, packRanges } from "./mask-paint.js";
import { maskViewport } from "./mask-viewport.js";

const option=(value,label,selected)=>`<option value="${esc(value)}" ${String(value)===String(selected)?"selected":""}>${esc(label)}</option>`;
const ref=p=>p.id+"@"+p.revision;
const clone=value=>JSON.parse(JSON.stringify(value));
const suggestedColors=["#5E96BE","#D2854E","#8C9A72","#9E79A3","#BEAC6B","#538D89","#B76D77"];
function newMask(name,filament) {
  return {id:crypto.randomUUID(),name,filament,surface:"",pattern:"",ranges:[]};
}

export async function openSurfaceMasks({doc,filaments=[],surfaces=[],patterns=[],studies=[],apply,selectedId}) {
  const dialog=document.createElement("dialog");
  dialog.className="surface-mask-editor";
  dialog.setAttribute("aria-labelledby","mask-title");
  document.body.append(dialog);
  dialog.innerHTML=`<header><div><h2 id="mask-title">Paint surface</h2><span>${esc(doc.name)}</span></div>
    <button class="icon-btn" id="mask-close" aria-label="Close surface painter">${icon("x",17)}</button></header>
    <div class="mask-content"><div class="mask-stage"><canvas aria-hidden="true"></canvas>
      <canvas tabindex="0" aria-label="Surface painter. Draw on the visible faces, or use the arrow keys to rotate."></canvas>
      <span class="mask-stage-note" role="status">Loading source faces…</span></div><aside aria-label="Mask inspector"></aside></div>
    <footer><span role="status" class="mask-message"></span><button class="secondary" id="mask-cancel">Cancel</button>
      <button class="primary" id="mask-apply" disabled>Apply masks</button></footer>`;
  dialog.showModal();
  const $=selector=>dialog.querySelector(selector);
  let viewport,closed=false;
  dialog.addEventListener("close",()=>{closed=true;viewport?.dispose();dialog.remove();},{once:true});
  $("#mask-close").onclick=$("#mask-cancel").onclick=()=>dialog.close();
  const url="design/objects/"+encodeURIComponent(doc.form);
  try {
    const topology=await (await api(url+"/mask-topology")).json();
    if(closed)return;
    if(doc.surface_masks && topology.topology!==doc.surface_masks.topology) {
      $(".mask-stage-note").textContent = "";
      $(".mask-message").textContent = "The source topology changed. Restore the original mesh or remove the invalid masks.";
      const remove=document.createElement("button");
      remove.className="secondary";remove.textContent="Remove invalid masks";
      remove.onclick=()=>{apply(null,doc.pattern_specs);dialog.close();};
      $("footer").insertBefore(remove,$("#mask-cancel"));
      return;
    }
    const points=decodeArray(topology.points,Float32Array), faces=decodeArray(topology.faces,Uint32Array),
      neighbors=decodeArray(topology.neighbors,Int32Array);
    const low=[Infinity,Infinity,Infinity], high=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<points.length;i++) {const axis=i%3;low[axis]=Math.min(low[axis],points[i]);high[axis]=Math.max(high[axis],points[i]);}
    const xy=doc.width/Math.max(high[0]-low[0],high[1]-low[1]), z=doc.height/(high[2]-low[2]);
    for(let i=0;i<points.length;i+=3) {
      const waist=doc.waist && doc.waist!==100 ? 1+(doc.waist/100-1)*Math.sin(Math.PI*Math.max(0,Math.min(1,((points[i+2]-low[2])*z/doc.height-.18)/.48)))**2 : 1;
      points[i]*=xy*waist;points[i+1]*=xy*waist;points[i+2]=(points[i+2]-low[2])*z-doc.height/2;
    }
    const normals=normalsFor(points,faces), library=new Map(filaments.map(f=>[f.id,f]));
    const regionCount=faces.length/3, base=doc.regions[0].filament;
    const defaultInk=filaments.find(f=>f.id!==base)?.id ?? base;
    let groups=clone(doc.surface_masks?.regions || [newMask("Mask 1",defaultInk)]),
      specs=clone(doc.pattern_specs||{}),owners=faceOwners(groups,regionCount),
      active=Math.max(0,groups.findIndex(g=>g.id===selectedId)),tool="brush",subtract=false,
      radius=12,angle=28,backfaces=false,isolate=false,previewLabels=false,pending=null,sequence=0;
    const history=[],future=[];
    let start=null, proposal=null, previewOwners=null, busy=false, nGroups=8;
    function syncRanges() {
      const ranges=packRanges(owners,groups.length);
      groups.forEach((g,i)=>{g.ranges=ranges[i];});
    }
    function snapshot() {
      syncRanges();
      return JSON.stringify({groups,specs,active});
    }
    function restore(raw) {
      const copy=JSON.parse(raw);
      groups=copy.groups;specs=copy.specs;active=copy.active;owners=faceOwners(groups,regionCount);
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
    function state(){
      if(proposal) return {owners:previewOwners,active:-1,tool:"orbit",radius,isolate:false,
        colors:["#C4C0B8",...proposal.regions.map((_g,i)=>suggestedColors[i%suggestedColors.length])]};
      return {owners,active,tool,radius,isolate,
      colors:[library.get(base)?.color||"#C4C0B8",...groups.map(colorFor)]};}
    function pick(hit,center,visible){
      if(active<0 || !groups[active])return;
      if(tool==="split") {
        if(owners[center]!==active || groups.length>=48) return;
        const island=connected(center,neighbors,(_from,n)=>owners[n]===active);
        if(island.size===owners.reduce((a,x)=>a+ +(x===active),0)) {
          message("This mask has one connected island. Paint part of it into a new mask to split it.");return;
        }
        const g=groups[active];groups.push({...clone(g),id:crypto.randomUUID(),name:g.name+" island",ranges:[]});
        active=groups.length-1;hit=island;tool="brush";
      } else if(tool==="fill") {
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
      const g=groups[active], groupOptions=groups.map((g,i)=>option(i,g.name,active)).join("");
      let count=0;for(const n of owners)if(n===active)count++;
      $(".mask-stage-note").textContent=tool==="orbit"?"Drag to rotate · Scroll to zoom":tool==="split"?"Click a disconnected island in this mask":
        tool==="lasso"?"Draw around visible faces · Right-drag to orbit":"Right-drag to orbit · Scroll to zoom";
      const selectedPattern=g && (specs[g.pattern]||patterns.find(p=>ref(p)===g.pattern));
      $("aside").innerHTML=`<section><div class="mask-row"><h3>Surface masks</h3>
        <button id="mask-undo" title="Undo mask edit" aria-label="Undo mask edit" ${history.length?"":"disabled"}>${icon("undo",16)}</button>
        <button id="mask-redo" title="Redo mask edit" aria-label="Redo mask edit" ${future.length?"":"disabled"}>${icon("redo",16)}</button></div>
        <div class="mask-chooser"><select id="mask-selected" aria-label="Selected surface mask">${groupOptions||'<option>No masks</option>'}</select>
        <button id="mask-new" title="New mask" aria-label="New mask" ${groups.length>=48?"disabled":""}>${icon("plus",16)}</button></div>
        ${g?`<label>Name<input id="mask-name" maxlength="64" value="${esc(g.name)}"></label>
        <div class="mask-count">${count.toLocaleString()} of ${regionCount.toLocaleString()} faces</div>`:""}
      </section>${g?`<section><h3>Paint</h3><div class="mask-buttons" role="group" aria-label="Paint tool">
        ${["brush","fill","lasso","orbit"].map(t=>`<button data-tool="${t}" aria-pressed="${tool===t}">${t[0].toUpperCase()+t.slice(1)}</button>`).join("")}</div>
        <div class="mask-buttons" role="group" aria-label="Brush operation"><button id="mask-add" aria-pressed="${!subtract}">Add</button><button id="mask-erase" aria-pressed="${subtract}">Subtract</button></div>
        ${tool==="brush"?`<label>Brush radius <output>${radius} px</output><input type="range" id="mask-radius" min="1" max="60" value="${radius}"></label>`:""}
        ${tool==="fill"?`<label>Edge angle <output>${angle}°</output><input type="range" id="mask-angle" min="1" max="90" value="${angle}"></label>
         <label class="mask-check"><input id="mask-backfaces" type="checkbox" ${backfaces?"checked":""}>Fill hidden faces</label>`:""}
        <div class="mask-buttons"><button id="mask-grow">Grow</button><button id="mask-shrink">Shrink</button><button id="mask-isolate" aria-pressed="${isolate}">Isolate</button></div>
        <details><summary>Refine selection</summary><div class="mask-buttons">
        <button id="mask-invert">Invert</button><button id="mask-clear">Clear</button><button id="mask-split">Split island</button><button id="mask-delete">Delete mask</button></div>
        ${groups.length>1?`<label>Merge into<select id="mask-merge"><option value="">Choose mask…</option>${groups.map((r,i)=>i===active?"":option(i,r.name,"")).join("")}</select></label>`:""}</details>
      </section><section><h3>Print treatment</h3><label>Filament<color-select><select id="mask-filament" aria-label="Mask filament">${option(0,"Unassigned",g.filament)}${filaments.map(f=>option(f.id,f.name,g.filament)).join("")}</select></color-select></label>
        <label>Surface<select id="mask-surface">${option("","Smooth",g.surface)}${surfaces.filter(p=>p.kind!=="layered_check").map(p=>option(ref(p),p.name,g.surface)).join("")}${g.surface && !surfaces.some(p=>ref(p)===g.surface)?option(g.surface,"Saved finish",g.surface):""}</select></label>
        <label>Print pattern<select id="mask-pattern">${option("","Solid",g.pattern)}${patterns.map(p=>option(ref(p),p.name,g.pattern)).join("")}
          ${studies.filter(s=>s.inks.length<=filaments.length).map(s=>option("study-"+s.slug,s.name,g.pattern)).join("")}
          ${g.pattern && !patterns.some(p=>ref(p)===g.pattern) && !studies.some(s=>"study-"+s.slug===g.pattern)?option(g.pattern,selectedPattern?.name || "Saved pattern",g.pattern):""}</select></label>
          ${selectedPattern?.palette.map((id,i)=>`<label>Ink ${i+1}<color-select><select data-mask-ink="${i}">${filaments.map(f=>option(f.id,f.name,id)).join("")}</select></color-select></label>`).join("")||""}</section>`:""}
        <section><h3>Local suggestions</h3><label>Group by<select id="mask-method">${doc.form==="fused-monster"?option("reference","Demo reference labels",pending||"reference"):""}${option("creases","Connected creases",pending)}${option("height","Height",pending)}</select></label>
          <label id="mask-group-count-label" ${(pending|| (doc.form==="fused-monster"?"reference":"creases"))==="reference"?"hidden":""}>Maximum groups
            <input type="number" id="mask-group-count" min="2" max="16" value="${nGroups}"></label>
          <button id="mask-suggest" ${busy?"disabled":""}>${busy?"Grouping faces…":"Preview suggestions"}</button>
          ${proposal?`<p>${proposal.regions.length} groups · replaces the current mask layout</p><div class="mask-buttons"><button id="mask-use">Use groups</button><button id="mask-dismiss">Discard</button></div>`:""}
          <label class="mask-check"><input id="mask-label-colors" type="checkbox" ${previewLabels?"checked":""}>Show region colors</label></section>`;
      if(proposal) for(const section of [...$("aside").children].slice(0,-1))
        section.querySelectorAll("input,select,button").forEach(el=>el.disabled=true);
      $("#mask-apply").disabled=!!proposal || busy;
      bind();
    }
    function bind(){
      const on=(id,event,fn)=>{const el=$(id);if(el)el[event]=fn;};
      on("#mask-selected","onchange",e=>{active=+e.target.value;render();viewport.requestView();});
      on("#mask-new","onclick",()=>mutate(()=>{groups.push(newMask("Mask "+(groups.length+1),defaultInk));active=groups.length-1;tool="brush";subtract=false;}));
      on("#mask-name","onchange",e=>mutate(()=>groups[active].name=e.target.value.trim() || "Untitled mask"));
      on("#mask-isolate","onclick",()=>{isolate=!isolate;render();viewport.requestView();});
      on("#mask-label-colors","onchange",e=>{previewLabels=e.target.checked;viewport.redraw();});
      on("#mask-undo","onclick",()=>travel(history,future));on("#mask-redo","onclick",()=>travel(future,history));
      for(const b of dialog.querySelectorAll("[data-tool]"))b.onclick=()=>{tool=b.dataset.tool;render();};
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
      dialog.querySelectorAll("[data-mask-ink]").forEach(el=>el.onchange=()=>mutate(()=>{
        const region=groups[active], spec=clone(specs[region.pattern]||patterns.find(p=>ref(p)===region.pattern)), index=+el.dataset.maskInk, id=+el.value;
        const other=spec.palette.indexOf(id);if(other>=0)spec.palette[other]=spec.palette[index];spec.palette[index]=id;
        const key="study-mask-"+region.id;region.pattern=key;specs[key]=spec;
      }));
      on("#mask-method","onchange",e=>{pending=e.target.value;proposal=null;sequence++;render();viewport.requestView();});
      on("#mask-group-count","onchange",e=>{nGroups=Math.max(2,Math.min(16,Math.round(+e.target.value||8)));e.target.value=nGroups;});
      on("#mask-suggest","onclick",async()=>{
        const id=++sequence;pending=$("#mask-method").value;busy=true;proposal=null;render();message("");
        try{
          const result=await (await api(url+"/mask-suggestions","POST",{method:pending,count:nGroups})).json();
          if(closed||id!==sequence)return;
          if(result.topology!==topology.topology)throw Error("The mesh changed. Reopen Paint surface.");
          proposal=result;previewOwners=faceOwners(proposal.regions,regionCount);viewport.requestView();
        }catch(err){message(err.message);}finally{if(!closed){busy=false;render();}}
      });
      on("#mask-use","onclick",()=>mutate(()=>{
        groups=proposal.regions.map(g=>({...newMask(g.name,base),...g}));
        owners=faceOwners(groups,regionCount);active=0;proposal=null;previewLabels=true;isolate=false;
      }));
      on("#mask-dismiss","onclick",()=>{proposal=null;render();viewport.requestView();});
    }
    viewport=maskViewport($(".mask-stage canvas"),$(".mask-stage canvas:last-of-type"),points,faces,{
      size:[doc.width,Math.max(doc.height,doc.width*.7)],state,begin,end,apply:pick});
    $("#mask-apply").disabled=false;
    $("#mask-apply").onclick=()=>{
      syncRanges();
      if(groups.some(g=>g.ranges.length) && doc.regions.some(r=>r.surface && !surfaces.some(p=>ref(p)===r.surface&&p.kind==="smooth"))) {
        message("Clear the underlying region relief first, then apply the finish directly to a mask.");return;
      }
      apply(groups.length?{version:1,topology:topology.topology,regions:groups}:null,specs);
      dialog.close();
    };
    render();
  } catch(err) {
    if(!closed){$(".mask-stage-note").textContent="";$(".mask-message").textContent=err.message;notice(err.message);}
  }
}
