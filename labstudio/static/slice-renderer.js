import { rasterSlice } from "./slice-raster.js";

// One instanced quad per road. Project its elliptical cross section into
// screen space so a front view shows layer height and a top view shows width.
const vertex = `attribute vec2 corner;
attribute vec3 from, to, bead;
uniform vec3 right, up, eye, center, colors[64];
uniform vec2 scale;
varying vec3 color;
varying vec2 local, size, lighting;
void main() {
  vec3 delta=to-from;
  vec2 line=vec2(dot(delta,right),dot(delta,up));
  float len=length(line);
  vec2 tangent=len>.00001 ? line/len : vec2(1.,0.);
  vec2 normal=vec2(-tangent.y,tangent.x);
  vec2 axis=normalize(vec2(-delta.y,delta.x));
  vec2 side=vec2(dot(right.xy,axis),dot(up.xy,axis));
  float radius=max(.001,.5*length(vec2(bead.x*dot(side,normal),bead.y*dot(vec2(right.z,up.z),normal))));
  vec3 p=mix(from,to,corner.x)-center-vec3(0.,0.,bead.y*.5);
  vec2 pos=vec2(dot(p,right),dot(p,up))+(tangent*(corner.x*2.-1.)+normal*corner.y)*radius;
  local=vec2(mix(-radius,len+radius,corner.x),corner.y*radius);
  size=vec2(len,radius);
  vec3 direction=normalize(delta);
  vec3 face=eye-direction*dot(eye,direction);
  face=length(face)>.0001 ? normalize(face) : eye;
  vec3 across=right*normal.x+up*normal.y;
  vec3 key=normalize(-.75*right+.60*up+.42*eye);
  lighting=vec2(dot(face,key),dot(across,key));
  color=colors[int(bead.z)-1];
  gl_Position=vec4(pos*scale,-dot(p,eye)/512.,1.);
}`;
const fragment = `precision highp float;
varying vec3 color;
varying vec2 local,size,lighting;
void main(){
  vec2 edge=vec2(local.x-clamp(local.x,0.,size.x),local.y)/size.y;
  float d=dot(edge,edge);
  if(d>1.) discard;
  float light=max(0.,dot(lighting,vec2(sqrt(1.-d),edge.y)));
  gl_FragColor=vec4(color*(.57+.43*light),1.);
}`;

function accelerated(el) {
  const gl = el.getContext("webgl", { alpha: true, antialias: true });
  const ext = gl?.getExtension("ANGLE_instanced_arrays");
  if (!ext) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  const loc = (name) => gl.getUniformLocation(program, name);
  const u = Object.fromEntries(
    ["right", "up", "eye", "center", "scale", "colors[0]"].map((name) => [name, loc(name)]),
  );
  const corner = gl.getAttribLocation(program, "corner");
  const shape = gl.createBuffer(),
    roads = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, shape);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, roads);
  const attrs = ["from", "to", "bead"].map((name) => gl.getAttribLocation(program, name));
  for (const attr of attrs) {
    gl.enableVertexAttribArray(attr);
    ext.vertexAttribDivisorANGLE(attr, 1);
  }
  gl.enable(gl.DEPTH_TEST);
  return {
    load({ paths, colors }) {
      gl.bufferData(gl.ARRAY_BUFFER, paths, gl.STATIC_DRAW);
      const palette = new Float32Array(64 * 3);
      colors.forEach((rgb, id) => {
        if (rgb)
          palette.set(
            rgb.map((v) => v / 255),
            (id - 1) * 3,
          );
      });
      gl.uniform3fv(u["colors[0]"], palette);
    },
    draw(frame) {
      const { width, height, first, end, scale } = frame;
      gl.viewport(0, 0, width, height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (first === end) return;
      for (const k of ["right", "up", "eye", "center"]) gl.uniform3fv(u[k], frame[k]);
      gl.uniform2f(u.scale, (scale * 2) / width, (scale * 2) / height);
      attrs.forEach((attr, i) =>
        gl.vertexAttribPointer(attr, 3, gl.FLOAT, false, 36, first * 36 + i * 12),
      );
      ext.drawArraysInstancedANGLE(gl.TRIANGLE_STRIP, 0, 4, end - first);
    },
    dispose() {
      gl.deleteBuffer(shape);
      gl.deleteBuffer(roads);
      gl.deleteProgram(program);
    },
  };
}
function software(el) {
  const ctx = el.getContext("2d");
  let worker,
    data,
    current,
    busy = false,
    pending,
    generation = 0;
  try {
    worker = new Worker(new URL("./slice-worker.js", import.meta.url), { type: "module" });
  } catch {}
  function dispatch() {
    if (!pending || busy) return;
    const frame = pending;
    pending = null;
    if (worker) {
      busy = true;
      worker.postMessage(frame);
      return;
    }
    ctx.putImageData(new ImageData(rasterSlice(data, frame), frame.width, frame.height), 0, 0);
  }
  if (worker) {
    worker.onmessage = ({ data: result }) => {
      busy = false;
      if (result.id === generation && result.width === el.width && result.height === el.height)
        ctx.putImageData(new ImageData(result.pixels, result.width, result.height), 0, 0);
      dispatch();
    };
    worker.onerror = () => {
      worker.terminate();
      worker = null;
      busy = false;
      pending = current;
      dispatch();
    };
  }
  return {
    load(next) {
      data = next;
      generation++;
      worker?.postMessage(data);
    },
    draw(frame) {
      current = pending = { ...frame, id: generation };
      dispatch();
    },
    dispose() {
      worker?.terminate();
    },
  };
}
export function sliceRenderer(stage, redraw) {
  let el = document.createElement("canvas"),
    engine,
    study;
  el.className = "slice-road-canvas";
  el.setAttribute("aria-hidden", "true");
  const tip = document.createElement("i");
  tip.className = "slice-path-tip";
  tip.setAttribute("aria-hidden", "true");
  tip.hidden = true;
  stage.append(el, tip);
  function fallback() {
    engine?.dispose();
    const fresh = el.cloneNode();
    el.replaceWith(fresh);
    el = fresh;
    engine = software(el);
    if (study) {
      engine.load(study);
      redraw();
    }
  }
  engine = accelerated(el);
  if (!engine) fallback();
  else
    el.addEventListener(
      "webglcontextlost",
      (e) => {
        e.preventDefault();
        fallback();
      },
      { once: true },
    );
  return {
    load(next) {
      if (study === next) return;
      study = next;
      engine.load(next);
    },
    draw(view, level, end, single, modelHeight) {
      const ratio = Math.min(devicePixelRatio || 1, 1.5, 1400 / Math.max(view.width, view.height));
      const width = Math.max(1, Math.round(view.width * ratio)),
        height = Math.max(1, Math.round(view.height * ratio));
      if (el.width !== width || el.height !== height) {
        el.width = width;
        el.height = height;
      }
      const { placement, layers } = study.meta,
        layer = layers[level];
      let scale = view.scale;
      // Roads and bead cross sections are in plate coordinates. Move the
      // shared camera into that frame using the slicer's rigid build placement.
      // In 3MF each consecutive triple is a model axis expressed on the plate.
      const onPlate = ([x, y, z]) => [
        x * placement[0] + y * placement[3] + z * placement[6],
        x * placement[1] + y * placement[4] + z * placement[7],
        x * placement[2] + y * placement[5] + z * placement[8],
      ];
      const center = placement.slice(9).map((origin, i) => origin + placement[6 + i] * modelHeight / 2);
      if (study.meta.has_bead) {
        const [x0, y0, x1, y1] = study.meta.bounds;
        center[0] = (x0 + x1) / 2;
        center[1] = (y0 + y1) / 2;
        const span = Math.hypot(x1 - x0, y1 - y0, modelHeight);
        scale = view.zoom * Math.min(view.width, view.height) * .87 / span;
      }
      const right = onPlate(view.right), up = onPlate(view.up), eye = onPlate(view.eye);
      const start = level ? layers[level - 1].end : 0;
      tip.hidden = end <= start || end >= layer.end;
      if (!tip.hidden) {
        const offset = (end - 1) * 9,
          paths = study.paths;
        const x = paths[offset + 3] - center[0],
          y = paths[offset + 4] - center[1];
        const z = paths[offset + 5] - paths[offset + 7] / 2 - center[2];
        const project = (axis) => x * axis[0] + y * axis[1] + z * axis[2];
        tip.style.left = view.width / 2 + scale * project(right) + "px";
        tip.style.top = view.height / 2 - scale * project(up) + "px";
        tip.style.backgroundColor = "rgb(" + study.colors[paths[offset + 8]].join(",") + ")";
      }
      engine.draw({
        right, up, eye,
        width,
        height,
        scale: scale * ratio,
        center,
        first: single ? start : 0,
        end,
      });
    },
    dispose() {
      engine.dispose();
      el.remove();
      tip.remove();
    },
  };
}

export function decodeSlice(buffer) {
  const n = new DataView(buffer).getUint32(0, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, n)));
  const colors = [];
  for (const ch of meta.channels)
    colors[ch.id] = [1, 3, 5].map((i) => parseInt((ch.color || "#999999").slice(i, i + 2), 16));
  return { meta, colors, paths: new Float32Array(buffer, 4 + n) };
}
