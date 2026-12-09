import { BASE } from "./surface-field.js";

export function regionVisible(region, range) {
  return !range || (region >= range[0] && region < range[1]);
}

// Test the triangles drawn at the last camera pose. Closest depth wins even
// when a raised feature covers another material in the same screen pixel.
export function pickRegion(mesh, cam, height, x, y) {
  return pickSurface(mesh, cam, height, x, y)?.role ?? null;
}

// Reuse the projection during pointer hover. A camera move replaces the view
// object; mutable swatch cameras continue to use their fresh projection.
const projected = new WeakMap();
function projectMesh(mesh, cam, height) {
  const previous = mesh.solid && projected.get(mesh);
  if (previous && previous.camera === cam && previous.height === height) return previous;
  const points = mesh.vertices,
    base = mesh.base ?? BASE;
  const view = new Float32Array(points.length / 2);
  for (let i = 0, j = 0; i < points.length; i += 6, j += 3) {
    const px = points[i],
      py = points[i + 1];
    const z = mesh.solid
      ? points[i + 2]
      : (points[i + 5] > 0.5 ? base + points[i + 2] * height : points[i + 2]) - base / 2;
    view[j] = cam.width / 2 + cam.scale * (cam.right[0] * px + cam.right[1] * py + cam.right[2] * z);
    view[j + 1] = cam.height / 2 - cam.scale * (cam.up[0] * px + cam.up[1] * py + cam.up[2] * z);
    view[j + 2] = cam.eye[0] * px + cam.eye[1] * py + cam.eye[2] * z;
  }
  const buckets = new Map(),
    tile = 48,
    columns = Math.ceil(cam.width / tile),
    rows = Math.ceil(cam.height / tile);
  const indices = mesh.indices;
  for (const { role, offset, count, region } of mesh.groups) {
    for (let i = offset; i < offset + count; i += 3) {
      const a = 3 * indices[i],
        b = 3 * indices[i + 1],
        c = 3 * indices[i + 2];
      const left = Math.max(0, Math.floor(Math.min(view[a], view[b], view[c]) / tile));
      const right = Math.min(columns - 1, Math.floor(Math.max(view[a], view[b], view[c]) / tile));
      const top = Math.max(0, Math.floor(Math.min(view[a + 1], view[b + 1], view[c + 1]) / tile));
      const bottom = Math.min(rows - 1, Math.floor(Math.max(view[a + 1], view[b + 1], view[c + 1]) / tile));
      for (let yy = top; yy <= bottom; yy++)
        for (let xx = left; xx <= right; xx++) {
          const key = yy * columns + xx;
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(i, role, region);
        }
    }
  }
  const result = { camera: cam, height, view, buckets, tile, columns };
  if (mesh.solid) projected.set(mesh, result);
  return result;
}

export function pickSurface(mesh, cam, height, x, y) {
  if (!mesh.groups || x < 0 || y < 0 || x >= cam.width || y >= cam.height) return null;
  const { view, buckets, tile, columns } = projectMesh(mesh, cam, height);
  const bucket = buckets.get(Math.floor(y / tile) * columns + Math.floor(x / tile));
  if (!bucket) return null;
  let closest = -Infinity,
    hit = null,
    triangle = 0,
    weights;
  const indices = mesh.indices;
  for (let j = 0; j < bucket.length; j += 3) {
    const i = bucket[j],
      role = bucket[j + 1],
      region = bucket[j + 2];
    if (!regionVisible(region, cam.isolate)) continue;
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2];
    const ax = view[a],
      ay = view[a + 1];
    const bx = view[b] - ax,
      by = view[b + 1] - ay,
      cx = view[c] - ax,
      cy = view[c + 1] - ay;
    const area = bx * cy - by * cx;
    if (!area) continue;
    const u = ((x - ax) * cy - (y - ay) * cx) / area,
      v = (bx * (y - ay) - by * (x - ax)) / area;
    if (u < 0 || v < 0 || u + v > 1) continue;
    const depth = (1 - u - v) * view[a + 2] + u * view[b + 2] + v * view[c + 2];
    if (depth > closest) {
      closest = depth;
      hit = role;
      triangle = i;
      weights = [1 - u - v, u, v];
    }
  }
  if (hit == null) return null;
  const u = (x - cam.width / 2) / cam.scale;
  const v = (cam.height / 2 - y) / cam.scale;
  const normal = [0, 0, 0];
  for (let j = 0; j < 3; j++) {
    const offset = indices[triangle + j] * 6 + 3;
    for (let k = 0; k < 3; k++) normal[k] += mesh.vertices[offset + k] * weights[j];
  }
  const length = Math.hypot(...normal) || 1;
  return {
    role: hit,
    normal: normal.map((v) => v / length),
    point: cam.eye.map((axis, i) => axis * closest + cam.right[i] * u + cam.up[i] * v),
  };
}
