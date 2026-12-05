import { faceTexture } from "./surfaces.js";

export function swatchMesh(buffer, kit = false, referenceRadius = 0) {
  const view = new DataView(buffer),
    count = view.getUint32(80, true);
  const data = new Float32Array(count * 21);
  let dest = 0;
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const offset = 84 + i * 50;
    const normal = [0, 4, 8].map((k) => view.getFloat32(offset + k, true));
    const part = view.getUint16(offset + 48, true);
    for (let v = 0; v < 3; v++) {
      const base = offset + 12 + v * 12;
      for (let axis = 0; axis < 3; axis++) {
        const value = view.getFloat32(base + axis * 4, true);
        low[axis] = Math.min(low[axis], value);
        high[axis] = Math.max(high[axis], value);
        data[dest + axis] = value;
      }
      data.set(normal, dest + 3);
      data[dest + 6] = part ? 7 + part : 3;
      dest += 7;
    }
  }
  const center = high.map((v, axis) => (v + low[axis]) / 2);
  const extent = high.map((v, axis) => v - low[axis]);
  // Reserve room for the depth of the filled stand as it rotates.
  // Radial stands share one physical scale across capacities and fill levels.
  const radius = referenceRadius || (kit ? Math.hypot(...extent) * 0.88 : Math.max(extent[0], extent[1])) / 2;
  if (referenceRadius) data.shadowRadius = Math.max(extent[0], extent[2]) / (2 * radius);
  for (let i = 0; i < data.length; i += 7) {
    for (let axis = 0; axis < 3; axis++) data[i + axis] = (data[i + axis] - center[axis]) / radius;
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
uniform vec3 filament, flange, binding;
uniform vec3 kitColors[8];
uniform mat3 rotation;
uniform sampler2D faceArt;
uniform float strand,roughness,isPaper,barrel,shellPass,printedFace,frosted;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){
  vec3 n=normalize(N);
  float radius=length(P.xy);
  bool winding=material>.5 && material<2.5;
  bool face=abs(material-5.)<.25;
  bool shell=material<.5 || face;
  if((shellPass==1. && shell) || (shellPass==2. && !shell))discard;
  bool fiber=abs(material-6.)<.25 || (isPaper>.5 && (face || abs(material-4.)<.25));
  bool strap=abs(material-7.)<.25;
  vec3 base=flange;
  float r=.35,occlusion=1.;
  if(face){
    vec2 uv=vec2(P.x*.5+.5,.5-P.y*.5);
    if(dot(N,rotation*vec3(0.,0.,1.))<0.)uv.x=1.-uv.x;
    base=printedFace==1. && P.z<0. ? flange : texture2D(faceArt,uv).rgb;
    // Gentle molded dish and broad studio reflections over the flange.
    if(isPaper<.5)n=normalize(n+rotation*vec3(P.xy*.048,0.));
  }
  if(winding || abs(material-3.)<.25){base=filament;r=roughness;}
  if(abs(material-2.)<.25){
    bool innerWall=abs(dot(N,rotation*vec3(0.,0.,1.)))<.4;
    float spiral=(innerWall?P.z:radius)/strand-atan(P.y,P.x)/6.2831853;
    vec3 slope=innerWall?vec3(0.,0.,1.):vec3(normalize(P.xy),0.);
    n=normalize(n+rotation*slope*sin(spiral*6.2831853)*.31);
    occlusion=.78+.22*smoothstep(barrel,barrel+.13,radius);
  }
  if(abs(material-6.)<.25)base=vec3(.60,.47,.34);
  if(fiber){
    r=.84;
    if(!face){
      float layers=sin(P.z*3100.+.7*sin(atan(P.y,P.x)*27.));
      base*=.89+.075*layers+.05*hash(floor(P.xy*440.+P.z*183.));
    }
  }
  if(strap){base=mix(filament,binding,.75);r=.22;}
  if(material>7.5){
    for(int i=0;i<8;i++){
      if(abs(material-8.-float(i))<.25)base=kitColors[i];
    }
    r=.55;
  }
  vec3 key=normalize(vec3(-.43,.78,.69)),fill=normalize(vec3(.78,.19,.48));
  float direct=max(dot(n,key),0.), bounce=max(dot(n,fill),0.);
  float hemi=.18+.12*(.5+.5*n.y);
  vec3 reflected=reflect(vec3(0.,0.,-1.),n);
  float sideBox=pow(max(dot(reflected,normalize(vec3(.83,.29,.48))),0.),mix(55.,5.,r));
  float topBox=pow(max(dot(reflected,normalize(vec3(-.45,.76,.48))),0.),mix(42.,4.,r));
  float edge=pow(1.-clamp(n.z,0.,1.),4.);
  vec3 lit=base*(hemi+.68*direct+.22*bounce)*occlusion*(.98+.045*dot(P,vec3(-.4,.7,.2)));
  float gloss=(.07+.35*(1.-r))*(.75*topBox+.55*sideBox)+edge*(fiber?.022:.095);
  float opacity = mix(frosted>.5 ? .58 : .16,.76,edge);
  if(printedFace>1.5 && face && radius>.368 && radius<.875)opacity=1.;
  gl_FragColor=vec4(lit+vec3(gloss),shellPass==2. ? opacity : 1.);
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
  const faceMap = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, faceMap);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([70, 70, 70, 255]),
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  const uniform = Object.fromEntries(
    [
      "flange",
      "binding",
      "strand",
      "roughness",
      "isPaper",
      "barrel",
      "shellPass",
      "printedFace",
      "frosted",
    ].map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  let previous = null,
    previousArt = null;
  const kitColors = gl.getUniformLocation(program, "kitColors[0]");
  return (ctx, data, rgb, matrix, unit, w, h, mat, palette) => {
    // Larger palettes use the software depth buffer, which supports every band.
    if (gl.isContextLost() || palette?.length > 8) return false;
    // Downsample small previews so close windings do not form moiré bands.
    const samples = w <= 640 && h <= 640 ? 2 : 1;
    if (canvas.width !== w * samples || canvas.height !== h * samples) {
      canvas.width = w * samples;
      canvas.height = h * samples;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (previous !== data) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      previous = data;
    }
    if (mat && previousArt !== mat.profile.id) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        faceTexture(mat.profile),
      );
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      previousArt = mat.profile.id;
    }
    gl.uniform3fv(uniform.flange, mat?.flange || [0.17, 0.17, 0.17]);
    gl.uniform3fv(uniform.binding, mat?.band || [1, 1, 1]);
    gl.uniform1f(uniform.strand, mat?.pitch || 0.0175);
    gl.uniform1f(uniform.roughness, mat?.roughness ?? 0.4);
    gl.uniform1f(uniform.isPaper, mat?.paper ? 1 : 0);
    gl.uniform1f(uniform.barrel, mat?.barrel || 0.45);
    gl.uniform3fv(color, rgb);
    if (palette) gl.uniform3fv(kitColors, palette.flat());
    gl.uniformMatrix3fv(rotation, false, matrix);
    gl.uniform2f(scale, (2 * unit) / w, (2 * unit) / h);
    const clear =
      mat?.profile.appearance.transparent ||
      mat?.profile.appearance.face === "ele-clear";
    const appearance = mat?.profile.appearance;
    gl.uniform1f(
      uniform.printedFace,
      appearance?.full_label ? 2 : appearance?.ink ? 1 : 0,
    );
    gl.uniform1f(
      uniform.frosted,
      appearance?.transparent && appearance.face === "perforated" ? 1 : 0,
    );
    gl.uniform1f(uniform.shellPass, clear ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / 7);
    if (clear) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(
        gl.SRC_ALPHA,
        gl.ONE_MINUS_SRC_ALPHA,
        gl.ONE,
        gl.ONE_MINUS_SRC_ALPHA,
      );
      gl.depthMask(false);
      gl.uniform1f(uniform.shellPass, 2);
      gl.drawArrays(gl.TRIANGLES, 0, data.length / 7);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    ctx.drawImage(canvas, 0, 0, w, h);
    return true;
  };
}

// Canvas fallback uses the same triangles, camera and directional lighting.
function software(ctx, data, rgb, m, s, w, h, mat, palette) {
  if (palette) return softwareKit(ctx, data, palette, m, s, w, h);
  const faces = [];
  const rotate = (x, y, z) => [
    m[0] * x + m[3] * y + m[6] * z,
    m[1] * x + m[4] * y + m[7] * z,
    m[2] * x + m[5] * y + m[8] * z,
  ];
  // Project the printed face into the same plane as its die-cut triangles.
  // The windows and center bore stay open even without WebGL.
  let paperArt;
  const side = m[8] >= 0 ? 1 : -1;
  if (mat && (side > 0 || !mat.profile.appearance.ink)) {
    const texture = faceTexture(mat.profile);
    const origin = rotate(-side, 1, side * mat.half);
    paperArt = ctx.createPattern(texture, "no-repeat");
    paperArt.setTransform(
      new DOMMatrix([
        (2 * side * s * m[0]) / texture.width,
        (-2 * side * s * m[1]) / texture.width,
        (-2 * s * m[3]) / texture.height,
        (2 * s * m[4]) / texture.height,
        w / 2 + s * origin[0],
        h / 2 - s * origin[1],
      ]),
    );
  }
  for (let i = 0; i < data.length; i += 21) {
    const n = rotate(data[i + 3], data[i + 4], data[i + 5]);
    if (n[2] < -0.01) continue;
    const points = [0, 7, 14].map((k) =>
      rotate(data[i + k], data[i + k + 1], data[i + k + 2]),
    );
    const kind = data[i + 6],
      base =
        kind === 6
          ? [0.6, 0.47, 0.34]
          : kind === 7
            ? mat.band
            : kind === 0 || kind === 4 || kind === 5
              ? mat.flange
              : rgb;
    const light =
      0.4 + 0.7 * Math.max(0, -0.38 * n[0] + 0.55 * n[1] + 0.74 * n[2]);
    const shine =
      Math.pow(Math.max(0, -0.2 * n[0] + 0.31 * n[1] + 0.93 * n[2]), 22) * 0.18;
    const frontFace = kind === 5 && side * data[i + 2] > 0;
    faces.push({
      points,
      frontFace,
      alpha:
        (mat?.profile.appearance.transparent ||
          mat?.profile.appearance.face === "ele-clear") &&
        (kind === 0 || kind === 5)
          ? mat.profile.appearance.face === "perforated"
            ? 0.58
            : mat.profile.appearance.full_label && frontFace
              ? 0.9
              : 0.25
          : 1,
      z: points[0][2] + points[1][2] + points[2][2],
      color:
        paperArt && frontFace
          ? paperArt
          : "rgb(" +
            base
              .map((c) => Math.min(255, Math.round(255 * (c * light + shine))))
              .join(",") +
            ")",
    });
  }
  // All windings lie behind the near flange. Its long die-cut triangles can
  // cross many shorter strand triangles when sorted by centroid depth alone.
  faces.sort((a, b) => Number(a.frontFace) - Number(b.frontFace) || a.z - b.z);
  ctx.lineWidth = 0.55;
  ctx.save();
  for (const { points, color, alpha } of faces) {
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    points.forEach(([x, y], i) =>
      ctx[i ? "lineTo" : "moveTo"](w / 2 + x * s, h / 2 - y * s),
    );
    ctx.closePath();
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

// Long rack rails cross six separate swatches. Test depth per pixel so a
// rail's far end cannot paint over nearer swatches on software-only hosts.
let kitLayer;
function softwareKit(ctx, data, palette, m, scale, width, height) {
  const samples = width * height < 180000 ? 2 : 1;
  const w = width * samples, h = height * samples, s = scale * samples;
  kitLayer ??= document.createElement("canvas");
  kitLayer.width = w;
  kitLayer.height = h;
  const layer = kitLayer.getContext("2d");
  const image = layer.createImageData(w, h);
  const depth = new Float32Array(w * h).fill(-Infinity);
  function rotate(i) {
    const x = data[i], y = data[i + 1], z = data[i + 2];
    return [m[0]*x + m[3]*y + m[6]*z, m[1]*x + m[4]*y + m[7]*z, m[2]*x + m[5]*y + m[8]*z];
  }
  function project(i) {
    const [x,y,z] = rotate(i);
    return [w / 2 + s*x, h / 2 - s*y, z];
  }
  for (let i = 0; i < data.length; i += 21) {
    const [nx,ny,nz] = rotate(i + 3);
    if (nz <= 0) continue;
    const [ax,ay,az] = project(i), [bx,by,bz] = project(i + 7), [cx,cy,cz] = project(i + 14);
    const abx = bx-ax, aby = by-ay, acx = cx-ax, acy = cy-ay;
    const area = abx*acy - aby*acx;
    if (Math.abs(area) < 1e-7) continue;
    const left = Math.max(0, Math.floor(Math.min(ax,bx,cx))), right = Math.min(w-1, Math.ceil(Math.max(ax,bx,cx)));
    const top = Math.max(0, Math.floor(Math.min(ay,by,cy))), bottom = Math.min(h-1, Math.ceil(Math.max(ay,by,cy)));
    const light = .4 + .7 * Math.max(0, -.38*nx + .55*ny + .74*nz);
    const rgb = palette[data[i+6]-8].map(c => Math.round(c*light*255));
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const dx = x + .5 - ax, dy = y + .5 - ay;
        const u = (dx*acy - dy*acx)/area, v = (dy*abx - dx*aby)/area;
        if (u < -1e-7 || v < -1e-7 || u+v > 1.0000001) continue;
        const z = az + u*(bz-az) + v*(cz-az), pixel = y*w+x;
        if (z <= depth[pixel]) continue;
        depth[pixel] = z;
        image.data.set(rgb, pixel*4);
        image.data[pixel*4+3] = 255;
      }
    }
  }
  layer.putImageData(image, 0, 0);
  ctx.drawImage(kitLayer, 0, 0, width, height);
}

export const modelScale = (width, height) =>
  Math.min(width * 0.39, height * 0.405);

export function copyModel(source, target) {
  const scale = modelScale(target.width, target.height) / modelScale(source.width, source.height);
  const width = source.width * scale;
  const height = source.height * scale;
  const ctx = target.getContext("2d");
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(source, (target.width - width) / 2, (target.height - height) / 2, width, height);
}

let accelerated;
export function drawModel(
  canvas,
  data,
  hex,
  yaw,
  pitch,
  mat = null,
  bounds = canvas.getBoundingClientRect(),
  radius = 1,
  roll = 0,
  palette,
) {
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
  if (!data.length) {
    ctx.fillStyle = "#222";
    ctx.font = 14 * dpr + "px Helvetica, Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Empty refill · 0 g", w / 2, h / 2);
    return;
  }
  const sy = Math.sin(yaw),
    cy = Math.cos(yaw),
    sx = Math.sin(pitch),
    cx = Math.cos(pitch);
  const matrix = [cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy];
  if (roll) {
    const c = Math.cos(roll), s = Math.sin(roll);
    for (let i = 0; i < matrix.length; i += 3) {
      const x = matrix[i], y = matrix[i + 1];
      matrix[i] = c * x + s * y;
      matrix[i + 1] = c * y - s * x;
    }
  }
  const scale = modelScale(w, h) / radius;
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  // Ground the reel and sample on the white viewing surface. Only the object
  // carries a material color; the contact shadow is neutral.
  let verticalExtent = 0;
  if (mat) {
    verticalExtent = radius * Math.hypot(matrix[1], matrix[4]) + mat.half * Math.abs(matrix[7]);
  } else {
    for (let i = 0; i < data.length; i += 7) {
      verticalExtent = Math.max(verticalExtent, -(matrix[1] * data[i] +
        matrix[4] * data[i + 1] + matrix[7] * data[i + 2]));
    }
  }
  ctx.save();
  const shadowRadius = data.shadowRadius ?? radius;
  ctx.translate(w / 2 + scale * 0.1 * (data.shadowRadius ?? 1), h / 2 + scale * verticalExtent);
  ctx.scale(scale * shadowRadius, scale * shadowRadius * 0.12);
  const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  shadow.addColorStop(0, "rgba(0,0,0,.24)");
  shadow.addColorStop(0.5, "rgba(0,0,0,.09)");
  shadow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = shadow;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
  if (accelerated === undefined) accelerated = webglRenderer();
  if (!accelerated?.(ctx, data, rgb, matrix, scale, w, h, mat, palette))
    software(ctx, data, rgb, matrix, scale, w, h, mat, palette);
}
