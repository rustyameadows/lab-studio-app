import { diameterLabel, materialFor, profileFor } from "./catalog-data.js";
import { canvasFor, mountModels } from "./gallery.js";
import { modelScale } from "./models.js";
import { fileImage, photoCanvas } from "./photos.js";
import { api, esc, icon, idLabel, modal, notice, q } from "./ui.js";

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

function fact(label, value) {
  return value ? `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>` : "";
}

// Carry the painted reel above the sheet so it can cross the dialog's edges.
function liftPreview(dialog, source, target) {
  const from = source.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  if (
    !from.width || !from.height || !to.width || !to.height ||
    from.bottom <= 0 || from.top >= innerHeight
  ) return;

  const panel = dialog.getBoundingClientRect();
  const dx = from.left + from.width / 2 - to.left - to.width / 2;
  const dy = from.top + from.height / 2 - to.top - to.height / 2;
  const scale =
    modelScale(to.width, to.height) / modelScale(from.width, from.height);
  const reel = document.createElement("canvas");
  reel.className = "filament-lift";
  reel.setAttribute("aria-hidden", "true");
  reel.width = source.width;
  reel.height = source.height;
  reel.getContext("2d").drawImage(source, 0, 0);
  Object.assign(reel.style, {
    left: (to.left - panel.left + (to.width - from.width) / 2) + "px",
    top: (to.top - panel.top + (to.height - from.height) / 2) + "px",
    width: from.width + "px",
    height: from.height + "px",
  });
  dialog.append(reel);
  source.classList.add("filament-origin");
  target.classList.add("filament-landing");
  const motion = reel.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(1)` },
      { transform: `translate(0, 0) scale(${scale})` },
    ],
    { duration: 360, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "both" },
  );
  const events = new AbortController();
  function settle() {
    if (events.signal.aborted) return;
    events.abort();
    reel.remove();
    target.classList.remove("filament-landing");
    motion.cancel();
  }
  motion.finished.then(settle, settle);
  // Let a second action take over immediately, including a resize or scrolling the sheet.
  for (const name of ["pointerdown", "keydown", "wheel"]) {
    dialog.addEventListener(name, settle, {
      capture: true, passive: true, signal: events.signal,
    });
  }
  window.addEventListener("resize", settle, { signal: events.signal });
  reducedMotion.addEventListener("change", settle, { signal: events.signal });
  return { motion, settle };
}

export function showFilament(
  row,
  initialPreview,
  edit,
  selectForBench,
  opening,
  animate = false,
) {
  const line = materialFor(row.material_id);
  const profile = profileFor(row.profile_id);
  const views = { spools: "Spool", swatches: "Swatch" };
  if (row.has_photo) views.photo = "Label photo";
  const editButton = `<button class="primary" id="edit-filament">${icon("edit", 16)}Edit filament</button>`;
  const dialog = q("#dialog");
  const root = q("#dialog-content");
  const entrance = animate && !dialog.open && !reducedMotion.matches;
  dialog.classList.toggle("filament-enter", entrance);
  dialog.classList.toggle("filament-sheet-only", entrance && !opening?.source);
  modal(
    row.name,
    `<div class="dialog-body filament-detail"><div class="filament-overview">
      <section class="filament-media" aria-label="Filament preview">
        <div class="preview-bar"><div class="view-switch" role="group" aria-label="Preview">
          ${Object.entries(views)
            .map(
              ([mode, label]) =>
                `<button type="button" data-preview="${mode}" aria-pressed="${mode === "spools"}">${label}</button>`,
            )
            .join("")}
        </div><span>${idLabel(row.id)}</span></div>
        <div id="filament-stage" class="gallery-frame"></div>
      </section>
      <div class="filament-specs">
        <h2>Filament details</h2>
        <dl>${fact("Maker", row.brand || (line?.maker !== "Other" && line?.maker))}
          ${fact("Material", line?.name || row.material)}
          ${line && row.material && row.material !== line.name ? fact("Material type", row.material) : ""}
          ${fact("Diameter", row.diameter_mm && diameterLabel(row.diameter_mm) + " mm")}
          ${fact("Finish", row.finish)}
          <div><dt>Display color</dt><dd><i class="detail-color" style="background:${esc(row.color)}"></i>${esc(row.color.toUpperCase())}</dd></div>
          ${fact("Packaging", profile.id ? profile.name : "Unspecified")}
          ${fact("Product ID", row.code)}
          ${fact("Location", row.location)}
          ${row.url ? `<div><dt>Product link</dt><dd><a class="detail-link" href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">Product page ↗</a></dd></div>` : ""}
        </dl>
        ${row.notes ? `<section class="filament-notes"><h3>Notes</h3><p>${esc(row.notes)}</p></section>` : ""}
        <div class="filament-swatch"><div><h3>Physical swatch</h3><p>${row.swatched ? "Marked as printed" : "To swatch"}</p></div><a class="secondary" id="filament-bench" href="#bench">Design swatch</a></div>
      </div>
    </div>
    <section class="filament-prints"><div class="section-title"><h2>Print history</h2><button class="secondary" id="log-print">${icon("plus", 15)}Log a print</button></div>
      <div class="print-list" aria-live="polite"><p>Loading prints…</p></div></section></div>`,
    editButton,
  );
  root.scrollTop = 0;
  let unmount,
    lift,
    currentPreview = initialPreview;
  function releaseSheetHeight() {
    root.style.removeProperty("--filament-sheet-height");
    window.removeEventListener("resize", releaseSheetHeight);
  }
  function dispose() {
    releaseSheetHeight();
    lift?.settle();
    opening?.source?.classList.remove("filament-origin");
    unmount?.();
    unmount = null;
    dialog.classList.remove("filament-enter", "filament-sheet-only");
    dialog.removeEventListener("beforetoggle", onToggle);
    dialog.removeEventListener("close", onClose);
  }
  function onToggle(event) {
    if (event.newState === "closed") dispose();
  }
  function onClose() {
    if (!dialog.open) dispose();
  }
  dialog.addEventListener("beforetoggle", onToggle);
  dialog.addEventListener("close", onClose);
  const back = () => showFilament(row, currentPreview, edit, selectForBench);
  q("#edit-filament").onclick = () => {
    dispose();
    edit();
    q("#record-form input[name=name]")?.focus({ preventScroll: true });
  };
  q("#filament-bench").onclick = selectForBench;
  const stage = q("#filament-stage");
  const modes = root.querySelectorAll("[data-preview]");
  function preview(mode, from) {
    lift?.settle();
    lift = null;
    unmount?.();
    unmount = null;
    currentPreview = mode;
    modes.forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.preview === mode)),
    );
    if (mode === "photo") {
      stage.innerHTML = `<img alt="${esc(row.name)} spool label" src="/api/v1/filaments/${row.id}/photo?v=${row.version}">`;
    } else {
      stage.innerHTML = canvasFor(
        row.id,
        row.color,
        row.name + " " + views[mode].toLowerCase(),
      );
      if (entrance && from?.source)
        lift = liftPreview(dialog, from.source, stage.querySelector("canvas"));
      unmount = mountModels(stage, mode, [row], from, lift?.motion);
    }
  }
  modes.forEach((b) => (b.onclick = () => preview(b.dataset.preview)));
  preview(initialPreview, opening);

  const list = q(".print-list", root);
  const endpoint = "filaments/" + row.id + "/prints";
  const photoUrl = (id) => "/api/v1/" + endpoint + "/" + id + "/photo";
  let printRequest = 0;
  async function loadPrints() {
    const request = ++printRequest;
    try {
      const prints = await (await api(endpoint)).json();
      if (!list.isConnected || !dialog.open || request !== printRequest) return;
      if (prints.length && entrance) {
        // Keep the landing point fixed. Longer print histories scroll inside the sheet.
        root.style.setProperty("--filament-sheet-height", root.offsetHeight + "px");
        window.addEventListener("resize", releaseSheetHeight, { once: true });
      }
      list.innerHTML = prints.length
        ? prints
            .map((entry) => {
              const day = new Date(
                entry.printed_on + "T12:00:00",
              ).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              });
              return `<article class="print-entry" data-print="${entry.id}">
          ${entry.has_photo ? `<button class="print-thumbnail" aria-label="View photo of ${esc(entry.name)}"><img loading="lazy" alt="" src="${photoUrl(entry.id)}"></button>` : ""}
          <div><h3>${esc(entry.name)}</h3><time datetime="${esc(entry.printed_on)}">${esc(day)}</time></div>
          <button class="plain remove-print" aria-label="Remove ${esc(entry.name)} from print history">Remove</button></article>`;
            })
            .join("")
        : "<p>No prints logged yet.</p>";
      list.querySelectorAll(".print-entry").forEach((entry) => {
        const id = entry.dataset.print;
        const name = entry.querySelector("h3").textContent;
        const thumb = entry.querySelector(".print-thumbnail");
        if (thumb)
          thumb.onclick = () => {
            dispose();
            modal(
              name,
              `<div class="dialog-body"><img class="print-photo" src="${photoUrl(id)}" alt="${esc(name)} printed in ${esc(row.name)}"></div><div class="dialog-foot"><button class="secondary" id="print-back">Back to filament</button></div>`,
            );
            q("#print-back").onclick = back;
          };
        entry.querySelector(".remove-print").onclick = () => {
          dispose();
          modal(
            "Remove print?",
            `<div class="dialog-body"><p>Remove ${esc(name)} from this filament’s history?</p><p class="error" role="alert"></p></div><div class="dialog-foot"><button class="secondary" id="cancel-print">Cancel</button><button class="primary" id="confirm-print">Remove print</button></div>`,
          );
          q("#cancel-print").onclick = back;
          const confirm = q("#confirm-print");
          confirm.onclick = async () => {
            confirm.disabled = true;
            try {
              await api(endpoint + "/" + id, "DELETE");
              if (confirm.isConnected && dialog.open) back();
            } catch (err) {
              if (confirm.isConnected)
                q(".error", q("#dialog")).textContent = err.message;
              confirm.disabled = false;
            }
          };
        };
      });
    } catch (err) {
      if (list.isConnected && request === printRequest) {
        list.innerHTML = `<p role="alert">${esc(err.message)} <button class="text-action">Retry</button></p>`;
        list.querySelector("button").onclick = loadPrints;
      }
    }
  }
  q("#log-print").onclick = () => {
    dispose();
    logPrint(row, endpoint, back);
  };
  loadPrints();
}

function logPrint(row, endpoint, back) {
  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  modal(
    "Log a print",
    `<form id="print-form"><div class="dialog-body">
    <p>${esc(row.name)} · ${idLabel(row.id)}</p>
    <label class="field"><span>Print name</span><input name="name" required maxlength="120" autofocus></label>
    <label class="field"><span>Print date</span><input name="printed_on" type="date" required value="${today}"></label>
    <label class="field"><span>Photo of the print (optional)</span><input name="photo" type="file" accept="image/*"></label>
    <p class="error" role="alert"></p></div><div class="dialog-foot"><button class="secondary" id="cancel-log" type="button">Cancel</button><button class="primary save" type="submit">Save print</button></div></form>`,
  );
  q("#cancel-log").onclick = back;
  const form = q("#print-form");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const save = q(".save", form);
    if (save.disabled) return;
    save.disabled = true;
    const payload = {
      name: form.elements.name.value,
      printed_on: form.elements.printed_on.value,
    };
    const file = form.elements.photo.files[0];
    try {
      if (file)
        payload.photo = photoCanvas(await fileImage(file)).toDataURL(
          "image/jpeg",
          0.78,
        );
      if (!form.isConnected || !q("#dialog").open) return;
      await api(endpoint, "POST", payload);
      if (form.isConnected && q("#dialog").open) back();
      notice("Print logged.");
    } catch (err) {
      q(".error", form).textContent = err.message;
    } finally {
      save.disabled = false;
    }
  };
}
