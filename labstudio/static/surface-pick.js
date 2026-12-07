import { BASE } from "./surface-field.js";

export function regionVisible(region, range) {
  return !range || (region >= range[0] && region < range[1]);
}

// Test the triangles drawn at the last camera pose. Closest depth wins even
// when a raised feature covers another material in the same screen pixel.
export function pickRegion(mesh, cam, height, x, y) {
  return pickSurface(mesh, cam, height, x, y)?.role ?? null;
}

export function pickSurface(mesh, cam, height, x, y) {
  if (!mesh.groups) return null;
  const points = mesh.vertices, base = mesh.base ?? BASE;
  const view = new Float32Array(points.length / 2);
  for (let i = 0, j = 0; i < points.length; i += 6, j += 3) {
    const px = points[i], py = points[i+1];
    const z = mesh.solid ? points[i+2] :
      (points[i+5] > 0.5 ? base + points[i+2]*height : points[i+2]) - base/2;
    view[j] = cam.width/2 + cam.scale*(cam.right[0]*px + cam.right[1]*py + cam.right[2]*z);
    view[j+1] = cam.height/2 - cam.scale*(cam.up[0]*px + cam.up[1]*py + cam.up[2]*z);
    view[j+2] = cam.eye[0]*px + cam.eye[1]*py + cam.eye[2]*z;
  }
  let closest = -Infinity, hit = null;
  const indices = mesh.indices;
  for (const {role,offset,count,region} of mesh.groups) {
    if (!regionVisible(region, cam.isolate)) continue;
    for (let i = offset; i < offset + count; i += 3) {
      const a = 3*indices[i], b = 3*indices[i+1], c = 3*indices[i+2];
      const ax = view[a], ay = view[a+1];
      if (x < Math.min(ax,view[b],view[c]) || x > Math.max(ax,view[b],view[c]) ||
          y < Math.min(ay,view[b+1],view[c+1]) || y > Math.max(ay,view[b+1],view[c+1])) continue;
      const bx = view[b]-ax, by = view[b+1]-ay, cx = view[c]-ax, cy = view[c+1]-ay;
      const area = bx*cy - by*cx;
      if (!area) continue;
      const u = ((x-ax)*cy - (y-ay)*cx)/area, v = (bx*(y-ay)-by*(x-ax))/area;
      if (u < 0 || v < 0 || u+v > 1) continue;
      const depth = (1-u-v)*view[a+2] + u*view[b+2] + v*view[c+2];
      if (depth > closest) { closest = depth; hit = role; }
    }
  }
  if (hit == null) return null;
  const u = (x - cam.width / 2) / cam.scale;
  const v = (cam.height / 2 - y) / cam.scale;
  return {role: hit, point: cam.eye.map((axis, i) => axis * closest + cam.right[i] * u + cam.up[i] * v)};

}
