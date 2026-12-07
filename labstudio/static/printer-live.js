import { api, esc, q } from "./ui.js";

const stateNames = {
  RUNNING: "Printing",
  PAUSE: "Paused",
  PAUSED: "Paused",
  IDLE: "Idle",
  FINISH: "Finished",
  FAILED: "Failed",
  PREPARE: "Preparing",
  SLICING: "Slicing",
  INIT: "Initializing",
};
const commandName = { pause: "Pause print", resume: "Resume print" };

export function observedLoads(recorded, status) {
  const colors = { ...recorded };
  if (["demo", "live"].includes(status?.connection)) {
    if (status.report?.first_ams_present === false) for (const key of ["ams1","ams2","ams3","ams4"]) delete colors[key];
    for (const [key, tray] of Object.entries(status.report?.ams_slots || {})) {
      const [unit, index] = key.split(":").map(Number);
      if (unit !== 0 || index > 3) continue;
      const slot = "ams" + (index + 1);
      if (tray === null) delete colors[slot];
      else if (!["consistent","confirmed"].includes(status.ams_matches?.[slot]?.state) || !colors[slot]) {
        colors[slot] = {color:tray.color || "#888888"};
      }
    }
  }
  return colors;
}

export function bindPrinterStatus(root, row, onReport, onMatch) {
  const endpoint = "devices/" + row.id;
  let timer,
    current,
    editing = false,
    busy = false;
  const alive = () => root.isConnected && root.closest("dialog")?.open;
  function error(message) {
    const output = q(".printer-feedback", root);
    if (output) output.textContent = message;
  }
  function show(data) {
    current = data;
    if (!alive() || editing) return;
    onReport(data);
    root.toggleAttribute("data-observed", ["demo", "live"].includes(data.connection));
    const previous = root.contains(document.activeElement)
      ? document.activeElement.dataset.action
      : null;
    if (data.connection === "unpaired") {
      root.innerHTML =
        '<button class="secondary device-small" data-action="connect">Connect printer</button>';
    } else {
      const demo = data.connection === "demo",
        live = data.connection === "live" || demo;
      const report = data.report || {};
      const status = live
        ? stateNames[report.state] || report.state || "Receiving reports"
        : { offline: "Offline", stale: "Status is stale", connecting: "Connecting…" }[data.connection] ||
          "Unavailable";
      const facts = [["Status", status]];
      if (
        live &&
        report.job &&
        ["RUNNING", "PAUSE", "PAUSED", "PREPARE", "SLICING"].includes(report.state)
      ) {
        facts.push(["Job", report.job]);
        if (report.progress != null) facts.push(["Progress", report.progress + "%"]);
        if (report.remaining_minutes != null)
          facts.push(["Remaining", report.remaining_minutes + " min"]);
      }
      if (live) {
        const temps = [
          report.nozzle_c != null && "Nozzle " + report.nozzle_c + " °C",
          report.bed_c != null && "Bed " + report.bed_c + " °C",
        ].filter(Boolean);
        if (temps.length) facts.push(["Temperature", temps.join(" · ")]);
      } else if (data.seen_at) facts.push(["Last report", new Date(data.seen_at).toLocaleString()]);
      const slots = live ? Object.entries(report.ams_slots || {}) : [];
      const trays = slots
        .map(([key, slot]) => {
          const [unit, tray] = key.split(":").map(Number);
          const label = (unit ? unit + 1 + "." : "") + (tray + 1);
          const dot = /^#[0-9a-f]{6}$/i.test(slot?.color)
            ? '<i aria-hidden="true" style="background-color:' + slot.color + '"></i>'
            : "";
          return (
            "<span>" +
            dot +
            esc(label) +
            " " +
            esc(slot ? slot.material || "Unidentified" : "Empty") +
            "</span>"
          );
        })
        .join("");
      root.innerHTML =
        "<h3>" +
        (demo ? "Simulated status" : "Live status") +
        '</h3><dl class="printer-facts">' +
        facts.map(([k, v]) => "<div><dt>" + esc(k) + "</dt><dd>" + esc(v) + "</dd></div>").join("") +
        (trays ? '<div><dt>AMS report</dt><dd class="reported-trays">' + trays + "</dd></div>" : "") +
        "</dl>" +
        '<div class="printer-live-actions">' +
        (Object.values(data.ams_matches || {}).some(m => m.observation) ? '<button class="secondary device-small" data-action="match">Match AMS slots</button>' : "") +
        (data.action
          ? '<button class="secondary device-small" data-action="control">' +
            commandName[data.action] +
            "</button>"
          : "") +
        (demo
          ? ""
          : '<button class="secondary device-small" data-action="connect">Connection settings</button>') +
        "</div>" +
        '<p class="printer-feedback" role="status">' +
        esc(
          data.pending
            ? commandName[data.pending] + " requested. Waiting for the printer."
            : data.message,
        ) +
        "</p>";
    }
    const match = q('[data-action="match"]', root);
    if (match) match.onclick = () => onMatch(data);
    const connect = q('[data-action="connect"]', root);
    if (connect) connect.onclick = form;
    const action = q('[data-action="control"]', root);
    if (action)
      action.onclick = async () => {
        if (busy) return;
        busy = true;
        clearTimeout(timer);
        action.disabled = true;
        try {
          const result = await api(endpoint + "/job-control", "POST", {
            action: data.action,
            token: data.token,
          });
          show(await result.json());
        } catch (e) {
          error(e.message);
        } finally {
          busy = false;
          schedule();
        }
      };
    if (previous) q('[data-action="' + previous + '"]', root)?.focus({ preventScroll: true });
  }
  function form() {
    editing = true;
    clearTimeout(timer);
    const paired = current?.connection !== "unpaired";
    root.innerHTML =
      '<form class="pair-printer"><h3>' +
      (paired ? "Connection settings" : "Connect printer") +
      "</h3>" +
      "<p>Use the IP and LAN access code from the printer’s network settings, and its serial from Device info.</p>" +
      '<label class="field"><span>Printer IP address</span><input name="address" placeholder="192.168.1.50" required></label>' +
      '<label class="field"><span>Printer serial number</span><input name="serial" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>' +
      '<label class="field"><span>LAN access code</span><input name="access_code" type="password" autocomplete="new-password" minlength="8" maxlength="8" required></label>' +
      '<label class="toggle"><input name="controls" type="checkbox" ' +
      (current?.controls ? "checked" : "") +
      ">Allow pause and resume</label>" +
      '<label class="toggle"><input name="dispatch" type="checkbox" ' + (current?.dispatch ? "checked" : "") +
      '>Allow starting queued plates</label>' +
      '<p class="printer-feedback" role="status"></p><div class="printer-live-actions"><button type="submit" class="primary device-small">Connect</button>' +
      '<button type="button" class="secondary device-small" data-cancel>Cancel</button>' +
      (paired
        ? '<button type="button" class="secondary device-small" data-forget>Disconnect</button>'
        : "") +
      "</div></form>";
    const el = q("form", root);
    el.elements.address.focus({ preventScroll: true });
    function finish(data) {
      editing = false;
      show(data);
      schedule();
    }
    q("[data-cancel]", el).onclick = () => finish(current);
    async function submit(forget) {
      if (busy) return;
      busy = true;
      const values = Object.fromEntries(new FormData(el));
      values.address = values.address.trim();
      values.serial = values.serial.trim();
      values.controls = el.elements.controls.checked;
      values.dispatch = el.elements.dispatch.checked;
      for (const control of el.elements) control.disabled = true;
      error(forget ? "" : "Checking printer identity and waiting for its first report…");
      try {
        const result = await api(
          endpoint + "/connection",
          forget ? "DELETE" : "POST",
          forget ? {} : values,
        );
        finish(forget ? { connection: "unpaired" } : await result.json());
      } catch (e) {
        error(e.message);
      } finally {
        busy = false;
        if (el.isConnected) for (const control of el.elements) control.disabled = false;
      }
    }
    el.onsubmit = (e) => {
      e.preventDefault();
      submit(false);
    };
    const forget = q("[data-forget]", el);
    if (forget) forget.onclick = () => submit(true);
  }
  function schedule() {
    clearTimeout(timer);
    if (alive() && !editing) timer = setTimeout(refresh, 4000);
  }
  async function refresh() {
    if (!alive() || editing || busy) return;
    try {
      const next = await (await api(endpoint + "/connection")).json();
      if (alive() && !editing && !busy && JSON.stringify(next) !== JSON.stringify(current)) show(next);
    } catch {
      if (alive() && !editing && !busy) {
        current = null;
        root.innerHTML = '<p role="status">Printer status unavailable. Reconnecting…</p>';
      }
    }
    schedule();
  }
  refresh();
}

export function bindPrinterSummaries(list, onReport) {
  async function update() {
    if (!list.isConnected) return;
    if (!document.hidden && !document.querySelector("dialog[open]")) {
      let reports = {};
      try {
        reports = await (await api("printer-status")).json();
      } catch {
        // Do not keep showing old job progress when the host is unavailable.
      }
      for (const card of list.querySelectorAll(".device-card")) {
        const status = reports[card.dataset.id];
        onReport(card, status);
        const output = q(".device-live-summary", card);
        let summary = "";
        if (status?.connection === "live" || status?.connection === "demo") {
          const state = status.report?.state;
          summary =
            (status.connection === "demo" ? "Demo · " : "") +
            (stateNames[state] || state || "Connected");
          if (state === "RUNNING" && status.report.progress != null)
            summary += " · " + status.report.progress + "%";
        } else if (status && status.connection !== "unpaired") {
          summary =
            { offline: "Offline", stale: "Status is stale", connecting: "Connecting…" }[
              status.connection
            ] || "";
        }
        output.textContent = summary;
        output.hidden = !summary;
      }
    }
    if (list.isConnected) setTimeout(update, 5000);
  }
  update();
}
