import {api, esc, modal, notice, q} from "./ui.js";
import {credentials, remember, recovery, refreshSession} from "./assistance-client.js";
import {fileImage, photoCanvas} from "./photos.js";

const read = async (resource) => (await api("assistance/" + resource)).json();
const action = async (resource, data = {}) => (await api("assistance/" + resource, "POST", data)).json();
const key = () => crypto.randomUUID();

export async function openAssistance(resume) {
  modal("Account & usage", '<div class="dialog-body" data-account-panel></div>');
  await showAccount(q("[data-account-panel]"), resume);
}

function usageRow(row) {
  const count = value => value === null ? "Unavailable" : value.toLocaleString();
  const info = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  const options = row.session_id ? `<button class="secondary" data-resume="${esc(row.session_id)}">Resume result</button>` : "";
  return `<li class="usage-receipt" data-cursor="${row.cursor}"><div class="usage-heading"><strong>${esc(row.tier === "studio" ? "Studio" : "Economy")} · ${row.count} variation${row.count===1 ? "" : "s"}</strong>
    <span>${esc(row.status)}</span></div><small>${esc(new Date(row.created).toLocaleString())}</small>
    <dl class="usage-breakdown">${info("Approved limit", row.budget)}${info("Estimate", row.estimated_credits)}
    ${info("Charged", row.actual_credits)}${info("Simulated input tokens",count(row.input_tokens))}
    ${info("Simulated output tokens",count(row.output_tokens))}</dl><small>${esc(row.model)} · ${esc(row.policy)}</small>
    <div class="account-actions">${options}${row.status==="settled" ? `<button class="text-btn" data-refund="${esc(row.request_id)}">Refund test usage</button>` : ""}</div></li>`;
}

function sessionManager(state) {
  if (!state.connected) return `<form class="account-connect"><label class="field">Session name<input name="device" maxlength="64" required value="Linux Studio"></label>
    ${state.needs_provision ? `<button class="primary" name="provision">Enable test account</button>` :
      `<label class="field">Connection code<input name="code" placeholder="XXXXX-XXXXX" autocomplete="off"></label><button class="primary" name="join">Connect session</button>
      <details><summary>Use recovery key</summary><label class="field">Account recovery key<input name="recovery" autocomplete="off" type="password"></label><button class="secondary" name="restore">Recover session</button></details>`}</form>`;
  return `<ul class="account-sessions">${state.sessions.map(session => `<li><span>${esc(session.name)}<small>${session.revoked ? "Revoked" : session.id === state.current_session ? "This session" : "Authorized session"}</small></span>
    ${session.revoked ? "" : `<button class="text-btn" data-disconnect="${esc(session.id)}">Revoke</button>`}</li>`).join("")}</ul>
    <div class="account-actions"><button class="secondary" data-invite>Get connection code</button><button class="text-btn" data-refresh>Refresh session</button></div>
    <div data-invitation aria-live="polite"></div>
    ${recovery() ? `<details><summary>Account recovery key</summary><p>Save this key to recover access if all sessions are revoked.</p><code>${esc(recovery())}</code></details>` : ""}`;
}

export async function showAccount(root, resume) {
  const [state, {outcomes}] = await Promise.all([read("status"), read("feedback")]);
  if (!root.isConnected) return;
  const active = state.connected;
  const receiptList = active ? state.receipts.map(usageRow).join("") : "";
  const printList = outcomes.map(row => `<li><span>${esc(row.design)} · ${esc(row.outcome)}${row.weight_g ? " · " + row.weight_g + " g" : ""}</span>
    <button class="text-btn" data-remove-report="${esc(row.id)}">Delete report</button></li>`).join("");
  root.removeAttribute("aria-busy");
  root.innerHTML = `<div class="account-page"><section class="account-connection"><h2>Assistance connection</h2>
    <p><span class="account-light ${active ? "connected" : ""}"></span>Local simulator · ${active ? "Connected" : "Disconnected"}</p>
    <p>Design assistance runs on this Studio with test credits.</p>
    ${active ? '<button class="text-btn" data-reload>Refresh usage</button>' : ""}</section>
    ${active ? `<section><h2>Test credits</h2><dl class="account-totals">
      <div><dt>Available</dt><dd>${state.available_credits}</dd></div><div><dt>Reserved</dt><dd>${state.held_credits}</dd></div>
      <div><dt>Spent after refunds</dt><dd>${state.spent_credits}</dd></div></dl>
      <button class="secondary" data-pack>Add ${state.pack_credits} test credits</button></section>
      <section><h2>Usage history</h2>${receiptList ? `<p>Charges are in test credits. Token counts estimate the size of each simulated request and response.</p><ol class="account-receipts">${receiptList}</ol>${state.receipt_count > state.receipts.length ? '<button class="secondary" data-older>Load earlier receipts</button>' : ""}` : "<p>Your first assisted exploration will appear here.</p>"}</section>` : ""}
    <section><h2>Local sessions</h2>${sessionManager(state)}</section>
    <section><details><summary>Physical print reports${outcomes.length ? " · " + outcomes.length : ""}</summary>
    <form id="assistance-report" class="form-grid"><label class="field">Design<input name="design" maxlength="160" required></label>
    <label class="field">Print outcome<select name="outcome"><option value="success">Successful</option><option value="partial">Partial</option><option value="failed">Failed</option></select></label>
    <label class="field">Measured weight · g<input type="number" name="weight_g" min="0.001" step="any"></label>
    <label class="field">Measured time · minutes<input type="number" name="minutes" min="0.01" step="any"></label>
    <label class="field">Printer<input name="printer" maxlength="160"></label>
    <label class="field">Material<input name="material" maxlength="160"></label>
    <label class="field">Profile<input name="profile" maxlength="160"></label>
    <label class="field">Nozzle · mm<input name="nozzle_mm" type="number" min="0.01" max="10" step="any"></label>
    <label class="field">Rating<select name="rating"><option value="">Unrated</option>
    ${[1,2,3,4,5].map(n => `<option value="${n}">${n} / 5</option>`).join("")}</select></label>
    <label class="field">Print notes<textarea name="notes" maxlength="2000"></textarea></label>
    <label class="field">Photo<input type="file" accept="image/*" name="photo"></label>
    <details><summary>Future data permissions</summary><p>Permissions are recorded locally. This simulator has no upload service.</p>
    ${["diagnostics","research","training"].map(p => `<label class="toggle"><input type="checkbox" name="${p}"> Allow ${p}</label>`).join("")}</details>
    <button class="secondary" type="submit">Save print report</button></form>
    ${printList ? `<ul>${printList}</ul>` : ""}</details></section>
    <p class="error" role="status" data-assistance-message></p>
    <section class="account-actions">${active || !state.account_exists ? '<button class="text-btn" data-export>Export local activity</button>' : ""}
    ${active ? '<button class="text-btn" data-delete>Delete test account</button>' : ""}</section>
  </div>`;
  const reload = () => showAccount(root, resume);
  const message = (value) => { q("[data-assistance-message]", root).textContent = value; };
  function bind(selector, fn) {
    root.querySelectorAll(selector).forEach(button => {
      button.onclick = async () => {
        button.disabled = true;
        try {
          await fn(button);
          if (root.isConnected && root.contains(button)) await reload();
        } catch (error) { message(error.message); }
        finally { button.disabled = false; }
      };
    });
  }
  const connection = root.querySelector(".account-connect");
  if (connection) connection.onsubmit = async e => {
    e.preventDefault();
    const submit = e.submitter;
    if (!submit || submit.disabled) return;
    submit.disabled = true;
    try {
      const name = connection.elements.device.value;
      if (submit.name === "join") remember(await action("sessions/join", {name,code:connection.elements.code.value}));
      else {
        // Keep the key before the request so a lost creation response can be recovered.
        const credential = submit.name === "restore" ? connection.elements.recovery.value.trim() : recovery() || key();
        if (submit.name === "provision") recovery(credential);
        remember(await action("account", {name,recovery_key:credential}));
        recovery(credential);
      }
      await reload();
    } catch (error) { message(error.message); }
    finally { submit.disabled = false; }
  };
  bind("[data-reload]", () => Promise.resolve());
  const grantKey = key();
  bind("[data-pack]", () => action("grant", {request_id:grantKey}));
  bind("[data-refresh]", async () => {
    if (!await refreshSession(credentials()?.access_token)) throw new Error("Reconnect this session.");
    notice("Local session refreshed.");
  });
  const invite = q("[data-invite]", root);
  if (invite) invite.onclick = async () => {
    invite.disabled = true;
    try {
      const {code, valid_minutes} = await action("sessions/invite");
      q("[data-invitation]",root).innerHTML = `<p>Enter this code in another local session within ${valid_minutes} minutes.</p>
        <strong class="account-code">${esc(code)}</strong>
        <a href="?assistance-session=separate#account" target="_blank" rel="noopener">Open a separate test session</a>`;
    } catch(error) { message(error.message); }
    finally { invite.disabled = false; }
  };
  bind("[data-disconnect]", async button => {
    await api("assistance/sessions/" + encodeURIComponent(button.dataset.disconnect), "DELETE");
    if (button.dataset.disconnect === state.current_session) remember(null);
  });
  const receipts = root.querySelector(".account-receipts");
  if (receipts) receipts.onclick = async e => {
    const button = e.target.closest("button");
    if (!button || button.disabled) return;
    if (button.dataset.refund) {
      button.disabled = true;
      try {
        await action("refund", {request_id:button.dataset.refund});
        await reload();
      } catch (error) { message(error.message); button.disabled = false; }
    } else if (button.dataset.resume) {
      const id = button.dataset.resume;
      if (resume) {
        q("#dialog").close();
        resume(id);
      } else {
        location.hash = "design";
        history.replaceState({...history.state, designReturn:"#account", resumeExploration:id}, "");
      }
    }
  };
  const older = q("[data-older]",root);
  if (older) older.onclick = async () => {
    older.disabled = true;
    try {
      const before = receipts.lastElementChild.dataset.cursor;
      const page = await read("receipts?before=" + encodeURIComponent(before));
      receipts.insertAdjacentHTML("beforeend",page.receipts.map(usageRow).join(""));
      if (!page.more) older.remove();
    } catch (error) { message(error.message); }
    finally { older.disabled = false; }
  };
  bind("[data-delete]", async () => {
    if (window.confirm("Delete this local test account, its credits, and its billing history? Designs and physical print reports are kept."))
      {
        await api("assistance/account", "DELETE");
        remember(null);
        recovery(null);
      }
  });
  bind("[data-remove-report]", async button => {
    if (window.confirm("Delete this physical print report and any attached photo?"))
      await api("assistance/feedback/" + encodeURIComponent(button.dataset.removeReport), "DELETE");
  });
  bind("[data-export]", async () => {
    const payload = await read("export");
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], {type:"application/json"}));
    const anchor = document.createElement("a");
    anchor.download = "lab-studio-local-activity.json";
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const form = q("#assistance-report", root);
  const reportId = key();
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = q('[type="submit"]', form);
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const data = new FormData(form);
      const report = {id:reportId, consent:{}};
      for (const name of ["design","printer","material","profile","outcome","notes"]) report[name] = data.get(name);
      for (const name of ["weight_g","minutes","nozzle_mm","rating"]) if (data.get(name)) report[name] = Number(data.get(name));
      for (const name of ["diagnostics","research","training"]) report.consent[name] = data.has(name);
      const file = data.get("photo");
      if (file?.size) report.photo = photoCanvas(await fileImage(file)).toDataURL("image/jpeg", 0.78);
      await action("feedback", report);
      if (root.isConnected && root.contains(form)) await reload();
      notice("Print report saved on this Studio.");
    } catch (error) { message(error.message); }
    finally { submit.disabled = false; }
  };
}
