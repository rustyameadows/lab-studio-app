// Slicer centers are on the plate. Native paint strokes live on the model before its build placement.
export function upright(p) {
  return (
    Array.isArray(p) &&
    p.length === 12 &&
    p.every(Number.isFinite) &&
    Math.abs(p[2]) + Math.abs(p[5]) + Math.abs(p[6]) + Math.abs(p[7]) + Math.abs(p[8] - 1) < 1e-4 &&
    Math.abs(Math.hypot(p[0], p[1]) - 1) < 1e-4 &&
    Math.abs(Math.hypot(p[3], p[4]) - 1) < 1e-4 &&
    Math.abs(p[0] * p[3] + p[1] * p[4]) < 1e-4
  );
}

export function layerRoads(study, level) {
  const { meta, paths } = study,
    layer = meta.layers[level],
    p = meta.placement;
  const start = level ? meta.layers[level - 1].end : 0,
    exclusions = layer.unpaintable || [];
  const z = layer.z - p[11],
    list = [],
    cells = new Map(),
    cellSize = 1.5;
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  let block = 0;
  const local = (x, y) => [
    (x - p[9]) * p[0] + (y - p[10]) * p[1] || 0,
    (x - p[9]) * p[3] + (y - p[10]) * p[4] || 0,
  ];
  for (let i = start; i < layer.end; i++) {
    const k = i * 9,
      a = local(paths[k], paths[k + 1]),
      b = local(paths[k + 3], paths[k + 4]);
    while (block < exclusions.length && exclusions[block][1] <= i) block++;
    const width = paths[k + 6],
      height = paths[k + 7];
    const valid =
      !(block < exclusions.length && exclusions[block][0] <= i) &&
      Math.abs(paths[k + 2] - layer.z) < 0.015 &&
      Math.abs(paths[k + 5] - layer.z) < 0.015 &&
      width >= 0.05 - 1e-5 &&
      width <= 5 &&
      height >= 0.02 - 1e-5 &&
      height <= 2 &&
      z >= 0.001 &&
      z <= 300.001 &&
      [...a, ...b].every((v) => Number.isFinite(v) && Math.abs(v) <= 300) &&
      Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.001;
    const line = [...a, ...b],
      road = { i, line, width, height, z, tool: paths[k + 8], valid };
    list.push(road);
    if (!valid) continue;
    bounds[0] = Math.min(bounds[0], a[0], b[0]);
    bounds[1] = Math.min(bounds[1], a[1], b[1]);
    bounds[2] = Math.max(bounds[2], a[0], b[0]);
    bounds[3] = Math.max(bounds[3], a[1], b[1]);
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / cellSize));
    let previous;
    for (let n = 0; n <= steps; n++) {
      const t = n / steps;
      const key =
        Math.floor((a[0] + (b[0] - a[0]) * t) / cellSize) +
        "," +
        Math.floor((a[1] + (b[1] - a[1]) * t) / cellSize);
      if (key === previous) continue;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(road);
      previous = key;
    }
  }
  function hit(x, y, end, tolerance) {
    let best,
      distance = Infinity;
    const rx = Math.floor(x / cellSize),
      ry = Math.floor(y / cellSize);
    const radius = Math.ceil((tolerance + 2.5) / cellSize) + 1,
      visited = new Set();
    for (let iy = ry - radius; iy <= ry + radius; iy++)
      for (let ix = rx - radius; ix <= rx + radius; ix++) {
        for (const road of cells.get(ix + "," + iy) || []) {
          if (road.i >= end || visited.has(road.i)) continue;
          visited.add(road.i);
          const p = project(road.line, x, y);
          if (
            p.distance <= Math.max(road.width / 2, tolerance) &&
            (p.distance < distance || (p.distance === distance && road.i > best.road.i))
          ) {
            best = { road, t: p.t };
            distance = p.distance;
          }
        }
      }
    return best;
  }
  return { list, start, z, bounds, hit };
}

const clamp = (t) => Math.min(1, Math.max(0, t));
function project([ax, ay, bx, by], x, y) {
  const dx = bx - ax,
    dy = by - ay,
    squared = dx * dx + dy * dy;
  const t = clamp(squared ? ((x - ax) * dx + (y - ay) * dy) / squared : 0);
  return { t, distance: Math.hypot(x - ax - dx * t, y - ay - dy * t) };
}
const quantize = (x) => Number(x.toFixed(4));
export function subline(line, a, b) {
  const [x, y, u, v] = line;
  return [x + a * (u - x), y + a * (v - y), x + b * (u - x), y + b * (v - y)].map(quantize);
}
export function mergeRange(ranges, lo, hi) {
  const sorted = [...ranges, [clamp(lo), clamp(hi)]].sort((a, b) => a[0] - b[0]),
    result = [];
  for (const [a, b] of sorted) {
    const last = result.at(-1);
    if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else result.push([a, b]);
  }
  return result;
}
export function addPaint(groups, parts, ink) {
  const next = groups.slice();
  for (const { road, ranges } of parts.values()) {
    const width = quantize(road.width),
      height = quantize(road.height),
      z = quantize(road.z);
    const lines = ranges
      .map(([a, b]) => subline(road.line, a, b))
      .filter((l) => Math.hypot(l[2] - l[0], l[3] - l[1]) > 0.001);
    if (!lines.length) continue;
    const last = next.at(-1);
    if (last && last.z === z && last.height === height && last.width === width && last.filament === ink) {
      if (last === groups.at(-1)) next[next.length - 1] = { ...last, lines: last.lines.concat(lines) };
      else last.lines.push(...lines);
    } else next.push({ filament: ink, z, height, width, lines });
  }
  return next;
}

// Cut the ends of a painted line at the brush circle; unaffected strokes retain their order.
export function eraseDab(groups, z, x, y, radius) {
  let any = false;
  const result = [];
  for (const group of groups) {
    if (Math.abs(group.z - z) > 0.001) {
      result.push(group);
      continue;
    }
    let changed = false;
    const lines = [];
    for (const line of group.lines) {
      const [a, b, c, d] = line,
        dx = c - a,
        dy = d - b,
        len = Math.hypot(dx, dy);
      if (!len) {
        lines.push(line);
        continue;
      }
      const t = ((x - a) * dx + (y - b) * dy) / (len * len);
      const cross = Math.abs((x - a) * dy - (y - b) * dx) / len;
      if (cross >= radius) {
        lines.push(line);
        continue;
      }
      const spread = Math.sqrt(radius * radius - cross * cross) / len,
        lo = clamp(t - spread),
        hi = clamp(t + spread);
      if (hi <= lo) {
        lines.push(line);
        continue;
      }
      any = changed = true;
      if (lo * len > 0.001) lines.push(subline(line, 0, lo));
      if ((1 - hi) * len > 0.001) lines.push(subline(line, hi, 1));
    }
    if (lines.length) result.push(changed ? { ...group, lines } : group);
  }
  return any ? result : groups;
}
