// Print coordinates, in mm. Every colored face stays on the nominal envelope.
export const checkDimensions = {
  tile: [42, 4, 16],
  cube: [28, 28, 28],
  cylinder: [20, 20, 52],
  sphere: [32, 32, 30],
};

const evenCount = (span, pitch) =>
  2 * Math.max(1, Math.floor(span / (2 * pitch) + 0.5));

export function courseRole(column, course, bandLayers, edgeLayers) {
  const band = Math.floor(course / bandLayers);
  if (band % 2 === 0) return column ? 1 : 0;
  const line = course % bandLayers;
  const interior = line >= edgeLayers && line < bandLayers - edgeLayers;
  return column && interior && (line - edgeLayers) % 2 === 0 ? 1 : 2;
}

// Each panel has separate corner normals. Columns on both sides of the
// thin coupon use the same X coordinate, just as in the print partition.
function panels(shape, w, d, pitch) {
  if (shape === "cylinder" || shape === "sphere") {
    const cols = evenCount(Math.PI * w, pitch);
    const per = Math.max(1, Math.round(96 / cols)),
      n = cols * per;
    const points = Array.from({ length: n + 1 }, (_, i) => {
      const a = (2 * Math.PI * (i % n)) / n,
        x = Math.cos(a),
        y = Math.sin(a);
      return [(x * w) / 2, (y * d) / 2, x, y];
    });
    return [
      {
        points,
        columns: Array.from({ length: n }, (_, i) => Math.floor(i / per) % 2),
      },
    ];
  }
  const corners = [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ];
  return corners.map(([x, y], face) => {
    const [ex, ey] = corners[(face + 1) % 4],
      dx = ex - x,
      dy = ey - y,
      len = Math.hypot(dx, dy);
    const thinSide = shape === "tile" && dx === 0;
    const n = thinSide ? 1 : evenCount(len, pitch);
    return {
      points: Array.from({ length: n + 1 }, (_, i) => [
        x + (dx * i) / n,
        y + (dy * i) / n,
        dy / len,
        -dx / len,
      ]),
      columns: Array.from({ length: n }, (_, i) =>
        thinSide
          ? Number(x > 0)
          : shape === "tile" && dx < 0
            ? (n - 1 - i) % 2
            : i % 2,
      ),
    };
  });
}

export function buildLayeredCheck(recipe, shape) {
  const [w, d, h] = checkDimensions[shape],
    sphere = shape === "sphere";
  const height = recipe.layer,
    count = Math.ceil(Number((h / height).toFixed(8)));
  const n = recipe.band_layers;
  const phase = n <= count && count < 2 * n
    ? n - Math.floor((count - n) / 2)
    : Math.max(0, n - Math.floor(count / 2));
  const roleAt = (col, layer) => {
    const course = layer + phase;
    // A blue row clipped by the sample ends still has a continuous outer edge.
    if (
      Math.floor(course / recipe.band_layers) % 2 &&
      (layer < recipe.edge_layers || layer >= count - recipe.edge_layers)
    )
      return 2;
    return courseRole(col, course, recipe.band_layers, recipe.edge_layers);
  };
  const vertices = [],
    groups = [[], [], []];
  function vertex(x, y, z, nx, ny, nz) {
    const i = vertices.length / 6;
    vertices.push(x, y, z - h / 2, nx, ny, nz);
    return i;
  }
  function scale(z) {
    return sphere ? Math.sqrt(Math.max(0, 1 - ((z - 14) / 16) ** 2)) : 1;
  }
  for (const { points, columns } of panels(shape, w, d, recipe.pitch)) {
    const sideStart = vertices.length / 6,
      stride = points.length;
    for (let j = 0; j <= count; j++) {
      const z = Math.min(h, j * height),
        r = scale(z);
      for (const [x, y, nx, ny] of points)
        vertex(x * r, y * r, z, nx * r, ny * r, sphere ? (z - 14) / 16 : 0);
      if (j === count) break;
      for (let i = 0; i < columns.length; i++) {
        const a = sideStart + j * stride + i,
          b = a + 1;
        groups[roleAt(columns[i], j)].push(
          a,
          b,
          b + stride,
          a,
          b + stride,
          a + stride,
        );
      }
    }
    for (const top of [false, true]) {
      const z = top ? h : 0,
        r = scale(z);
      if (r === 0) continue;
      const nz = top ? 1 : -1,
        center = vertex(0, 0, z, 0, 0, nz);
      const ring = points.map(([x, y]) => [
        vertex(x * r, y * r, z, 0, 0, nz),
        vertex((x * r * (w - 2.4)) / w, (y * r * (d - 2.4)) / d, z, 0, 0, nz),
      ]);
      for (let i = 0; i < columns.length; i++) {
        const [a, b] = ring[i],
          [c, d] = ring[i + 1],
          role = roleAt(columns[i], top ? count - 1 : 0);
        groups[role].push(...(top ? [a, c, d, a, d, b] : [a, d, c, a, b, d]));
        groups[roleAt(0, top ? count - 1 : 0)].push(
          ...(top ? [center, b, d] : [center, d, b]),
        );
      }
    }
  }
  let offset = 0;
  return {
    solid: true,
    vertices: Float32Array.from(vertices),
    indices: Uint16Array.from(groups.flat()),
    groups: groups.map((g, role) => {
      const start = offset;
      offset += g.length;
      return { role, offset: start, count: g.length };
    }),
  };
}
