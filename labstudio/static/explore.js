import { api, esc, icon, q } from "./ui.js";
import { mountDesignPreviews } from "./design-previews.js";

const json = async (path, method, data) => (await api(path, method, data)).json();
const token = () => crypto.randomUUID();
const modes = [["mixed","Color & finish"], ["color","Color only"], ["texture","Texture only"],
  ["pattern","Pattern only"], ["shape","Shape only"], ["prompt","Describe an edit"]];
const options = entries => entries.map(([v,n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("");
const colorDot = color => `<i class="explore-dot" style="--spool:${/^#[a-f0-9]{6}$/i.test(color) ? color : "#c4c0b8"}"></i>`;
const checkbox = (value, text, checked) => `<label><input type="checkbox" value="${value}" ${checked ? "checked" : ""}>${text}</label>`;
const checkedValues = elem => [...elem.querySelectorAll("input:checked")].map(input => Number(input.value));
const countText = n => n + (n === 1 ? " variation" : " variations");

function regionLabels(doc) {
  if (doc.layout === "parts") return doc.part_names;
  return (doc.band_sectors || Array(doc.cuts.length + 1).fill(doc.sectors || 1))
    .flatMap((count, band) => Array.from({length:count}, (_, sector) =>
      count === 1 ? `Band ${band + 1}` : `Band ${band + 1} · Sector ${sector + 1}`));
}

export function openExplore({doc, state, catalog, active, readMesh, openDesign}) {
  const modal = document.createElement("dialog");
  modal.className = "explore-workspace";
  modal.setAttribute("aria-labelledby", "explore-title");
  const find = sel => q(sel, modal);
  const spools = state.filaments;
  const library = new Map(spools.map(f => [f.id, f]));
  const material = spools.find(f => f.id === doc.regions[active]?.filament)?.material
    || spools.find(f => f.material?.startsWith("PLA"))?.material || spools[0]?.material;
  const used = new Set();
  for (const r of [...doc.regions, ...(doc.surface_masks?.regions || [])]) {
    used.add(r.filament);
    for (const id of doc.pattern_specs[r.pattern]?.palette || []) used.add(id);
    if (r.surface_inks) for (const id of Object.values(r.surface_settings?.bindings || {})) used.add(id);
  }
  for (const inlay of Object.values(doc.face_inlays || {})) used.add(inlay.filament);
  const compatible = spools.filter(f => f.material === material);
  const existing = compatible.filter(f => used.has(f.id));
  const startingSlots = Math.min(8, Math.max(4,existing.length));
  const selected = [...existing, ...compatible.filter(f => !used.has(f.id))].slice(0, startingSlots);
  const loads = new Map();
  for (const device of state.devices) {
    for (const [slot, id] of Object.entries(device.loads || {})) {
      if (id) loads.set(id, `${device.name} · ${slot.toUpperCase()}`);
    }
  }
  const palettes = state.palettes || [];
  const labels = [...regionLabels(doc), ...(doc.surface_masks?.regions || []).map(r => r.name)];
  const multipart = doc.layout === "parts";
  const stock = catalog.objects.filter(o => !o.key.startsWith("import-") && !o.key.startsWith("source-"));
  modal.innerHTML = `<header class="explore-head"><button type="button" class="explore-back">← Design</button>
    <h1 id="explore-title">Explore</h1><button type="button" id="explore-account">Test credits</button></header>
    <div class="explore-layout"><form class="explore-controls">
      <h2>${esc(doc.name)}</h2>
      <label>Explore by<select name="mode">${options(modes)}</select></label>
      <div class="explore-prompt" hidden><label>Starting point<select name="form"><option value="">Current design</option>${options(stock.map(o => [o.key,o.name]))}</select></label>
        <label>Describe the change<textarea name="prompt" rows="3" maxlength="1000" placeholder="Make the cup 90 mm tall"></textarea></label></div>
      <fieldset><legend>Owned filaments</legend><label class="explore-palette">Choose from<select name="preset">
        <option value="">Custom selection</option>${options(state.devices.map(d => ["device-"+d.id,d.name+" · recorded loads"]))}
        ${options(palettes.map(p => ["palette-"+p.id,p.name]))}</select></label><div class="explore-spools">${spools.map(f =>
        checkbox(f.id, `${colorDot(f.color)}<span>${esc(f.name)}<small>${esc(f.material)}${loads.has(f.id) ? " · " + esc(loads.get(f.id)) : ""}</small></span>`, selected.includes(f))
      ).join("") || "<p>Add a spool in Filament library to explore colors.</p>"}</div></fieldset>
      <fieldset class="explore-constraints"><legend>Keep fixed</legend>
        ${multipart ? "" : '<label><input type="checkbox" name="pinBase">Base band</label>'}
        <details><summary>${multipart ? "Parts" : "Individual regions"}</summary><div class="explore-pins">${labels.map((name,i) =>
          checkbox(i, esc(name), multipart && /eye|pupil/i.test(name))).join("")}</div></details>
        <details><summary>Edit specific regions</summary><button type="button" id="explore-current" class="text-action">Use editor selection</button><div class="explore-targets">${labels.map((name,i) => checkbox(i,esc(name),false)).join("")}</div></details></fieldset>
      <div class="explore-pair"><label>Variations<input name="count" type="number" min="1" max="20" value="20" required></label>
        <label>Slot limit<input type="number" min="1" max="8" name="slots" value="${startingSlots}" required></label><label>Seed<input name="seed" type="number" min="0" max="2147483647" value="1" required></label></div>
      <details class="explore-assist"><summary>Assistance</summary>
        <label>Run with<select name="tier"><option value="">Local engine</option><option value="economy">Economy simulator</option><option value="studio">Studio simulator</option></select></label>
        <div class="explore-budget" hidden><label>Limit · test credits<input type="number" min="1" max="10000" name="budget" value="10"></label><output id="explore-quote"></output></div>
      </details>
      <button type="submit" class="primary" id="explore-run">Generate variations</button>
      <button type="button" class="secondary" id="explore-cancel" hidden>Cancel generation</button>
      <label class="explore-history">Recent sessions<select name="history"><option value="">Choose session…</option></select></label>
    </form><section class="explore-results"><header class="explore-results-head"><h2 id="explore-result-title">Starting design</h2>
      <div id="explore-filters" hidden><button type="button" data-view="all" aria-pressed="true">All</button><button type="button" data-view="compare" aria-pressed="false">Compare <span>0</span></button></div></header>
      <p class="explore-status" role="status" aria-live="polite"></p><div class="explore-grid"></div>
      <section class="explore-detail" aria-label="Variation details" hidden></section></section></div>`;
  document.body.append(modal);
  modal.showModal();
  const form = find("form"), elements = form.elements;
  const feedback = find(".explore-status"), grid = find(".explore-grid"), detail = find(".explore-detail");
  const resumeKey = "lab-explore:" + (doc.id ? doc.id + "@" + doc.revision : "draft:" + doc.form);
  let session, chosen, compare = false, timer, stopCards, closing = false, pending = false, pendingId, quoteNumber = 0;
  let generation = 0, lastCards = "", mutation = null, pendingRequest = null;
  const shortlist = new Set(), cache = new Map();
  function alert(message) { feedback.textContent = message || ""; }
  function viewControls() {
    const prompt = elements.mode.value === "prompt";
    find(".explore-prompt").hidden = !prompt;
    elements.prompt.required = prompt;
    find(".explore-constraints").hidden = prompt && Boolean(elements.form.value);
    elements.count.disabled = prompt;
    find(".explore-budget").hidden = !elements.tier.value;
    find("#explore-run").textContent = prompt ? "Preview edit" : "Generate variations";
  }
  function drawCards(candidates, prefix) {
    const fingerprint = [prefix, session?.status === "generating" && !candidates.length, compare, ...candidates.map(c => c.id)].join("|");
    if (fingerprint === lastCards) return;
    lastCards = fingerprint;
    stopCards?.();
    grid.classList.toggle("one-source", prefix === "source");
    grid.classList.toggle("comparing", compare);
    grid.innerHTML = candidates.map(c => {
      const colors = [...new Set(c.design.regions.map(r => r.filament))];
      return `<article class="explore-card" data-card="${esc(c.id)}">
        <button type="button" class="explore-model" data-design-preview aria-label="${esc(c.name)}">
        <span class="saved-design-stage"><canvas aria-hidden="true"></canvas><small>Rendering…</small></span>
        <b>${esc(c.name)}</b></button><div class="explore-card-foot"><span>${colors.slice(0,8).map(id => colorDot(library.get(id)?.color)).join("")}</span>
        ${prefix === "source" ? `<small>${doc.width} × ${doc.height} mm</small>` : `<label><input type="checkbox" data-compare="${esc(c.id)}" ${shortlist.has(String(c.id)) ? "checked" : ""}>Compare</label>`}</div></article>`;
    }).join("") || `<p>${compare ? "Select Compare on variations to see them together." : session?.status === "generating" ? "Waiting for variations…" : "No candidates to display."}</p>`;
    stopCards = mountDesignPreviews({grid, viewport:find(".explore-results"), designs:candidates, filaments:library,
      readMesh, loadDesign: async row => row.design, cacheKey: row => prefix + "/" + row.id, cache,
      chooseDesign(row) { if (prefix !== "source") { chosen = row; showDetail(true); } }});
    if (chosen) markSelected();
  }
  function markSelected() {
    for (const card of grid.querySelectorAll("[data-card]")) {
      const selected = card.dataset.card === String(chosen?.id);
      card.querySelector("button").setAttribute("aria-pressed", String(selected));
    }
  }
  function showDetail(focus = false) {
    detail.hidden = !chosen;
    if (!chosen) return;
    markSelected();
    const changes = chosen.changes || [];
    detail.innerHTML = `<div><h3>${esc(chosen.name)}</h3><p>${chosen.design.width} × ${chosen.design.height} mm · ${chosen.design.regions.length} ${chosen.design.layout === "parts" ? "parts" : "regions"}</p></div>
      <div class="explore-save"><button class="secondary" id="explore-keep" ${["ready","accepted"].includes(session?.status) ? "" : "disabled"}>Save variation</button><button class="primary" id="explore-accept" ${["ready","accepted"].includes(session?.status) ? "" : "disabled"}>Save & open in editor</button></div>
      <details ${focus ? "open" : ""}><summary>${changes.length} changes</summary><dl>${changes.map(c =>
        `<div><dt>${esc(c.field)}</dt><dd>${esc(c.before)} → ${esc(c.after)}</dd></div>`).join("")}</dl></details>`;
    const save = async open => {
      try {
        const candidateId = chosen.id;
        const result = await act("accept", {candidate_id:candidateId});
        if (!result || closing) return;
        const id = result.candidates.find(c => c.id === candidateId)?.accepted_id;
        const saved = result.accepted_designs.find(d => d.id === id);
        if (saved && open) { close(); openDesign(saved); }
        else if (saved) alert("Saved " + saved.name + ".");
      } catch (e) { alert(e.message); }
    };
    find("#explore-accept").onclick = () => save(true);
    find("#explore-keep").onclick = () => save(false);
    if (focus) detail.scrollIntoView({block:"nearest"});
  }
  function showSession() {
    const candidates = session?.candidates || [];
    const count = candidates.length;
    const running = session?.status === "generating";
    find("#explore-run").disabled = pending || running;
    find("#explore-cancel").hidden = !running;
    const filter = find("#explore-filters");
    filter.hidden = !session;
    find('[data-view="compare"] span').textContent = shortlist.size;
    for (const button of filter.querySelectorAll("button")) button.setAttribute("aria-pressed", String((button.dataset.view === "compare") === compare));
    find("#explore-result-title").textContent = session ? countText(count) : "Starting design";
    const issues = session?.warnings || [];
    alert([running && "Generating…", session?.error, ["discarded","cancelled","undone"].includes(session?.status) && session.status, ...issues].filter(Boolean).join(" · "));
    const shown = compare ? candidates.filter(c => shortlist.has(String(c.id))) : candidates;
    drawCards(session ? shown : [{id:"source",name:doc.name,design:doc}], session?.id || "source");
    if (chosen) showDetail();
    let actions = find(".explore-session-actions");
    if (!actions) { actions = document.createElement("div"); actions.className = "explore-session-actions"; detail.after(actions); }
    actions.innerHTML = "";
    for (const [action,label,enabled] of [["undo","Undo last saved variation", Boolean(session?.accepted_design)],
      ["discard","Discard remaining proposals",session?.status === "ready"]]) {
      if (!enabled) continue;
      const button = document.createElement("button");
      button.type = "button"; button.textContent = label;
      button.onclick = () => act(action).catch(e => alert(e.message));
      actions.append(button);
    }
  }
  async function history() {
    const data = await json("explore/sessions");
    if (closing) return;
    elements.history.innerHTML = '<option value="">Choose session…</option>' + options(data.sessions.map(s =>
      [s.id, (s.name || s.source_name || s.mode || "Exploration") + " · " + s.status]));
    elements.history.value = session?.id || "";
  }
  function resetSelection() { chosen = null; shortlist.clear(); compare = false; detail.hidden = true; }
  function rememberSession(id) { try { sessionStorage.setItem(resumeKey,id); } catch {} }
  function poll(run) {
    clearTimeout(timer);
    if (session?.status === "generating") timer = setTimeout(async () => {
      try {
        const result = await json("explore/sessions/" + encodeURIComponent(session.id));
        if (closing || generation !== run) return;
        session = result;
        showSession(); poll(run);
        if (session.status !== "generating") await history();
      } catch (e) { if (!closing && generation === run) alert(e.message + " · Choose the session to reconnect."); }
    }, 400);
  }
  async function resume(id) {
    const run = ++generation;
    clearTimeout(timer);
    const next = await json("explore/sessions/" + encodeURIComponent(id));
    if (closing || run !== generation) return;
    session = next;
    resetSelection();
    try { for (const id of JSON.parse(sessionStorage.getItem("lab-shortlist:"+next.id) || "[]")) shortlist.add(String(id)); } catch {}
    rememberSession(next.id); showSession(); poll(run);
  }
  async function act(action, data = {}) {
    if (pending || closing) return;
    pending = true;
    const id = session.id;
    const intent = JSON.stringify([id,action,data,session.revision]);
    if (!mutation || mutation.intent !== intent) mutation = {intent,key:token()};
    try {
      const result = await json(`explore/sessions/${encodeURIComponent(id)}/${action}`, "POST",
        {...data,request_id:mutation.key, ...(action === "cancel" ? {} : {expected_revision:session.revision})});
      if (!closing && session.id === id) {
        mutation = null; session = result; ++generation; clearTimeout(timer);
        if (action === "discard" || action === "cancel") resetSelection();
        showSession(); poll(generation); await history();
      }
      return result;
    } finally { pending = false; if (!closing) find("#explore-run").disabled = session?.status === "generating"; }
  }
  async function quote() {
    const seq = ++quoteNumber;
    if (!elements.tier.value) return;
    try {
      const result = await json("assistance/estimate", "POST", {tier:elements.tier.value,count:elements.mode.value === "prompt" ? 1 : Number(elements.count.value)});
      if (seq === quoteNumber && !closing) find("#explore-quote").textContent = "Estimate · " + result.estimate_credits + " test credits";
    } catch (e) { if (!closing && seq === quoteNumber) find("#explore-quote").textContent = e.message; }
  }
  form.onchange = event => {
    if (event.target === elements.history) {
      if (elements.history.value) resume(elements.history.value).catch(e => alert(e.message));
    } else {
      if (event.target === elements.preset && elements.preset.value) {
        const [kind,id] = elements.preset.value.split("-");
        const ids = kind === "device" ? Object.values(state.devices.find(d => d.id === Number(id))?.loads || {})
          : (palettes.find(p => p.id === Number(id))?.members || []).map(m => m.spool_id);
        for (const input of find(".explore-spools").querySelectorAll("input")) input.checked = ids.includes(Number(input.value));
      } else if (event.target.closest(".explore-spools")) elements.preset.value = "";
      viewControls(); quote();
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending || session?.status === "generating") return;
    const prompt = elements.mode.value === "prompt", formKey = prompt && elements.form.value;
    const targets = checkedValues(find(".explore-targets"));
    const data = {mode:elements.mode.value, max_slots:Number(elements.slots.value), palette:checkedValues(find(".explore-spools")),
      count:prompt ? 1 : Number(elements.count.value), seed:Number(elements.seed.value),
      ...(formKey ? {form:formKey} : {design:doc,pinned:checkedValues(find(".explore-pins")),pin_base:Boolean(elements.pinBase?.checked),...(targets.length ? {targets} : {})}),
      ...(prompt ? {prompt:elements.prompt.value.trim()} : {}),
      ...(elements.tier.value ? {assistance:{tier:elements.tier.value,budget:Number(elements.budget.value)}} : {})};
    const identity = JSON.stringify(data);
    if (identity !== pendingRequest) { pendingId = token(); pendingRequest = identity; }
    pending = true; find("#explore-run").disabled = true; alert("Preparing variations…");
    const run = ++generation; clearTimeout(timer);
    try {
      const next = await json("explore/sessions","POST",{...data,request_id:pendingId});
      if (closing || run !== generation) return;
      pendingRequest = null; session = next; resetSelection(); rememberSession(next.id);
      showSession(); poll(run); await history();
    } catch (e) { if (!closing && run === generation) alert(e.message); }
    finally { pending = false; if (!closing) find("#explore-run").disabled = session?.status === "generating"; }
  };
  grid.onchange = e => {
    if (!e.target.hasAttribute("data-compare")) return;
    const id = e.target.dataset.compare;
    if (e.target.checked) shortlist.add(id); else shortlist.delete(id);
    try { sessionStorage.setItem("lab-shortlist:"+session.id, JSON.stringify([...shortlist])); } catch {}
    showSession();
  };
  find("#explore-current").onclick = () => {
    for (const input of find(".explore-targets").querySelectorAll("input")) input.checked = Number(input.value) === active;
  };
  find("#explore-filters").onclick = e => {
    const button = e.target.closest("[data-view]");
    if (button) { compare = button.dataset.view === "compare"; showSession(); }
  };
  find("#explore-cancel").onclick = () => act("cancel").catch(e => alert(e.message));
  find("#explore-account").onclick = async () => {
    try { const {openAssistance} = await import("./assistance.js"); await openAssistance(); }
    catch (e) { alert(e.message); }
  };
  function close() {
    if (closing) return;
    closing = true; ++generation; clearTimeout(timer); stopCards?.(); cache.clear();
    if (modal.open) modal.close();
    modal.remove();
  }
  modal.addEventListener("close", close, {once:true});
  find(".explore-back").onclick = close;
  viewControls(); showSession();
  history().then(() => {
    if (closing || generation || pending) return;
    const last = sessionStorage.getItem(resumeKey);
    if (last && [...elements.history.options].some(o => o.value === last)) return resume(last);
  }).catch(e => { if (!closing) alert(e.message); });
  return close;
}
