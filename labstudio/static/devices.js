import { api, esc, modal, notice, q } from "./ui.js";
import { materialFor, profileFor } from "./catalog-data.js";
import { deviceGlb } from "./device-export.js";
import { printerModel } from "./device-model.js";

const bays = ["ams1", "ams2", "ams3", "ams4"];
const hasFeeder = (row) => row.accessory === "ams-2-pro";
const slotNames = (row) => (hasFeeder(row) ? [...bays, "rear"] : ["rear"]);
function resolvedLoads(loads, filaments) {
  return Object.fromEntries(
    Object.entries(loads).flatMap(([slot, id]) => {
      const spool = filaments.find((f) => f.id === id);
      if (!spool) return [];
      const profile = profileFor(spool.profile_id);
      // A refill in a feeder is installed on a reusable carrier.
      const carrier =
        profile.format === "refill" ? "#d4d3cd" : profile.appearance?.tone;
      return [[slot, { color: spool.color, carrier }]];
    }),
  );
}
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
        "</span></button>"
      );
    })
    .join("");
  // Connect the custom elements before configuring their canvases.
  main.append(group);
  rows.forEach((row, i) =>
    group.children[i]
      .querySelector("device-portrait")
      ?.configure(
        row.model,
        row.accessory,
        resolvedLoads(row.loads || {}, filaments),
      ),
  );
}

export function inspectPrinter(row, filaments, edit, updated) {
  const slots = slotNames(row),
    model = printerModel(row.model);
  const initial = row.loads || {};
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
      '</span><span class="load-value"><i aria-hidden="true"></i>' +
      '<select name="' +
      slot +
      '"><option value="">Empty</option>' +
      options +
      "</select></span></label>"
    );
  }
  const context = [
    row.name.toLowerCase() !== row.model.toLowerCase() ? row.model : "",
    row.location,
  ]
    .filter(Boolean)
    .join(" · ");
  modal(
    row.name,
    '<form id="device-load-form"><div class="device-inspector">' +
      (model
        ? '<div class="device-stage"><device-portrait></device-portrait><div class="device-model-actions"><button type="button" class="angle-button">View rear</button><button type="button" class="export-device">Download model</button></div></div>'
        : "") +
      '<div class="device-config">' +
      (context ? '<p class="device-context">' + esc(context) + "</p>" : "") +
      (hasFeeder(row)
        ? "<fieldset><legend>AMS 2 Pro</legend>" +
          bays.map((slot, i) => slotField(slot, "Bay " + (i + 1))).join("") +
          "</fieldset>"
        : "") +
      slotField("rear", "Rear spool") +
      (row.notes ? '<p class="device-note">' + esc(row.notes) + "</p>" : "") +
      '<p class="error" id="form-error" role="alert"></p></div></div>' +
      '<div class="dialog-foot"><button type="button" class="secondary" id="edit-device">Edit printer</button>' +
      '<button class="primary save" disabled>Save loads</button></div></form>',
  );
  const form = q("#device-load-form"),
    portrait = q("device-portrait", form);
  let rear = false;
  const angle = q(".angle-button", form);
  if (angle)
    angle.onclick = () => {
      rear = !rear;
      portrait.faceRear(rear);
      angle.textContent = rear ? "View front" : "View rear";
    };
  const download = q(".export-device", form);
  if (download)
    download.onclick = () => {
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
  for (const slot of slots) form.elements[slot].value = initial[slot] || "";
  function loads() {
    return Object.fromEntries(
      slots
        .filter((s) => form.elements[s].value)
        .map((s) => [s, Number(form.elements[s].value)]),
    );
  }
  function paint() {
    const chosen = loads();
    const colors = resolvedLoads(chosen, filaments);
    for (const slot of slots) {
      const chip = form.elements[slot].previousElementSibling;
      chip.style.backgroundColor = colors[slot]?.color || "transparent";
      chip.classList.toggle("empty", !colors[slot]);
    }
    q(".save", form).disabled = slots.every(
      (slot) => chosen[slot] === initial[slot],
    );
    if (portrait) {
      if (!portrait.spec)
        portrait.configure(row.model, row.accessory, colors, true);
      else {
        portrait.loads = colors;
        portrait.schedule();
      }
    }
  }
  form.onchange = paint;
  q("#edit-device").onclick = () => edit({ ...row, loads: loads() });
  form.onsubmit = async (event) => {
    event.preventDefault();
    const save = q(".save", form);
    save.disabled = true;
    try {
      await api("devices/" + row.id, "PUT", { ...row, loads: loads() });
      q("#dialog").close();
      await updated();
      notice("Saved filament loads.");
    } catch (err) {
      q("#form-error", form).textContent = err.message;
      paint();
    }
  };
  paint();
}
