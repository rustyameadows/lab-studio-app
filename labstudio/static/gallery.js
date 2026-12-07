import { api, esc, icon, idLabel } from "./ui.js";
import { copyModel, drawModel, swatchMesh } from "./models.js";
import { bindCardOrbit } from "./card-orbit.js";

import { materialFor, profileFor } from "./catalog-data.js";
import { cachedReelMesh } from "./reels.js";
import { surface } from "./surfaces.js";
import { mountSpoolShelf } from "./spool-shelf.js";

export const libraryViews = {
  spools: "Spools",
  shelf: "Spool shelf",
  wheel: "Spool color wheel",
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
const swatches = new Map();
let houseStyle;
let studioFilaments = [];
export const rgb = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);
export function textColor(style) {
  if (!style?.fields?.length || !style.text_filament || style.text_filament === "same") return null;
  return studioFilaments.find(row => row.id === style.text_filament)?.color || "#EEEEEE";
}
export function configureSwatchPreviews(house, filaments) {
  if (houseStyle?.version !== house.version) swatches.clear();
  houseStyle = house;
  studioFilaments = filaments;
}
function geometry(mode, id, row, profile, draft) {
  if (mode === "spools") {
    return cachedReelMesh(profile, row.diameter_mm, row.grams);
  }
  const options = draft || { house_version: houseStyle?.version };
  const meshKey = JSON.stringify([id, row.version, options]);
  if (!swatches.has(meshKey)) {
    if (swatches.size >= 32) swatches.delete(swatches.keys().next().value);
    swatches.set(
      meshKey,
      api("previews/swatch", "POST", { ...options, filament_id: id || 0 })
        .then((r) => r.arrayBuffer())
        .then(swatchMesh)
        .catch((error) => {
          swatches.delete(meshKey);
          throw error;
        }),
    );
  }
  return swatches.get(meshKey);
}
export function stopGallery() {
  cleanup?.();
  cleanup = null;
}

const paintedModels = new WeakMap();
export function paintedPose(canvas) {
  return paintedModels.get(canvas)?.pose;
}
// Use the same mesh, lighting and shortest angular path as the interactive preview.
export function returnPosePainter(preview, targetPose) {
  const item = paintedModels.get(preview);
  if (!item?.data || !item.pose || !targetPose) return;
  const mesh = item.data;
  const start = [...item.pose];
  const arc = start.map((angle, i) => {
    const delta = (targetPose[i] ?? 0) - angle;
    return Math.atan2(Math.sin(delta), Math.cos(delta));
  });
  if (arc.every(angle => Math.abs(angle) < 0.002)) return;
  return (canvas, progress) => {
    const t = progress * progress * (3 - 2 * progress);
    const [yaw, pitch, roll] = start.map((angle, i) => angle + arc[i] * t);
    // The flight scales the fixed bitmap on the compositor. Keep its backing
    // store at the source size while repainting the model's turning pose.
    const dpr = Math.min(devicePixelRatio || 1, 2);
    drawModel(canvas, mesh, preview.dataset.color, yaw, pitch, item.surface,
      { width: canvas.width / dpr, height: canvas.height / dpr }, 1, roll, item.palette);
  };
}

export function mountModels(root, mode, rows = [], opening, entrance) {
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const models = new Map(),
    startAngle =
      opening?.pose || (mode === "spools" ? [-0.68, -0.28] : [-0.32, -0.49]);
  let frame = 0;
  let showingSnapshot = Boolean(entrance);
  if (entrance)
    entrance.finished
      .catch(() => {})
      .then(() => {
        showingSnapshot = false;
        for (const canvas of models.keys()) repaint(canvas);
      });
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
    if (showingSnapshot) return;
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
      if (item?.data && item.visible && target.isConnected) {
        drawModel(
          target,
          item.data,
          target.dataset.color,
          item.yaw,
          item.pitch,
          item.surface, undefined, 1, item.roll, item.palette,
        );
        item.pose = [item.yaw, item.pitch, item.roll];
        paintedModels.set(target, item);
      }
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
          item.data ??= await (opening?.loadMesh ? opening.loadMesh() :
            geometry(mode, item.row.id, item.row, item.profile, opening?.swatch));
          if (!handlers.signal.aborted) repaint(canvas);
        } catch {
          if (!handlers.signal.aborted && canvas.isConnected)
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
    const initialPose = opening?.poses?.get(canvas.dataset.id) || startAngle;
    const style = opening?.swatch || houseStyle;
    let palette = opening?.palette;
    if (!palette && mode === "swatches" && style?.fields?.length) {
      const body = rgb(canvas.dataset.color);
      const accent = textColor(style);
      if (style.mark_relief === "channel") {
        const floor = body.map(channel => channel * .78);
        palette = accent ? [body, rgb(accent), floor] : [body, floor];
      } else if (accent) palette = [body, rgb(accent)];
      else if (style.mark_relief === "recessed") palette = [body, body.map(channel => channel * .65)];
    }
    const profile = profileFor(row.profile_id);
    if (mode === "spools" && profile.appearance.face === "unverified") {
      canvas.title = "Filament only · reel appearance unverified";
    }
    const item = {
      row,
      profile,
      palette,
      surface:
        mode === "spools"
          ? surface(profile, row.diameter_mm, row.finish)
          : null,
      yaw: initialPose[0],
      pitch: initialPose[1],
      roll: initialPose[2] ?? 0,
      visible: false,
    };
    models.set(canvas, item);
    // Reuse the exact pixels the user clicked until the larger preview is drawn.
    const source = opening?.source;
    if (source) {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
      copyModel(source, canvas);
      item.pose = startAngle;
      paintedModels.set(canvas, item);
    } else if (root.closest("dialog[open]") && mode === "spools") {
      item.data = geometry(mode, row.id, row, profile);
      drawModel(
        canvas,
        item.data,
        canvas.dataset.color,
        item.yaw,
        item.pitch,
        item.surface, undefined, 1, item.roll,
      );
    }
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
    const reset = () => {
      [item.yaw, item.pitch] = startAngle;
      repaint(canvas);
    };
    if (opening?.orbitCard) {
      bindCardOrbit(opening.orbitCard, canvas, {
        move: (dx, dy) => turn(dx * 0.013, dy * 0.012), reset,
      }, handlers.signal);
      continue;
    }
    const card = canvas.closest(".catalog-card-button, .gallery-model-button, .shape-stage");
    const control = card || canvas;
    let dragged = false;
    control.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isPrimary) return;
      showingSnapshot = false;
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
    if (!card) canvas.ondblclick = reset;
    control.onkeydown = (e) => {
      showingSnapshot = false;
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
export const modelLabel = (name) => `${name}. Drag or use arrow keys to rotate. Home resets the view.`;

export function canvasFor(id, color, name) {
  const access = name
    ? `tabindex="0" aria-label="${esc(modelLabel(name))}"`
    : 'aria-hidden="true"';
  return `<canvas ${access} data-id="${esc(id)}" data-color="${esc(color)}"></canvas>`;
}
export function mountGallery(root, mode, rows, opening) {
  stopGallery();
  cleanup = mountModels(root, mode, rows, opening);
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
function filamentDetails(row) {
  const material = materialFor(row.material_id);
  const name = material?.name || row.material;
  const maker =
    material?.maker || (row.profile_id && profileFor(row.profile_id).maker);
  const finishInName = name
    ?.toLowerCase()
    .split(/[\s-]+/)
    .includes(row.finish?.toLowerCase());
  return [
    name,
    row.diameter_mm && row.diameter_mm + " mm",
    row.brand || (maker !== "Other" && maker),
    !finishInName && row.finish,
    row.location,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function gallery(root, rows, mode, open, poses) {
  if (mode === "shelf" || mode === "wheel") {
    stopGallery();
    cleanup = mountSpoolShelf(root, rows, open, filamentDetails, mode);
    return;
  }
  const flat = mode === "colors";
  root.innerHTML =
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
              '" aria-label="View ' +
              esc(s.name) +
              '"></button>'
            : `<button type="button" class="gallery-model-button" data-open="${s.id}" aria-label="View ${esc(s.name)}">${canvasFor(s.id, s.color)}</button>`) +
          '</div><button class="gallery-info" data-open="' +
          s.id +
          '"><b>' +
          esc(s.name) +
          "</b><small>" +
          idLabel(s.id) +
          '</small></button><div class="gallery-detail">' +
          esc(filamentDetails(s)) +
          "</div></article>",
      )
      .join("") +
    "</div>";
  root.querySelector(".gallery").onclick = (event) => {
    const card = event.target.closest(".gallery-card");
    if (card) {
      const source = card.querySelector("canvas");
      const item = paintedModels.get(source);
      const trigger = event.target.closest("button[data-open]") || card.querySelector("button[data-open]");
      open(
        rows.find(
          (s) =>
            s.id === Number(card.querySelector("[data-open]").dataset.open),
        ),
        { trigger, pose: item?.pose, source: item ? source : null },
        event.detail > 0,
      );
    }
  };
  if (!flat) mountGallery(root, mode, rows, { poses });
}
