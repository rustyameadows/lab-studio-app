import { api, esc, icon, idLabel } from "./ui.js";
import { drawModel, swatchMesh } from "./models.js";

import { materialFor, profileFor } from "./catalog-data.js";
import { reelMesh } from "./reels.js";
import { surface } from "./surfaces.js";

export const libraryViews = {
  spools: "Spools",
  swatches: "Swatches",
  colors: "Colors",
  list: "List",
};
const key = "lab-studio.library-view";
export function savedView() {
  try {
    const value = localStorage.getItem(key);
    return Object.hasOwn(libraryViews, value) ? value : "spools";
  } catch {
    return "spools";
  }
}
export function setView(value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* A private window can still switch views. */
  }
}

let cleanup;
const reels = new Map();
const swatches = new Map();
function geometry(mode, id, row, profile) {
  if (mode === "spools") {
    const key = [profile.id, row.diameter_mm, row.grams].join("/");
    if (!reels.has(key)) {
      if (reels.size >= 8) reels.delete(reels.keys().next().value);
      reels.set(key, reelMesh(profile, row.diameter_mm, row.grams));
    }
    return reels.get(key);
  }
  const label = id ? idLabel(id) : "SAMPLE";
  if (!swatches.has(label)) {
    if (swatches.size >= 32) swatches.delete(swatches.keys().next().value);
    swatches.set(
      label,
      api("exports/swatch", "POST", {
        style: "index",
        text: label,
        label: true,
        sticker: false,
      })
        .then((r) => r.arrayBuffer())
        .then(swatchMesh)
        .catch((error) => {
          swatches.delete(label);
          throw error;
        }),
    );
  }
  return swatches.get(label);
}
export function stopGallery() {
  cleanup?.();
  cleanup = null;
}

export function mountModels(root, mode, rows = []) {
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const models = new Map(),
    startAngle = mode === "spools" ? [-0.68, -0.28] : [-0.32, -0.49];
  let frame = 0;
  const hoverMotion = matchMedia(
    "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)",
  );
  const handlers = new AbortController();
  let spinning = null;
  let lastTurn = 0;
  const dirty = new Set();
  function repaint(canvas) {
    dirty.add(canvas);
    if (frame) return;
    frame = requestAnimationFrame(paint);
  }
  function paint(now) {
    frame = 0;
    if (spinning) {
      const item = models.get(spinning);
      if (
        !item?.visible ||
        !spinning.isConnected ||
        !hoverMotion.matches ||
        document.hidden ||
        (document.querySelector("dialog[open]") &&
          !spinning.closest("dialog[open]"))
      ) {
        spinning = null;
      } else if (item.data && now - lastTurn >= 1000 / 24) {
        item.yaw += Math.min(now - lastTurn, 100) * ((Math.PI * 2) / 24000);
        lastTurn = now;
        dirty.add(spinning);
      }
    }
    for (const target of dirty) {
      const item = models.get(target);
      if (item?.data && item.visible && target.isConnected)
        drawModel(
          target,
          item.data,
          target.dataset.color,
          item.yaw,
          item.pitch,
          item.surface,
        );
    }
    dirty.clear();
    if (spinning) frame = requestAnimationFrame(paint);
  }
  const resized = new ResizeObserver((entries) =>
    entries.forEach((entry) => repaint(entry.target)),
  );
  const visible = new IntersectionObserver(
    (entries) =>
      entries.forEach(async (entry) => {
        const canvas = entry.target,
          item = models.get(canvas);
        if (!item) return;
        item.visible = entry.isIntersecting;
        if (!item.visible) {
          item.data = null;
          return;
        }
        try {
          item.data ??= await geometry(
            mode,
            item.row.id,
            item.row,
            item.profile,
          );
          repaint(canvas);
        } catch {
          if (canvas.isConnected)
            canvas.replaceWith(
              document.createTextNode(
                "Preview unavailable. Reopen this view to retry.",
              ),
            );
        }
      }),
    { rootMargin: "120px" },
  );
  for (const canvas of root.querySelectorAll("canvas")) {
    const row = byId.get(canvas.dataset.id) || {};
    const profile = profileFor(row.profile_id);
    if (mode === "spools" && profile.appearance.face === "unverified") {
      canvas.title = "Filament only · reel appearance unverified";
    }
    const item = {
      row,
      profile,
      surface:
        mode === "spools"
          ? surface(profile, row.diameter_mm, row.finish)
          : null,
      yaw: startAngle[0],
      pitch: startAngle[1],
      visible: false,
    };
    models.set(canvas, item);
    resized.observe(canvas);
    visible.observe(canvas);
    let drag = null;
    if (mode === "spools") {
      const area = canvas.closest(".index-card, .gallery-card") || canvas;
      area.addEventListener(
        "pointerenter",
        (event) => {
          if (
            !hoverMotion.matches ||
            event.pointerType === "touch" ||
            event.buttons
          )
            return;
          spinning = canvas;
          lastTurn = performance.now();
          repaint(canvas);
        },
        { signal: handlers.signal },
      );
      area.addEventListener(
        "pointerleave",
        () => {
          if (spinning === canvas) spinning = null;
        },
        { signal: handlers.signal },
      );
    }
    const turn = (x, y) => {
      item.yaw += x;
      item.pitch = Math.max(-1.45, Math.min(1.45, item.pitch + y));
      repaint(canvas);
    };
    const card = canvas.closest(".catalog-card-button");
    const control = card || canvas;
    let dragged = false;
    control.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      spinning = null;
      dragged = false;
      control.setPointerCapture(e.pointerId);
      drag = [e.clientX, e.clientY];
    };
    control.onpointermove = (e) => {
      if (!drag || !e.isPrimary) return;
      const dx = e.clientX - drag[0],
        dy = e.clientY - drag[1];
      if (card && !dragged && Math.hypot(dx, dy) < 6) return;
      dragged = true;
      turn(dx * 0.013, dy * 0.012);
      drag = [e.clientX, e.clientY];
    };
    control.onlostpointercapture = () => (drag = null);
    if (card)
      card.onclick = (e) => {
        if (dragged && e.detail) e.stopPropagation();
      };
    const reset = () => {
      [item.yaw, item.pitch] = startAngle;
      repaint(canvas);
    };
    if (!card) canvas.ondblclick = reset;
    control.onkeydown = (e) => {
      spinning = null;
      const arrows = {
        ArrowLeft: [-0.16, 0],
        ArrowRight: [0.16, 0],
        ArrowUp: [0, -0.16],
        ArrowDown: [0, 0.16],
      };
      if (arrows[e.key]) {
        e.preventDefault();
        turn(...arrows[e.key]);
      }
      if (e.key === "Home") {
        e.preventDefault();
        reset();
      }
    };
  }
  return () => {
    handlers.abort();
    spinning = null;
    visible.disconnect();
    resized.disconnect();
    cancelAnimationFrame(frame);
    dirty.clear();
    models.clear();
  };
}
export function canvasFor(id, color, name) {
  const access = name
    ? `tabindex="0" aria-label="${esc(name)}. Drag or use arrow keys to rotate. Home resets the view."`
    : 'aria-hidden="true"';
  return `<canvas ${access} data-id="${esc(id)}" data-color="${esc(color)}"></canvas>`;
}
export function mountGallery(root, mode, rows) {
  stopGallery();
  cleanup = mountModels(root, mode, rows);
}
export function emptyPreview(root, mode, add) {
  const noun = mode === "spools" ? "spool" : "swatch";
  root.innerHTML =
    '<div class="sample-empty"><div class="sample-instructions"><h2>No spools yet</h2><p>Add a spool with its material and color, or start with a photo of its label.</p><button class="text-action" id="empty-action">Add your first spool ' +
    icon("arrow", 15) +
    '</button></div><figure><div class="gallery-frame">' +
    canvasFor(0, "#eeeeee", "Sample " + noun) +
    "</div><figcaption>Sample " +
    noun +
    " · Drag to rotate</figcaption></figure></div>";
  root.querySelector("#empty-action").onclick = add;
  mountGallery(root, mode);
}
export function gallery(root, rows, mode, open) {
  const flat = mode === "colors";
  root.innerHTML =
    (flat
      ? ""
      : '<p class="gallery-help">Drag a model to rotate. Select its name to edit the spool.</p>') +
    '<div class="gallery">' +
    rows
      .map(
        (s) =>
          '<article class="gallery-card"><div class="gallery-frame">' +
          (flat
            ? '<button class="flat-color" data-open="' +
              s.id +
              '" style="background:' +
              esc(s.color) +
              '" aria-label="Edit ' +
              esc(s.name) +
              '"></button>'
            : canvasFor(s.id, s.color, s.name)) +
          '</div><button class="gallery-info" data-open="' +
          s.id +
          '"><b>' +
          esc(s.name) +
          "</b><small>" +
          idLabel(s.id) +
          '</small></button><div class="gallery-detail">' +
          esc(
            [
              materialFor(s.material_id)?.name || s.material,
              s.diameter_mm ? s.diameter_mm + " mm" : "",
              s.profile_id &&
              s.brand &&
              s.brand !== profileFor(s.profile_id).maker
                ? s.brand
                : "",
              s.profile_id
                ? profileFor(s.profile_id).maker +
                  " · " +
                  profileFor(s.profile_id).name
                : s.brand,
              s.finish,
              s.location,
            ]
              .filter(Boolean)
              .join(" · "),
          ) +
          "</div></article>",
      )
      .join("") +
    "</div>";
  root
    .querySelectorAll("[data-open]")
    .forEach(
      (el) =>
        (el.onclick = () =>
          open(rows.find((s) => s.id === Number(el.dataset.open)))),
    );
  if (!flat) mountGallery(root, mode, rows);
}
