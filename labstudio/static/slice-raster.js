// Software depth buffer for WebViews without WebGL. A deposited road has the
// width and height reported by the slicer, projected perpendicular to its path.
export function rasterSlice(data, frame) {
  const { width: w, height: h, first, end, right: r, up: u, eye: e, scale, center } = frame;
  const pixels = new Uint8ClampedArray(w * h * 4);
  const depth = new Float32Array(w * h).fill(-Infinity);
  const { paths, colors } = data;
  for (let i = first * 9; i < end * 9; i += 9) {
    const thickness = paths[i + 7],
      bead = paths[i + 6];
    const x = paths[i] - center[0],
      y = paths[i + 1] - center[1],
      z = paths[i + 2] - thickness / 2 - center[2];
    const dx = paths[i + 3] - paths[i],
      dy = paths[i + 4] - paths[i + 1],
      dz = paths[i + 5] - paths[i + 2];
    const sx = w / 2 + scale * (x * r[0] + y * r[1] + z * r[2]),
      sy = h / 2 - scale * (x * u[0] + y * u[1] + z * u[2]);
    const vx = scale * (dx * r[0] + dy * r[1] + dz * r[2]),
      vy = -scale * (dx * u[0] + dy * u[1] + dz * u[2]);
    const startDepth = x * e[0] + y * e[1] + z * e[2],
      deltaDepth = dx * e[0] + dy * e[1] + dz * e[2];
    const len = Math.hypot(vx, vy),
      xy = Math.hypot(dx, dy);
    if (!xy) continue;
    const ax = -dy / xy,
      ay = dx / xy;
    const nx = len ? -vy / len : 1,
      ny = len ? vx / len : 0;
    const across = nx * (ax * r[0] + ay * r[1]) - ny * (ax * u[0] + ay * u[1]);
    const vertical = nx * r[2] - ny * u[2];
    const radius = Math.max(0.55, 0.5 * scale * Math.hypot(bead * across, thickness * vertical));
    const length3 = Math.hypot(xy, dz),
      dotEye = deltaDepth / length3;
    const keyLength = Math.hypot(0.75, 0.6, 0.42);
    const dotKey =
      ((-0.75 * vx) / scale - (0.6 * vy) / scale + 0.42 * deltaDepth) / (length3 * keyLength);
    const frontLength = Math.sqrt(Math.max(0, 1 - dotEye * dotEye));
    const frontLight =
      frontLength > 0.0001 ? (0.42 / keyLength - dotEye * dotKey) / frontLength : 0.42 / keyLength;
    const sideLight = (-0.75 * nx - 0.6 * ny) / keyLength;
    const color = colors[paths[i + 8]];
    const steep = Math.abs(vy) > Math.abs(vx);
    const a = steep ? sy : sx,
      b = steep ? sx : sy,
      va = steep ? vy : vx,
      vb = steep ? vx : vy;
    const low = Math.max(0, Math.floor(Math.min(a, a + va) - radius));
    const high = Math.min((steep ? h : w) - 1, Math.ceil(Math.max(a, a + va) + radius));
    const spread = radius * (len / Math.max(0.001, Math.abs(va)) || 1);
    for (let major = low; major <= high; major++) {
      const t = va ? Math.max(0, Math.min(1, (major + 0.5 - a) / va)) : 0;
      const mid = b + t * vb;
      const lo = Math.max(0, Math.floor(mid - spread)),
        hi = Math.min((steep ? w : h) - 1, Math.ceil(mid + spread));
      for (let minor = lo; minor <= hi; minor++) {
        const px = steep ? minor : major,
          py = steep ? major : minor;
        const along = len
          ? Math.max(0, Math.min(1, ((px + 0.5 - sx) * vx + (py + 0.5 - sy) * vy) / (len * len)))
          : 0;
        const ox = px + 0.5 - sx - along * vx,
          oy = py + 0.5 - sy - along * vy;
        const d = (ox * ox + oy * oy) / (radius * radius);
        if (d > 1) continue;
        const curve = Math.sqrt(1 - d),
          iPixel = py * w + px;
        const at = startDepth + along * deltaDepth + curve * Math.min(thickness, bead) * 0.5;
        if (at <= depth[iPixel]) continue;
        depth[iPixel] = at;
        const shade =
          0.57 +
          0.43 * Math.max(0, frontLight * curve + (sideLight * (ox * nx + oy * ny)) / radius);
        for (let k = 0; k < 3; k++) pixels[iPixel * 4 + k] = color[k] * shade;
        pixels[iPixel * 4 + 3] = 255;
      }
    }
  }
  return pixels;
}
