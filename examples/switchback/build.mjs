// All dimensions are millimeters. Run with Node to rebuild the flat-printing STL.
import { writeFileSync } from "node:fs";
import earcut from "../../labstudio/static/earcut.js";

const thickness = 2.4;
function arc(cx, cy, r, start, end, steps) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (start + (end - start) * i / steps) * Math.PI / 180;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  });
}

// Follow the outer rim counterclockwise, with a fillet at the root of the arm.
// A single cosine profile meets both corner rounds on a vertical tangent.
const gripWidth = 4;
const cornerRadius = 1.5;
const outline = [
  [cornerRadius, 0], ...arc(40.5, 1.5, 1.5, -90, 0, 12),
  ...arc(44, 34.5, 2, 180, 90, 16),
  ...arc(57, 37.5, 1, -90, 0, 10), ...arc(57, 41, 1, 0, 90, 10),
  ...arc(gripWidth + cornerRadius, 40.5, cornerRadius, 90, 180, 12),
];
for (let i = 1; i <= 120; i++) {
  const f = i / 120;
  const x = gripWidth * (1 + Math.cos(3 * Math.PI * f)) / 2;
  outline.push([x, 40.5 - 39 * f]);
}
outline.push(...arc(cornerRadius, cornerRadius, cornerRadius, 180, 270, 12).slice(1, -1));

const eyeletX = 36.5, eyeletRadius = 2;
const rightEdge = eyeletX + eyeletRadius;
const slotRadius = 2.5;
const slot = [
  ...arc(9 + slotRadius, 35.5, slotRadius, -90, -270, 32),
  ...arc(rightEdge - slotRadius, 35.5, slotRadius, 90, -90, 32),
];
const eyelet = arc(eyeletX, 5.5, eyeletRadius, 0, -360, 64).slice(0, -1);
const rings = [outline, slot, eyelet];
const points = rings.flat();
const indices = earcut(points.flat(), [outline.length, outline.length + slot.length]);
const facets = [];
for (let i = 0; i < indices.length; i += 3) {
  const face = indices.slice(i, i + 3).map(j => points[j]);
  facets.push(face.map(p => [...p, thickness]), face.reverse().map(p => [...p, 0]));
}
for (const ring of rings) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    facets.push([[...a, 0], [...b, 0], [...b, thickness]], [[...a, 0], [...b, thickness], [...a, thickness]]);
  }
}
const stl = Buffer.alloc(84 + facets.length * 50);
stl.write("Switchback | Lab Studio | millimeters");
stl.writeUInt32LE(facets.length, 80);
for (const [i, [a, b, c]] of facets.entries()) {
  const u = b.map((v, j) => v - a[j]), v = c.map((n, j) => n - a[j]);
  const normal = [u[1]*v[2] - u[2]*v[1], u[2]*v[0] - u[0]*v[2], u[0]*v[1] - u[1]*v[0]];
  const length = Math.hypot(...normal);
  if (!length) throw new Error("Degenerate triangle");
  [...normal.map(n => n / length), ...a, ...b, ...c].forEach((n, j) => stl.writeFloatLE(n, 84 + 50*i + 4*j));
}
writeFileSync(new URL("Switchback.stl", import.meta.url), stl);
