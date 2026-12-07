import { pickRegion } from "./surface-pick.js";
import { extents } from "./sample-dimensions.js";
import { buildLayeredCheck } from "./layered-check.js";
import { buildField, fitSample, BASE, TILE } from "./surface-field.js";
import {
  buildSolid,
  formTemplate,
  defaults,
  solidSection,
} from "./surface-shapes.js";
import { surfaceRenderer } from "./surface-renderer.js";

const radians = Math.PI / 180;
const presets = {
  iso: [45, (Math.atan(1 / Math.sqrt(2)) * 180) / Math.PI],
  top: [0, 90],
  front: [0, 0],
};
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function grid(canvas, cam, floor) {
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
        ctx.moveTo(...xy(i, -140, floor));
        ctx.lineTo(...xy(i, 140, floor));
        ctx.moveTo(...xy(-140, i, floor));
        ctx.lineTo(...xy(140, i, floor));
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

function drawSection(canvas, section, recipe, probe) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const baseline = h - 4, height = recipe.height;
  ctx.beginPath();
  ctx.moveTo(0, baseline);
  for (let x = 0; x <= w; x++)
    ctx.lineTo(
      x,
      baseline -
        ((h - 8) * height * section.relief((section.span * x) / w)) / 1.8,
    );
  ctx.lineTo(w, baseline);
  ctx.closePath();
  ctx.fillStyle = "#d4d4d2";
  ctx.fill();
  ctx.strokeStyle = "#40403e";
  ctx.lineWidth = 1;
  ctx.stroke();
  if (recipe.colors && recipe.color_stops) {
    const inks = recipe.colors.map(color => "rgb(" + color.map(c => Math.round(255*c)).join(",") + ")");
    let lastY, active = -1;
    for (let x = 0; x <= w; x++) {
      const relief = section.relief(section.span*x/w);
      const y = baseline - (h-8)*height*relief/1.8;
      const role = relief*100 < recipe.color_stops[0] ? 0 : relief*100 < recipe.color_stops[1] ? 1 : 2;
      if (role !== active) {
        if (active !== -1) ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(Math.max(0,x-1),lastY ?? y);
        ctx.strokeStyle = inks[role];
        ctx.lineWidth = 3;
        active = role;
      }
      ctx.lineTo(x,y);
      lastY = y;
    }
    ctx.stroke();
  }
  if (probe !== null) {
    const x = (w * probe) / section.span;
    ctx.beginPath();
    ctx.moveTo(x, 1);
    ctx.lineTo(x, h);
    ctx.strokeStyle = "#111";
    ctx.stroke();
  }
}

export function mountSurfaceViewport(form, onPick) {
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
    section,
    template,
    templateShape,
    loadingShape,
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
      reading.textContent =
        section.label + " · " + Number(section.span.toFixed(1)) + " mm";
      return;
    }
    const relief = section.relief(probe) * recipe.height;
    const measurement = `${section.label} ${probe.toFixed(1)} mm · Relief ${relief.toFixed(2)} mm`;
    reading.textContent = measurement;
    plot.setAttribute("aria-valuenow", String(Number(probe.toFixed(1))));
    plot.setAttribute("aria-valuetext", measurement);
    const project = (x) => {
      const p=section.point(x, recipe.height);
      const [px, py, pz] = mesh.transformPoint ? mesh.transformPoint(p) : p;
      return [
        cam.width / 2 + cam.scale * (cam.right[0] * px + cam.right[1] * py),
        cam.height / 2 -
          cam.scale * (cam.up[0] * px + cam.up[1] * py + cam.up[2] * pz),
      ];
    };
    ctx.beginPath();
    for (let i = 0; i <= 180; i++) {
      const point = project((section.span * i) / 180);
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
  let rendered;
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
    const [w,d,h] = extents(recipe.shape,recipe,defaults(recipe.shape, recipe));
    const cam = {
      width,
      height,
      scale:
        Math.min(width / Math.max(74, 1.24*Math.hypot(w,d)), height / Math.max(recipe.shape==="cylinder" ? 72 : 56,1.30*Math.max(w,d,h))) *
        zoom,
      right: [ca, sa, 0],
      up: [-sa * se, ca * se, ce],
      eye: [sa * ce, -ca * ce, se],
    };
    const layered = recipe.kind === "layered_check";
    const solid = layered || recipe.shape !== "tile";
    const bodyHeight = solid ? h : Math.max(1.2,recipe.sample_height_mm ?? BASE);
    if (drawModel)
      grid(
        ground,
        cam,
        -bodyHeight / 2,
      );
    if (solid && !layered && templateShape !== formKey(recipe)) return;
    if (recipe.kind === "stipple" && noiseSeed !== recipe.seed) return;
    const nextKey = [
      Boolean(recipe.colors),
      recipe.color_stops?.join(","),
      formKey(recipe),
      recipe.shape,
      recipe.height,
      recipe.kind,
      recipe.pitch,
      recipe.band_width,
      recipe.layer,
      recipe.band_layers,
      recipe.edge_layers,
      JSON.stringify(recipe.line_paint),
      recipe.angle,
      recipe.kind === "stipple" ? recipe.seed : "",
    ].join("/");
    if (nextKey !== key) {
      mesh = fitSample(layered
        ? buildLayeredCheck(recipe, recipe.shape)
        : solid
          ? buildSolid(recipe, noise, template)
          : buildField(recipe, noise), recipe);
      section = layered
        ? {
            label: "Band",
            span: recipe.band_layers * recipe.layer,
            relief: () => 0,
            point: () => [0, 0, 0],
          }
        : solid
          ? solidSection(recipe.shape, mesh.sample, recipe)
          : {
              label: "X",
              span: w,
              relief: (x) => mesh.sample(x, d / 2),
              point: (x, h) => [
                x - w / 2,
                0,
                bodyHeight / 2 + h * mesh.sample(x, d / 2),
              ],
            };
      plot.setAttribute(
        "aria-valuemax",
        String(Number(section.span.toFixed(2))),
      );
      if (probe !== null) probe = clamp(probe, 0, section.span);
      else {
        plot.setAttribute(
          "aria-valuenow",
          String(Number((section.span / 2).toFixed(1))),
        );
        plot.removeAttribute("aria-valuetext");
      }
      reading.textContent =
        section.label + " · " + Number(section.span.toFixed(1)) + " mm";
      key = nextKey;
      sectionDirty = true;
    }
    if (drawModel) {
      engine.draw(mesh, recipe.height, cam, recipe.colors);
      rendered = {mesh, cam, height:recipe.height};
    }
    drawModel = false;
    if (sectionDirty) {
      if (!layered) drawSection(plot, section, recipe, probe);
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
  const formKey = r => [r.shape,r.sample_height_mm,r.sample_width_mm,r.sample_depth_mm,r.sample_diameter_mm].join("/");
  function setRecipe(next) {
    sectionDirty = true;
    if (recipe?.shape !== next.shape) {
      probe = null;
      overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);
      section = null;
      key = "";
    }
    recipe = next;
    if (
      next.kind !== "layered_check" &&
      next.shape !== "tile" &&
      templateShape !== formKey(next) &&
      loadingShape !== formKey(next)
    ) {
      const requested = formKey(next);
      loadingShape = requested;
      formTemplate(next.shape,next)
        .then((value) => {
          if (dead || formKey(recipe) !== requested) return;
          template = value;
          templateShape = requested;
          invalidate();
        })
        .catch((error) => {
          if (!dead && formKey(recipe) === requested)
            status.textContent = error.message;
        })
        .finally(() => {
          if (loadingShape === requested) loadingShape = null;
        });
    }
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
  let tap;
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
      tap = recipe?.pickRegions && pointers.size === 1 ? {id:e.pointerId, x:e.clientX, y:e.clientY} : null;
      layer.classList.add("dragging");
    },
    options,
  );
  layer.addEventListener(
    "pointermove",
    (e) => {
      const old = pointers.get(e.pointerId);
      if (!old) return;
      if (tap && Math.hypot(e.clientX-tap.x, e.clientY-tap.y) <= 4) return;
      tap = null;
      const previousSpan = span();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) orbit(e.clientX - old.x, e.clientY - old.y);
      else if (pointers.size === 2 && previousSpan > 1)
        magnify((zoom * span()) / previousSpan);
    },
    options,
  );
  function release(e) {
    if (tap?.id === e.pointerId && e.type === "pointerup" && recipe?.pickRegions && rendered &&
        Math.hypot(e.clientX-tap.x,e.clientY-tap.y) <= 4) {
      const rect = layer.getBoundingClientRect();
      const hit = pickRegion(rendered.mesh, rendered.cam, rendered.height, e.clientX-rect.left, e.clientY-rect.top);
      if (hit !== null) onPick?.(hit);
    }
    tap = null;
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
    if (!section) return;
    probe = position === null ? null : clamp(position, 0, section.span);
    sectionDirty = true;
    invalidate(false);
  }
  function probeAt(event) {
    const rect = plot.getBoundingClientRect();
    if (section)
      inspect((section.span * (event.clientX - rect.left)) / rect.width);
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
  plot.addEventListener(
    "focus",
    () => inspect(probe ?? (section?.span ?? TILE) / 2),
    options,
  );
  plot.addEventListener("blur", () => inspect(null), options);
  plot.addEventListener(
    "keydown",
    (event) => {
      if (!section) return;
      const step = event.shiftKey ? 5 : 0.5;
      if (event.key === "Home") inspect(0);
      else if (event.key === "End") inspect(section.span);
      else if (["ArrowLeft", "ArrowDown"].includes(event.key))
        inspect((probe ?? section.span / 2) - step);
      else if (["ArrowRight", "ArrowUp"].includes(event.key))
        inspect((probe ?? section.span / 2) + step);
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
