// Dimensions are millimeters in the manifest. Normalize by the outer radius only
// after choosing the physical envelope, so the strand pitch scales with the reel.
import earcut from "./earcut.js";

const TAU = 2 * Math.PI;
const radial = (r, a) => [r * Math.cos(a), r * Math.sin(a)];
const rotate = ([x, y], a) => [
  x * Math.cos(a) - y * Math.sin(a),
  x * Math.sin(a) + y * Math.cos(a),
];
const circle = (x, y, r, n = 16, phase = 0) =>
  Array.from({ length: n }, (_, i) => [
    x + r * Math.cos((TAU * i) / n + phase),
    y + r * Math.sin((TAU * i) / n + phase),
  ]);
function oblong(x, y, length, width, angle = 0) {
  const end = (length - width) / 2,
    points = [];
  for (let side = 0; side < 2; side++)
    for (let i = 0; i <= 8; i++) {
      const a = side * Math.PI - Math.PI / 2 + (i * Math.PI) / 8;
      const [u, v] = rotate(
        [
          end * (side ? -1 : 1) + (Math.cos(a) * width) / 2,
          (Math.sin(a) * width) / 2,
        ],
        angle,
      );
      points.push([x + u, y + v]);
    }
  return points;
}

function apertures(face, bore) {
  const holes = [circle(0, 0, bore, 80)];
  const addPolar = (radius, a, size) => {
    const [x, y] = radial(radius, a);
    holes.push(circle(x, y, size, 12));
  };
  const addSlot = (r, a, length, width, rotation = a) => {
    const [x, y] = radial(r, a);
    holes.push(oblong(x, y, length, width, rotation));
  };
  const tieHoles = (count) => {
    for (let i = 0; i < count; i++) addPolar(0.938, (i * TAU) / count, 0.02);
  };
  if (face === "hex-windows" || face === "radial-windows") {
    const count = face === "hex-windows" ? 6 : 8;
    for (let i = 0; i < count; i++) {
      const a = (i * TAU) / count;
      const corners =
        face === "hex-windows"
          ? [
              [0.54, -0.12],
              [0.66, -0.21],
              [0.85, -0.18],
              [0.91, 0],
              [0.85, 0.18],
              [0.6, 0.16],
            ]
          : [
              [0.47, -0.08],
              [0.86, -0.18],
              [0.91, 0.16],
              [0.47, 0.09],
            ];
      holes.push(corners.map((p) => rotate(p, a)));
    }
    tieHoles(6);
  } else if (face === "lattice") {
    // Concentric holes leave solid radial ribs between each pierced sector.
    for (let ring = 0; ring < 7; ring++) {
      const r = 0.46 + ring * 0.074;
      const count = 6 * (ring + 5);
      for (let i = 0; i < count; i++) {
        const a = (TAU * (i + (ring % 2) / 2)) / count;
        if (Math.abs(Math.sin(3 * a)) > 0.14)
          addPolar(r, a, 0.027 + ring * 0.001);
      }
    }
  } else if (
    face === "printed-disc" ||
    face === "sun-solid" ||
    face === "ribbed" ||
    face === "clear-disc"
  ) {
    if (face === "printed-disc") {
      for (const a of [0.15, 2.37, 4.08, 5.72]) addPolar(0.935, a, 0.02);
    } else tieHoles(face === "sun-solid" ? 3 : 6);
    if (face === "printed-disc") {
      addSlot(0.94, Math.PI / 2, 0.16, 0.035, 0);
      addSlot(0.94, Math.PI, 0.16, 0.035, Math.PI / 2);
    }
  } else if (face === "fiberon-card" || face === "fiberon-large-card") {
    if (face === "fiberon-card") {
      addSlot(0.65, 0.48, 0.3, 0.11, 1.1);
      addSlot(0.65, Math.PI - 0.48, 0.3, 0.11, -1.1);
    } else addSlot(0.65, Math.PI, 0.25, 0.082, 0);
    tieHoles(8);
  } else if (face === "esun-slot-card") {
    holes.push(oblong(0.65, 0, 0.24, 0.096));
    tieHoles(4);
  } else if (face === "plain-card") {
    tieHoles(4);
  } else if (["perforated", "honeycomb", "sunlu"].includes(face)) {
    const hex = face === "honeycomb",
      pitch = hex ? 0.115 : face === "perforated" ? 0.052 : 0.081,
      inner = hex || face === "perforated" ? 0.475 : 0.35;
    for (let row = -22; row <= 22; row++)
      for (let col = -22; col <= 22; col++) {
        const x = (col + (face === "perforated" ? 0 : (row % 2) * 0.5)) * pitch,
          y = row * pitch * (face === "perforated" ? 1 : 0.866),
          r = Math.hypot(x, y);
        if (r < inner || r > 0.94 - pitch * 0.44) continue;
        // Solid radial ribs and lands around the inspection ports.
        if (
          face === "sunlu" &&
          Math.abs(Math.sin(1.5 * Math.atan2(y, x))) < 0.44
        )
          continue;
        if (hex && x < 0 && Math.abs(y) < 0.065) continue;
        if (face === "perforated" && y > 0.66 && y < 0.77 && Math.abs(x) < 0.31)
          continue;
        holes.push(
          circle(
            x,
            y,
            pitch * (hex ? 0.475 : 0.24),
            hex ? 6 : 10,
            hex ? Math.PI / 6 : 0,
          ),
        );
      }
    if (face === "sunlu") {
      for (let i = 0; i < 3; i++) {
        const a = (i * TAU) / 3;
        const points = [];
        for (let j = 0; j <= 8; j++)
          points.push(radial(0.92, a - 0.19 + (j * 0.38) / 8));
        for (let j = 0; j <= 8; j++)
          points.push(radial(0.49, a + 0.15 - (j * 0.3) / 8));
        holes.push(points);
      }
    }
  } else if (face === "panchroma-card") {
    for (const x of [-0.59, 0.59]) {
      const corners = [
        [-0.16, -0.095],
        [0.16, -0.095],
        [0.16, 0.095],
        [-0.16, 0.095],
      ];
      holes.push(
        corners.map((p) => {
          const [a, b] = rotate(p, x < 0 ? -0.28 : 0.28);
          return [x + a, 0.28 + b];
        }),
      );
    }
    holes.push(oblong(0, 0.88, 0.48, 0.065));
    for (const a of [0.3, 2.84, 3.7, 5.72]) addPolar(0.92, a, 0.025);
  } else if (face === "poly-card") {
    holes.push(oblong(-0.57, 0.2, 0.23, 0.085, -0.38));
    for (const a of [0.12, 1.49, 2.92, 4.62, 5.67]) addPolar(0.88, a, 0.019);
    addPolar(0.53, -1.4, 0.044);
  } else if (face === "elegoo-card") {
    for (let i = 0; i < 3; i++) {
      const a = (TAU * i) / 3 + 0.28,
        [x, y] = radial(0.68, a);
      holes.push(oblong(x, y, 0.41, 0.095, a));
      addPolar(0.91, a + 0.35, 0.022);
    }
  } else if (face === "esun-card") {
    for (let i = 0; i < 3; i++) {
      addPolar(0.69, (i * TAU) / 3 + 0.36, 0.065);
      addPolar(0.91, (i * TAU) / 3 + 0.51, 0.022);
    }
  } else if (face === "overture-card") {
    for (const a of [0.58, 2.56, 3.78, 5.7]) {
      const [x, y] = radial(0.66, a);
      holes.push(
        [
          [-0.13, -0.11],
          [0.13, -0.11],
          [0.16, -0.08],
          [0.16, 0.08],
          [0.13, 0.11],
          [-0.13, 0.11],
          [-0.16, 0.08],
          [-0.16, -0.08],
        ].map((p) => {
          const [u, v] = rotate(p, a + Math.PI / 2);
          return [x + u, y + v];
        }),
      );
    }
    holes.push(oblong(0, 0.88, 0.42, 0.055));
    for (const a of [0.17, 2.98, 3.43, 6.0]) addPolar(0.9, a, 0.024);
  } else if (face === "ele-large") {
    for (let i = 0; i < 9; i++) {
      const a = (i * TAU) / 9,
        [x, y] = radial(0.67, a);
      holes.push(oblong(x, y, 0.4, 0.15, a));
      addPolar(0.91, a + 0.18, 0.027);
    }
  } else if (face === "ele-clear" || face === "ele-solid") {
    holes.push(oblong(0.66, 0, 0.3, 0.064));
    for (const a of [0.45, 2.62, 3.38, 5.78]) addPolar(0.93, a, 0.023);
  } else if (face === "ele-reuse") {
    holes.push(oblong(-0.66, -0.2, 0.34, 0.063, -0.1));
    for (const a of [0.72, 2.72, 4.35, 5.89]) addPolar(0.934, a, 0.024);
  } else if (face === "hatch") {
    for (const a of [0.34, 2.44, 4.52]) addPolar(0.72, a, 0.085);
    for (const a of [0.12, 2.17, 4.32]) addPolar(0.92, a, 0.023);
  } else if (face === "spokes") {
    for (let i = 0; i < 5; i++) {
      const a = (i * TAU) / 5,
        points = [];
      for (let j = 0; j <= 12; j++)
        points.push(radial(0.94, a + 0.1 + (j * (TAU / 5 - 0.2)) / 12));
      for (let j = 0; j <= 12; j++)
        points.push(
          radial(0.35, a + TAU / 5 - 0.17 - (j * (TAU / 5 - 0.34)) / 12),
        );
      holes.push(points);
    }
  }
  return holes;
}

const meshCache = new Map();
export function cachedReelMesh(profile, diameter, remaining) {
  const key = [profile.id, diameter, remaining].join("/");
  if (!meshCache.has(key)) {
    if (meshCache.size >= 8) meshCache.delete(meshCache.keys().next().value);
    meshCache.set(key, reelMesh(profile, diameter, remaining));
  }
  return meshCache.get(key);
}

export function reelMesh(profile, diameter, remaining = null) {
  const dim = { ...profile.estimated_mm, ...profile.published_mm },
    app = profile.appearance;
  const half = dim.width / dim.outer,
    bore = dim.bore / dim.outer,
    core = dim.barrel / dim.outer;
  const strand =
    (2 * (diameter || profile.diameters_mm[0] || 1.75)) / dim.outer;
  const card = app.face.endsWith("card"),
    mounted = profile.format === "spool" || profile.format === "unspecified";
  const wall = mounted ? (card ? 0.025 : 0.03) : 0,
    coilZ = half - wall - (mounted ? 0.013 : 0);
  const fill =
    remaining === 0
      ? 0
      : remaining == null || !profile.net_g
        ? 1
        : Math.min(1, Math.max(0, remaining / profile.net_g));
  const maxRadius = mounted ? 0.945 : 0.995,
    radius = Math.sqrt(
      core * core + fill * (maxRadius * maxRadius - core * core),
    );
  const verts = [];
  const quad = (ps, ns, kind) => {
    for (const i of [0, 1, 2, 0, 2, 3]) verts.push(...ps[i], ...ns[i], kind);
  };
  function lathe(r0, z0, r1, z1, kind, inward = false) {
    const dz = z1 - z0,
      dr = r1 - r0,
      len = Math.hypot(dz, dr);
    if (!len) return;
    const n = (a) => [
      ((inward ? -1 : 1) * dz * Math.cos(a)) / len,
      ((inward ? -1 : 1) * dz * Math.sin(a)) / len,
      ((inward ? 1 : -1) * dr) / len,
    ];
    for (let i = 0; i < 80; i++) {
      const a = (TAU * i) / 80,
        b = (TAU * (i + 1)) / 80;
      quad(
        [
          [...radial(r0, a), z0],
          [...radial(r0, b), z0],
          [...radial(r1, b), z1],
          [...radial(r1, a), z1],
        ],
        [n(a), n(b), n(b), n(a)],
        kind,
      );
    }
  }
  function flange(side, loops, triangles) {
    const outer = side * half,
      inner = side * (half - wall);
    const bevel = card ? 0.0018 : 0.0035;
    const normals = loops.map((loop, j) =>
      loop.map((p, i) => {
        const before = loop[(i + loop.length - 1) % loop.length],
          after = loop[(i + 1) % loop.length];
        const dx = after[0] - before[0],
          dy = after[1] - before[1],
          len = Math.hypot(dx, dy),
          sign = j === 0 ? 1 : -1;
        return [(sign * dy) / len, (-sign * dx) / len];
      }),
    );
    const faceLoops = loops.map((loop, j) =>
      loop.map((p, i) => [
        p[0] - normals[j][i][0] * bevel,
        p[1] - normals[j][i][1] * bevel,
      ]),
    );
    const front = faceLoops.flat(),
      back = loops.flat();
    for (const index of triangles)
      verts.push(...front[index], outer, 0, 0, side, 5);
    for (const index of triangles)
      verts.push(...back[index], inner, 0, 0, -side, card ? 4 : 0);
    for (const [j, loop] of loops.entries()) {
      for (let i = 0; i < loop.length; i++) {
        const next = (i + 1) % loop.length,
          p = loop[i],
          q = loop[next];
        const n = [...normals[j][i], 0],
          nn = [...normals[j][next], 0];
        const lip = outer - side * bevel;
        quad(
          [
            [...p, inner],
            [...q, inner],
            [...q, lip],
            [...p, lip],
          ],
          [n, nn, nn, n],
          card ? 4 : 0,
        );
        quad(
          [
            [...p, lip],
            [...q, lip],
            [...faceLoops[j][next], outer],
            [...faceLoops[j][i], outer],
          ],
          [n, nn, [0, 0, side], [0, 0, side]],
          card ? 4 : 0,
        );
      }
    }
  }
  function outerWinding() {
    const turns = Math.max(1, Math.floor((2 * coilZ) / strand)),
      N = turns * 64,
      step = (2 * coilZ) / turns;
    const rootRadius = radius - strand * 0.43;
    lathe(rootRadius, -coilZ, rootRadius, coilZ, 1);
    // One continuous outer strand. Its tangent advances one pitch per turn.
    let last = null;
    for (let i = 0; i <= N; i++) {
      const angle = (i * TAU) / 64,
        c = Math.cos(angle),
        s = Math.sin(angle);
      const z = -coilZ + step * 0.48 + (i / N) * (2 * coilZ - step * 0.96);
      const ring = [];
      for (let j = 0; j <= 6; j++) {
        const a = -Math.PI / 2 + (j * Math.PI) / 6,
          cr = Math.cos(a),
          sr = Math.sin(a);
        const r = rootRadius + strand * 0.43 * cr;
        ring.push({
          p: [r * c, r * s, z + step * 0.5 * sr],
          n: [c * cr, s * cr, sr],
        });
      }
      if (last) {
        for (let j = 0; j < 6; j++) {
          const corners = [last[j], ring[j], ring[j + 1], last[j + 1]];
          quad(
            corners.map((v) => v.p),
            corners.map((v) => v.n),
            1,
          );
        }
      }
      last = ring;
    }
  }
  function bindings() {
    for (let i = 0; i < app.ties; i++) {
      const a = (TAU * (i + 0.17)) / app.ties,
        band = 0.039;
      const ring = [
        [core - 0.008, -coilZ],
        [core, -coilZ - 0.006],
        [radius, -coilZ - 0.006],
        [radius + 0.006, -coilZ + 0.016],
        [radius + 0.006, coilZ - 0.016],
        [radius, coilZ + 0.006],
        [core, coilZ + 0.006],
        [core - 0.008, coilZ],
      ];
      const point = (r, z, side) => [
        r * Math.cos(a) - side * band * Math.sin(a),
        r * Math.sin(a) + side * band * Math.cos(a),
        z,
      ];
      ring.forEach(([r, z], j) => {
        const [rr, zz] = ring[(j + 1) % ring.length],
          dr = rr - r,
          dz = zz - z,
          len = Math.hypot(dr, dz);
        const n = [
          (dz * Math.cos(a)) / len,
          (dz * Math.sin(a)) / len,
          -dr / len,
        ];
        quad(
          [
            point(r, z, -1),
            point(r, z, 1),
            point(rr, zz, 1),
            point(rr, zz, -1),
          ],
          Array(4).fill(n),
          7,
        );
      });
    }
  }
  function looseCoil() {
    const count = 6.4,
      N = 500,
      strandRadius = strand * 0.5;
    const position = (t, a) => {
      const phi = t * TAU * count,
        r = 0.91 + 0.037 * Math.sin(t * TAU * 2.3) + strandRadius * Math.cos(a);
      return [
        ...radial(r, phi),
        half * (t * 2 - 1) +
          0.025 * Math.sin(phi + 0.3) +
          strandRadius * Math.sin(a),
      ];
    };
    const normal = (t, a) => [
      ...radial(Math.cos(a), t * TAU * count),
      Math.sin(a),
    ];
    for (let i = 0; i < N; i++)
      for (let j = 0; j < 6; j++) {
        const t = i / N,
          u = (i + 1) / N,
          a = (j * TAU) / 6,
          b = ((j + 1) * TAU) / 6;
        quad(
          [position(t, a), position(u, a), position(u, b), position(t, b)],
          [normal(t, a), normal(u, a), normal(u, b), normal(t, b)],
          1,
        );
      }
  }
  if (profile.format === "coil" || app.face === "unverified") {
    looseCoil();
    return new Float32Array(verts);
  }
  if (mounted) {
    const loops = [circle(0, 0, 1, 96), ...apertures(app.face, bore)];
    const starts = [];
    let total = loops[0].length;
    for (const loop of loops.slice(1)) {
      starts.push(total);
      total += loop.length;
    }
    const indices = earcut(loops.flat(2), starts);
    flange(1, loops, indices);
    flange(-1, loops, indices);
  }
  if (app.core !== "none") {
    const tubeBore = mounted ? bore : Math.min(bore, core - 0.01),
      coreKind = app.core === "cardboard" ? 6 : 0;
    lathe(tubeBore, -half, tubeBore, half, coreKind, true);
    lathe(core, -coilZ, core, coilZ, coreKind);
    for (const side of [-1, 1])
      lathe(tubeBore, side * coilZ, core, side * coilZ, coreKind, side > 0);
  }
  if (fill > 0) {
    outerWinding();
    for (const side of [-1, 1])
      lathe(core, side * coilZ, radius, side * coilZ, 2, side > 0);
    if (app.core === "none") lathe(core, -coilZ, core, coilZ, 2, true);
    if (!mounted) bindings();
  }
  return new Float32Array(verts);
}
