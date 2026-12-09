import {api, esc, modal, notice, q} from "./ui.js";
import {fileImage, photoCanvas} from "./photos.js";

const read = async (resource) => (await api("assistance/" + resource)).json();
const action = async (resource, data = {}) => (await api("assistance/" + resource, "POST", data)).json();
const key = () => crypto.randomUUID();

export async function openAssistance() {
  let state, outcomes;
  try {
    [state, {outcomes}] = await Promise.all([read("status"), read("feedback")]);
  } catch (error) {
    notice(error.message);
    return;
  }
  const active = state.account?.device_authorized;
  const money = state.account ? `<p><strong>${state.available_credits} available</strong> · ${state.held_credits} reserved</p>` : "";
  const receipts = state.receipts.map(row => `<li>
    <strong>${esc(row.tier)} · ${row.count} candidate${row.count === 1 ? "" : "s"}</strong>
    <span>${esc(row.status)} · ${row.actual_credits} of ${row.estimated_credits} test credits</span>
    <small>${esc(new Date(row.created).toLocaleString())}</small>
    ${row.status === "settled" && active ? `<button class="text-btn" data-refund="${esc(row.request_id)}">Refund test usage</button>` : ""}
  </li>`).join("");
  const printList = outcomes.map(row => `<li><span>${esc(row.design)} · ${esc(row.outcome)}${row.weight_g ? " · " + row.weight_g + " g" : ""}</span>
    <button class="text-btn" data-remove-report="${esc(row.id)}">Delete report</button></li>`).join("");
  modal("Test credits", `<div class="dialog-body nearby-sharing">
    <section><h3>Local simulator</h3><p>Use test credits to try metered design assistance. All activity stays on this Studio.</p>
    ${money}${active ? `<button class="secondary" data-pack>Add ${state.pack_credits} test credits</button>` :
      `<button class="primary" data-enable>${state.account ? "Authorize this device" : "Enable test account"}</button>`}</section>
    ${state.account ? `<section><h3>Usage receipts</h3>${receipts ? `<ol>${receipts}</ol>` : "<p>Completed and reserved requests appear here.</p>"}</section>` : ""}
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
    <section><button class="text-btn" data-export>Export local activity</button>
    ${active ? '<button class="text-btn" data-revoke>Revoke this test device</button>' : ""}
    ${state.account ? '<button class="text-btn" data-delete>Delete test account</button>' : ""}</section>
  </div>`);
  const root = q("#dialog-content");
  const message = (value) => { q("[data-assistance-message]", root).textContent = value; };
  function bind(selector, fn) {
    root.querySelectorAll(selector).forEach(button => {
      button.onclick = async () => {
        button.disabled = true;
        try {
          await fn(button);
          if (root.contains(button) && q("#dialog").open) await openAssistance();
        } catch (error) { message(error.message); }
        finally { button.disabled = false; }
      };
    });
  }
  bind("[data-enable]", () => action("account"));
  // Retain the operation key on ambiguous failures so retrying the visible button is safe.
  const grantKey = key();
  bind("[data-pack]", () => action("grant", {request_id:grantKey}));
  bind("[data-revoke]", () => action("revoke"));
  bind("[data-refund]", button => action("refund", {request_id:button.dataset.refund}));
  bind("[data-delete]", async () => {
    if (window.confirm("Delete this local test account, its credits, and its billing history? Designs and physical print reports are kept."))
      await api("assistance/account", "DELETE");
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
      if (root.contains(form) && q("#dialog").open) await openAssistance();
      notice("Print report saved on this Studio.");
    } catch (error) { message(error.message); }
    finally { submit.disabled = false; }
  };
}
