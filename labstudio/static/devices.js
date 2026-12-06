import { printQueue } from "./print-queue.js";
import { reviewAms } from "./ams-match.js";
import { api, esc, modal, notice, q } from "./ui.js";
import { materialFor, profileFor } from "./catalog-data.js";
import { bindPrinterStatus, bindPrinterSummaries, observedLoads } from "./printer-live.js";
import { deviceGlb } from "./device-export.js";
import "./device-model.js";
import { printerModel, resolvedLoads } from "./device-scene.js";

const bays = ["ams1", "ams2", "ams3", "ams4"];
const hasFeeder = (row) => row.accessory === "ams-2-pro";
export const slotNames = (row) => (hasFeeder(row) ? [...bays, "rear"] : ["rear"]);
function configuration(row) {
  return [
    row.name.toLowerCase() === row.model.toLowerCase()
      ? row.brand || "Bambu Lab"
      : row.model,
    hasFeeder(row) ? "AMS 2 Pro" : "",
    row.location,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function deviceList(main, rows, filaments) {
  const group = document.createElement("div");
  group.className = "device-list" + (rows.length > 3 ? " compact" : "");
  group.innerHTML = rows
    .map((row) => {
      const context = configuration(row);
      return (
        '<button class="record device-card" data-id="' +
        row.id +
        '">' +
        (printerModel(row.model)
          ? '<device-portrait aria-hidden="true"></device-portrait>'
          : "") +
        '<span class="device-caption"><b class="record-name">' +
        esc(row.name) +
        "</b>" +
        (context
          ? '<span class="record-context">' + esc(context) + "</span>"
          : "") +
        '<span class="device-context device-live-summary" hidden></span></span></button>'
      );
    })
    .join("");
  // Connect the custom elements before configuring their canvases.
  main.append(group);
  const recordedColors = new Map();
  rows.forEach((row, i) => {
    const colors = resolvedLoads(row.loads || {}, filaments, profileFor);
    recordedColors.set(String(row.id), colors);
    group.children[i].querySelector("device-portrait")?.configure(row.model, row.accessory, colors);
  });
  bindPrinterSummaries(group, (card, status) => {
    const portrait = q("device-portrait", card);
    if (!portrait) return;
    const colors = observedLoads(status.recorded_loads ? resolvedLoads(status.recorded_loads, filaments, profileFor) : recordedColors.get(card.dataset.id), status);
    if (JSON.stringify(colors) !== JSON.stringify(portrait.loads)) {
      portrait.loads = colors;
      portrait.schedule();
    }
  });
}

function facts(items) {
  return (
    '<dl class="printer-facts">' +
    items
      .map(
        ([label, value]) =>
          (label === "Recorded status" ? '<div class="recorded-state"><dt>' : "<div><dt>") + esc(label) + "</dt><dd>" + esc(value) + "</dd></div>",
      )
      .join("") +
    "</dl>"
  );
}

function printerOverview(row, model, filaments) {
  const lastUsed = row.last_used
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(row.last_used + "T00:00:00Z"))
    : "Not recorded";
  const bayCount = bays.filter((slot) => row.loads?.[slot]).length;
  const rear = filaments.find((f) => f.id === row.loads?.rear);
  const activity = [
    ["Recorded status", row.status || "Not recorded"],
    ["Last used", lastUsed],
  ];
  if (row.location) activity.push(["Location", row.location]);
  if (hasFeeder(row)) activity.push(["Feeder", "AMS 2 Pro"]);
  const loaded = [];
  if (bayCount)
    loaded.push(bayCount + (bayCount === 1 ? " AMS bay" : " AMS bays"));
  if (rear) loaded.push(bayCount ? "rear spool" : rear.name + " · Rear spool");
  activity.push(["Recorded filament", loaded.join(" + ") || "None loaded"]);
  const specs = model
    ? "<section><h3>Specifications</h3>" +
      facts([
        ["Build volume", "256 × 256 × 256 mm"],
        ["Stock nozzle", "0.4 mm · " + model.stockNozzle],
        ["Filament diameter", "1.75 mm"],
        ["Max nozzle / bed", "300 °C / " + model.maxBed + " °C"],
      ]) +
      "</section>"
    : "";
  return (
    "<section><h3>Studio activity</h3>" +
    facts(activity) +
    '<button type="button" class="secondary device-small" id="set-filaments">Set filaments</button></section>' +
    specs +
    (row.notes ? '<p class="device-note">' + esc(row.notes) + "</p>" : "")
  );
}

function loadEditor(row, filaments) {
  const options = filaments
    .map((spool) => {
      const line = materialFor(spool.material_id)?.name || spool.material;
      return (
        '<option value="' +
        spool.id +
        '">' +
        esc([spool.name, spool.brand, line].filter(Boolean).join(" · ")) +
        "</option>"
      );
    })
    .join("");
  function slotField(slot, label) {
    return (
      '<label class="load-slot"><span>' +
      label +
      '</span><span class="load-value"><i aria-hidden="true" hidden></i>' +
      '<select name="' +
      slot +
      '"><option value="">Empty</option>' +
      options +
      "</select></span></label>"
    );
  }
  return (
    '<form id="device-load-form"><h3>Set filaments</h3>' +
    (hasFeeder(row)
      ? "<fieldset><legend>AMS 2 Pro</legend>" +
        bays.map((slot, i) => slotField(slot, "Bay " + (i + 1))).join("") +
        "</fieldset>"
      : "") +
    slotField("rear", "Rear spool") +
    '<p class="error" role="alert"></p><div class="device-load-actions">' +
    '<button type="button" class="secondary device-small" id="cancel-loads">Cancel</button>' +
    '<button class="primary device-small save" disabled>Save loads</button></div></form>'
  );
}

export function inspectPrinter(row, filaments, edit, updated) {
  const model = printerModel(row.model);
  const context =
    row.name.toLowerCase() === row.model.toLowerCase()
      ? ""
      : '<p class="device-context">' + esc(row.model) + "</p>";
  modal(
    row.name,
    '<div class="device-inspector">' +
      (model
        ? '<div class="device-stage"><device-portrait></device-portrait><div class="device-model-actions">' +
          '<button type="button" class="angle-button">View rear</button><button type="button" class="export-device">Download model</button></div></div>'
        : "") +
      '<div class="device-config">' +
      context +
      '<div class="device-panel"></div></div></div>',
    '<button type="button" class="secondary device-small" id="printer-queue">Print queue</button><button type="button" class="secondary device-small" id="edit-device">Edit printer</button>',
  );
  const dialog = q("#dialog"),
    panel = q(".device-panel", dialog),
    portrait = q("device-portrait", dialog);
  const editButton = q("#edit-device", dialog);
  editButton.onclick = () => edit(row);
  q("#printer-queue",dialog).onclick=()=>printQueue(row,()=>inspectPrinter(row,filaments,edit,updated));
  if (portrait) {
    portrait.configure(
      row.model,
      row.accessory,
      resolvedLoads(row.loads || {}, filaments, profileFor),
      true,
    );
    const angle = q(".angle-button", dialog);
    let rear = false;
    angle.onclick = () => {
      rear = !rear;
      portrait.faceRear(rear);
      angle.textContent = rear ? "View front" : "View rear";
    };
    q(".export-device", dialog).onclick = () => {
      if (!portrait.pieces) {
        notice("The model is still loading.");
        return;
      }
      const blob = deviceGlb(portrait.visibleParts, row.name);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download =
        (row.name.replace(/[^a-z0-9_-]/gi, "-") || "printer") + ".glb";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    };
  }

  function preview(colors) {
    if (portrait) {
      portrait.loads = colors;
      portrait.schedule();
    }
  }
  function overview(restoreFocus) {
    editButton.hidden = false;
    panel.innerHTML = '<section class="printer-live"></section>' + printerOverview(row, model, filaments);
    const colors = resolvedLoads(row.loads || {}, filaments, profileFor);
    bindPrinterStatus(q(".printer-live", panel), row, status => preview(observedLoads(status.recorded_loads ? resolvedLoads(status.recorded_loads, filaments, profileFor) : colors, status)), status => {
      editButton.hidden = true;
      reviewAms(panel, row, filaments, status, device => {
        row = device;
        updated(row, resolvedLoads(row.loads, filaments, profileFor));
      }, () => overview(true));
    });
    const setButton = q("#set-filaments", panel);
    setButton.onclick = setFilaments;
    if (restoreFocus) setButton.focus({ preventScroll: true });
  }
  function setFilaments() {
    editButton.hidden = true;
    panel.innerHTML = loadEditor(row, filaments);
    const form = q("form", panel),
      save = q(".save", form);
    const slots = slotNames(row),
      initial = row.loads || {};
    for (const slot of slots) form.elements[slot].value = initial[slot] || "";
    function loads() {
      return Object.fromEntries(
        slots
          .filter((s) => form.elements[s].value)
          .map((s) => [s, Number(form.elements[s].value)]),
      );
    }
    function paint() {
      const chosen = loads(),
        colors = resolvedLoads(chosen, filaments, profileFor);
      for (const slot of slots) {
        const chip = form.elements[slot].previousElementSibling;
        chip.style.backgroundColor = colors[slot]?.color || "";
        chip.hidden = !colors[slot];
      }
      save.disabled = slots.every((slot) => chosen[slot] === initial[slot]);
      preview(colors);
    }
    form.onchange = paint;
    q("#cancel-loads", form).onclick = () => {
      preview(resolvedLoads(initial, filaments, profileFor));
      overview(true);
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const change = { ...row, loads: loads() };
      for (const control of form.elements) control.disabled = true;
      try {
        row = await (await api("devices/" + row.id, "PUT", change)).json();
        updated(row, resolvedLoads(row.loads, filaments, profileFor));
        if (form.isConnected && dialog.open) overview(true);
        notice("Saved filament loads.");
      } catch (err) {
        q(".error", form).textContent = err.message;
        for (const control of form.elements) control.disabled = false;
        paint();
      }
    };
    paint();
    form.elements[slots[0]].focus({ preventScroll: true });
  }
  overview(false);
}
