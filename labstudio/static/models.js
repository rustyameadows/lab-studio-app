// Interleaved position, surface normal and material index for each triangle vertex.
// The reel is measured in radii. Swatch geometry is read from the actual STL export.
const TAU = Math.PI * 2;
const segments = 72;
export function reelMesh() {
  const data = [];
  const at = (r, a, z) => [r * Math.cos(a), r * Math.sin(a), z];
  function vertex(p, n, kind) {
    data.push(...p, ...n, kind);
  }
  function quad(p, n, kind) {
    for (const i of [0, 1, 2, 0, 2, 3]) vertex(p[i], n[i], kind);
  }
  function shell(r0, z0, r1, z1, kind, inward = false) {
    const dr = r1 - r0,
      dz = z1 - z0,
      len = Math.hypot(dr, dz),
      sign = inward ? -1 : 1;
    const normal = (a) => [
      (sign * dz * Math.cos(a)) / len,
      (sign * dz * Math.sin(a)) / len,
      (-sign * dr) / len,
    ];
    for (let i = 0; i < segments; i++) {
      const a = (i * TAU) / segments,
        b = ((i + 1) * TAU) / segments;
      quad(
        [at(r0, a, z0), at(r0, b, z0), at(r1, b, z1), at(r1, a, z1)],
        [normal(a), normal(b), normal(b), normal(a)],
        kind,
      );
    }
  }
  function faceRing(inner, outer, z, sign, kind) {
    const n = [0, 0, sign];
    for (let i = 0; i < segments; i++) {
      const a = (i * TAU) / segments,
        b = ((i + 1) * TAU) / segments;
      quad(
        [at(inner, a, z), at(outer, a, z), at(outer, b, z), at(inner, b, z)],
        [n, n, n, n],
        kind,
      );
    }
  }
  function ring(inner, outer, z0, z1) {
    const bevel = 0.012;
    shell(outer - bevel, z0, outer, z0 + bevel, 0);
    shell(outer, z0 + bevel, outer, z1 - bevel, 0);
    shell(outer, z1 - bevel, outer - bevel, z1, 0);
    shell(inner, z0, inner, z1, 0, true);
    faceRing(inner, outer - bevel, z1, 1, 0);
    faceRing(inner, outer - bevel, z0, -1, 0);
  }
  // Convex spokes taper toward the outer flange; the gaps expose the wound reel.
  function spoke(a, z0, z1) {
    const pts = [
      [0.27, -0.114],
      [0.96, -0.087],
      [0.96, 0.087],
      [0.27, 0.114],
    ].map(([x, y]) => [
      x * Math.cos(a) - y * Math.sin(a),
      x * Math.sin(a) + y * Math.cos(a),
    ]);
    for (const [z, sign] of [
      [z1, 1],
      [z0, -1],
    ]) {
      quad(
        pts.map((p) => [...p, z]),
        Array(4).fill([0, 0, sign]),
        0,
      );
    }
    for (let j = 0; j < 4; j++) {
      const p = pts[j],
        q = pts[(j + 1) % 4],
        dx = q[0] - p[0],
        dy = q[1] - p[1],
        len = Math.hypot(dx, dy);
      quad(
        [
          [...p, z0],
          [...q, z0],
          [...q, z1],
          [...p, z1],
        ],
        Array(4).fill([dy / len, -dx / len, 0]),
        0,
      );
    }
  }
  shell(0.218, -0.46, 0.218, 0.46, 0, true);
  // Individual windings keep their rounded highlights in the software renderer too.
  for (let i = 0; i < 28; i++) {
    const z = -0.392 + i * 0.028;
    shell(0.897, z, 0.9, z + 0.009, 1);
    shell(0.9, z + 0.009, 0.901, z + 0.019, 1);
    shell(0.901, z + 0.019, 0.897, z + 0.028, 1);
  }
  for (const side of [-1, 1]) {
    const z = side * 0.405;
    faceRing(0.256, 0.902, z, side, 2);
    const lo = side > 0 ? 0.414 : -0.463,
      hi = side > 0 ? 0.463 : -0.414;
    ring(0.923, 1, lo, hi);
    ring(0.218, 0.337, lo, hi);
    for (let k = 0; k < 5; k++)
      spoke((k * TAU) / 5 + 0.25, lo + 0.008, hi - 0.008);
  }
  return new Float32Array(data);
}

export function swatchMesh(buffer) {
  const view = new DataView(buffer),
    count = view.getUint32(80, true);
  const data = new Float32Array(count * 21);
  let dest = 0;
  for (let i = 0; i < count; i++) {
    const offset = 84 + i * 50;
    const normal = [0, 4, 8].map((k) => view.getFloat32(offset + k, true));
    for (let v = 0; v < 3; v++) {
      const base = offset + 12 + v * 12;
      data.set(
        [
          (view.getFloat32(base, true) - 32) / 30,
          (view.getFloat32(base + 4, true) - 18) / 30,
          (view.getFloat32(base + 8, true) - 1.5) / 30,
          ...normal,
          3,
        ],
        dest,
      );
      dest += 7;
    }
  }
  return data;
}

const vertexSource = `
attribute vec3 position,normal;
attribute float surface;
uniform vec2 scale;
uniform mat3 rotation;
varying vec3 N,P;
varying float material;
void main(){
  vec3 point=rotation*position;
  gl_Position=vec4(point.xy*scale,-point.z*.4,1.);
  N=rotation*normal; P=position; material=surface;
}`;
const fragmentSource = `
precision highp float;
varying vec3 N,P;
varying float material;
uniform vec3 filament;
uniform mat3 rotation;
void main(){
  vec3 n=normalize(N);
  float radius=length(P.xy);
  bool coil=material>1.5 && material<2.5;
  float occlusion=1.;
  if(coil){
    // Fine circular turns catch light along the radial axis of the front face.
    n=normalize(n+rotation*vec3(normalize(P.xy)*sin(radius*245.)*.12,0.));
    float spoke=abs(sin((atan(P.y,P.x)-.25)*2.5))*radius;
    occlusion=(.81+.19*smoothstep(.325,.41,radius))*(.88+.12*smoothstep(.14,.35,spoke));
  }
  vec3 keyDir=normalize(vec3(-.48,.74,.64));
  vec3 fillDir=normalize(vec3(.75,.20,.35));
  float key=max(dot(n,keyDir),0.);
  float fill=max(dot(n,fillDir),0.);
  float rim=pow(1.-clamp(n.z,0.,1.),3.);
  bool plastic=material<.5;
  vec3 base=plastic?vec3(.16):filament;
  float shine=pow(max(dot(n,normalize(keyDir+vec3(0.,0.,1.))),0.),plastic?24.:18.);
  float softbox=pow(max(dot(n,normalize(fillDir+vec3(0.,0.,1.))),0.),36.);
  float grain=coil?(.985+.015*cos(radius*245.)):1.;
  gl_FragColor=vec4(occlusion*base*grain*(.24+.79*key+.19*fill)+vec3(shine*(plastic?.34:.18)+softbox*.14+rim*.08),1.);
}`;

function webglRenderer() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
    premultipliedAlpha: false,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (const [name, size, offset] of [
    ["position", 3, 0],
    ["normal", 3, 12],
    ["surface", 1, 24],
  ]) {
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 28, offset);
  }
  const rotation = gl.getUniformLocation(program, "rotation"),
    scale = gl.getUniformLocation(program, "scale"),
    color = gl.getUniformLocation(program, "filament");
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0);
  let previous = null;
  return (ctx, data, rgb, matrix, unit, w, h) => {
    if (gl.isContextLost()) return false;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (previous !== data) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      previous = data;
    }
    gl.uniform3fv(color, rgb);
    gl.uniformMatrix3fv(rotation, false, matrix);
    gl.uniform2f(scale, (2 * unit) / w, (2 * unit) / h);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / 7);
    ctx.drawImage(canvas, 0, 0);
    return true;
  };
}

// Canvas fallback uses the same triangles, camera and directional lighting.
function software(ctx, data, rgb, m, s, w, h) {
  const faces = [];
  const rotate = (x, y, z) => [
    m[0] * x + m[3] * y + m[6] * z,
    m[1] * x + m[4] * y + m[7] * z,
    m[2] * x + m[5] * y + m[8] * z,
  ];
  for (let i = 0; i < data.length; i += 21) {
    const n = rotate(data[i + 3], data[i + 4], data[i + 5]);
    if (n[2] < -0.01) continue;
    const points = [0, 7, 14].map((k) =>
      rotate(data[i + k], data[i + k + 1], data[i + k + 2]),
    );
    const kind = data[i + 6],
      base = kind === 0 ? [0.105, 0.105, 0.105] : rgb;
    const light =
      0.4 + 0.7 * Math.max(0, -0.38 * n[0] + 0.55 * n[1] + 0.74 * n[2]);
    const shine =
      Math.pow(Math.max(0, -0.2 * n[0] + 0.31 * n[1] + 0.93 * n[2]), 22) * 0.18;
    faces.push({
      points,
      z: points[0][2] + points[1][2] + points[2][2],
      color:
        "rgb(" +
        base
          .map((c) => Math.min(255, Math.round(255 * (c * light + shine))))
          .join(",") +
        ")",
    });
  }
  faces.sort((a, b) => a.z - b.z);
  ctx.lineWidth = 0.55;
  for (const { points, color } of faces) {
    ctx.beginPath();
    points.forEach(([x, y], i) =>
      ctx[i ? "lineTo" : "moveTo"](w / 2 + x * s, h / 2 - y * s),
    );
    ctx.closePath();
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.fill();
    ctx.stroke();
  }
}

let accelerated;
export function drawModel(canvas, data, hex, yaw, pitch) {
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2),
    w = Math.round(bounds.width * dpr),
    h = Math.round(bounds.height * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  const sy = Math.sin(yaw),
    cy = Math.cos(yaw),
    sx = Math.sin(pitch),
    cx = Math.cos(pitch);
  const matrix = [cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy];
  const scale = Math.min(w * 0.39, h * 0.405);
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  // Ground the reel and sample on the white viewing surface. Only the object
  // carries a material color; the contact shadow is neutral.
  const reel = data[6] !== 3;
  const verticalExtent = reel
    ? Math.hypot(matrix[1], matrix[4]) + 0.46 * Math.abs(matrix[7])
    : 1.07 * Math.abs(matrix[1]) +
      0.6 * Math.abs(matrix[4]) +
      0.05 * Math.abs(matrix[7]);
  ctx.save();
  ctx.translate(w / 2 + scale * 0.1, h / 2 + scale * verticalExtent);
  ctx.scale(scale, scale * 0.12);
  const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  shadow.addColorStop(0, "rgba(0,0,0,.24)");
  shadow.addColorStop(0.5, "rgba(0,0,0,.09)");
  shadow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = shadow;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
  if (accelerated === undefined) accelerated = webglRenderer();
  if (!accelerated?.(ctx, data, rgb, matrix, scale, w, h))
    software(ctx, data, rgb, matrix, scale, w, h);
}
