import {api, esc, header, modal, notice, q} from "./ui.js";

const phases = {queued:"Queued", uploading:"Uploading",sent:"Waiting for printer",preparing:"Preparing",
  printing:"Printing",paused:"Paused",completed:"Completed",failed:"Failed",canceled:"Canceled",
  rejected:"Start rejected",unknown:"Outcome unknown"};
const when = t => new Date(t*1000).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
const duration = seconds => {
  const mins = Math.round(seconds/60);
  if (mins<1) return "<1 min";
  return mins<60 ? mins+" min" : Math.floor(mins/60)+" h "+mins%60+" min";
};
const slotName = key => key==="rear" ? "Rear spool" : "AMS "+key.slice(3);
const chip = color => /^#[a-f\d]{6}$/i.test(color||"") ? '<i class="print-chip" style="background:'+color+'"></i>' : "";
function detail(job) {
  if (job.source==="Manual") return '<div class="job-detail"><p>Logged with '+esc(job.filament)+'</p></div>';
  const facts = [];
  if (job.filename) facts.push(esc(job.filename)+" · Plate "+job.plate);
  if (job.started_at) facts.push("First seen "+when(job.started_at));
  if (job.ended_at) facts.push("Last observed "+when(job.ended_at));
  if (job.error_code) facts.push("Printer error "+esc(job.error_code));
  for(const [key,load] of Object.entries(job.observed_slots||{})) facts.push("Observed in use · "+slotName(key)+" · "+esc(load.name||load.material||"Unknown filament"));
  if (job.nozzle) facts.push(esc(job.nozzle)+" mm nozzle");
  if (job.channels?.length) {
    for (const c of job.channels) {
      const slot=job.mapping?.[c.id], source=slot && job.loads?.[slot];
      facts.push(chip(c.color)+"Filament "+c.id+" · "+esc(c.material)+(c.model_grams!=null?" · "+Number(c.model_grams.toFixed(2))+" g model estimate":"")+(c.grams!=null?" · "+c.grams+" g full-plate estimate":"")+
        (slot?" · "+slotName(slot)+(source?.name?" · "+esc(source.name):""):""));
    }
  } else {
    facts.push("Filament use unknown");
    for(const [slot,load] of Object.entries(job.loads||{})) {
      if(load.name || load.material) facts.push(chip(load.color)+slotName(slot)+" at first observation · "+esc(load.name || load.material));
    }
  }
  for(const change of job.load_changes||[]) {
    const slots=Object.entries(change.loads).filter(([,v])=>v.name||v.material);
    facts.push("Loads at "+when(change.at)+" · "+slots.map(([k,v])=>slotName(k)+" "+esc(v.name||v.material)).join(", "));
  }
  return '<div class="job-detail">'+facts.map(f=>"<p>"+f+"</p>").join("")+
    '<ol>'+job.events.map(e=>'<li>'+when(e.at)+' · '+esc(phases[e.state]||e.state)+'</li>').join("")+'</ol></div>';
}
function summary(job) {
  const bits = [phases[job.phase]];
  if (job.started_at && job.ended_at) bits.push(duration(Math.max(0,job.ended_at-job.started_at))+(job.partial?" observed":" elapsed"));
  else if (job.estimate_seconds && job.phase==="queued") bits.push(duration(job.estimate_seconds)+" estimated");
  else if (job.progress!=null && job.phase!=="completed") bits.push(job.progress+"%");
  if(job.remaining_minutes!=null) bits.push(duration(job.remaining_minutes*60)+" left");
  if(job.source==="External") bits.push("Started outside Lab");
  return bits.filter(Boolean).join(" · ");
}

const compatible = d => ["P1S","P2S"].includes(d.model);
const endpoint = printer => "devices/"+printer+"/queue";
function thumbnail(job) {
  return '<span class="queue-preview">'+(job.preview_url
    ? '<img src="'+esc(job.preview_url)+'" loading="lazy" decoding="async" alt="">'
    : '')+'<small'+(job.preview_url?' hidden':'')+'>Preview unavailable</small></span>';
}
function displayTime(job) {
  if(job.printed_on) return new Date(job.printed_on+"T12:00:00").toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
  return job.ended_at ? when(job.ended_at) : "";
}
function action(name,label,primary=false) {
  return '<button type="button" data-action="'+name+'" class="'+(primary?'primary':'secondary')+' device-small">'+label+'</button>';
}
function jobCard(job,group,status,head,hasCurrent) {
  const buttons=[];
  if(group==="waiting" && head && status.ready && !hasCurrent) buttons.push(action("start","Start next print",true));
  if(group==="current" && status.demo_running && ["preparing","printing","paused"].includes(job.phase)) buttons.push(action("finish","Finish demo print"));
  if(job.can_resolve) buttons.push(action("resolve","Mark start unconfirmed"));
  const extra=[];
  if(group==="waiting" && !head) extra.push(action("next","Make next"));
  if(job.has_file && job.printer_id) extra.push('<a class="plate-download" download href="/api/v1/'+endpoint(job.printer_id)+'/'+job.id+'/file">Download plate</a>');
  if(group==="waiting") extra.push(action("remove","Remove"));
  let note=summary(job);
  if(group==="waiting") note=job.estimate_seconds?duration(job.estimate_seconds)+' estimated':'Queued';
  if(group==="current" && !["live","demo"].includes(status.connection)) note+=" · Last known";
  if(job.source==="Manual") note="Manually logged";
  const time=displayTime(job);
  const setup=group==="waiting" && head && ["unpaired","offline","stale"].includes(status.connection)
    ? '<p class="job-link"><a href="#devices/'+job.printer_id+'">'+(status.connection==="unpaired"?"Connect printer":"Check printer connection")+'</a></p>' : "";
  return '<article class="job-row '+group+'-job" data-id="'+job.id+'"><details data-job="'+job.id+'"><summary>'+
    thumbnail(job)+'<span class="plate-caption"><span class="plate-printer">'+esc(job.printer_name)+'</span><strong>'+esc(job.name)+'</strong>'+
    '<small>'+esc(note)+'</small>'+(group==="current" && job.progress!=null?'<progress max="100" value="'+Number(job.progress)+'" aria-label="Print progress"></progress>':'')+'</span>'+
    (time?'<time>'+esc(time)+'</time>':'')+'</summary>'+detail(job)+setup+(extra.length?'<div class="job-actions">'+extra.join('')+'</div>':'')+
    '</details>'+(buttons.length?'<div class="job-controls">'+buttons.join('')+'</div>':'')+'</article>';
}

function addPlate(printers,selected,refresh) {
  const choices=printers.filter(compatible);
  modal("Queue sliced plate",'<form id="add-plate"><div class="dialog-body">'+
    '<label class="field">Printer<select name="printer">'+choices.map(d=>'<option value="'+d.id+'" '+(d.id===selected?'selected':'')+'>'+esc(d.name)+'</option>').join('')+'</select></label>'+
    '<label class="field">Sliced plate<input required type="file" accept=".3mf" name="plate"></label><p class="error" role="alert"></p></div>'+
    '<div class="dialog-foot"><button type="button" class="secondary" data-cancel>Cancel</button><button class="primary">Add to queue</button></div></form>');
  const form=q("#add-plate"),dialog=q("#dialog");
  q("[data-cancel]",form).onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    const file=form.elements.plate.files[0],button=q(".primary",form),error=q(".error",form);
    if(!file || button.disabled) return;
    error.textContent="";button.disabled=true;button.textContent="Adding…";
    try{
      if(file.size>96*1024*1024)throw Error("Choose a sliced 3MF up to 96 MiB.");
      const res=await fetch("/api/v1/"+endpoint(Number(form.elements.printer.value))+"?name="+encodeURIComponent(file.name),{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:file});
      const body=await res.json();if(!res.ok)throw Error(body.error||"Could not add this plate.");
      if(form.isConnected && dialog.open)dialog.close();
      notice(body.jobs.length===1?"Plate queued.":body.jobs.length+" plates queued.");await refresh();
    }catch(e){error.textContent=e.message;}finally{button.disabled=false;button.textContent="Add to queue";}
  };
}

function reviewStart(job,state,refresh) {
  const fields=job.channels.map(c=>{
    const options=Object.entries(state.loads).filter(([key,s])=>(job.channels.length===1||key!=="rear") &&
      s.material && s.material.toLowerCase()===c.material.toLowerCase() && !["empty","unavailable"].includes(s.evidence));
    const match=options.filter(([,s])=>s.color?.toLowerCase()===c.color?.toLowerCase());
    const preset=match.length===1?match[0][0]:(options.length===1?options[0][0]:"");
    const blank=options.length?"Choose source":"Load "+c.material+(job.channels.length>1?" in an AMS bay":" on this printer");
    return '<label class="field"><span>'+chip(c.color)+'Filament '+c.id+' · '+esc(c.material)+'</span><color-select><select required name="ch'+c.id+'"><option value="">'+esc(blank)+'</option>'+
      options.map(([k,s])=>'<option value="'+k+'" data-colors="'+esc(s.color || "")+'" '+(k===preset?"selected":"")+'>'+esc(slotName(k)+" · "+(s.name||s.material))+'</option>').join('')+'</select></color-select></label>';
  }).join("");
  modal("Start print",'<form class="start-plate"><div class="dialog-body"><h3>'+esc(job.name)+'</h3><p>'+esc(job.printer_name)+' · Plate '+job.plate+
    (job.nozzle?' · '+esc(job.nozzle)+' mm nozzle':'')+'</p>'+fields+'<p role="status" class="mapping-hint hint"></p><p role="alert" class="error"></p></div>'+
    '<div class="dialog-foot"><button class="secondary" type="button" data-cancel>Cancel</button><button class="primary">Bed is clear · Start print</button></div></form>');
  const form=q("form.start-plate"),dialog=q("#dialog"),submit=q(".primary",form);
  q("[data-cancel]",form).onclick=()=>dialog.close();
  function check(){
    const slots=Array.from(form.querySelectorAll("select"),s=>s.value), filled=slots.filter(Boolean);
    const duplicate=filled.length!==new Set(filled).size;
    submit.disabled=filled.length!==slots.length||duplicate;
    q(".mapping-hint",form).textContent=duplicate?"Choose a different AMS bay for each filament.":"";
  }
  form.onchange=check;check();
  form.onsubmit=async event=>{
    event.preventDefault();if(submit.disabled)return;submit.disabled=true;
    const mapping=Object.fromEntries(job.channels.map(c=>[c.id,form.elements["ch"+c.id].value]));
    try{
      await api(endpoint(job.printer_id)+"/"+job.id+"/start","POST",{version:job.version,token:state.start_token,bed_clear:true,mapping});
      if(form.isConnected && dialog.open)dialog.close();await refresh();
    }catch(e){q(".error",form).textContent=e.message;await refresh();}
  };
}

export function showPrintQueue(printers,filter) {
  const main=q("#main");
  if(filter && !printers.some(d=>d.id===filter)){
    notice("This printer is no longer in Devices.");
    location.replace("#queue");
    return;
  }
  const select='<select aria-label="Filter print queue by printer" id="queue-printer"><option value="">All printers</option>'+
    printers.map(d=>'<option value="'+d.id+'" '+(filter===d.id?'selected':'')+'>'+esc(d.name)+'</option>').join('')+'</select>';
  main.innerHTML=header("Print queue",'<div class="page-actions">'+(printers.length>1||filter?select:'')+
    (printers.some(d=>compatible(d) && (!filter||d.id===filter))?'<button class="primary" id="queue-add">Queue sliced plate</button>':'')+'</div>')+
    '<div class="studio-queue"><p class="error" role="alert"></p><div class="job-list" aria-busy="true"></div></div>';
  const root=q(".studio-queue",main),list=q(".job-list",root),error=q(".error",root), selectEl=q("#queue-printer");
  const query="print-queue"+(filter?"?printer="+filter:"");
  let data, rows=new Map(), older=[],cursor=null, loadingOlder=false, request=0, signature="",busy=false;
  if(selectEl)selectEl.onchange=()=>{location.hash=selectEl.value?"queue/"+selectEl.value:"queue";};
  root.addEventListener("error",e=>{
    if(e.target.tagName==="IMG"){e.target.hidden=true;e.target.nextElementSibling.hidden=false;}
  },true);
  function render(){
    const expanded=new Set([...list.querySelectorAll("details[open]")].map(el=>el.dataset.job));
    const focus=document.activeElement,focusedId=focus?.closest(".job-row")?.dataset.id;
    const moreFocus=focus?.id==="older-prints",focusAction=focus?.dataset.action;
    const merged=new Map(data.history.map(j=>[j.id,j]));
    for(const job of older)if(!merged.has(job.id))merged.set(job.id,job);
    const groups=[["current","Now printing",data.current],["waiting","Up next",data.queue],["history","History",[...merged.values()]]];
    rows=new Map(groups.flatMap(([, ,group])=>group.map(j=>[j.id,j])));
    const heads=new Set(),running=new Set(data.current.map(j=>j.printer_id));
    if (!rows.size) {
      list.innerHTML='<section class="queue-section"><h2>No prints yet.</h2>'+
        (!printers.length?'<a class="text-action" href="#devices">Add a printer</a>':'')+'</section>';
      return;
    }
    list.innerHTML=groups.map(([key,title,items])=>{
      const empty={current:"No prints in progress.",waiting:"No plates queued.",history:"No prints recorded yet."};
      const body=items.map(j=>{
        const first=key==="waiting" && !heads.has(j.printer_id);
        if(key==="waiting")heads.add(j.printer_id);
        return jobCard(j,key,data.status[j.printer_id]||{},first,running.has(j.printer_id));
      }).join("");
      return '<section class="queue-section"><h2>'+title+'</h2>'+(items.length?'<div class="'+key+'-jobs">'+body+'</div>':'<p class="queue-blank">'+empty[key]+'</p>')+
        (key==="history" && cursor?'<button class="secondary device-small" id="older-prints">Older prints</button>':'')+'</section>';
    }).join("");
    list.querySelectorAll("details").forEach(el=>{el.open=expanded.has(el.dataset.job);});
    if(focusedId)list.querySelector('[data-id="'+focusedId+'"] '+(focusAction?'[data-action="'+focusAction+'"]':'summary'))?.focus({preventScroll:true});
    if(moreFocus)q("#older-prints",root)?.focus({preventScroll:true});
  }
  async function refresh(){
    const n=++request;
    try{
      const next=await (await api(query)).json();
      if(!root.isConnected||n!==request)return;
      error.textContent="";list.setAttribute("aria-busy","false");
      // Keep already fetched history in sight as new prints enter the first page.
      if(older.length && data)older=[...new Map([...data.history,...older].map(j=>[j.id,j])).values()];
      data=next;
      if(!older.length)cursor=data.before;
      const key=JSON.stringify(next);if(key!==signature){signature=key;render();}
    }catch(e){if(root.isConnected && n===request){error.textContent=e.message;list.setAttribute("aria-busy","false");}}
  }
  q("#queue-add",main)?.addEventListener("click",()=>addPlate(printers,filter,refresh));
  list.onclick=async e=>{
    const b=e.target.closest("button");if(!b||busy)return;
    busy=true;b.disabled=true;error.textContent="";
    try{
      if(b.id==="older-prints" && cursor){
        loadingOlder=true;++request;
        const next=await (await api(query+(filter?"&":"?")+"before="+encodeURIComponent(cursor))).json();
        if(root.isConnected){older.push(...next.history);cursor=next.before;render();}return;
      }
      const j=rows.get(Number(b.closest(".job-row")?.dataset.id));if(!j)return;
      const path=endpoint(j.printer_id),action=b.dataset.action;
      if(action==="start"||action==="finish"){
        const state=await (await api(path)).json();if(!root.isConnected)return;
        if(action==="start"){
          if(state.queue[0]?.id!==j.id||state.current.length||!state.start_token)throw Error("The next plate or printer state changed. Review the queue again.");
          reviewStart({...j,...state.queue[0]},state,refresh);return;
        }
        if(!state.current.some(job=>job.id===j.id)||!state.demo_token)throw Error("The simulated print has changed.");
        await api(path+"/finish-demo","POST",{token:state.demo_token});
      }else await api(path+"/"+j.id+"/"+action,"POST",{version:j.version});
      await refresh();
    }catch(err){await refresh();error.textContent=err.message;}finally{busy=false;loadingOlder=false;b.disabled=false;}
  };
  async function poll(){
    if(!root.isConnected)return;
    if(!busy && !loadingOlder && !q("#dialog").open && !document.hidden) await refresh();
    if(root.isConnected)setTimeout(poll,3000);
  }
  refresh().then(()=>{if(root.isConnected)setTimeout(poll,3000);});
}
