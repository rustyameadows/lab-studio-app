import { bindCardOrbit } from "./card-orbit.js";
import { cameraBasis } from "./design-camera.js";
import { decodeDesignMesh, designColors } from "./design-mesh.js";
import { surfaceRenderer } from "./surface-renderer.js";
import { q } from "./ui.js";

export async function readMesh(recipe, signal) {
  const res = await fetch("/api/v1/design/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(recipe),
    signal,
  });
  if (!res.ok) throw Error((await res.json()).error);
  return res.arrayBuffer();
}

// Geometry is reusable across visits to the gallery, including after a camera turn.
// Key by saved revision and cap retained bytes so large studies don't crowd the editor.
function remember(cache, key, preview) {
  const bytes = mesh => mesh.vertices.buffer.byteLength;
  let size = bytes(preview.mesh);
  if (size > 32 * 1024 * 1024) return;
  for (const entry of cache.values())
    size += bytes(entry.mesh);
  for (const [oldKey, entry] of cache) {
    if (size <= 32 * 1024 * 1024) break;
    size -= bytes(entry.mesh);
    cache.delete(oldKey);
  }
  cache.set(key, preview);
}

function fitRadius(vertices) {
  let max = 0;
  for (let i = 0; i < vertices.length; i += 6) {
    const x = vertices[i],
      y = vertices[i + 1],
      z = vertices[i + 2];
    max = Math.max(max, x * x + y * y + z * z);
  }
  return Math.max(0.01, Math.sqrt(max));
}

export function mountDesignPreviews({ grid, viewport, designs, filaments, readMesh,
  loadDesign, cacheKey, cache, chooseDesign }) {
  const life = new AbortController();
  const { signal } = life;
  const cards = new Map(),
    dirty = new Set();
  const staging = document.createElement("div");
  let renderer,
    painting,
    frame = 0,
    building = false;

  // All cards share one renderer. A drag only redraws the card under the pointer.
  function present(source) {
    const item = painting;
    painting = null;
    if (item?.visible && !signal.aborted) {
      const target = item.canvas;
      if (target.width !== source.width) target.width = source.width;
      if (target.height !== source.height) target.height = source.height;
      const ctx = target.getContext("2d");
      ctx.clearRect(0, 0, target.width, target.height);
      ctx.drawImage(source, 0, 0);
      item.status.hidden = true;
    }
    schedule();
  }
  function lost(e) {
    e.preventDefault();
    renderer.dispose();
    renderer = surfaceRenderer(staging, lost, true, true, present);
    painting = null;
    for (const item of cards.values())
      if (item.visible && item.preview) dirty.add(item);
    schedule();
  }
  function schedule() {
    if (!frame && !painting && dirty.size && !signal.aborted)
      frame = requestAnimationFrame(paint);
  }
  function paint() {
    frame = 0;
    const item = dirty.values().next().value;
    dirty.delete(item);
    if (!item?.preview || !item.visible) return schedule();
    const { width, height } = item.canvas.getBoundingClientRect();
    if (!width || !height) return schedule();
    const { mesh, radius } = item.preview;
    renderer ??= surfaceRenderer(staging, lost, false, true, present);
    painting = item;
    renderer.draw(
      mesh,
      1,
      {
        width,
        height,
        ...cameraBasis(item.yaw, item.pitch),
        scale: (0.88 * Math.min(width, height)) / (2 * radius),
      },
      item.colors,
    );
  }
  function redraw(item) {
    if (!item.preview || !item.visible) return;
    dirty.add(item);
    schedule();
  }

  // Only request visible models, one at a time, on the editor's existing geometry lane.
  async function loadVisible() {
    if (building || signal.aborted) return;
    building = true;
    try {
      for (;;) {
        const item = [...cards.values()].find(
          (c) => c.visible && !c.preview && !c.failed,
        );
        if (!item || signal.aborted) return;
        try {
          let preview = cache.get(item.key);
          if (!preview) {
            const doc = await loadDesign(item.design, signal);
            const mesh = decodeDesignMesh(await readMesh(doc, signal));
            if (signal.aborted) return;
            preview = { doc, mesh, radius: fitRadius(mesh.vertices) };
            remember(cache, item.key, preview);
          }
          if (item.visible) {
            item.preview = preview;
            item.colors = designColors(preview.mesh, preview.doc, filaments);
            redraw(item);
          }
        } catch (e) {
          if (signal.aborted) return;
          item.failed = true;
          item.status.textContent = "Preview unavailable";
          item.status.title = e.message;
        }
      }
    } finally {
      building = false;
    }
  }
  const visible = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const item = cards.get(entry.target);
        item.visible = entry.isIntersecting;
        if (!item.visible) {
          item.preview = null;
          dirty.delete(item);
        }
      }
      loadVisible();
    },
    { root: viewport },
  );
  const resized = new ResizeObserver((entries) => {
    for (const entry of entries) redraw(cards.get(entry.target));
  });

  function populate(designs) {
    for (const [i, card] of [...grid.querySelectorAll("[data-design-preview]")].entries()) {
      const design = designs[i],
        pitch = design.form === "poker-chip" ? 0.76 : 0.25;
      const item = {
        id: design.id,
        design,
        key: cacheKey(design),
        canvas: q("canvas", card),
        status: q("small", card),
        yaw: -0.32,
        pitch,
        visible: false,
      };
      cards.set(card, item);
      bindCardOrbit(
        card,
        item.canvas,
        {
          move(dx, dy) {
            item.yaw -= dx * 0.013;
            item.pitch = Math.max(
              -Math.PI / 2,
              Math.min(Math.PI / 2, item.pitch + dy * 0.013),
            );
            redraw(item);
          },
          reset() {
            item.yaw = -0.32;
            item.pitch = pitch;
            redraw(item);
          },
        },
        signal,
      );
      card.onclick = () => chooseDesign(design, item.preview);
      visible.observe(card);
      resized.observe(card);
    }
  }

  function close() {
    if (signal.aborted) return;
    life.abort();
    visible.disconnect();
    resized.disconnect();
    cancelAnimationFrame(frame);
    renderer?.dispose();
    renderer = null;
    for (const card of cards.keys()) card.onclick = null;
    cards.clear();
    dirty.clear();
    painting = null;
  }
  populate(designs);
  return close;
}
