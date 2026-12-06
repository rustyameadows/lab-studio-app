import {api, esc, modal, notice, q} from "./ui.js";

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
function row(job, actions="", inline=false) {
  return '<article class="job-row"><details data-job="'+job.id+'"><summary><span><strong>'+esc(job.name)+'</strong><small>'+
    esc(summary(job))+'</small></span></summary>'+detail(job)+(actions && !inline?'<div class="job-actions">'+actions+'</div>':'')+'</details>'+(actions && inline?'<div class="job-actions">'+actions+'</div>':'')+'</article>';
}
function button(action,label,primary=false) {
  return '<button type="button" class="'+(primary?"primary":"secondary")+' device-small" data-job-action="'+action+'">'+label+'</button>';
}
export function printQueue(device, back) {
  const endpoint="devices/"+device.id+"/queue";
  modal(device.name+' · Print queue','<div class="dialog-body print-queue"><div class="queue-upload">'+
    '<button type="button" class="secondary" data-add>Queue sliced plate</button>'+
    '<input type="file" accept=".3mf" hidden></div><p role="alert" class="error"></p><div class="job-list" aria-live="off"></div></div>'+
    '<div class="dialog-foot"><button class="secondary" data-queue-back>Back to printer</button></div>');
  const root=q(".print-queue"), list=q(".job-list",root), error=q(".error",root), upload=q("input",root);
  let state, review=null, busy=false, timer, fingerprint, older=[], moreOlder=false;
  const connected=()=>root.isConnected && q("#dialog").open;
  function render() {
    if (!connected()) return;
    const expanded = new Set([...list.querySelectorAll("details[open]")].map(e=>e.dataset.job));
    const focus = document.activeElement?.dataset.jobAction;
    const history=[...state.history,...older].filter((j,i,arr)=>arr.findIndex(k=>k.id===j.id)===i);
    const first=state.queue[0];
    const active=state.current.map(j=>row(j,
      (state.demo_token?button("finish","Finish demo print"):"")+
      (j.can_resolve ? button("resolve-"+j.id,"Mark start unconfirmed"):""), true)).join("");
    const upcoming=state.queue.map((j,i)=>row(j,
      (i?button("next-"+j.id,"Make next"):"")+(j.has_file?'<a href="/api/v1/'+endpoint+'/'+j.id+'/file" download>Download plate</a>':"")+
      button("remove-"+j.id,"Remove"))).join("");
    list.innerHTML='<section><h3>Now printing</h3>'+((active && !["live","demo"].includes(state.connection))?'<p>Last known activity · '+esc(state.connection)+'</p>':'')+(active||'<p>'+esc(["demo","live"].includes(state.connection)?({IDLE:"Idle",FINISH:"Ready for next plate",FAILED:"Printer reported a failure"}[state.printer_state] || "Waiting for printer status"):state.connection==="unpaired"?"Printer not connected":"Printer "+state.connection)+'</p>')+'</section>'+
      '<section><div class="job-heading"><h3>Up next</h3>'+(first && !active && state.start_token ? button("review","Start next print",true):"")+'</div>'+
      (upcoming||'<p>No queued plates.</p>')+(first && !active && !state.start_token?'<p class="hint">'+esc(state.connection==="live" && !state.dispatch?"Enable queued starts in Connection settings, or download the plate for Bambu Studio.":"Waiting for a ready printer.")+'</p>':"")+
      '</section><section><h3>History</h3>'+(history.map(j=>row(j)).join("")||'<p>No observed prints yet.</p>')+
      ((!older.length ? state.more : moreOlder) ? button("more","Older prints"):"")+'</section>';
    list.querySelectorAll('details').forEach(e=>{e.open=expanded.has(e.dataset.job)});
    if(focus) [...list.querySelectorAll('button')].find(b=>b.dataset.jobAction===focus)?.focus({preventScroll:true});
  }
  function update(next) {
    state=next;
    const signature=JSON.stringify(next);
    if (!review && signature!==fingerprint) {fingerprint=signature;render();}
  }
  async function refresh() { update(await (await api(endpoint)).json()); }
  async function poll() {
    if(!connected()) return;
    if(!review && !busy) try {await refresh();} catch(e){error.textContent=e.message;}
    if(connected()) timer=setTimeout(poll,3000);
  }
  function cleanup(){clearTimeout(timer);q("#dialog").removeEventListener("close",cleanup);}
  q("#dialog").addEventListener("close",cleanup,{once:true});
  const footerBack=q("[data-queue-back]");
  function leaveReview(){review=null;fingerprint=null;q(".queue-upload",root).hidden=false;footerBack.textContent="Back to printer";render();}
  footerBack.onclick=()=>{if(review && !busy){leaveReview();return;}if(!busy){cleanup();back();}};
  q("[data-add]",root).onclick=()=>upload.click();
  upload.onchange=async()=>{
    const file=upload.files[0]; if(!file||busy)return;
    const add=q("[data-add]",root);busy=true;add.disabled=true;error.textContent="";
    try {
      if(file.size>96*1024*1024)throw Error("Choose a sliced 3MF up to 96 MiB.");
      const res=await fetch("/api/v1/"+endpoint+"?name="+encodeURIComponent(file.name),{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:file});
      const data=await res.json();if(!res.ok)throw Error(data.error);
      notice(data.jobs.length===1?"Plate queued.":data.jobs.length+" plates queued.");await refresh();
    } catch(e){error.textContent=e.message;} finally {busy=false;add.disabled=false;upload.value="";}
  };
  function confirmStart() {
    const job=state.queue[0];
    review={job, token:state.start_token};q(".queue-upload",root).hidden=true;footerBack.textContent="Back to queue";
    const fields=job.channels.map(c=>{
      const options=Object.entries(state.loads).filter(([key,s])=>(job.channels.length===1||key!=="rear") &&
        s.material && s.material.toLowerCase()===c.material.toLowerCase() && !["empty","unavailable"].includes(s.evidence));
      const best=options.filter(([,s])=>s.color?.toLowerCase()===c.color?.toLowerCase());
      const preset=best.length===1?best[0][0]:(options.length===1?options[0][0]:"");
      const prompt=options.length ? "Choose source" : (job.channels.length>1 ? "Load "+c.material+" in an AMS bay" : "Load "+c.material+" on this printer");
      return '<label class="field"><span>'+chip(c.color)+'Filament '+c.id+' · '+esc(c.material)+'</span><select required name="ch'+c.id+'">'+
        '<option value="">'+esc(prompt)+'</option>'+options.map(([k,s])=>'<option value="'+k+'" '+(k===preset?"selected":"")+'>'+slotName(k)+' · '+esc(s.name||s.material)+'</option>').join("")+'</select></label>';
    }).join("");
    list.innerHTML='<form class="start-plate"><h3>'+esc(job.name)+'</h3><p>'+esc(job.model)+(job.nozzle?' · '+esc(job.nozzle)+' mm nozzle':'')+' · Plate '+job.plate+
      '</p>'+fields+'<p class="mapping-hint hint" aria-live="polite"></p><div class="start-actions"><button class="primary" type="submit">Bed is clear · Start print</button></div></form>';
    const form=q("form",list);
    const submit=form.querySelector('[type="submit"]');
    function checkMapping(){
      const slots=Array.from(form.querySelectorAll("select"),field=>field.value);
      const duplicate=slots.filter(Boolean).length!==new Set(slots.filter(Boolean)).size;
      submit.disabled=!slots.every(Boolean) || duplicate;
      q(".mapping-hint",form).textContent=duplicate ? "Choose a different AMS bay for each filament." : "";
    }
    form.onchange=checkMapping;
    checkMapping();
    form.onsubmit=async e=>{
      e.preventDefault();if(busy)return;
      const form=e.currentTarget, mapping=Object.fromEntries(job.channels.map(c=>[c.id,form.elements["ch"+c.id].value]));
      const data={version:job.version,token:review.token,mapping,bed_clear:true};
      busy=true;form.querySelector('[type="submit"]').disabled=true;error.textContent="";
      try {const next=await (await api(endpoint+"/"+job.id+"/start","POST",data)).json();leaveReview();update(next);}
      catch(err){error.textContent=err.message;leaveReview();await refresh().catch(()=>{});}
      finally{busy=false;}
    };
  }
  list.onclick=async event=>{
    const b=event.target.closest("[data-job-action]");if(!b||busy)return;
    const [action,id]=b.dataset.jobAction.split("-");error.textContent="";
    if(action==="review"){confirmStart();return;}
    busy=true;b.disabled=true;
    try {
      if(action==="more"){
        const last=older.at(-1)||state.history.at(-1);
        const next=await (await api(endpoint+"?before="+last.id)).json();
        older.push(...next.history);moreOlder=next.more;
        render();return;
      }
      if(action==="finish"){update(await (await api(endpoint+"/finish-demo","POST",{token:state.demo_token})).json());return;}
      const job=[...state.queue,...state.current].find(j=>j.id===Number(id));
      update(await (await api(endpoint+"/"+id+"/"+action,"POST",{version:job.version})).json());
    }catch(e){error.textContent=e.message;await refresh().catch(()=>{});}finally{busy=false;b.disabled=false;}
  };
  poll();
}
