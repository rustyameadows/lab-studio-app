import { esc } from "./ui.js";
import { addPaint, eraseDab, layerRoads, mergeRange, subline, upright } from "./slice-paint-lines.js";

const safeColor = (value) => (/^#[a-f\d]{6}$/i.test(value) ? value : "#a8aaa9");
const total = (groups) => groups.reduce((n, g) => n + g.lines.length, 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function slicePainter(workspace, state, recipe, commit) {
  const button = workspace.querySelector("#slice-paint");
  const inspector = workspace.querySelector("#slice-paint-controls");
  const q = (selector) => inspector.querySelector(selector);
  const deck = document.createElement("div");
  deck.className = "slice-paint-deck";
  deck.hidden = true;
  deck.innerHTML =
    '<canvas aria-hidden="true"></canvas><canvas tabindex="0" role="group" aria-label="Toolpath paint canvas. Click or drag to paint. Scroll to zoom, or hold Space and drag to pan."></canvas>';
  workspace.querySelector("#design-model").after(deck);
  const [base, overlay] = deck.querySelectorAll("canvas");
  const inks = new Map(state.filaments.map((f) => [f.id, f]));
  const inkSelect = q("[data-paint-filament]"),
    tool = q("[data-tool]"),
    size = q("[data-size]");
  inkSelect.innerHTML = Array.from(
    inks.values(),
    (f) =>
      '<option value="' +
      f.id +
      '" data-colors="' +
      safeColor(f.color) +
      '">' +
      esc(f.name) +
      " · " +
      esc(f.material) +
      "</option>",
  ).join("");
  const ink = () => Number(inkSelect.value);
  const inkColor = (id) => safeColor(inks.get(id)?.color);

  let study,
    roads,
    level = -1,
    end = 0,
    active = false,
    original = [],
    groups = [],
    undo = [],
    redo = [];
  let zoom = 1,
    cx = 0,
    cy = 0,
    extent = 30,
    frame = 0,
    baseDirty = true,
    stroke,
    hover,
    space = false;
  const msg = q("[data-message]");
  const say = (text) => {
    msg.textContent = text;
  };
  function cursorRoad() {
    return roads?.list[end - roads.start - 1];
  }
  function refreshControls() {
    const n = total(groups);
    q("[data-count]").textContent = n + " painted segment" + (n === 1 ? "" : "s");
    q("[data-undo]").disabled = !undo.length;
    q("[data-redo]").disabled = !redo.length;
    q("[data-apply]").disabled = groups === original;
    q("[data-clear]").disabled = !groups.some((g) => Math.abs(g.z - roads?.z) < 0.001);
    q("[data-at-cursor]").disabled = !cursorRoad()?.valid || !inks.size || tool.value === "erase";
    size.parentElement.hidden = tool.value === "line";
    inkSelect.disabled = tool.value === "erase";
    q("[data-at-cursor]").textContent =
      tool.value === "brush" ? "Dab at cursor midpoint" : "Paint line at cursor";
    q("[data-tool-hint]").textContent = {
      line: "Click an extrusion to paint its full length. Drag across lines to paint several.",
      brush: "Brush size sets the length painted along a line. The nozzle sets the printable detail.",
      erase: "Drag over painted lines to remove color. Apply and reslice to see the underlying filament.",
    }[tool.value];
    deck.dataset.tool = tool.value;
  }
  function frameSize() {
    const w = deck.clientWidth,
      h = deck.clientHeight,
      scale = (zoom * 0.82 * Math.min(w, h)) / extent;
    return { w, h, scale, left: w / 2 - cx * scale, top: h / 2 + cy * scale };
  }
  function world(e) {
    const r = deck.getBoundingClientRect(),
      f = frameSize();
    return [(e.clientX - r.left - f.left) / f.scale, (f.top - e.clientY + r.top) / f.scale];
  }
  function prepare(canvas) {
    const f = frameSize(),
      ratio = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(f.w * ratio),
      h = Math.round(f.h * ratio);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(ratio * f.scale, 0, 0, -ratio * f.scale, ratio * f.left, ratio * f.top);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    return [ctx, f];
  }
  function line(ctx, points, width, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    ctx.lineTo(points[2], points[3]);
    ctx.stroke();
  }
  function paintFrame() {
    frame = 0;
    if (!active || !roads || !deck.clientWidth) return;
    if (baseDirty) {
      baseDirty = false;
      const [ctx, f] = prepare(base),
        channels = new Map(study.meta.channels.map((c) => [c.id, safeColor(c.color)]));
      for (const road of roads.list) {
        if (road.i >= end) break;
        line(ctx, road.line, Math.max(0.8 / f.scale, road.width), road.valid ? "#777b7f" : "#c0c0bd");
        line(
          ctx,
          road.line,
          Math.max(0.5 / f.scale, road.width * 0.79),
          road.valid ? channels.get(road.tool) || "#aaa" : "#d9dad7",
        );
      }
    }
    const [ctx, f] = prepare(overlay);
    const visible = stroke?.mode === "erase" ? stroke.erased : groups;
    // Existing paint is already present in the sliced colors. A neutral road shows
    // a removed assignment until reslicing restores the underlying filament.
    if (visible !== original) {
      for (const g of original) {
        if (Math.abs(g.z - roads.z) < 0.001) {
          for (const l of g.lines) line(ctx, l, g.width, "#bcbdbb");
        }
      }
    }
    for (const g of visible)
      if (Math.abs(g.z - roads.z) < 0.001) {
        for (const l of g.lines) line(ctx, l, g.width, inkColor(g.filament));
      }
    if (stroke?.parts)
      for (const { road, ranges } of stroke.parts.values()) {
        for (const [a, b] of ranges) line(ctx, subline(road.line, a, b), road.width, inkColor(stroke.ink));
      }
    if (end < study.meta.layers[level].end && cursorRoad()?.valid) {
      ctx.setLineDash([3 / f.scale, 3 / f.scale]);
      line(ctx, cursorRoad().line, 1.25 / f.scale, "#242525");
      ctx.setLineDash([]);
    }
    if (hover && !stroke) {
      ctx.strokeStyle = "#181818";
      ctx.lineWidth = 1.25 / f.scale;
      if (tool.value === "line" && hover.hit) {
        line(ctx, hover.hit.road.line, hover.hit.road.width + 2 / f.scale, "#171717");
        line(ctx, hover.hit.road.line, hover.hit.road.width, inkColor(ink()));
      } else if (tool.value !== "line") {
        ctx.beginPath();
        ctx.arc(...hover.xy, diameter() / 2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }
  function draw(redrawBase = false) {
    baseDirty ||= redrawBase;
    if (active && !frame) frame = requestAnimationFrame(paintFrame);
  }
  function resetView() {
    cx = cy = 0;
    zoom = 1;
    extent = Math.max(1, recipe().width, ...roads.bounds.filter(Number.isFinite).map((v) => Math.abs(v) * 2));
    draw(true);
  }
  function setZoom(value, at) {
    const next = Math.min(32, Math.max(0.35, value));
    if (at) {
      cx = at[0] - ((at[0] - cx) * zoom) / next;
      cy = at[1] - ((at[1] - cy) * zoom) / next;
    }
    zoom = next;
    draw(true);
  }
  function diameter() {
    return Math.max(0.05, Math.min(12, Number(size.value) || study.meta.nozzle_mm || 0.4));
  }
  function target(x, y) {
    return roads.hit(x, y, end, Math.min(0.65, 4 / frameSize().scale));
  }
  function tag(part, hit, mode) {
    if (!hit) return;
    const { road, t } = hit,
      l = road.line,
      len = Math.hypot(l[2] - l[0], l[3] - l[1]);
    const radius = mode === "line" ? 1 : diameter() / (2 * len);
    const old = part.get(road.i)?.ranges || [];
    part.set(road.i, { road, ranges: mergeRange(old, t - radius, t + radius) });
  }
  function applyDab(x, y) {
    if (stroke.mode === "erase") stroke.erased = eraseDab(stroke.erased, roads.z, x, y, diameter() / 2);
    else tag(stroke.parts, target(x, y), stroke.mode);
  }
  function record(next) {
    if (same(next, groups)) return;
    if (next.length > 512 || total(next) > 8192) {
      say("This design supports 512 paint groups and 8,192 segments.");
      return;
    }
    undo.push(groups);
    if (undo.length > 40) undo.shift();
    redo = [];
    groups = same(next, original) ? original : next;
    refreshControls();
    say("");
    draw();
  }
  function finish(keep) {
    const last = stroke;
    if (!last) return;
    stroke = undefined;
    if (keep && last.mode !== "pan")
      record(last.mode === "erase" ? last.erased : addPaint(groups, last.parts, last.ink));
    if (last.id != null && overlay.hasPointerCapture(last.id)) overlay.releasePointerCapture(last.id);
    draw();
  }
  overlay.onpointerdown = (e) => {
    if (stroke || (e.button !== 0 && e.button !== 1)) return;
    e.preventDefault();
    overlay.focus({ preventScroll: true });
    const xy = world(e),
      mode = e.button === 1 || space ? "pan" : tool.value;
    stroke = {
      mode,
      id: e.pointerId,
      xy,
      client: [e.clientX, e.clientY],
      parts: new Map(),
      erased: groups,
      ink: ink(),
    };
    overlay.setPointerCapture(e.pointerId);
    if (mode !== "pan") applyDab(...xy);
    draw();
  };
  overlay.onpointermove = (e) => {
    const xy = world(e);
    if (!stroke) {
      hover = { xy, hit: target(...xy) };
      draw();
      return;
    }
    if (e.pointerId !== stroke.id) return;
    if (stroke.mode === "pan") {
      const s = frameSize().scale;
      cx -= (e.clientX - stroke.client[0]) / s;
      cy += (e.clientY - stroke.client[1]) / s;
      stroke.client = [e.clientX, e.clientY];
      draw(true);
      return;
    }
    const [x, y] = stroke.xy,
      dx = xy[0] - x,
      dy = xy[1] - y;
    const stride = Math.max(0.04, Math.min(0.25, (study.meta.nozzle_mm || 0.4) * 0.5, diameter() / 2));
    const steps = Math.min(2000, Math.max(1, Math.ceil(Math.hypot(dx, dy) / stride)));
    for (let i = 1; i <= steps; i++) applyDab(x + (dx * i) / steps, y + (dy * i) / steps);
    stroke.xy = xy;
    draw();
  };
  overlay.onpointerup = (e) => {
    if (stroke?.id === e.pointerId) finish(true);
  };
  overlay.onpointercancel = () => finish(false);
  overlay.onlostpointercapture = () => finish(false);
  overlay.onpointerleave = () => {
    hover = undefined;
    draw();
  };
  overlay.onwheel = (e) => {
    e.preventDefault();
    setZoom(zoom * Math.exp(-0.002 * e.deltaY), world(e));
  };
  overlay.onkeydown = (e) => {
    if (e.code === "Space") {
      space = true;
      e.preventDefault();
    }
    if (e.key === "Escape") {
      finish(false);
      hover = undefined;
      draw();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      q(e.shiftKey ? "[data-redo]" : "[data-undo]").click();
    }
  };
  overlay.onkeyup = (e) => {
    if (e.code === "Space") space = false;
  };
  overlay.onblur = () => {
    space = false;
  };
  const resize = new ResizeObserver(() => draw(true));
  resize.observe(deck);
  tool.onchange = () => {
    hover = undefined;
    refreshControls();
    draw();
  };
  q("[data-in]").onclick = () => setZoom(zoom * 1.4);
  q("[data-out]").onclick = () => setZoom(zoom / 1.4);
  q("[data-fit]").onclick = resetView;
  q("[data-at-cursor]").onclick = () => {
    const road = cursorRoad();
    if (!road?.valid) return;
    const part = new Map();
    tag(part, { road, t: 0.5 }, tool.value);
    record(addPaint(groups, part, ink()));
  };
  q("[data-undo]").onclick = () => {
    if (undo.length) {
      redo.push(groups);
      groups = undo.pop();
      refreshControls();
      draw();
    }
  };
  q("[data-redo]").onclick = () => {
    if (redo.length) {
      undo.push(groups);
      groups = redo.pop();
      refreshControls();
      draw();
    }
  };
  q("[data-clear]").onclick = () => record(groups.filter((g) => Math.abs(g.z - roads.z) > 0.001));
  function close() {
    finish(false);
    active = false;
    hover = undefined;
    space = false;
    deck.hidden = inspector.hidden = true;
    delete workspace.dataset.slicePainting;
    button.setAttribute("aria-pressed", "false");
    roads = null;
    study = null;
    groups = original = undo = redo = [];
  }
  q("[data-cancel]").onclick = close;
  q("[data-apply]").onclick = async () => {
    const next = groups;
    close();
    try {
      await commit(next);
    } catch (error) {
      workspace.querySelector(".slice-message p").textContent = error.message;
    }
  };
  return {
    get active() {
      return active;
    },
    canExit() {
      return !active || groups === original || confirm("Discard unapplied toolpath paint?");
    },
    open(data, band, shown) {
      if (!upright(data.meta.placement))
        throw Error("Toolpath paint requires an upright model on the build plate.");
      if (!inks.size) throw Error("Add a spool in Filament library to paint a toolpath.");
      active = true;
      study = data;
      original = recipe().slice_paint || [];
      groups = original;
      undo = [];
      redo = [];
      level = band;
      end = shown;
      roads = layerRoads(study, level);
      deck.hidden = inspector.hidden = false;
      workspace.dataset.slicePainting = "";
      button.setAttribute("aria-pressed", "true");
      size.value = study.meta.nozzle_mm || 0.4;
      refreshControls();
      resetView();
      say("");
      overlay.focus({ preventScroll: true });
    },
    update(band, shown) {
      if (!active) return;
      if (band !== level) {
        finish(true);
        level = band;
        roads = layerRoads(study, level);
        hover = undefined;
      }
      end = shown;
      refreshControls();
      draw(true);
    },
    close,
    dispose() {
      close();
      resize.disconnect();
      cancelAnimationFrame(frame);
      deck.remove();
    },
  };
}

export const paintControls = `<section id="slice-paint-controls" hidden><h3>Paint toolpaths</h3>
  <label class="field">Filament<color-select><select data-paint-filament aria-label="Paint filament"></select></color-select></label>
  <div class="paint-fields"><label class="field">Tool<select data-tool><option value="line">Entire line</option><option value="brush">Brush</option><option value="erase">Eraser</option></select></label>
  <label class="field">Brush size · mm<input data-size type="number" min=".05" max="12" step=".05" value=".4"></label></div>
  <p data-tool-hint></p>
  <p>Scroll to zoom. Hold Space and drag to pan.</p>
  <button type="button" class="secondary" data-at-cursor>Paint line at cursor</button>
  <div class="paint-buttons"><button data-out type="button" aria-label="Zoom out">−</button><button data-in type="button" aria-label="Zoom in">+</button><button data-fit type="button">Fit layer</button></div>
  <output data-count></output><div class="paint-buttons"><button data-undo type="button">Undo paint</button><button data-redo type="button">Redo paint</button><button data-clear type="button">Clear layer</button></div>
  <div class="paint-buttons"><button data-apply type="button" class="primary">Apply &amp; reslice</button><button data-cancel type="button">Cancel</button></div>
  <p role="status" data-message></p></section>`;
