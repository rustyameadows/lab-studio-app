import { canvasFor, configureSwatchPreviews, mountGallery } from "./gallery.js";
import { materialFor } from "./catalog-data.js";
import { api, esc, header, idLabel, notice, q } from "./ui.js";

import { editStyle, swatchShapes } from "./swatch-dialogs.js";

function material(row) {
  return [row.brand, materialFor(row.material_id)?.name || row.material].filter(Boolean).join(" · ");
}

async function download(button, kind, options, filename, errorBox) {
  if (button.dataset.downloading) return;
  button.dataset.downloading = "true";
  button.disabled = true;
  if (errorBox) errorBox.textContent = "";
  try {
    const response = await api("exports/" + kind, "POST", options);
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = kind === "swatch" ? (response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] || filename) : filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } catch (error) {
    if (errorBox) errorBox.textContent = error.message;
    else notice(error.message);
  } finally {
    delete button.dataset.downloading;
    button.disabled = button.dataset.empty === "true";
  }
}

export function showBench(state, addFilament, refresh) {
  const main = q("#main");
  main.innerHTML = header("Swatch bench", '<button class="secondary" id="house-settings">Swatch style</button>') +
    `<div class="bench-layout"><div class="bench-work"><section id="swatch-preview" aria-label="Swatch preview"></section>
      <section class="bench-downloads" aria-label="Batch and stand downloads">
        <button id="remaining">To-print ZIP</button><button id="batch">Full library ZIP</button><button id="stand">Six-slot stand STL</button>
      </section></div><section class="swatch-queue" aria-label="Library swatches"><div class="queue-rows"></div></section></div>`;
  const preview = q("#swatch-preview");
  const queue = q(".queue-rows");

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

  let back = false;
  function showPreview(row) {
    const house = state.house, shape = swatchShapes(state)[house.style];
    const format = house.mark_relief !== "recessed" && house.fields.length && house.text_filament && house.text_filament !== "same" ? "3mf" : "stl";
    const label = row ? idLabel(row.id) : "SAMPLE";
    const catalog = row && materialFor(row.material_id);
    const available = { brand: row?.brand || catalog?.maker, material: catalog?.name || row?.material,
      color: row?.name, id: label };
    const raised = house.mark_relief !== "recessed" && house.fields.some(f => !row || available[f]);
    q("#stand").hidden = shape.fitsStand === false;
    preview.innerHTML = `<div class="bench-preview-head"><h2>${esc(shape.name)}</h2>
      <small>${shape.footprint} · ${Number(((shape.thickness ?? 2.4) + (raised ? .6 : 0)).toFixed(2))} mm thick</small></div>
      <button class="flip-swatch" type="button">${back ? "View front" : "View back"}</button><div class="bench-model">${canvasFor(row?.id || 0, row?.color || "#adadad", (row?.name || "Sample") + " swatch")}</div>
      <div class="bench-caption"><div><h3>${esc(row?.name || "Sample swatch")}</h3>
      ${row ? `<small>${esc(material(row))} · ${label}</small>` : ""}</div>
      <div class="bench-actions"><button class="secondary" id="slicer" hidden>Open in slicer</button><button class="secondary" id="one">Download ${format.toUpperCase()}</button>
      ${row ? `<button class="primary" id="mark-swatch">${row.swatched ? "Move to print queue" : "Mark printed"}</button>` : ""}</div></div>`;
    function showFace() {
      mountGallery(q(".bench-model", preview), "swatches", row ? [row] : [], {pose:[(back ? Math.PI : 0)-.25,-.28,0]});
      q(".flip-swatch",preview).textContent = back ? "View front" : "View back";
    }
    q(".flip-swatch",preview).onclick = () => { back = !back; showFace(); };
    showFace();
    bindSlicer(q("#slicer"), row);
    q("#one").onclick = event => download(event.currentTarget, "swatch", { house_version: house.version, filament_id: row?.id || 0 },
      label + "-" + house.style + "." + format);
    if (row) q("#mark-swatch").onclick = async event => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      try {
        const next = await (await api("filaments/" + row.id, "PUT", { ...row, swatched: !row.swatched })).json();
        const index = state.filaments.findIndex(s => s.id === next.id);
        state.filaments = state.filaments.map(s => s.id === next.id ? next : s);
        if (preview.isConnected) {
          if (!row.swatched) {
            const nextPending = state.filaments.slice(index + 1).find(s => !s.swatched)
              || state.filaments.find(s => !s.swatched);
            state.selected = nextPending?.id ?? row.id;
          }
          renderQueue();
          q("#mark-swatch", preview)?.focus({preventScroll: true});
          notice(next.swatched ? "Marked " + row.name + " printed." : "Returned " + row.name + " to print.");
        }
      } catch (error) {
        notice(error.message);
        await refresh().catch(() => {});
        if (preview.isConnected) renderQueue();
      } finally { button.disabled = false; }
    };
  }

  function renderQueue() {
    const pending = state.filaments.filter(s => !s.swatched);
    const printed = state.filaments.filter(s => s.swatched);
    const row = state.filaments.find(s => s.id === state.selected) || pending[0] || printed[0];
    state.selected = row?.id ?? null;
    const done = printed.length;
    function group(title, rows) {
      if (!rows.length) return "";
      return `<section><h2>${title} <small>${rows.length}</small></h2>${rows.map(s =>
        `<button class="queue-row" data-id="${s.id}" aria-current="${s === row}">
          <i aria-hidden="true" style="background:${esc(s.color)}"></i>
          <span><b>${esc(s.name)}</b><small>${esc(material(s))}</small></span></button>`).join("")}</section>`;
    }
    queue.innerHTML = group("To print", pending) + group("Printed", printed) ||
      '<p class="queue-empty">Add a filament to make your first swatch.</p><button class="secondary" id="bench-add">Add filament</button>';
    if (q("#bench-add")) q("#bench-add").onclick = addFilament;
    for (const [id, empty] of [["#remaining", done === state.filaments.length], ["#batch", !state.filaments.length]]) {
      const button = q(id);
      button.hidden = empty;
      button.dataset.empty = String(empty);
      button.disabled = empty || Boolean(button.dataset.downloading);
    }
    showPreview(row);
  }
  queue.onclick = event => {
    const button = event.target.closest(".queue-row");
    if (!button || button.getAttribute("aria-current") === "true") return;
    queue.querySelector('[aria-current="true"]')?.setAttribute("aria-current", "false");
    button.setAttribute("aria-current", "true");
    state.selected = Number(button.dataset.id);
    showPreview(state.filaments.find(row => row.id === state.selected));
    if (matchMedia("(max-width: 760px)").matches) {
      preview.tabIndex = -1;
      preview.focus({preventScroll: true});
      preview.scrollIntoView({block: "start"});
    }
  };
  q("#house-settings").onclick = () => editStyle(state, download, next => {
    state.house = next;
    configureSwatchPreviews(next, state.filaments);
    if (preview.isConnected) renderQueue();
    notice("Swatch style saved.");
  }, async () => {
    await refresh();
    if (preview.isConnected) renderQueue();
  });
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
