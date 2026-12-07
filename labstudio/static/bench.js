import { download } from "./download.js";
import { swatchProfile, profileRequest } from "./print-profiles.js";
import { canvasFor, configureSwatchPreviews, mountGallery, paintedPose } from "./gallery.js";
import { materialFor } from "./catalog-data.js";
import { api, esc, header, idLabel, modal, notice, q } from "./ui.js";

import { openStandMaker } from "./stand-maker.js";
import { editStyle, swatchShapes } from "./swatch-dialogs.js";

function material(row) {
  return [row.brand, materialFor(row.material_id)?.name || row.material].filter(Boolean).join(" · ");
}

export function showBench(state, addFilament, refresh) {
  const main = q("#main");
  main.innerHTML = header("Swatch bench", '<div class="bench-actions"><button class="secondary" id="stand">Stand maker</button><button class="secondary" id="house-settings">Swatch style</button></div>') +
    `<div class="bench-layout"><div class="bench-work"><section id="swatch-preview" aria-label="Swatch preview"></section>
      <section class="bench-downloads" aria-label="Batch downloads">
        <button id="remaining">To-print ZIP</button><button id="batch">Full library ZIP</button>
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
        await profileReady;
        if (!button.isConnected) return;
        const result = await (await api("slicer", "POST", {filament_id: row?.id || 0, version: state.house.version, ...profileRequest(preview,state.preferences)})).json();
        notice("Opened in " + result.name + " on the studio host.");
      } catch (error) { notice(error.message); }
      finally { button.disabled = false; }
    };
  }

  let back = false, selectedProfile, profileReady;
  function showPreview(row, keepPose = false) {
    const house = state.house, shape = swatchShapes(state)[house.style];
    const previous = q("canvas", preview);
    const pose = keepPose && previous?.dataset.id === String(row?.id || 0) ? paintedPose(previous) : null;
    const format = house.fields.length && house.text_filament && house.text_filament !== "same" ? "3mf" : "stl";
    const label = row ? idLabel(row.id) : "SAMPLE";
    const catalog = row && materialFor(row.material_id);
    const available = { brand: row?.brand || catalog?.maker, material: catalog?.name || row?.material,
      color: row?.name, id: label };
    const raised = house.mark_relief === "raised" && house.fields.some(f => !row || available[f]);
    preview.innerHTML = `<div class="bench-preview-head"><h2>${esc(shape.name)}</h2>
      <small>${shape.footprint} · ${Number(((shape.thickness ?? 2.4) + (raised ? .6 : 0)).toFixed(2))} mm thick</small></div>
      <button class="flip-swatch" type="button">${back ? "View front" : "View back"}</button><div class="bench-model">${canvasFor(row?.id || 0, row?.color || "#adadad", (row?.name || "Sample") + " swatch")}</div>
      <div class="swatch-profile"></div><div class="bench-caption"><div><h3>${esc(row?.name || "Sample swatch")}</h3>
      ${row ? `<small>${esc(material(row))} · ${label}</small>` : ""}</div>
      <div class="bench-actions"><button class="secondary" id="slicer" hidden>Open in slicer</button><button class="secondary" id="one">Download ${format.toUpperCase()}</button>
      ${row && state.devices.some(d=>["P1S","P2S"].includes(d.model)) ? '<button class="secondary" id="queue-swatch">Queue swatch</button>' : ""}
      ${row ? `<button class="primary" id="mark-swatch">${row.swatched ? "Mark unprinted" : "Mark printed"}</button>` : ""}</div></div>`;
    const downloadButton = q("#one", preview);
    const multicolor = format === "3mf";
    profileReady = (row || multicolor) && swatchProfile(q(".swatch-profile", preview), state, multicolor, selectedProfile, (value, initial) => {
      if (!initial) selectedProfile = value;
      downloadButton.textContent = "Download " + (value ? "3MF" : format.toUpperCase());
    });
    function showFace(restoredPose) {
      mountGallery(q(".bench-model", preview), "swatches", row ? [row] : [], {pose: restoredPose || [(back ? Math.PI : 0)-.25,-.28,0]});
      q(".flip-swatch",preview).textContent = back ? "View front" : "View back";
    }
    q(".flip-swatch",preview).onclick = () => { back = !back; showFace(); };
    showFace(pose);
    bindSlicer(q("#slicer"), row);
    downloadButton.onclick = async () => {
      await profileReady;
      if (!downloadButton.isConnected) return;
      return download(downloadButton, "swatch", { house_version: house.version, filament_id: row?.id || 0, ...profileRequest(preview,state.preferences) },
        label + "-" + house.style + "." + format);
    };
    const queueSwatch = q("#queue-swatch",preview);
    if (queueSwatch) queueSwatch.onclick = async () => {
      await profileReady;
      if (!queueSwatch.isConnected) return;
      const profile = profileRequest(preview,state.preferences);
      const machine = state.preferences.find(p=>p.id===profile.print_profile_id)?.print_profile?.machine;
      const printers = state.devices.filter(d=>["P1S","P2S"].includes(d.model) && (!machine || d.model===machine));
      modal("Queue swatch", `<form id="queue-one"><div class="dialog-body"><h3>${esc(row.name)} · ${esc(shape.name)}</h3>
        <label class="field"><span>Printer</span><select name="printer" aria-label="Printer" required>${printers.map(d=>
          `<option value="${d.id}" ${d.model===profile.standard_machine?"selected":""}>${esc(d.name)}</option>`).join("")}</select></label>
        <p class="error" role="alert"></p></div><div class="dialog-foot"><button type="button" class="secondary">Cancel</button>
        <button type="submit" class="primary">Slice and queue</button></div></form>`);
      const form=q("#queue-one");
      form.querySelector('[type="button"]').onclick=()=>q("#dialog").close();
      form.onsubmit=async e=>{
        e.preventDefault();const submit=form.querySelector('[type="submit"]');submit.disabled=true;submit.textContent="Slicing…";
        const id=form.elements.printer.value;
        try {
          await api("devices/"+id+"/queue/swatch","POST",{...profile,house_version:house.version,filament_id:row.id});
          if(form.isConnected)q("#dialog").close();
          notice("Swatch queued for "+printers.find(d=>String(d.id)===id).name+".");
        }catch(err){q(".error",form).textContent=err.message;}
        finally{submit.disabled=false;submit.textContent="Slice and queue";}
      };
    };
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

  function renderQueue(keepPose = false) {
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
    showPreview(row, keepPose);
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
  for (const [selector, pending] of [["#remaining", true], ["#batch", false]]) {
    q(selector).onclick = async event => {
      const button = event.currentTarget;
      await profileReady;
      const options = {house_version: state.house.version, pending_only: pending, ...profileRequest(preview, state.preferences)};
      return download(button, "library", options, pending ? "lab-studio-to-print.zip" : "lab-studio-swatches.zip");
    };
  }
  q("#stand").onclick = () => openStandMaker(state, download);
  renderQueue();
  api("slicer").then(r => r.json()).then(({name}) => {
    state.slicer = name;
    if (preview.isConnected) bindSlicer(q("#slicer", preview), state.filaments.find(s => s.id === state.selected));
  }).catch(() => {});
  return () => renderQueue(true);
}
