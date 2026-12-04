import { api, esc, icon, idLabel } from "./ui.js";
import { drawModel, reelMesh, swatchMesh } from "./models.js";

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

let reel, cleanup;
const swatches = new Map();
function geometry(mode, id) {
  if (mode === "spools") return (reel ??= reelMesh());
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

function mountModels(root, mode) {
  const models = new Map(),
    startAngle = mode === "spools" ? [-0.68, -0.28] : [-0.32, -0.49];
  let frame = 0;
  const dirty = new Set();
  function repaint(canvas) {
    dirty.add(canvas);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      for (const target of dirty) {
        const item = models.get(target);
        if (item?.data && item.visible && target.isConnected)
          drawModel(
            target,
            item.data,
            target.dataset.color,
            item.yaw,
            item.pitch,
          );
      }
      dirty.clear();
    });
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
        if (!item.visible) return;
        try {
          item.data ??= await geometry(mode, Number(canvas.dataset.id));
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
    const item = { yaw: startAngle[0], pitch: startAngle[1], visible: false };
    models.set(canvas, item);
    resized.observe(canvas);
    visible.observe(canvas);
    let drag = null;
    const turn = (x, y) => {
      item.yaw += x;
      item.pitch = Math.max(-1.45, Math.min(1.45, item.pitch + y));
      repaint(canvas);
    };
    canvas.onpointerdown = (e) => {
      canvas.setPointerCapture(e.pointerId);
      drag = [e.clientX, e.clientY];
    };
    canvas.onpointermove = (e) => {
      if (!drag) return;
      turn((e.clientX - drag[0]) * 0.013, (e.clientY - drag[1]) * 0.012);
      drag = [e.clientX, e.clientY];
    };
    canvas.onpointerup = canvas.onpointercancel = () => (drag = null);
    const reset = () => {
      [item.yaw, item.pitch] = startAngle;
      repaint(canvas);
    };
    canvas.ondblclick = reset;
    canvas.onkeydown = (e) => {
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
  cleanup = () => {
    visible.disconnect();
    resized.disconnect();
    cancelAnimationFrame(frame);
    dirty.clear();
    models.clear();
  };
}
function canvasFor(id, color, name) {
  return (
    '<canvas tabindex="0" data-id="' +
    id +
    '" data-color="' +
    esc(color) +
    '" aria-label="' +
    esc(name) +
    '. Drag or use arrow keys to rotate. Home resets the view."></canvas>'
  );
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
  mountModels(root, mode);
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
          esc([s.material, s.finish, s.location].filter(Boolean).join(" · ")) +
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
  if (!flat) mountModels(root, mode);
}
