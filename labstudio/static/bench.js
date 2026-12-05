import { canvasFor, configureSwatchPreviews, mountGallery, mountModels, paintedPose } from "./gallery.js";
import { materialFor } from "./catalog-data.js";
import { api, esc, header, icon, idLabel, modal, notice, q } from "./ui.js";

const shapes = {
  medallion: { name: "Medallion", footprint: "Ø 44 mm" },
  viewfinder: { name: "Viewfinder", footprint: "48 × 60 mm" },
  tile: { name: "Tile", footprint: "42 × 42 mm" },
  capsule: { name: "Capsule", footprint: "62 × 28 mm" },
};

function material(row) {
  return [row.brand, materialFor(row.material_id)?.name || row.material].filter(Boolean).join(" · ");
}

async function download(button, kind, options, filename) {
  if (button.dataset.downloading) return;
  button.dataset.downloading = "true";
  button.disabled = true;
  try {
    const blob = await (await api("exports/" + kind, "POST", options)).blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } catch (error) {
    notice(error.message);
  } finally {
    delete button.dataset.downloading;
    button.disabled = button.dataset.empty === "true";
  }
}

function editStyle(house, row, saved, refresh) {
  modal("Swatch style", `<form id="house-form"><div class="dialog-body">
    <fieldset class="house-shapes"><legend>Shape</legend><div>
    ${Object.entries(shapes).map(([key, shape]) => `<div class="shape-option">
      <div class="shape-stage">${canvasFor(row?.id || 0, row?.color || "#adadad", shape.name + " preview")}</div>
      <label><input type="radio" name="style" value="${key}" ${house.style === key ? "checked" : ""}>
        <b>${shape.name}</b><small>${shape.footprint}</small></label></div>`).join("")}
    </div></fieldset>
    <label class="toggle"><input type="checkbox" name="label" ${house.label ? "checked" : ""}>Raised filament ID</label>
    <label class="toggle"><input type="checkbox" name="sticker" ${house.sticker ? "checked" : ""}>Sticker recess <small>24 × 10 mm</small></label>
    <p class="hint">Applies to every swatch you generate in this studio.</p>
    <p class="error" role="alert"></p></div>
    <div class="dialog-foot"><button class="secondary" type="button" id="cancel-house">Cancel</button><button class="primary" type="submit">Save swatch style</button></div></form>`);
  const form = q("#house-form");
  const cleanups = new Map();
  function previewShapes() {
    for (const option of form.querySelectorAll(".shape-option")) {
      const radio = q("input", option);
      const stage = q(".shape-stage", option);
      const pose = paintedPose(q("canvas", stage)) || [-0.36, -0.81, -0.08];
      cleanups.get(option)?.();
      if (!q("canvas", stage))
        stage.innerHTML = canvasFor(row?.id || 0, row?.color || "#adadad", shapes[radio.value].name + " preview");
      cleanups.set(option, mountModels(stage, "swatches", row ? [row] : [], {
        pose, swatch: { style: radio.value, label: form.elements.label.checked, sticker: form.elements.sticker.checked },
      }));
    }
  }
  form.onclick = event => {
    const option = event.target.closest(".shape-option");
    if (option && !event.target.closest("label")) q("input", option).click();
  };
  form.onchange = event => {
    if (event.target.type === "checkbox") previewShapes();
  };
  q("#dialog").addEventListener("close", () => {
    for (const close of cleanups.values()) close();
  }, { once: true });
  previewShapes();
  q("#cancel-house").onclick = () => q("#dialog").close();
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector("[type=submit]");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const fields = form.elements;
      const next = await (await api("swatch-style", "PUT", {
        version: house.version, style: fields.style.value, label: fields.label.checked,
        sticker: fields.sticker.checked,
      })).json();
      if (form.isConnected) q("#dialog").close();
      saved(next);
    } catch (error) {
      q(".error", form).textContent = error.message;
      await refresh().catch(() => {});
    } finally {
      button.disabled = false;
    }
  };
}

export function showBench(state, addFilament, refresh) {
  const main = q("#main");
  const prior = state.filaments.find(row => row.id === state.selected);
  let printed = prior ? prior.swatched : state.filaments.length > 0 && state.filaments.every(row => row.swatched);
  main.innerHTML = header("Swatch bench",
    `<button class="secondary" id="house-settings">${icon("sliders", 16)}Swatch style</button>`) +
    `<div class="bench-layout"><section id="swatch-preview" aria-label="Swatch preview"></section>
    <section class="swatch-queue" aria-label="Library swatches"><div class="queue-heading"><h2>Library swatches</h2>
    <div class="view-switch" role="group" aria-label="Swatch status"></div></div>
    <div class="queue-rows"></div></section></div>
    <details class="bench-downloads"><summary>Batch files &amp; stand</summary><div>
      <button class="secondary" id="remaining">To-print ZIP</button><button class="secondary" id="batch">Full library ZIP</button>
      <button class="secondary" id="stand">Six-slot stand STL</button></div></details>`;
  const preview = q("#swatch-preview");
  const queue = q(".queue-rows");
  const tabs = q(".swatch-queue .view-switch");
  const inQueue = () => state.filaments.filter(row => row.swatched === printed);

  function bindSlicer(button, row) {
    button.hidden = !state.slicer;
    if (!state.slicer) return;
    button.title = "Open in " + state.slicer + " on the studio host";
    button.onclick = async () => {
      button.disabled = true;
      try {
        const result = await (await api("slicer", "POST", {filament_id: row?.id || 0, version: state.house.version})).json();
        notice("Opened in " + result.name + " on the studio host.");
      } catch (error) { notice(error.message); }
      finally { button.disabled = false; }
    };
  }

  function showPreview(row) {
    const house = state.house, shape = shapes[house.style];
    const label = row ? idLabel(row.id) : "SAMPLE";
    preview.innerHTML = `<div class="bench-preview-head"><h2>${shape.name}</h2>
      <small>${shape.footprint} · ${house.label ? "3" : "2.4"} mm thick</small></div>
      <div class="bench-model">${canvasFor(row?.id || 0, row?.color || "#adadad", (row?.name || "Sample") + " swatch")}</div>
      <div class="bench-caption"><div><h3>${esc(row?.name || "Sample swatch")}</h3>
      ${row ? `<small>${esc(material(row))} · ${label}</small>` : ""}</div>
      <div class="bench-actions"><button class="secondary" id="slicer" hidden>Open in slicer</button><button class="secondary" id="one">${icon("download", 15)}Download STL</button>
      ${row ? `<button class="primary" id="mark-swatch">${row.swatched ? "Move to print queue" : "Mark printed"}</button>` : ""}</div></div>`;
    mountGallery(q(".bench-model", preview), "swatches", row ? [row] : []);
    bindSlicer(q("#slicer"), row);
    q("#one").onclick = event => download(event.currentTarget, "swatch", { house_version: house.version, text: label },
      label + "-" + house.style + ".stl");
    if (row) q("#mark-swatch").onclick = async event => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      try {
        const next = await (await api("filaments/" + row.id, "PUT", { ...row, swatched: !row.swatched })).json();
        const remaining = inQueue();
        const index = remaining.findIndex(s => s.id === row.id);
        state.filaments = state.filaments.map(s => s.id === next.id ? next : s);
        if (preview.isConnected) {
          if (state.selected === row.id)
            state.selected = (remaining[index + 1] || remaining[index - 1])?.id ?? null;
          renderQueue();
          if (document.activeElement === document.body)
            (q("#mark-swatch", preview) || q('[aria-pressed="true"]', tabs)).focus({preventScroll: true});
        }
      } catch (error) {
        notice(error.message);
        await refresh().catch(() => {});
        if (preview.isConnected) renderQueue();
      } finally { button.disabled = false; }
    };
  }

  function renderQueue(focus = false) {
    const rows = inQueue();
    const row = rows.find(s => s.id === state.selected) || rows[0];
    state.selected = row?.id ?? null;
    const done = state.filaments.filter(s => s.swatched).length;
    tabs.innerHTML = [false, true].map(value => `<button type="button" data-printed="${value}" aria-pressed="${value === printed}">${value ? "Printed" : "To print"} <span>${value ? done : state.filaments.length - done}</span></button>`).join("");
    queue.innerHTML = rows.map(s => `<button class="queue-row" data-id="${s.id}" aria-pressed="${s === row}">
      <i aria-hidden="true" style="background:${esc(s.color)}"></i><span><b>${esc(s.name)}</b><small>${esc(material(s))}</small></span>
      <small>${idLabel(s.id)}</small></button>`).join("") ||
      (state.filaments.length ? `<p class="queue-empty">${printed ? "No swatches marked printed." : "Every swatch is marked printed."}</p>`
        : '<p class="queue-empty">Add a filament to start your swatch library.</p><button class="secondary" id="bench-add">Add filament</button>');
    if (q("#bench-add")) q("#bench-add").onclick = addFilament;
    for (const [id, empty] of [["#remaining", done === state.filaments.length], ["#batch", !state.filaments.length]]) {
      const button = q(id);
      button.dataset.empty = String(empty);
      button.disabled = empty || Boolean(button.dataset.downloading);
    }
    showPreview(row);
    const selected = queue.querySelector('[aria-pressed="true"]');
    if (selected) {
      const bounds = queue.getBoundingClientRect(), target = selected.getBoundingClientRect();
      if (target.top < bounds.top) queue.scrollTop += target.top - bounds.top;
      else if (target.bottom > bounds.bottom) queue.scrollTop += target.bottom - bounds.bottom;
    }
    if (focus) q('[aria-pressed="true"]', tabs)?.focus({preventScroll: true});
  }
  tabs.onclick = event => {
    const target = event.target.closest("[data-printed]");
    if (!target || target.getAttribute("aria-pressed") === "true") return;
    printed = target.dataset.printed === "true";
    queue.scrollTop = 0;
    renderQueue(true);
  };
  queue.onclick = event => {
    const button = event.target.closest(".queue-row");
    if (!button || button.getAttribute("aria-pressed") === "true") return;
    queue.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-pressed", "true");
    state.selected = Number(button.dataset.id);
    showPreview(state.filaments.find(row => row.id === state.selected));
  };
  q("#house-settings").onclick = () => editStyle(state.house, state.filaments.find(s => s.id === state.selected), next => {
    state.house = next;
    configureSwatchPreviews(next);
    if (preview.isConnected) renderQueue();
    notice("Swatch style saved.");
  }, refresh);
  q("#remaining").onclick = event => download(event.currentTarget, "library",
    { house_version: state.house.version, pending_only: true }, "lab-studio-to-print.zip");
  q("#batch").onclick = event => download(event.currentTarget, "library", { house_version: state.house.version }, "lab-studio-swatches.zip");
  q("#stand").onclick = event => download(event.currentTarget, "stand", {}, "lab-studio-six-slot-stand.stl");
  renderQueue();
  api("slicer").then(r => r.json()).then(({name}) => {
    state.slicer = name;
    if (preview.isConnected) bindSlicer(q("#slicer", preview), state.filaments.find(s => s.id === state.selected));
  }).catch(() => {});
}
