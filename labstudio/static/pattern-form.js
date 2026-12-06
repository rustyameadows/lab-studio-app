import { extents, sizeOf } from "./sample-dimensions.js";
// The host supplies the same perimeter, column boundaries and profile used by the 3MF.
import { surfaceRenderer } from "./surface-renderer.js";
import { api } from "./ui.js";

export const forms = {
  tile: "Tile",
  cylinder: "Cylinder",
  cube: "Cube",
  sphere: "Sphere",
  spindle: "Waisted drum",
};
export const sampleHeight = spec => extents(spec.shape,spec)[2];

const templates = new Map();
const clamp = (x, low, high) => Math.max(low, Math.min(high, x));

function skin(spec, form) {
  const [w, d, h] = form.dimensions,
    rings = form.rings,
    points = form.points;
  const step = spec.layer * spec.stretch;
  const rowAt = (i) => spec.rows[(spec.phase + i) % spec.rows.length];
  const boundaries = new Set(rings.map((r) => r[0]));
  for (let i = 1; i * step < h - 1e-8; i++) {
    if (rowAt(i).some((v, c) => v !== rowAt(i - 1)[c]))
      boundaries.add(Number((i * step).toFixed(6)));
  }
  const levels = [...boundaries].sort((a, b) => a - b);
  const verts = [],
    groups = spec.palette.map(() => []);
  const vertex = (x, y, z, nx, ny, nz) => {
    const i = verts.length / 6;
    verts.push(x, y, z - h / 2, nx, ny, nz);
    return i;
  };
  const round = !["cube", "tile"].includes(spec.shape);
  let profileIndex = 0;
  function scaleAt(z) {
    while (profileIndex + 2 < rings.length && rings[profileIndex + 1][0] < z)
      profileIndex++;
    const [a, r] = rings[profileIndex],
      [b, s] = rings[profileIndex + 1];
    return r + ((s - r) * (z - a)) / (b - a);
  }
  let prev;
  for (let j = 0; j < levels.length; j++) {
    const z = levels[j],
      r = scaleAt(z);
    const ring = points.map(([x, y], i) => {
      const [ex, ey] = points[(i + 1) % points.length];
      const len = Math.hypot(ex - x, ey - y),
        nx = (ey - y) / len,
        ny = (x - ex) / len;
      const slope =
        spec.shape === "sphere"
          ? ((30*z/h - 14) / 16) * (w/32)/(h/30)
          : spec.shape === "spindle"
            ? (Math.PI / 6)*(w/32)/(h/36)*Math.sin(2*z*Math.PI/h)
            : 0;
      const xy = spec.shape === "sphere" ? r : 1;
      return round
        ? [
            vertex(
              x * r,
              y * r,
              z,
              ((2 * x) / w) * xy,
              ((2 * y) / d) * xy,
              slope,
            ),
          ]
        : [
            vertex(x * r, y * r, z, nx, ny, 0),
            vertex(ex * r, ey * r, z, nx, ny, 0),
          ];
    });
    if (prev) {
      const row = rowAt(Math.floor((levels[j - 1] + z) / 2 / step));
      for (let i = 0; i < points.length; i++) {
        const n = (i + 1) % points.length,
          a = prev[i][0],
          b = round ? prev[n][0] : prev[i][1];
        const c = round ? ring[n][0] : ring[i][1],
          e = ring[i][0];
        groups[row[form.columns[i]]].push(a, b, c, a, c, e);
      }
    }
    prev = ring;
    if ((j === 0 || j === levels.length - 1) && r > 1e-8) {
      const top = j > 0,
        nz = top ? 1 : -1,
        row = rowAt(top ? Math.ceil(Number((h / step).toFixed(8))) - 1 : 0);
      const center = vertex(0, 0, z, 0, 0, nz);
      const caps = points.map(([x, y]) => [
        vertex(x * r, y * r, z, 0, 0, nz),
        vertex((x * r * (w - 2.4)) / w, (y * r * (d - 2.4)) / d, z, 0, 0, nz),
      ]);
      for (let i = 0; i < caps.length; i++) {
        const [a, b] = caps[i],
          [c, e] = caps[(i + 1) % caps.length];
        groups[row[form.columns[i]]].push(
          ...(top ? [a, c, e, a, e, b] : [a, e, c, a, b, e]),
        );
        groups[row[0]].push(...(top ? [center, b, e] : [center, e, b]));
      }
    }
  }
  let offset = 0;
  return {
    solid: true,
    vertices: new Float32Array(verts),
    indices:
      verts.length / 6 > 65535
        ? new Uint32Array(groups.flat())
        : new Uint16Array(groups.flat()),
    groups: groups.map((g, role) => {
      const start = offset;
      offset += g.length;
      return { role, offset: start, count: g.length };
    }),
  };
}

export function mountForm(el, readout, onError, interactive = true) {
  let engine,
    mesh,
    model,
    colors,
    version = 0,
    frame = 0,
    dead = false,
    angle = 0.28,
    tilt = 0.19,
    zoom = 1,
    drag;
  function failover(event) {
    event.preventDefault();
    engine.dispose();
    engine = surfaceRenderer(el, () => {}, true);
    schedule();
  }
  engine = surfaceRenderer(el, failover, !interactive);
  function draw() {
    frame = 0;
    if (!mesh || dead) return;
    const w = el.clientWidth,
      h = el.clientHeight;
    if (!w || !h) return;
    const ca = Math.cos(angle),
      sa = Math.sin(angle),
      ce = Math.cos(tilt),
      se = Math.sin(tilt);
    const [mw, md, mh] = model.dimensions;
    const scale =
      Math.min(w / (Math.hypot(mw, md) * 1.32), h / (Math.max(mh, md) * 1.36)) *
      zoom;
    engine.draw(
      mesh,
      0,
      {
        width: w,
        height: h,
        scale,
        right: [ca, sa, 0],
        up: [-sa * se, ca * se, ce],
        eye: [sa * ce, -ca * ce, se],
      },
      colors,
    );
  }
  function schedule() {
    if (!frame && !dead) frame = requestAnimationFrame(draw);
  }
  async function update(spec, palette) {
    const serial = ++version,
      args = {
        shape: spec.shape,
        columns: spec.rows[0].length,
        repeats: spec.repeats,
        ...sizeOf(spec),
        sample_height_mm: sampleHeight(spec),
      };
    const key = JSON.stringify(args);
    try {
      let pending = templates.get(key);
      if (!pending) {
        if (templates.size >= 32)
          templates.delete(templates.keys().next().value);
        pending = api("surfaces/patterns/form", "POST", args).then((r) =>
          r.json(),
        );
        templates.set(key, pending);
        pending.catch(() => templates.delete(key));
      }
      const next = await pending;
      if (dead || version !== serial) return;
      model = next;
      mesh = skin(spec, next);
      colors = palette.map((hex) =>
        [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255),
      );
      if (readout) readout.textContent = model.dimensions.join(" × ") + " mm";
      schedule();
    } catch (error) {
      if (!dead && serial === version) onError(error.message);
    }
  }
  if (interactive) {
    el.onpointerdown = (e) => {
      if (e.button !== 0) return;
      el.setPointerCapture(e.pointerId);
      drag = [e.clientX, e.clientY];
    };
    el.onpointermove = (e) => {
      if (!drag) return;
      angle -= (e.clientX - drag[0]) * 0.012;
      tilt = clamp(tilt + (e.clientY - drag[1]) * 0.01, -1.45, 1.45);
      drag = [e.clientX, e.clientY];
      schedule();
    };
    el.onpointerup = el.onlostpointercapture = () => {
      drag = null;
    };
    el.onwheel = (e) => {
      e.preventDefault();
      zoom = clamp(zoom * Math.exp(-e.deltaY * 0.0015), 0.55, 2.6);
      schedule();
    };
    el.onkeydown = (e) => {
      if (e.key === "ArrowLeft") angle -= 0.15;
      else if (e.key === "ArrowRight") angle += 0.15;
      else if (e.key === "ArrowUp") tilt = clamp(tilt + 0.12, -1.45, 1.45);
      else if (e.key === "ArrowDown") tilt = clamp(tilt - 0.12, -1.45, 1.45);
      else if (e.key === "+" || e.key === "=")
        zoom = clamp(zoom * 1.15, 0.55, 2.6);
      else if (e.key === "-") zoom = clamp(zoom / 1.15, 0.55, 2.6);
      else if (e.key === "Home") {
        angle = 0.28;
        tilt = 0.19;
        zoom = 1;
      } else return;
      e.preventDefault();
      schedule();
    };
  }
  const observer = new ResizeObserver(schedule);
  observer.observe(el);
  return {
    update,
    dispose() {
      dead = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      engine.dispose();
    },
  };
}
