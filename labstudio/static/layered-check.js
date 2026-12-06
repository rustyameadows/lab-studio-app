// Print coordinates, in mm. Every colored face stays on the nominal envelope.
export const checkDimensions = {
  tile: [42, 4, 16],
  cube: [28, 28, 28],
  cylinder: [20, 20, 52],
  sphere: [32, 32, 30],
};

const evenCount = (span, pitch) =>
  2 * Math.max(1, Math.floor(span / (2 * pitch) + 0.5));

export const lineRoles = ["ground", "warp", "weft"];
const basicPairs = {
  plain: ["ground", "warp"],
  stripe: ["weft", "warp"],
  band: ["weft", "weft"],
};

export function defaultPair(zone, line) {
  if (zone === "plain") return basicPairs.plain;
  return zone === "crossing" && line % 2 ? basicPairs.stripe : basicPairs.band;
}

export function paintedPair(recipe, zone, line) {
  return recipe.line_paint?.[zone + ":" + line] || defaultPair(zone, line);
}

function pairAt(recipe, course, index, count) {
  const n = recipe.band_layers,
    e = recipe.edge_layers;
  const line = course % n;
  if (Math.floor(course / n) % 2 === 0)
    return paintedPair(recipe, "plain", line + 1);
  if (line < e) return paintedPair(recipe, "lower", line + 1);
  if (line >= n - e) return paintedPair(recipe, "upper", line - (n - e) + 1);
  if (index < e) return paintedPair(recipe, "lower", index + 1);
  if (index >= count - e)
    return paintedPair(recipe, "upper", index - (count - e) + 1);
  return paintedPair(recipe, "crossing", line - e + 1);
}

export function drawRepeat(canvas, recipe, colors) {
  const n = recipe.band_layers;
  canvas.width = 2;
  canvas.height = 2 * n;
  const ctx = canvas.getContext("2d");
  for (let i = 0; i < 2 * n; i++) {
    const pair = pairAt(recipe, i, i, 2 * n);
    for (let side = 0; side < 2; side++) {
      ctx.fillStyle = colors[lineRoles.indexOf(pair[side])];
      ctx.fillRect(side, 2 * n - 1 - i, 1, 1);
    }
  }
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
  const [width, depth, fullHeight] = checkDimensions[shape],
    w=recipe.sample_diameter_mm ?? recipe.sample_width_mm ?? width,
    d=recipe.sample_diameter_mm ?? recipe.sample_depth_mm ?? depth,
    h = recipe.sample_height_mm ?? fullHeight,
    sphere = shape === "sphere";
  const height = recipe.layer,
    count = Math.ceil(Number((h / height).toFixed(8)));
  const n = recipe.band_layers;
  const phase =
    n <= count && count < (shape === "tile" ? 3 : 2) * n
      ? n - Math.floor((count - n) / 2)
      : Math.max(0, n - Math.floor(count / 2));
  const courses = Array.from({ length: count }, (_, index) =>
    pairAt(recipe, index + phase, index, count).map((role) =>
      lineRoles.indexOf(role),
    ),
  );
  const roleAt = (column, index) => courses[index][column];
  const vertices = [],
    groups = [[], [], []];
  function vertex(x, y, z, nx, ny, nz) {
    const i = vertices.length / 6;
    vertices.push(x, y, z - h / 2, nx, ny, nz);
    return i;
  }
  function scale(z) {
    return sphere ? Math.sqrt(Math.max(0, 1 - ((z * 30/h - 14) / 16) ** 2)) : 1;
  }
  for (const { points, columns } of panels(shape, w, d, recipe.pitch)) {
    const sideStart = vertices.length / 6,
      stride = points.length;
    for (let j = 0; j <= count; j++) {
      const z = Math.min(h, j * height),
        r = scale(z);
      for (const [x, y, nx, ny] of points)
        vertex(x * r, y * r, z, nx * r, ny * r, sphere ? (z*30/h - 14)/16 * (w/32)/(h/30) : 0);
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
    indices: (vertices.length / 6 > 65535 ? Uint32Array : Uint16Array).from(groups.flat()),
    groups: groups.map((g, role) => {
      const start = offset;
      offset += g.length;
      return { role, offset: start, count: g.length };
    }),
  };
}
