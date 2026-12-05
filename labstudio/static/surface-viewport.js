import { buildField, TILE, BASE } from "./surface-field.js";
import { surfaceRenderer } from "./surface-renderer.js";

const radians = Math.PI / 180;
const presets = {
  iso: [45, (Math.atan(1 / Math.sqrt(2)) * 180) / Math.PI],
  top: [0, 90],
  front: [0, 0],
};
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function grid(canvas, cam) {
  const { width: w, height: h, scale, right, up } = cam;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  if (
    canvas.width !== Math.round(w * dpr) ||
    canvas.height !== Math.round(h * dpr)
  ) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const xy = (x, y, z) => [
    w / 2 + scale * (right[0] * x + right[1] * y),
    h / 2 - scale * (up[0] * x + up[1] * y + up[2] * z),
  ];
  if (Math.abs(up[2]) < 0.995) {
    for (const major of [false, true]) {
      ctx.beginPath();
      for (let i = -140; i <= 140; i += 5) {
        if ((i % 10 === 0) !== major) continue;
        ctx.moveTo(...xy(i, -140, -BASE / 2));
        ctx.lineTo(...xy(i, 140, -BASE / 2));
        ctx.moveTo(...xy(-140, i, -BASE / 2));
        ctx.lineTo(...xy(140, i, -BASE / 2));
      }
      ctx.lineWidth = 0.75;
      ctx.strokeStyle = major ? "#dddddc" : "#e9e9e8";
      ctx.stroke();
    }
  }
  // The tripod indicates model coordinates even after the camera is orbited.
  ctx.lineWidth = 1.25;
  ctx.font = "10px Helvetica Neue, Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const [index, label] of ["X", "Y", "Z"].entries()) {
    const dx = right[index],
      dy = -up[index];
    if (Math.hypot(dx, dy) < 0.16) continue;
    const tx = 40,
      ty = h - 37;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx + dx * 19, ty + dy * 19);
    ctx.strokeStyle = "#555";
    ctx.stroke();
    ctx.fillStyle = "#333";
    ctx.fillText(label, tx + dx * 26, ty + dy * 26);
  }
}

function drawSection(canvas, sample, height, probe) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const baseline = h - 4;
  ctx.beginPath();
  ctx.moveTo(0, baseline);
  for (let x = 0; x <= w; x++)
    ctx.lineTo(
      x,
      baseline - ((h - 8) * height * sample((TILE * x) / w, TILE / 2)) / 1.8,
    );
  ctx.lineTo(w, baseline);
  ctx.closePath();
  ctx.fillStyle = "#d4d4d2";
  ctx.fill();
  ctx.strokeStyle = "#40403e";
  ctx.lineWidth = 1;
  ctx.stroke();
  if (probe !== null) {
    const x = (w * probe) / TILE;
    ctx.beginPath();
    ctx.moveTo(x, 1);
    ctx.lineTo(x, h);
    ctx.strokeStyle = "#111";
    ctx.stroke();
  }
}

export function mountSurfaceViewport(form) {
  const stage = form.querySelector(".cad-stage"),
    plot = form.querySelector(".cad-section canvas");
  const ground = stage.querySelector(".cad-grid"),
    layer = stage.querySelector(".cad-object");
  const view = stage.querySelector("[name=camera]"),
    status = stage.querySelector("[role=status]");
  const controls = new AbortController(),
    options = { signal: controls.signal };
  let frame = 0,
    key = "",
    mesh,
    recipe,
    dead = false,
    sectionDirty = true;
  const overlay = stage.querySelector(".cad-probe"),
    reading = form.querySelector(".cad-reading");
  let probe = null,
    hasMarker = false,
    drawModel = true;
  function measure(cam) {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    if (probe === null && !hasMarker) return;
    const width = Math.round(cam.width * ratio),
      height = Math.round(cam.height * ratio);
    if (overlay.width !== width || overlay.height !== height) {
      overlay.width = width;
      overlay.height = height;
    }
    const ctx = overlay.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, cam.width, cam.height);
    hasMarker = probe !== null;
    if (probe === null) {
      reading.textContent = "X · 42 mm";
      return;
    }
    const relief = mesh.sample(probe, TILE / 2) * recipe.height;
    const measurement = `X ${probe.toFixed(1)} mm · Relief ${relief.toFixed(2)} mm`;
    reading.textContent = measurement;
    plot.setAttribute("aria-valuenow", String(Number(probe.toFixed(1))));
    plot.setAttribute("aria-valuetext", measurement);
    const project = (x) => {
      const z = BASE / 2 + mesh.sample(x, TILE / 2) * recipe.height;
      return [
        cam.width / 2 + cam.scale * cam.right[0] * (x - TILE / 2),
        cam.height / 2 -
          cam.scale * (cam.up[0] * (x - TILE / 2) + cam.up[2] * z),
      ];
    };
    ctx.beginPath();
    for (let i = 0; i <= 180; i++) {
      const point = project((TILE * i) / 180);
      if (i === 0) ctx.moveTo(...point);
      else ctx.lineTo(...point);
    }
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.strokeStyle = "#222";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(...project(probe), 4, 0, Math.PI * 2);
    ctx.fillStyle = "#111";
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  let zoom = 1,
    [azimuth, elevation] = presets.iso;
  let noise, noiseSeed, pendingSeed, noiseRequest;
  let engine = surfaceRenderer(layer, () => {
    engine.dispose();
    engine = surfaceRenderer(layer, () => {}, true);
    invalidate();
  });
  function paint() {
    frame = 0;
    const width = stage.clientWidth,
      height = stage.clientHeight;
    if (dead || !recipe || !width || !height) return;
    const az = azimuth * radians,
      el = elevation * radians;
    const ca = Math.cos(az),
      sa = Math.sin(az),
      ce = Math.cos(el),
      se = Math.sin(el);
    const cam = {
      width,
      height,
      scale: Math.min(width / 74, height / 53) * zoom,
      right: [ca, sa, 0],
      up: [-sa * se, ca * se, ce],
      eye: [sa * ce, -ca * ce, se],
    };
    if (drawModel) grid(ground, cam);
    if (recipe.kind === "stipple" && noiseSeed !== recipe.seed) return;
    const nextKey = [
      recipe.kind,
      recipe.pitch,
      recipe.angle,
      recipe.kind === "stipple" ? recipe.seed : "",
    ].join("/");
    if (nextKey !== key) {
      mesh = buildField(recipe, noise);
      key = nextKey;
      sectionDirty = true;
    }
    if (drawModel) engine.draw(mesh, recipe.height, cam);
    drawModel = false;
    if (sectionDirty) {
      drawSection(plot, mesh.sample, recipe.height, probe);
      sectionDirty = false;
    }
    measure(cam);
  }
  function invalidate(model = true) {
    drawModel ||= model;
    if (!dead && !frame) frame = requestAnimationFrame(paint);
  }
  async function getNoise(seed) {
    noiseRequest?.abort();
    noiseRequest = new AbortController();
    pendingSeed = seed;
    status.textContent = "Loading stipple…";
    try {
      const res = await fetch("/api/v1/surfaces/stipple-noise?seed=" + seed, {
        signal: noiseRequest.signal,
      });
      if (!res.ok) throw Error("Could not load the stipple pattern.");
      const table = new Float32Array(await res.arrayBuffer());
      if (table.length !== 127 * 127 * 3)
        throw Error("Could not read the stipple pattern.");
      if (dead || pendingSeed !== seed) return;
      noise = table;
      noiseSeed = seed;
      pendingSeed = null;
      status.textContent = "";
      invalidate();
    } catch (error) {
      if (!dead && pendingSeed === seed && error.name !== "AbortError") {
        status.textContent = error.message;
        pendingSeed = null;
      }
    }
  }
  function setRecipe(next) {
    sectionDirty = true;
    recipe = next;
    if (next.kind === "stipple" && noiseSeed !== next.seed) {
      if (pendingSeed !== next.seed) getNoise(next.seed);
    } else {
      noiseRequest?.abort();
      pendingSeed = null;
      status.textContent = "";
    }
    invalidate();
  }
  function magnify(factor) {
    zoom = clamp(factor, 0.55, 3);
    stage.querySelector("[data-fit]").textContent =
      Math.round(zoom * 100) + "%";
    stage.querySelector("[data-zoom='in']").disabled = zoom >= 3;
    stage.querySelector("[data-zoom='out']").disabled = zoom <= 0.55;
    invalidate();
  }
  function orbit(dx, dy) {
    azimuth -= dx * 0.45;
    elevation = clamp(elevation + dy * 0.4, -90, 90);
    view.value = "orbit";
    invalidate();
  }
  view.onchange = () => {
    if (presets[view.value]) [azimuth, elevation] = presets[view.value];
    invalidate();
  };
  stage.querySelector("[data-fit]").onclick = () => magnify(1);
  stage.querySelector("[data-zoom='in']").onclick = () => magnify(zoom * 1.25);
  stage.querySelector("[data-zoom='out']").onclick = () => magnify(zoom / 1.25);
  const pointers = new Map();
  const span = () => {
    const [a, b] = pointers.values();
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  layer.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0 || pointers.size >= 2) return;
      layer.focus({ preventScroll: true });
      layer.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      layer.classList.add("dragging");
    },
    options,
  );
  layer.addEventListener(
    "pointermove",
    (e) => {
      const old = pointers.get(e.pointerId);
      if (!old) return;
      const previousSpan = span();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) orbit(e.clientX - old.x, e.clientY - old.y);
      else if (pointers.size === 2 && previousSpan > 1)
        magnify((zoom * span()) / previousSpan);
    },
    options,
  );
  function release(e) {
    pointers.delete(e.pointerId);
    if (!pointers.size) layer.classList.remove("dragging");
  }
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
    layer.addEventListener(event, release, options);
  layer.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const delta =
        e.deltaY *
        (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1);
      magnify(zoom * Math.exp(-clamp(delta, -180, 180) * 0.0016));
    },
    { ...options, passive: false },
  );
  layer.addEventListener(
    "keydown",
    (e) => {
      const arrows = {
        ArrowLeft: [-16, 0],
        ArrowRight: [16, 0],
        ArrowUp: [0, -16],
        ArrowDown: [0, 16],
      };
      if (arrows[e.key]) orbit(...arrows[e.key]);
      else if (["+", "=", "-", "0"].includes(e.key))
        magnify(e.key === "0" ? 1 : e.key === "-" ? zoom / 1.25 : zoom * 1.25);
      else return;
      e.preventDefault();
    },
    options,
  );
  function inspect(position) {
    probe = position === null ? null : clamp(position, 0, TILE);
    sectionDirty = true;
    invalidate(false);
  }
  function probeAt(event) {
    const rect = plot.getBoundingClientRect();
    inspect((TILE * (event.clientX - rect.left)) / rect.width);
  }
  plot.addEventListener(
    "pointerdown",
    (event) => {
      plot.focus({ preventScroll: true });
      plot.setPointerCapture(event.pointerId);
      probeAt(event);
    },
    options,
  );
  plot.addEventListener("pointermove", probeAt, options);
  plot.addEventListener(
    "pointerleave",
    () => {
      if (document.activeElement !== plot) inspect(null);
    },
    options,
  );
  plot.addEventListener("focus", () => inspect(probe ?? TILE / 2), options);
  plot.addEventListener("blur", () => inspect(null), options);
  plot.addEventListener(
    "keydown",
    (event) => {
      const step = event.shiftKey ? 5 : 0.5;
      if (event.key === "Home") inspect(0);
      else if (event.key === "End") inspect(TILE);
      else if (["ArrowLeft", "ArrowDown"].includes(event.key))
        inspect((probe ?? TILE / 2) - step);
      else if (["ArrowRight", "ArrowUp"].includes(event.key))
        inspect((probe ?? TILE / 2) + step);
      else return;
      event.preventDefault();
    },
    options,
  );
  const resize = new ResizeObserver(() => {
    sectionDirty = true;
    invalidate();
  });
  resize.observe(stage);
  resize.observe(plot);
  return {
    setRecipe,
    dispose() {
      dead = true;
      cancelAnimationFrame(frame);
      noiseRequest?.abort();
      resize.disconnect();
      controls.abort();
      engine.dispose();
    },
  };
}
