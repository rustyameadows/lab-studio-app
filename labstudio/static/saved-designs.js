import { bindCardOrbit } from "./card-orbit.js";
import { cameraBasis } from "./design-camera.js";
import { decodeDesignMesh, designColors } from "./design-mesh.js";
import { surfaceRenderer } from "./surface-renderer.js";
import { esc, modal, notice, q } from "./ui.js";

async function read(path, signal) {
  const response = await fetch("/api/v1/" + path, { signal });
  if (!response.ok) throw new Error("Could not open the saved design library.");
  return response.json();
}

// Geometry is reusable across visits to the gallery, including after a camera turn.
// Key by saved revision and cap retained bytes so large studies don't crowd the editor.
function remember(cache, key, preview) {
  let size = preview.mesh.vertices.buffer.byteLength;
  if (size > 32 * 1024 * 1024) return;
  for (const entry of cache.values())
    size += entry.mesh.vertices.buffer.byteLength;
  for (const [oldKey, entry] of cache) {
    if (size <= 32 * 1024 * 1024) break;
    size -= entry.mesh.vertices.buffer.byteLength;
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

export function openSavedDesigns(
  catalog,
  filaments,
  readMesh,
  cache,
  chooseDesign,
) {
  modal(
    "Saved designs",
    '<div class="dialog-body saved-designs"><p role="status">Loading designs…</p></div>',
  );
  const grid = q(".saved-designs");
  const dialog = q("#dialog");
  const life = new AbortController();
  const { signal } = life;
  const cards = new Map(),
    dirty = new Set();
  const staging = document.createElement("div");
  let renderer,
    painting,
    frame = 0,
    building = false,
    opening = 0;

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
            const doc = await read("design/documents/" + item.id, signal);
            const mesh = decodeDesignMesh(await readMesh(doc, signal));
            if (signal.aborted) return;
            preview = { doc, mesh, radius: fitRadius(mesh.vertices) };
            remember(cache, doc.id + "@" + doc.revision, preview);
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
    { root: dialog },
  );
  const resized = new ResizeObserver((entries) => {
    for (const entry of entries) redraw(cards.get(entry.target));
  });

  function populate(designs) {
    if (!designs.length) {
      grid.innerHTML =
        "<p>Use Save design in the editor to add your first design.</p>";
      return;
    }
    grid.innerHTML = designs
      .map(
        (
          d,
        ) => `<button type="button" class="saved-design-card" data-document="${d.id}" aria-label="${esc(d.name)}">
      <span class="saved-design-stage"><canvas aria-hidden="true"></canvas><small>Loading preview…</small></span>
      <b>${esc(d.name)}</b></button>`,
      )
      .join("");
    for (const [i, card] of [...grid.children].entries()) {
      const design = designs[i],
        pitch = design.form === "poker-chip" ? 0.76 : 0.25;
      const item = {
        id: design.id,
        key: design.id + "@" + design.revision,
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
      card.onclick = async () => {
        const token = ++opening;
        try {
          const doc = await read("design/documents/" + design.id, signal);
          if (!signal.aborted && token === opening) {
            const preview =
              item.preview?.doc.revision === doc.revision
                ? item.preview
                : cache.get(doc.id + "@" + doc.revision);
            chooseDesign(doc, preview?.mesh);
          }
        } catch (e) {
          if (!signal.aborted && token === opening) notice(e.message);
        }
      };
      visible.observe(card);
      resized.observe(card);
    }
  }

  read("design", signal)
    .then((fresh) => {
      if (signal.aborted) return;
      Object.assign(catalog, fresh);
      populate(fresh.designs);
    })
    .catch((e) => {
      if (!signal.aborted) grid.textContent = e.message;
    });

  function close() {
    if (signal.aborted) return;
    life.abort();
    visible.disconnect();
    resized.disconnect();
    cancelAnimationFrame(frame);
    renderer?.dispose();
    renderer = null;
    grid.replaceChildren();
    for (const card of cards.keys()) card.onclick = null;
    cards.clear();
    dirty.clear();
    painting = null;
  }
  dialog.addEventListener("close", close, { once: true, signal });
  return close;
}
