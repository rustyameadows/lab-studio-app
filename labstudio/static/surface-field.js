import { colorContours } from "./surface-contours.js";
import { weaveHeight, groupRibbons, isRelief } from "./surface-weave.js";
// Sampling coordinates and units match surface_mesh.relief on the print host.
export const TILE = 42;
export const BASE = 2.4;
const TAU = 2 * Math.PI;

function stipple(u, v, noise) {
  const ix = Math.floor(u),
    iy = Math.floor(v);
  let peak = 0;
  for (let i = ix - 1; i <= ix + 1; i++) {
    for (let j = iy - 1; j <= iy + 1; j++) {
      const k =
        ((((i % 127) + 127) % 127) * 127 + (((j % 127) + 127) % 127)) * 3;
      const dx = u - i - 0.15 - 0.7 * noise[k];
      const dy = v - j - 0.15 - 0.7 * noise[k + 1];
      const cap = 1 - (dx * dx + dy * dy) / 0.5;
      if (cap > 0)
        peak = Math.max(peak, cap ** 1.6 * (0.5 + 0.5 * noise[k + 2]));
    }
  }
  return peak;
}

export function textureField(recipe, noise) {
  const a = (recipe.angle * Math.PI) / 180;
  const c = Math.cos(a) / recipe.pitch,
    s = Math.sin(a) / recipe.pitch;
  return (x, y) => {
    if (recipe.kind === "smooth" || recipe.kind === "layered_check") return 0;
    let u = x * c + y * s;
    const v = -x * s + y * c;
    if (recipe.kind === "weave")
      return weaveHeight(u, v, recipe.band_width ?? 60, recipe.warpOnly);
    if (recipe.kind === "ribs") return (0.5 + 0.5 * Math.cos(TAU * u)) ** 1.4;
    if (recipe.kind === "knurl")
      return (
        1 -
        2 * Math.max(Math.abs(u - Math.round(u)), Math.abs(v - Math.round(v)))
      );
    if (recipe.kind === "bumps") {
      const row = Math.round(v);
      u += 0.5 * Math.abs(row % 2);
      return (
        Math.max(0, 1 - ((u - Math.round(u)) ** 2 + (v - row) ** 2) / 0.22) **
        1.6
      );
    }
    return stipple(u, v, noise);
  };
}

export function surfaceField(recipe, noise) {
  const field = textureField(recipe, noise);
  const w = recipe.sample_width_mm ?? TILE, d = recipe.sample_depth_mm ?? TILE;
  return (x, y) => {
    const rim = Math.min(
      1,
      x / 0.85,
      (w - x) / 0.85,
      (y - Math.min(6,d/7)) / 0.85,
      (d - y) / 0.85,
    );
    return rim > 0 ? rim * field(x, y) : 0;
  };
}

// The ground, rim and section keep their real dimensions as relief changes.
// Six millimeters of flat material at the front edge fits the swatch stand.
export function buildField(recipe, noise) {
  const base = Math.max(1.2, recipe.sample_height_mm ?? BASE);
  const w = recipe.sample_width_mm ?? TILE, d = recipe.sample_depth_mm ?? TILE;
  const sample = surfaceField(recipe, noise);
  const warp =
    recipe.kind === "weave" &&
    surfaceField({ ...recipe, warpOnly: true }, noise);
  const n =
    recipe.kind === "smooth"
      ? 7
      : Math.min(
          224,
          Math.max(56, (warp ? 20 : recipe.colors ? 12 : 7) * Math.ceil(Math.max(w,d) / recipe.pitch)),
        );
  const stride = n + 1,
    dx = w / n, dy = d / n;
  const count = stride * stride;
  const vertices = new Float32Array((count + 20) * 6);
  const indices = new Uint16Array(n * n * 6 + 30);
  const exposed = warp && new Uint8Array(count + 20);
  const levels = isRelief(recipe.kind) && recipe.colors && new Float32Array(count + 20);
  let index = 0;
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const v = j * stride + i,
        k = v * 6;
      vertices[k] = i * dx - w / 2;
      vertices[k + 1] = j * dy - d / 2;
      vertices[k + 2] = sample(i * dx, j * dy);
      if (levels) levels[v] = vertices[k + 2];
      if (warp) {
        const top = vertices[k + 2];
        exposed[v] =
          top < 0.0001 ? 0 : top - warp(i * dx, j * dy) > 0.0001 ? 2 : 1;
      }
      vertices[k + 5] = 1;
      if (i < n && j < n) {
        indices[index++] = v;
        indices[index++] = v + 1;
        indices[index++] = v + stride + 1;
        indices[index++] = v;
        indices[index++] = v + stride + 1;
        indices[index++] = v + stride;
      }
    }
  }
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const k = (j * stride + i) * 6;
      const left = i > 0 ? k - 6 : k,
        right = i < n ? k + 6 : k;
      const front = j > 0 ? k - 6 * stride : k,
        back = j < n ? k + 6 * stride : k;
      vertices[k + 3] =
        -(vertices[right + 2] - vertices[left + 2]) /
        ((i > 0 && i < n ? 2 : 1) * dx);
      vertices[k + 4] =
        -(vertices[back + 2] - vertices[front + 2]) /
        ((j > 0 && j < n ? 2 : 1) * dy);
    }
  const x = w / 2, y = d / 2;
  const corners = [
    [-x,-y],
    [x,-y],
    [x,y],
    [-x,y],
  ];
  let next = count;
  function quad(points, normal) {
    for (const point of points) vertices.set([...point, ...normal], next++ * 6);
    indices.set(
      [next - 4, next - 3, next - 2, next - 4, next - 2, next - 1],
      index,
    );
    index += 6;
  }
  // For the four sides and base, z stores the actual height, independent of relief.
  for (let i = 0; i < 4; i++) {
    const p = corners[i],
      q = corners[(i + 1) % 4];
    quad(
      [
        [...p, 0],
        [...q, 0],
        [...q, base],
        [...p, base],
      ],
      [Math.sign(q[1] - p[1]), Math.sign(p[0] - q[0]), 0],
    );
  }
  quad(
    [...corners].reverse().map((p) => [...p, 0]),
    [0, 0, -1],
  );
  const groups = warp ? groupRibbons(indices, exposed) : null;
  const mesh = { vertices, indices, count, sample, groups, base };
  return levels ? colorContours(mesh, levels, recipe.color_stops) : mesh;
}

// Match the finished dimensions of the combined printed volumes, including relief.
export function fitSample(mesh, recipe) {
  const target = [
    recipe.sample_diameter_mm ?? recipe.sample_width_mm,
    recipe.sample_diameter_mm ?? recipe.sample_depth_mm,
    recipe.sample_height_mm,
  ];
  if (!target.some(Boolean)) return mesh;
  const v = mesh.vertices;
  const low = [Infinity, Infinity, Infinity], high = low.map(() => -Infinity);
  for (let i = 0; i < v.length; i += 6) {
    if (!mesh.solid) {
      const top = v[i + 5] > 0.5;
      v[i + 2] = (top ? mesh.base + v[i + 2] * recipe.height : v[i + 2]) - mesh.base / 2;
      if (top) {
        v[i + 3] *= recipe.height;
        v[i + 4] *= recipe.height;
      }
    }
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], v[i + axis]);
      high[axis] = Math.max(high[axis], v[i + axis]);
    }
  }
  const scale = target.map((n, a) => n ? n / (high[a] - low[a]) : 1);
  const center = high.map((n, a) => (n + low[a]) / 2);
  for (let i = 0; i < v.length; i += 6) {
    for (let axis = 0; axis < 3; axis++) {
      v[i + axis] = (v[i + axis] - center[axis]) * scale[axis];
      v[i + 3 + axis] /= scale[axis];
    }
    const norm = Math.hypot(v[i + 3], v[i + 4], v[i + 5]) || 1;
    for (let axis = 3; axis < 6; axis++) v[i + axis] /= norm;
  }
  return {...mesh, solid: true, transformPoint: p => p.map((n,a) => (n-center[a])*scale[a])};
}
