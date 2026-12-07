import { regionVisible } from "./surface-pick.js";
import { BASE } from "./surface-field.js";

// Orthographic projection keeps measurements and camera presets on the same scale.
const vertexShader = `attribute vec3 point, gradient;
uniform vec3 right, up, eye, keyLight, fillLight;
uniform vec2 scale;
uniform float height, base;
uniform bool solid;
varying float shade;
#ifdef SECTION_GUIDE
varying highp float surfaceZ;
#endif
void main() {
#ifdef SECTION_GUIDE
  surfaceZ = point.z;
#endif
  bool top = gradient.z > 0.5;
  vec3 p = solid ? point : vec3(point.xy, (top ? base + point.z * height : point.z) - base * .5);
  vec3 normal = normalize(solid ? gradient : top ? vec3(gradient.xy * height, 1.) : gradient);
  float light = max(0., dot(normal, keyLight));
  vec3 halfVector = normalize(eye + keyLight);
  shade = .38 + .53 * light + .10 * pow(max(0.,dot(normal,halfVector)),14.);
  if (solid) shade = .29 + .53*light + .25*max(0.,dot(normal,fillLight))
                         + .08*pow(max(0.,dot(normal,halfVector)),14.);
  gl_Position = vec4(dot(p,right)*scale.x, dot(p,up)*scale.y, -dot(p,eye)/256., 1.);
}`;
const fragmentShader = `precision mediump float;
varying float shade;
uniform vec3 tint;
#ifdef SECTION_GUIDE
varying highp float surfaceZ;
uniform bool showCut;
uniform float opacity;
uniform highp vec2 cutRange;
uniform vec3 sweptTint;
uniform float pixelRatio;
uniform bool regionPass, outlines;
uniform float regionID;
uniform sampler2D regions;
uniform highp vec2 texel;
bool boundaryAt(highp vec2 uv, float center) {
  float adjacent = texture2D(regions, uv).r;
  return adjacent > .001 && abs(adjacent-center) > .002;
}
#endif
void main() {
  vec3 color = tint * shade;
#ifdef SECTION_GUIDE
  if (regionPass) { gl_FragColor = vec4(regionID,0.,0.,1.); return; }
  if (outlines) {
    highp vec2 uv = gl_FragCoord.xy * texel;
    highp vec2 stepUV = max(1., pixelRatio) * texel;
    float center = texture2D(regions, uv).r;
    if (center > .001 && (boundaryAt(uv+vec2(stepUV.x,0.),center) ||
        boundaryAt(uv-vec2(stepUV.x,0.),center) || boundaryAt(uv+vec2(0.,stepUV.y),center) ||
        boundaryAt(uv-vec2(0.,stepUV.y),center))) {
      float dash = step(mod((gl_FragCoord.x-.37*gl_FragCoord.y)/pixelRatio, 10.), 6.);
      color = mix(color, vec3(mix(.97,.08,dash)),.85);
    }
  }
  if (showCut) {
    if (surfaceZ > min(cutRange.x, cutRange.y) && surfaceZ < max(cutRange.x, cutRange.y))
      color = sweptTint * shade;
    highp float slope = length(vec2(dFdx(surfaceZ), dFdy(surfaceZ))) * pixelRatio;
    if (slope > .00001) {
      float distancePx = abs(surfaceZ - cutRange.y) / slope;
      float dash = step(mod((gl_FragCoord.x - .37*gl_FragCoord.y)/pixelRatio, 10.), 6.);
      color = mix(color, vec3(1.), clamp(2.1-distancePx,0.,1.)*.9);
      color = mix(color, vec3(.07), clamp(1.35-distancePx,0.,1.)*dash);
    }
  }
#endif
#ifdef SECTION_GUIDE
  gl_FragColor = vec4(clamp(color, 0., 1.) * opacity, opacity);
#else
  gl_FragColor = vec4(color, 1.);
#endif
}`;

function lights(camera, studio) {
  if (!studio) return [[-.87,-.28,.406], [.74,-.48,.47]];
  // An object turned upside down still faces the same two studio lights.
  const direction = (x,y,z) => camera.eye.map((v,i) => camera.right[i]*x + camera.up[i]*y + v*z);
  return [direction(-.69,.56,.46), direction(.71,-.25,.66)];
}

function gpu(canvas, sections) {
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: true,
    depth: true,
  });
  if (!gl) return null;
  try {
    if (!gl.getExtension("OES_element_index_uint")) return null;
    if (sections && !gl.getExtension("OES_standard_derivatives"))
      throw Error("Cut contours require screen-space derivatives.");
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertexShader],
      [gl.FRAGMENT_SHADER, fragmentShader],
    ]) {
      const shader = gl.createShader(type);
      const prefix = !sections
        ? ""
        : (type === gl.FRAGMENT_SHADER
            ? "#extension GL_OES_standard_derivatives : enable\n"
            : "") + "#define SECTION_GUIDE\n";
      gl.shaderSource(shader, prefix + source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const pos = gl.createBuffer(),
      faces = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    for (const [name, offset] of [
      ["point", 0],
      ["gradient", 12],
    ]) {
      const a = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, 3, gl.FLOAT, false, 24, offset);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, faces);
    gl.enable(gl.DEPTH_TEST);
    const u = Object.fromEntries(
      [
        "keyLight", "fillLight", "regionPass", "regionID", "outlines", "regions", "texel",
        "right",
        "up",
        "eye",
        "height",
        "base",
        "scale",
        "solid",
        "tint",
        "cutRange",
        "showCut",
        "sweptTint",
        "pixelRatio", "opacity",
      ].map((k) => [k, gl.getUniformLocation(program, k)]),
    );
    let previous, mask, maskDepth, maskTexture, maskWidth, maskHeight;
    function drawRegionMask(mesh, cam) {
      if (!mask) {
        mask = gl.createFramebuffer();
        maskDepth = gl.createRenderbuffer();
        maskTexture = gl.createTexture();
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, mask);
      if (maskWidth !== canvas.width || maskHeight !== canvas.height) {
        maskWidth = canvas.width;
        maskHeight = canvas.height;
        gl.bindTexture(gl.TEXTURE_2D, maskTexture);
        for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
          gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
        for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
          gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, maskWidth, maskHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, maskTexture, 0);
        gl.bindRenderbuffer(gl.RENDERBUFFER, maskDepth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, maskWidth, maskHeight);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, maskDepth);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.disable(gl.DITHER);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1i(u.regionPass, 1);
      const bytes = mesh.indices.BYTES_PER_ELEMENT;
      for (const group of mesh.groups) {
        if (!regionVisible(group.region, cam.isolate)) continue;
        // Zero is background. Front and back inlays have region IDs -1 and -2.
        gl.uniform1f(u.regionID, (group.region+3)/255);
        gl.drawElements(gl.TRIANGLES, group.count, bytes === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, group.offset*bytes);
      }
      gl.uniform1i(u.regionPass, 0);
      gl.enable(gl.DITHER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, maskTexture);
      gl.uniform2f(u.texel, 1/maskWidth, 1/maskHeight);
    }
    return {
      draw(mesh, height, cam, colors, cut) {
        if (previous !== mesh) {
          gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
          previous = mesh;
        }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        for (const key of ["right", "up", "eye"])
          gl.uniform3fv(u[key], cam[key]);
        gl.uniform2f(
          u.scale,
          (2 * cam.scale) / cam.width,
          (2 * cam.scale) / cam.height,
        );
        const [key, fill] = lights(cam, sections);
        gl.uniform3fv(u.keyLight, key);
        gl.uniform3fv(u.fillLight, fill);
        gl.uniform1i(u.solid, mesh.solid ? 1 : 0);
        gl.uniform1f(u.height, height);
        gl.uniform1f(u.base, mesh.base ?? BASE);
        if (sections) {
          gl.uniform1f(u.opacity, 1);
          if (cam.showRegions) drawRegionMask(mesh, cam);
          gl.uniform1i(u.outlines, cam.showRegions ? 1 : 0);
          gl.uniform1f(u.pixelRatio, canvas.width / cam.width);
          gl.uniform1i(u.showCut, cut ? 1 : 0);
          if (cut) {
            gl.uniform2f(u.cutRange, cut.from, cut.to);
          }
        }
        if (mesh.groups) {
          for (const { role, offset, count, region } of mesh.groups) {
            if (!regionVisible(region, cam.isolate)) continue;
            if (sections) gl.uniform1f(u.opacity, colors[role][3] ?? 1);
            gl.uniform3fv(
              u.tint,
              colors[role].slice(0, 3).map((c) => 1.35 * c),
            );
            if (cut)
              gl.uniform3fv(
                u.sweptTint,
                (cut.tints[role] || colors[role]).slice(0, 3).map((c) => 1.35 * c),
              );
            const bytes = mesh.indices.BYTES_PER_ELEMENT;
            gl.drawElements(
              gl.TRIANGLES,
              count,
              bytes === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
              offset * bytes,
            );
          }
        } else {
          gl.uniform3f(u.tint, 1, 1, 1);
          gl.drawElements(
            gl.TRIANGLES,
            mesh.indices.length,
            mesh.indices.BYTES_PER_ELEMENT === 4
              ? gl.UNSIGNED_INT
              : gl.UNSIGNED_SHORT,
            0,
          );
        }
      },
      dispose() {
        gl.deleteFramebuffer(mask || null);
        gl.deleteRenderbuffer(maskDepth || null);
        gl.deleteTexture(maskTexture || null);
        gl.deleteBuffer(pos);
        gl.deleteBuffer(faces);
        gl.deleteProgram(program);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      },
    };
  } catch {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }
}

// Native WebKit can run with GPU compositing disabled. Rasterize the same indexed
// geometry with a depth buffer and interpolated vertex light in that case.
export function software(canvas, sections) {
  const ctx = canvas.getContext("2d");
  let image, depth, projected, cachedView, relief, slope, roles, light, overlay;
  // The visible front surface is fixed during a handle drag. Cache its depth,
  // light and face slope once so software WebKit only repaints pixels on move.
  function drawSection(cut, cam, colors, groups) {
    if (!cut && !cam.showRegions) {
      ctx.putImageData(image, 0, 0);
      return;
    }
    const pixels = overlay.data;
    pixels.set(image.data);
    const ratio = canvas.width / cam.width;
    const low = cut && Math.min(cut.from, cut.to);
    const high = cut && Math.max(cut.from, cut.to);
    const stride = Math.max(1, Math.round(ratio));
    const row = stride * canvas.width;
    const adjacent = (i, region) => depth[i] > -Infinity && groups[roles[i]].region !== region;
    for (let i = 0; i < depth.length; i++) {
      if (depth[i] === -Infinity) continue;
      const z = relief[i],
        pos = i * 4,
        tint = cut?.tints[roles[i]];
      if (tint && z > low && z < high) {
        for (let k = 0; k < 3; k++) pixels[pos + k] = light[i] * tint[k] * 1.35;
      }
      if (cam.showRegions) {
        const region = groups[roles[i]].region, x = i % canvas.width;
        if ((x >= stride && adjacent(i-stride, region)) ||
            (x < canvas.width-stride && adjacent(i+stride, region)) ||
            adjacent(i-row, region) || adjacent(i+row, region)) {
          const dash = ((x + .37*Math.floor(i/canvas.width))/ratio) % 10 < 6;
          for (let k=0; k<3; k++) pixels[pos+k] = pixels[pos+k]*.15 + (dash ? 20 : 247)*.85;
        }
      }
      if (!cut) continue;
      const width = slope[i] * ratio;
      if (width < 0.00001) continue;
      const d = Math.abs(z - cut.to) / width;
      if (d >= 2.1) continue;
      const rim = Math.min(1, 2.1 - d) * 0.9;
      const dash =
        (((i % canvas.width) + 0.37 * Math.floor(i / canvas.width)) / ratio) %
          10 <
        6;
      const ink = dash ? Math.max(0, Math.min(1, 1.35 - d)) : 0;
      for (let k = 0; k < 3; k++) {
        const base = pixels[pos + k] * (1 - rim) + 255 * rim;
        pixels[pos + k] = base * (1 - ink) + 18 * ink;
      }
    }
    ctx.putImageData(overlay, 0, 0);
  }
  return {
    draw(mesh, height, cam, colors, cut) {
      if (
        sections &&
        cachedView?.mesh === mesh &&
        cachedView.cam === cam &&
        image.width === canvas.width &&
        image.height === canvas.height
      ) {
        if (cachedView.colors !== colors) {
          for (let i = 0; i < depth.length; i++) {
            if (depth[i] === -Infinity) continue;
            const tint = colors[roles[i]];
            image.data[i*4+3] = (tint[3] ?? 1) * 255;
            for (let k = 0; k < 3; k++) image.data[i*4+k] = light[i] * tint[k] * 1.35;
          }
          cachedView.colors = colors;
        }
        drawSection(cut, cam, colors, mesh.groups);
        return;
      }
      const base = mesh.base ?? BASE;
      const w = canvas.width,
        h = canvas.height,
        v = mesh.vertices;
      if (!image || image.width !== w || image.height !== h) {
        image = ctx.createImageData(w, h);
        depth = new Float32Array(w * h);
        if (sections) {
          relief = new Float32Array(w * h);
          slope = new Float32Array(w * h);
          light = new Float32Array(w * h);
          roles = new Uint16Array(w * h);
          overlay = ctx.createImageData(w, h);
        }
      }
      if (projected?.length !== (v.length / 6) * 4)
        projected = new Float32Array((v.length / 6) * 4);
      image.data.fill(0);
      depth.fill(-Infinity);
      const { right, up, eye } = cam,
        scale = (cam.scale * w) / cam.width;
      const [[lx,ly,lz], [fx,fy,fz]] = lights(cam, sections);
      const half = [eye[0] + lx, eye[1] + ly, eye[2] + lz];
      const halfNorm = Math.hypot(...half) || 1;
      for (let i = 0, k = 0; i < v.length; i += 6, k += 4) {
        const top = !mesh.solid && v[i + 5] > 0.5,
          x = v[i],
          y = v[i + 1],
          z = mesh.solid
            ? v[i + 2]
            : (top ? base + v[i + 2] * height : v[i + 2]) - base / 2;
        projected[k] = w / 2 + scale * (right[0] * x + right[1] * y + right[2] * z);
        projected[k + 1] = h / 2 - scale * (up[0] * x + up[1] * y + up[2] * z);
        projected[k + 2] = eye[0] * x + eye[1] * y + eye[2] * z;
        const nx = v[i + 3] * (top ? height : 1),
          ny = v[i + 4] * (top ? height : 1),
          nz = v[i + 5];
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        const light = Math.max(0, (nx * lx + ny * ly + nz * lz) / len);
        const shine = Math.max(
          0,
          (nx * half[0] + ny * half[1] + nz * half[2]) / (halfNorm * len),
        );
        const fill = Math.max(0, (fx * nx + fy * ny + fz * nz) / len);
        projected[k + 3] =
          255 *
          (mesh.solid
            ? 0.29 + 0.53 * light + 0.25 * fill + 0.08 * shine ** 14
            : 0.38 + 0.53 * light + 0.1 * shine ** 14);
      }
      const p = projected,
        pixels = image.data,
        indices = mesh.indices;
      let group = 0;
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i] * 4,
          b = indices[i + 1] * 4,
          c = indices[i + 2] * 4;
        while (
          mesh.groups &&
          group + 1 < mesh.groups.length &&
          i >= mesh.groups[group].offset + mesh.groups[group].count
        )
          group++;
        if (cam.isolate && !regionVisible(mesh.groups[group].region, cam.isolate)) {
          i = mesh.groups[group].offset + mesh.groups[group].count - 3;
          continue;
        }
        const tint = mesh.groups ? colors[group] : null;
        const x = p[a],
          y = p[a + 1],
          bx = p[b] - x,
          by = p[b + 1] - y,
          cx = p[c] - x,
          cy = p[c + 1] - y;
        const area = bx * cy - by * cx;
        if (area >= -0.00001) continue;
        let faceSlope = 0;
        if (sections) {
          const za = v[indices[i] * 6 + 2],
            dzb = v[indices[i + 1] * 6 + 2] - za,
            dzc = v[indices[i + 2] * 6 + 2] - za;
          faceSlope =
            Math.hypot(dzb * cy - dzc * by, dzc * bx - dzb * cx) /
            Math.abs(area);
        }
        const x0 = Math.max(0, Math.ceil(Math.min(x, x + bx, x + cx) - 0.5)),
          x1 = Math.min(w - 1, Math.floor(Math.max(x, x + bx, x + cx) - 0.5));
        const y0 = Math.max(0, Math.ceil(Math.min(y, y + by, y + cy) - 0.5)),
          y1 = Math.min(h - 1, Math.floor(Math.max(y, y + by, y + cy) - 0.5));
        for (let py = y0; py <= y1; py++) {
          const dy = py + 0.5 - y;
          let s = ((x0 + 0.5 - x) * cy - dy * cx) / area,
            t = (dy * bx - (x0 + 0.5 - x) * by) / area;
          for (let px = x0; px <= x1; px++, s += cy / area, t -= by / area) {
            if (s < -0.00001 || t < -0.00001 || s + t > 1.00001) continue;
            const offset = py * w + px,
              z =
                p[a + 2] +
                s * (p[b + 2] - p[a + 2]) +
                t * (p[c + 2] - p[a + 2]);
            if (z <= depth[offset]) continue;
            depth[offset] = z;
            const shade =
              p[a + 3] + s * (p[b + 3] - p[a + 3]) + t * (p[c + 3] - p[a + 3]);
            if (sections) {
              relief[offset] =
                ((px+.5-w/2)/scale)*right[2] + ((h / 2 - py - 0.5) / scale) * up[2] + z * eye[2];
              slope[offset] = faceSlope;
              roles[offset] = group;
              light[offset] = shade;
            }
            pixels[offset * 4] = tint ? shade * tint[0] * 1.35 : shade;
            pixels[offset * 4 + 1] = tint ? shade * tint[1] * 1.35 : shade;
            pixels[offset * 4 + 2] = tint ? shade * tint[2] * 1.35 : shade;
            pixels[offset * 4 + 3] = (tint?.[3] ?? 1) * 255;
          }
        }
      }
      if (sections) {
        cachedView = { mesh, cam, colors };
        drawSection(cut, cam, colors, mesh.groups);
      } else ctx.putImageData(image, 0, 0);
    },
    dispose() {},
  };
}

function backgroundRenderer(canvas, painted) {
  let worker;
  try { worker = new Worker(new URL("./design-render-worker.js", import.meta.url), {type:"module"}); }
  catch {
    const fallback = software(canvas, true);
    return { draw(...args) { fallback.draw(...args); painted?.(canvas); }, dispose() {} };
  }
  const ctx = canvas.getContext("2d");
  let busy = false, latest, pending, previous = {}, fallback;
  function dispatch() {
    if (busy || !pending) return;
    const next = pending;
    pending = null;
    busy = true;
    worker.postMessage({
      mesh: next.mesh !== previous.mesh ? next.mesh : null,
      camera: next.cam !== previous.cam ? next.cam : null,
      palette: next.colors !== previous.colors ? next.colors : null,
      modelHeight:next.height, cut:next.cut, width:canvas.width, height:canvas.height,
    });
    previous = next;
  }
  worker.onmessage = ({data}) => {
    busy = false;
    if (canvas.width === data.width && canvas.height === data.height)
      ctx.putImageData(new ImageData(data.pixels, data.width, data.height), 0, 0);
    painted?.(canvas);
    dispatch();
  };
  worker.onerror = () => {
    worker.terminate();
    fallback = software(canvas, true);
    if (latest) {
      fallback.draw(latest.mesh, latest.height, latest.cam, latest.colors, latest.cut);
      painted?.(canvas);
    }
  };
  return {
    draw(mesh, height, cam, colors, cut) {
      if (fallback) {
        fallback.draw(mesh, height, cam, colors, cut);
        painted?.(canvas);
        return;
      }
      latest = pending = {mesh, height, cam, colors, cut};
      dispatch();
    },
    dispose() { worker.terminate(); fallback?.dispose(); },
  };
}

export function surfaceRenderer(
  container,
  onLoss,
  softwareOnly = false,
  sections = false,
  painted,
) {
  let canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  container.append(canvas);
  const accelerated = softwareOnly ? null : gpu(canvas, sections);
  if (!accelerated) {
    // A canvas that obtained a GL context cannot switch to a 2D context.
    const fresh = canvas.cloneNode();
    canvas.replaceWith(fresh);
    canvas = fresh;
  }
  canvas.addEventListener("webglcontextlost", onLoss);
  const engine = accelerated || (sections ? backgroundRenderer(canvas, painted) : software(canvas, false));
  return {
    draw(mesh, height, cam, colors, cut = null) {
      const ratio = Math.min(devicePixelRatio || 1, accelerated ? 2 : 1.35,
        sections && !accelerated ? Math.sqrt(1000000 / (cam.width * cam.height)) : Infinity);
      const w = Math.round(cam.width * ratio),
        h = Math.round(cam.height * ratio);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      engine.draw(mesh, height, cam, colors, cut);
      if (accelerated || !sections) painted?.(canvas);
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", onLoss);
      engine.dispose();
      canvas.remove();
    },
  };
}
