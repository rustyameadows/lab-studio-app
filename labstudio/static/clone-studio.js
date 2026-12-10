import { api, esc, q } from "./ui.js";
import { sliceRenderer, decodeSlice } from "./slice-renderer.js";
import { receiverSetup, receiverSetupForm, receiverLedger, setupIssue, setupRequest } from "./clone-receivers.js";
import { preferredPlans } from "./slice-insights.js";

const steps = ["Analysis", "Receivers", "Transitions", "Material balance", "Print plate"];
const titles = ["How much can you reclaim?", "Place the receivers", "Follow the color changes", "Balance the material", "Verify the print plate"];
const volume = n => Number.isFinite(n) ? Math.round(n).toLocaleString() + " mm³" : "—";
const grams = n => Number.isFinite(n) ? n.toFixed(2) + " g" : "—";
const pct = n => n > 0 && n < .0005 ? "<0.1%" : n > .9995 && n < 1 ? ">99.9%" : Number((100*Math.max(0, Math.min(1,n))).toFixed(1)) + "%";
const number = n => Number(n.toFixed(2)).toLocaleString();
const color = v => /^#[a-f\d]{6}$/i.test(v || "") ? v : "#aaa";
const metric = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
const chip = c => `<span class="cl-chip"><i style="background:${color(c?.color)}"></i>${esc(c?.name || c?.material || "Filament")}</span>`;
const call = (step, body) => api("design/clones/" + step, "POST", body);
const labels = ["Choose receivers", "Inspect transitions", "Review material balance", "Verify plate", "Download print plate"];

function modelPreview(stage, study) {
  let yaw = -.62, tilt = .38, renderer, last;
  const { layers, bounds } = study.meta, h = layers.at(-1).z;
  function draw() {
    if (!renderer || !stage.isConnected) return;
    const w = stage.clientWidth, height = stage.clientHeight;
    const s = Math.sin(yaw), c = Math.cos(yaw), t = Math.sin(tilt), u = Math.cos(tilt);
    const span = Math.hypot(bounds[2]-bounds[0], bounds[3]-bounds[1]);
    const scale = .83 * Math.min(w / span, height / (h*Math.abs(u) + span*Math.abs(t)));
    renderer.draw({right:[c,s,0], up:[-s*t,c*t,u], eye:[s*u,-c*u,t], width:w, height, scale, zoom:1},
      layers.length-1, layers.at(-1).end, false, h);
  }
  renderer = sliceRenderer(stage, draw);
  renderer.load(study);
  const resize = new ResizeObserver(draw);
  resize.observe(stage);
  stage.onpointerdown = e => { last = [e.clientX,e.clientY]; stage.setPointerCapture(e.pointerId); };
  stage.onpointermove = e => {
    if (!last) return;
    yaw += (e.clientX-last[0])*.012;
    tilt = Math.max(-1.5, Math.min(1.5, tilt + (e.clientY-last[1])*.012));
    last = [e.clientX,e.clientY];
    draw();
  };
  stage.onlostpointercapture = () => { last = null; };
  stage.onkeydown = e => {
    if (!e.key.startsWith("Arrow")) return;
    e.preventDefault();
    yaw += e.key === "ArrowLeft" ? -.16 : e.key === "ArrowRight" ? .16 : 0;
    tilt += e.key === "ArrowUp" ? .12 : e.key === "ArrowDown" ? -.12 : 0;
    draw();
  };
  draw();
  return () => { resize.disconnect(); renderer.dispose(); };
}

function bedMap(plan, selected, startedIds) {
  const rectangle = (box, role, label, index) => {
    const [x,y,r,t] = box;
    return `<g class="cl-box-${role}"><rect x="${x}" y="${256-t}" width="${r-x}" height="${t-y}"/><title>${esc(label)}</title>${index && r-x>8 && t-y>8 ? `<text x="${(x+r)/2}" y="${256-(t+y)/2}" dy=".35em" text-anchor="middle">${index}</text>` : ""}</g>`;
  };
  const objects = plan.objects.map(o => rectangle(o.bbox, o.name === "wipe_tower" ? "tower" : "display", o.name));
  const laneTop = 256 - (8 + plan.usableDepth);
  const clones = plan.slots.map(([dx,dy], i) => {
    const piece = plan.receivers?.[i];
    const b = (piece?.bounds || plan.bounds).map((v,k) => v + (k%2 ? dy : dx));
    const active = startedIds ? startedIds.includes(i+1) : i < selected;
    return rectangle(b, active ? "receiver" : "empty", piece?.name || "Receiver " + (i+1), piece ? i+1 : null);
  });
  return `<figure class="cl-bed"><header><b>Plate layout</b><span>Top view · 256 × 256 mm</span></header><svg viewBox="-6 -6 268 268" role="img" aria-label="Top view of the P2S plate showing the display, prime tower and ${selected} selected receivers">
    <defs><pattern id="cl-grid" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0V16" fill="none" stroke="#d5d8d4" stroke-width=".7"/></pattern></defs>
    <rect width="256" height="256" fill="#f8f9f6" stroke="#87918b"/><rect width="256" height="256" fill="url(#cl-grid)"/>
    <rect x="8" y="${laneTop}" width="240" height="${plan.usableDepth}" fill="#7a9a7a" fill-opacity=".1" stroke="#738c75" stroke-width=".7" stroke-dasharray="3 2"><title>Front area for receivers</title></rect>
    ${objects.join("")}${clones.join("")}</svg><figcaption><span><i class="cl-display"></i>Display</span><span><i class="cl-tower"></i>Prime tower</span><span><i class="cl-receiver"></i>Receiver</span></figcaption></figure>`;
}

function receiverList(receivers, value, include = () => true, decoration = () => "") {
  return `<ul class="cl-piece-list">${receivers.map((receiver,index) => include(index)
    ? `<li><span><small class="cl-piece-index">${index+1}</small>${esc(receiver.name)}${decoration(receiver)}</span><b>${esc(value(receiver,index))}</b></li>` : "").join("")}</ul>`;
}

function comparisonView(session, time) {
  const p = session.plan;
  if (!p?.comparison_options?.length) return "";
  const done = session.compared || [], button = session.comparing ? "Stop comparison" :
    done.length < p.comparison_options.length ? (done.length ? "Continue comparison" : "Compare strategies") : "";
  const retry = !button && done.some(r => r.error);
  const action = button || retry ? `<button type="button" class="secondary" data-compare>${button || "Retry unavailable strategies"}</button>` : "";
  if (!done.length) return action + (session.comparing ? '<p role="status">Checking receiver toolpaths…</p>' : "");
  const passed = done.filter(r => !r.error);
  const {fastest, leastFlush} = preferredPlans(p, passed);
  const signedTime = delta => delta ? (delta < 0 ? "−" : "+") + time(Math.abs(delta)) : "0 min";
  const reports = done.map((r,i) => {
    const label = r.count + (r.count===1 ? " receiver" : " receivers") + (r.finish ? " · fresh top-up" : " · transitions only");
    if (r.error) return `<details><summary>${label} · unavailable</summary><p>${esc(r.error)}</p></details>`;
    return `<details><summary>${label}</summary>
      <p>${r.completed} complete · ${r.started-r.completed} partial. ${grams(r.grams)} total (+${grams(r.netGrams)}), ${time(r.seconds)} (${signedTime(r.deltaSeconds)}), ${r.changes} tool change${r.changes===1?"":"s"}.</p>
      <p>${volume(r.recovered)} routed to receivers · ${volume(r.remaining)} programmed chute flush · ${grams(r.freshGrams)} fresh top-up.</p>
      <button type="button" class="text-button" data-use-comparison="${i}">Review this plan →</button></details>`;
  }).join("");
  const stock = passed.find(r => Number.isFinite(r.stockGrams))?.stockGrams;
  return `<section class="cl-strategies"><h3>Strategy comparison</h3>
    <p><b>Display quality</b> · Stock keeps the original color-change sequence and prime tower. ${Number.isFinite(stock)?grams(stock)+" · ":""}${time(p.seconds)}.</p>
    ${passed.length && fastest ? `<p><b>Shortest estimate</b> · ${esc(fastest.label)} at ${time(fastest.seconds)}.</p>` : ""}
    ${passed.length && leastFlush ? `<p><b>Least chute flush</b> · ${esc(leastFlush.label)} leaves ${volume(leastFlush.remaining)} programmed for the chute.</p>` : ""}
    ${reports}${action}<small>Local toolpath estimates. Receiver colors can mix. Initial loading and physical color quality require a printer check.</small></section>`;
}

export function cloneStudio(workspace, printTime, catalog = {objects:[], designs:[]}) {
  const entry = q(".clone-entry", workspace);
  let session, dialog, previewDispose;
  function repaint() {
    if (dialog?.open) render();
  }
  function close() {
    if (!dialog) return;
    if (session) { session.compareRun = (session.compareRun || 0) + 1; session.comparing = false; }
    const el = dialog;
    dialog = null;
    previewDispose?.(); previewDispose = null;
    el.close(); el.remove();
    entry.focus();
  }
  async function analyze(s) {
    s.pending = s.setup.mode === "matching" ? "Slicing the display and a matching receiver…" : "Slicing the display and measuring the receiver paths…";
    s.error = "";
    repaint();
    try {
      s.plan = await (await call("analyze", {...s.recipe, ...setupRequest(s.setup)})).json();
      s.compared = [];
      s.count = s.plan.receivers?.length ?? (s.plan.slots.length ? 1 : 0);
    } catch (e) { s.error = e.message; }
    finally { s.pending = ""; if (session === s) repaint(); }
  }
  async function compare(s) {
    const run = (s.compareRun || 0) + 1;
    s.compareRun = run;
    if (s.comparing) { s.comparing=false; repaint(); return; }
    if (s.compared.length === s.plan.comparison_options.length) s.compared = [];
    s.comparing = true; repaint();
    for (let i=s.compared.length; i<s.plan.comparison_options.length; i++) {
      let result;
      try { result = await (await call("compare", {id:s.plan.id,option:i})).json(); }
      catch (error) { result = {...s.plan.comparison_options[i],error:error.message}; }
      if (s.compareRun !== run) return;
      s.compared.push(result); repaint();
    }
    s.comparing = false; repaint();
  }
  async function verify(s) {
    s.step = s.visited = 4;
    s.pending = "Generating toolpaths and checking the exported extrusion…";
    s.error = ""; s.result = null;
    repaint();
    try {
      s.result = await (await call("verify", {id:s.plan.id, count:s.count, finish:s.finish})).json();
      const firstId = s.result.receiverIds?.[0] ?? (s.result.started ? 1 : null);
      s.view = firstId ? "model" : "bed";
      if (firstId) await loadReceiver(s,firstId);
    } catch (e) { s.error = e.message; }
    finally { s.pending = ""; if (session === s) repaint(); }
  }
  async function loadReceiver(s,index) {
    const result = s.result;
    s.previewIndex = index; s.receiver = null; s.previewError = "";
    if (!s.pending) repaint();
    try {
      const res = await call("view", {id:s.plan.id, ticket:result.ticket, receiver:index});
      const data = decodeSlice(await res.arrayBuffer());
      if (s.result === result && index === s.previewIndex) s.receiver = data;
    } catch(e) {
      if (s.result === result && index === s.previewIndex) s.previewError = e.message;
    } finally { if (session === s && !s.pending) repaint(); }
  }
  async function download(s) {
    s.error = ""; s.pending = "Preparing the download…"; repaint();
    try {
      const res = await call("download", {id:s.plan.id, ticket:s.result.ticket});
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] || "clone-plate.gcode.3mf";
      a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      s.downloaded = true;
    } catch (e) { s.error = e.message; }
    finally { s.pending = ""; if (session === s) repaint(); }
  }
  function change(s, keepInput = false) {
    s.result = s.receiver = null; s.downloaded = false; s.error = ""; s.visited = Math.min(3, s.visited);
    if (keepInput) render(true); else repaint();
  }
  function open(study, recipe, constraint) {
    const key = JSON.stringify([recipe, constraint]);
    if (session?.key !== key || session.study !== study) {
      session = {key, study, recipe, constraint, step:0, visited:0, count:1, finish:false, event:0,
        error:"", pending:"", plan:null, result:null, setup:receiverSetup(recipe,catalog)};
    }
    dialog = document.createElement("dialog");
    dialog.className = "clone-studio"; dialog.setAttribute("aria-labelledby","cl-title");
    document.body.append(dialog); dialog.showModal();
    dialog.oncancel = e => { e.preventDefault(); close(); };
    if (!session.plan && !session.pending && !constraint && !setupIssue(session.setup)) analyze(session);
    else render();
  }
  function go(step) {
    if (session.comparing) { session.compareRun++; session.comparing=false; }
    session.step = step;
    session.visited = Math.max(step, session.visited);
    session.error = "";
    repaint();
    q("#cl-title", dialog)?.focus({preventScroll:true});
  }
  function bindSetup(s) {
    const setup = s.setup;
    function invalidate() {
      s.visited=0; s.event=0; s.plan=null; s.result=null; s.receiver=null;
      s.error=""; s.compared=[]; s.downloaded=false; s.finish=false;
    }
    function changed(selector) {
      invalidate();
      repaint();
      q(selector,dialog)?.focus({preventScroll:true});
    }
    const geometry=q("#cl-geometry",dialog);
    geometry.onchange=()=>{setup.mode=geometry.value; changed("#cl-geometry");};
    const allocation=q("#cl-allocation",dialog);
    if(allocation) allocation.onchange=()=>{setup.allocation=allocation.value; changed("#cl-allocation");};
    for (const [attribute,key] of [["object-key","key"],["object-tool","tool"]])
      dialog.querySelectorAll(`[data-${attribute}]`).forEach(el=>{
        const index=+el.getAttribute("data-"+attribute);
        el.onchange=()=>{
          setup.rows[index][key]=el.value;
          changed(`[data-${attribute}="${index}"]`);
        };
      });
    dialog.querySelectorAll("[data-object-count]").forEach(el => {
      el.oninput = () => {
        setup.rows[Number(el.dataset.objectCount)].count = el.validity.valid ? el.valueAsNumber : null;
        invalidate();
        q(".cl-analysis-summary",dialog).replaceChildren();
        const issue = setupIssue(setup), next = q(".cl-next",dialog);
        next.textContent = "Analyze receivers →";
        next.disabled = !!issue;
        next.onclick = () => analyze(s);
        q(".cl-status",dialog).textContent = issue;
        dialog.querySelectorAll("[data-step]").forEach(b => { b.disabled = Number(b.dataset.step)>0; });
      };
    });
    dialog.querySelectorAll("[data-remove-object]").forEach(el=>el.onclick=()=>{
      setup.rows.splice(+el.dataset.removeObject,1);
      changed("[data-add-object]");
    });
    const add=q("[data-add-object]",dialog);
    if(add) add.onclick=()=>{
      const form=catalog.objects.find(o=>!setup.rows.some(r=>r.key==="form/"+o.key)) || catalog.objects[0];
      setup.rows.push({key:"form/"+form.key,count:1,tool:""});
      changed(`[data-object-key="${setup.rows.length-1}"]`);
    };
  }
  function render(scrubbing = false) {
    const s = session, p = s.plan, step = s.step, result = s.result;
    const displayPreview = step === 0 && q(".cl-analysis-summary", dialog) && q(".cl-scene", dialog);
    if (!displayPreview) { previewDispose?.(); previewDispose = null; }
    const meta = s.study.meta, use = p?.use || meta.breakdown.use;
    const name = s.recipe.name || q("#design-title", workspace).textContent;
    const channel = id => (p?.channels || meta.channels).find(c => c.id === id);
    const mixed = !!p?.receivers;
    const events = p?.slots.length && s.count ? receiverLedger(p, s.count, s.finish) : [];
    const selected = events[s.event];
    const sum = key => events.reduce((a,b) => a + b[key], 0);
    const weight = key => events.reduce((a,e) => a + e[key]*p.density[e.to-1]/1000, 0);
    const measured = (vol,g) => volume(vol) + (Number.isFinite(g) ? " · "+grams(g) : "");
    const ok = Boolean(p?.slots.length && p.available > 0);
    const issue = setupIssue(s.setup);
    const hint = s.constraint || issue || (p && !ok ? (!p.available ? "This slice has no color-change flush to reclaim." : p.layoutReason) : "");
    const channels = (p?.channels || meta.channels).map(chip).join("");
    const totalCapacity = p?.totalCapacity ?? ((p?.capacity || 0)*s.count);
    const fill = totalCapacity ? Math.min(1,sum("take") / totalCapacity) : 0;
    const capacityCount = p ? Math.ceil(p.available / p.capacity) : 0;
    const suggested = p ? Math.min(capacityCount, p.slots.length) : 0;
    let content = "";
    if (step === 0) {
      const fraction = p ? p.available / p.capacity : null;
      const analysis = !p ? "" : mixed
        ? `<h3>Receiver set</h3><strong class="cl-hero">${p.receivers.length} <small>pieces</small></strong>
          ${p.slots.length ? `<p>${p.full} of ${p.receivers.length} can finish on transition material alone.</p>` : ""}
          <dl class="cl-metrics">${metric("Programmed flush",measured(p.available,use.purge?.grams))}${metric("Capacity of the set",volume(totalCapacity))}
          ${metric("Routed to receivers",p.slots.length ? volume(sum("take")) : "No verified layout")}
          ${metric("Prime tower",grams(use.tower?.grams))}</dl>`
        : `<h3>Clones from transition material</h3><strong class="cl-hero">${p.full} <small>whole ${p.full === 1 ? "clone" : "clones"}</small></strong>
          <p>${fraction < 1 ? "The available flush fills " + pct(fraction) + " of one receiver." : pct(fraction-p.full) + " of another receiver can be printed from the remaining material."}</p>
          <dl class="cl-metrics">${metric("Color-change flush",measured(p.available,use.purge?.grams))}${metric("One matching receiver",volume(p.capacity))}${metric("Prime tower",grams(use.tower?.grams))}${metric("Fit on this plate",p.slots.length+(p.slots.length===1?" clone":" clones"))}</dl>`;
      content = `<div class="cl-model-frame"><div class="cl-scene" role="group" tabindex="0" aria-label="Sliced display model. Drag or use arrow keys to rotate."></div>
        <div class="cl-figure-caption"><b>${esc(name)}</b><span>${meta.layers.length} layers</span></div></div>
        <section class="cl-reading">${receiverSetupForm(s.setup,catalog,meta.channels,!!s.pending || s.comparing || !!s.constraint)}
        <div class="cl-analysis-summary">${analysis}${comparisonView(s,printTime)}</div><div class="cl-chips">${channels}</div></section>`;
    } else if (step === 1) {
      content = mixed ? `${bedMap(p,s.count)}<section class="cl-reading">
        <h3>Receivers on this plate</h3>
        ${receiverList(p.receivers, r => volume(r.capacity), () => true,
          r => p.allocation === "complementary" ? `<i class="cl-preferred" style="background:${color(channel(r.preferred_tool)?.color)}" title="Preferred filament · ${esc(channel(r.preferred_tool)?.name)}"></i>` : "")}
        <dl class="cl-metrics">${metric("Receiver capacity",volume(totalCapacity))}${metric("Programmed flush",volume(p.available))}
        ${metric("Gap between receivers",number(p.receiverGap)+" mm")}${metric("Gap to display and tower","at least "+number(p.clearance)+" mm")}</dl>
        <button type="button" class="secondary" data-edit-setup>Change receiver set</button>
        </section>` : `${bedMap(p,s.count)}<section class="cl-reading"><h3>Matching copies of ${esc(name)}</h3>
        <p>Each color change is shared equally. Every receiver gets its share before the display resumes, and they rise one layer at a time.</p>
        <label for="cl-count">Receivers on this plate</label><div class="cl-counter"><button data-count="-1" aria-label="Remove a receiver" ${s.count<=1?"disabled":""}>−</button><input id="cl-count" type="number" required min="1" max="${p.slots.length}" step="1" value="${s.count}"><button data-count="1" aria-label="Add a receiver" ${s.count>=p.slots.length?"disabled":""}>+</button></div>
        <button type="button" class="text-button" data-suggested ${suggested===s.count?"hidden":""}>${suggested===capacityCount ? "Capture all purge in "+suggested+(suggested===1?" clone":" clones") : "Use all "+suggested+" positions"}</button>
        <dl class="cl-metrics">${metric("Receiver capacity",volume(s.count*p.capacity))}${metric("Material available",volume(p.available))}${metric("Fit on this layout",p.rows+" rows × "+p.columns+" positions")}${metric("Gap between receivers",number(p.receiverGap)+" mm")}${metric("Gap to display and tower","at least "+number(p.clearance)+" mm")}</dl>
        <p>Transition material fills <b>${pct(fill)} of each selected receiver</b>. The rear gap leaves room for the printhead when the display and receivers are at different heights.</p></section>`;
    } else if (step === 2) {
      const stride = Math.max(1, Math.ceil(events.length/120));
      const bars = [];
      const max = events.reduce((m,e) => Math.max(m,e.volume),1);
      for (let i=0; i<events.length; i+=stride) {
        const sample = events.slice(i,i+stride).reduce((best,e) => e.volume > best.volume ? e : best);
        const active = i<=s.event && s.event<i+stride;
        bars.push(`<i style="height:${Math.max(3,100*sample.volume/max)}%;background:${color(channel(active?selected.to:sample.to)?.color)}" class="${active?"current":""}"></i>`);
      }
      const destinations = mixed ? metric("Routed to the set",volume(selected.take)) : metric(s.count===1 ? "Into receiver" : "Into each of "+s.count+" receivers",volume(selected.take/s.count));
      const heights = selected.receiverZRange;
      const receiverLayers = heights?.length ? metric("Receiver layer height (Z)", heights[0] === heights[1]
        ? number(heights[0])+" mm" : number(heights[0])+"–"+number(heights[1])+" mm") : "";
      content = `<section class="cl-timeline"><h3>Flush volume by change</h3><div class="cl-bars" aria-hidden="true">${bars.join("")}</div>
        <div class="cl-axis"><span>First change</span>${stride>1?`<span>Peak per ${stride} changes</span>`:""}<span>Last change</span></div><label for="cl-event">Inspect change</label>
        <div class="cl-scrub"><button data-event="-1" aria-label="Previous change" ${s.event===0?"disabled":""}>←</button><input type="range" min="1" max="${events.length}" value="${s.event+1}" id="cl-event"><button data-event="1" aria-label="Next change" ${s.event===events.length-1?"disabled":""}>→</button></div></section>
        <section class="cl-reading"><h3>Change ${s.event+1} <small>of ${events.length}</small></h3><div class="cl-pair">${chip(channel(selected.from))}<span>→</span>${chip(channel(selected.to))}</div>
        <dl class="cl-metrics">${metric("Display layer",selected.layer+" · "+number(selected.z)+" mm")}${Number.isFinite(selected.stockElapsedSeconds) ? metric("Time into stock print",printTime(selected.stockElapsedSeconds)) : ""}${receiverLayers}${metric("Programmed flush",volume(selected.volume))}${destinations}${metric("Programmed for chute",volume(selected.left))}</dl>
        ${mixed ? receiverList(p.receivers, (r,i) => volume(selected.shares[i]), i => selected.shares[i]>0) : ""}
        <p>The prime tower runs first. ${!mixed || p.allocation==="balanced" ? "The receivers share the remaining transition before the display continues." : "The order favors receivers assigned to the outgoing color, then the incoming color."}</p></section>`;
    } else if (step === 3) {
      const amount = sum("take"), fresh = sum("fresh"), left = sum("left");
      content = `<section class="cl-balance"><h3>Receiver fill</h3>${Array.from({length:s.count},(_,i)=>{
        const stored = mixed ? Math.min(1,events.reduce((total,e)=>total+e.shares[i],0)/p.receivers[i].capacity) : fill;
        const topped = s.finish ? 1-stored : 0;
        return `<div class="cl-fill"><span>${mixed ? esc(p.receivers[i].name) : "Receiver "+(i+1)} <b>${pct(stored+topped)}</b></span><div><i style="width:${100*stored}%"></i><i style="width:${100*topped}%"></i></div></div>`;
      }).join("")}<div class="cl-key"><span><i class="cl-receiver"></i>Transition</span><span><i class="cl-fresh"></i>Fresh</span></div></section>
      <section class="cl-reading"><h3>When transition material runs out</h3>
        <fieldset class="cl-policies"><legend class="sr-only">Receiver completion</legend>
        <label><input type="radio" name="cl-policy" value="stop" ${s.finish?"":"checked"}>Stop at the last transition</label>
        <label><input type="radio" name="cl-policy" value="finish" ${s.finish?"checked":""}>Finish receivers with fresh filament</label></fieldset>
        <dl class="cl-metrics">${metric("Routed to receivers",volume(amount)+" · "+grams(weight("take")))}${metric("Fresh top-up",volume(fresh)+" · "+grams(weight("fresh")))}${metric("Remaining chute flush",volume(left)+" · "+grams(weight("left")))}${metric("Prime tower",grams(use.tower?.grams))}</dl></section>`;
    } else {
      const ids = result?.receiverIds ?? Array.from({length:result?.started||0}, (_,i)=>i+1);
      const renderSwitch = result ? `<div class="cl-view-tabs" role="group" aria-label="Verified plate view"><button data-view="model" aria-pressed="${s.view==="model"}"${!result.started ? " disabled" : ""}>Receiver preview</button><button data-view="bed" aria-pressed="${s.view==="bed"}">Plate layout</button></div>` : "";
      const receiverModel = `<div class="cl-model-frame"><div class="cl-scene" role="group" tabindex="0" aria-label="Exported receiver toolpaths. Drag or use arrow keys to rotate.">${s.receiver?"":esc(s.previewError||"Loading receiver toolpaths…")}</div><div class="cl-figure-caption"><label for="cl-receiver">Printed toolpaths</label><select id="cl-receiver" aria-label="Preview receiver">${ids.map(id=>`<option value="${id}" ${s.previewIndex===id?"selected":""}>${esc(p.receivers?.[id-1]?.name || "Receiver "+id)}</option>`).join("")}</select></div></div>`;
      content = `<div>${renderSwitch}${result && s.view==="model" ? receiverModel : bedMap(p,result?.started??s.count,result?.receiverIds)}</div><section class="cl-reading"><h3>${result?"Ready for Bambu Studio":"Checking the plate"}</h3>
        ${result ? `<p>${result.completed} complete · ${result.started-result.completed} partial${s.count>result.started ? " · "+(s.count-result.started)+" unstarted" : ""}. Open the download directly in Bambu Studio’s Preview.</p>
          <table class="cl-compare"><caption class="sr-only">Stock and routed plate estimates</caption><thead><tr><th>Estimate</th><th>Stock</th><th>With receivers</th></tr></thead><tbody>
          ${[["Print time",printTime(p.seconds),printTime(result.seconds)],["Total filament",grams(result.stockGrams),grams(result.grams)],["Chute flush",grams(use.purge?.grams),grams(weight("left"))],["Into receivers",grams(0),grams(weight("take"))],["Fresh top-up",grams(0),grams(result.freshGrams)]].map(row=>"<tr>"+row.map((v,i)=>i?"<td>"+v+"</td>":"<th>"+v+"</th>").join("")+"</tr>").join("")}</tbody></table>
          ${result.pieces?.length ? `<details class="cl-piece-results"><summary>Filament by piece</summary>
            <p>Bars show extrusion by active filament. Blending inside the nozzle changes the printed color.</p>
            ${receiverList(result.pieces, r=>r.complete ? "Complete" : pct(r.deposited/r.capacity)+" filled", () => true, r => {
              const parts = Object.entries(r.byTool || {}).filter(([,v])=>v>0);
              return `<span class="cl-piece-colors">${parts.map(([id,v])=>{
                const c=channel(+id);
                const label=(c?.name || "Filament "+id)+" · "+volume(v);
                return `<i style="background:${color(c?.color)};flex-grow:${v}" title="${esc(label)}"><span class="sr-only">${esc(label)}</span></i>`;
              }).join("")}</span>`;
            })}</details>` : ""}
          <p>Both columns use the same display placement and prime tower. Time includes estimated receiver travel. Initial loading is outside the recovery budget.</p>` : "<p>Lab checks the exported extrusion for each receiver against the transition budget.</p>"}</section>`;
    }
    if (scrubbing) {
      // Update the readouts around the active input so its caret or drag survives.
      const view = document.createElement("template");
      view.innerHTML = content;
      if (step===1) {
        for (const selector of [".cl-bed",".cl-metrics",".cl-reading p:last-child"])
          q(selector,dialog).replaceWith(q(selector,view.content));
        q("[data-suggested]",dialog).hidden = suggested===s.count;
        for (const b of dialog.querySelectorAll("[data-count]"))
          b.disabled = +b.dataset.count<0 ? s.count<=1 : s.count>=p.slots.length;
        for (const b of dialog.querySelectorAll("[data-step]")) b.disabled = +b.dataset.step>s.visited;
        q(".cl-next",dialog).disabled = false;
        return;
      }
      q(".cl-reading",dialog).replaceWith(q(".cl-reading",view.content));
      q(".cl-bars",dialog).replaceChildren(...q(".cl-bars",view.content).children);
      for (const b of dialog.querySelectorAll("[data-event]"))
        b.disabled = Number(b.dataset.event)<0 ? s.event===0 : s.event===events.length-1;
      q("#cl-event",dialog).setAttribute("aria-valuetext","Change "+(s.event+1)+" of "+events.length);
      return;
    }
    const needsAnalysis = step===0 && !p && !s.constraint;
    const message = s.error || hint || s.pending || (s.downloaded && step===4 ? "Print plate downloaded." : "");
    dialog.innerHTML = `<div class="cl-shell"><header class="cl-head"><span class="cl-brand">LAB</span><span class="cl-head-name">Slice with clones</span><button class="cl-exit" aria-label="Back to slice preview">← <span>Slice preview</span></button></header>
      <nav class="cl-steps" aria-label="Clone slicing steps">${steps.map((label,i)=>`<button data-step="${i}" ${i===step?'aria-current="step"':""} ${i>s.visited||s.pending?"disabled":""}><span>${i+1}</span>${label}</button>`).join("")}</nav>
      <main class="cl-main"><div class="cl-title"><span>${esc(name)} <b> / </b> ${esc(meta.machine)} · ${number(meta.nozzle_mm||.4)} mm</span><h1 id="cl-title" tabindex="-1">${titles[step]}</h1></div><div class="cl-layout">${content}</div></main>
      <footer class="cl-foot"><button class="secondary cl-back" ${s.pending&&step?"disabled":""}>${step?"Back":"Exit"}</button><div class="cl-status" role="status">${s.pending?'<i class="cl-spinner"></i>':""}${esc(message)}${s.error && !needsAnalysis?` <button data-retry>Try again</button>`:""}</div>
      <button class="primary cl-next" ${s.pending || (needsAnalysis ? !!issue : !ok) || (step===4&&!result)?"disabled":""}>${needsAnalysis ? "Analyze receivers" : step===0 && mixed ? "Review placement" : labels[step]} ${step===4?"↓":"→"}</button></footer></div>`;
    q(".cl-exit",dialog).onclick = close;
    const compareButton = q("[data-compare]",dialog);
    if (compareButton) compareButton.onclick = () => compare(s);
    dialog.querySelectorAll("[data-use-comparison]").forEach(el => el.onclick = () => {
      const choice = s.compared[Number(el.dataset.useComparison)];
      s.count=choice.count; s.finish=choice.finish; change(s); go(1);
    });
    q(".cl-back",dialog).onclick = () => step ? go(step-1) : close();
    q(".cl-next",dialog).onclick = () => needsAnalysis ? analyze(s) : step===4 ? download(s) : step===3 ? verify(s) : go(step+1);
    dialog.querySelectorAll("[data-step]").forEach(b => b.onclick = () => +b.dataset.step===4 && !s.result ? verify(s) : go(+b.dataset.step));
    if (step===1 && mixed) q("[data-edit-setup]", dialog).onclick = () => {go(0); q("#cl-geometry",dialog).focus();};
    if (step===1 && !mixed) {
      const countField = q("#cl-count",dialog);
      countField.oninput = () => {
        if (!countField.validity.valid || !Number.isInteger(countField.valueAsNumber)) {
          q(".cl-next",dialog).disabled = true;
          dialog.querySelectorAll("[data-step]").forEach(b => { if (+b.dataset.step>1) b.disabled = true; });
          countField.reportValidity();
          return;
        }
        s.count = countField.valueAsNumber; change(s,true);
      };
      const suggestedButton = q("[data-suggested]",dialog);
      if (suggestedButton) suggestedButton.onclick = () => { s.count = suggested; change(s); q("#cl-count",dialog).focus(); };
    }
    dialog.querySelectorAll("[data-count]").forEach(b => b.onclick = () => {
      s.count = Math.min(p.slots.length,Math.max(1,s.count + Number(b.dataset.count))); change(s);
      q(`[data-count="${b.dataset.count}"]:enabled`,dialog)?.focus();
    });
    function moveEvent(value,focus) {
      s.event = Math.min(events.length-1,Math.max(0,value));
      repaint(); q(focus,dialog)?.focus({preventScroll:true});
    }
    dialog.querySelectorAll("[data-event]").forEach(b => b.onclick = () => moveEvent(s.event+Number(b.dataset.event),"#cl-event"));
    if (step===2) q(".cl-bars",dialog).onclick = e => {
      const rect = e.currentTarget.getBoundingClientRect();
      moveEvent(Math.floor(events.length * (e.clientX-rect.left)/rect.width),"#cl-event");
    };
    if (step===2) q("#cl-event",dialog).oninput = e => {
      s.event = Number(e.target.value)-1;
      render(true);
    };
    dialog.querySelectorAll("[name=cl-policy]").forEach(el => el.onchange = () => {
      s.finish = el.value==="finish"; change(s); q("[name=cl-policy]:checked",dialog).focus();
    });
    if (s.error && !needsAnalysis) q("[data-retry]",dialog).onclick = () => {
      if (!p || /expired/i.test(s.error)) { s.step=s.visited=0; s.plan=null; s.result=null; analyze(s); }
      else if (result) download(s); else verify(s);
    };
    if (step===4 && result) {
      dialog.querySelectorAll("[data-view]").forEach(b => b.onclick = () => {
        s.view=b.dataset.view; repaint(); q(`[data-view="${s.view}"]`,dialog).focus();
      });
      const select = q("#cl-receiver",dialog);
      if (select) select.onchange = () => loadReceiver(s,Number(select.value));
      if (s.view==="model" && s.receiver) previewDispose = modelPreview(q(".cl-scene",dialog),s.receiver);
    }
    if (step===0) {
      bindSetup(s);
      const stage = q(".cl-scene",dialog);
      if (displayPreview) stage.replaceWith(displayPreview);
      else previewDispose = modelPreview(stage,s.study);
    }
  }
  return {open, close};
}
