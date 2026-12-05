// The portraits use the same portable, metre-scale GLBs as other clients.
// Drawing on demand to a depth buffer also works in the Linux software WebView.
const assets = new Map();
export const printerModels = {
  p1s: { height: 0.458, asset: "p1s", stockNozzle: "Stainless steel", maxBed: 100 },
  p2s: { height: 0.478, asset: "p2s", stockNozzle: "Hardened steel", maxBed: 110 },
};
export function printerModel(name) {
  const key = String(name || "").trim().toLowerCase().replace(/^bambu lab\s+/, "");
  return Object.hasOwn(printerModels, key) ? printerModels[key] : undefined;
}

function srgb(v) {
  return (
    255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)
  );
}

async function loadMesh(name) {
  if (assets.has(name)) return assets.get(name);
  const promise = (async () => {
    const response = await fetch("/" + name + ".glb");
    if (!response.ok) throw new Error("Printer model unavailable.");
    const bytes = await response.arrayBuffer();
    const length = new DataView(bytes).getUint32(12, true);
    const file = JSON.parse(
      new TextDecoder().decode(new Uint8Array(bytes, 20, length)),
    );
    const bin = 28 + length;
    function attribute(index) {
      const entry = file.accessors[index],
        view = file.bufferViews[entry.bufferView];
      const Type = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[
        entry.componentType
      ];
      return new Type(
        bytes,
        bin + (view.byteOffset || 0) + (entry.byteOffset || 0),
        entry.count * (entry.type === "VEC3" ? 3 : 1),
      );
    }
    return file.nodes.flatMap((node) =>
      file.meshes[node.mesh].primitives.map((primitive) => {
        const material = file.materials[primitive.material];
        const pbr = material.pbrMetallicRoughness;
        const base = pbr.baseColorFactor || [1, 1, 1, 1];
        return {
          material,
          part: node.name,
          surface: material.name,
          tint: base.slice(0, 3).map(srgb),
          alpha: base[3],
          gloss: 1 - pbr.roughnessFactor,
          metal: pbr.metallicFactor,
          points: attribute(primitive.attributes.POSITION),
          normals: attribute(primitive.attributes.NORMAL),
          indices: attribute(primitive.indices),
        };
      }),
    );
  })();
  assets.set(name, promise);
  try {
    return await promise;
  } catch (error) {
    assets.delete(name);
    throw error;
  }
}

const hexColor = (hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const FRONT = 0.42,
  REAR = Math.PI + 0.62,
  PITCH = 0.19;

function draw(
  canvas,
  pieces,
  spec,
  accessory,
  angle,
  pitch,
  interactive,
  moving,
) {
  const scale = Math.min(
    moving ? 1 : 1.55,
    1600 / Math.max(1, canvas.clientWidth),
  );
  const w = Math.max(1, Math.round(canvas.clientWidth * scale)),
    h = Math.max(1, Math.round(canvas.clientHeight * scale));
  if (w < 2 || h < 2) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  const frame = ctx.createImageData(w, h),
    pixels = frame.data;
  const depth = new Float32Array(w * h).fill(-Infinity);
  const cos = Math.cos(angle),
    sin = Math.sin(angle),
    cp = Math.cos(pitch),
    sp = Math.sin(pitch);
  const height = spec.height + (accessory ? 0.232 : 0);
  // Studio portraits use the same physical scale and floor. The inspector frames one device.
  const size = Math.min(w / 0.72, h / (interactive ? height + 0.24 : 0.93));
  const floor = interactive
    ? h * 0.51 + height * cp * size * 0.45
    : h * 0.9 - size * 0.066;
  const center = w * 0.5;
  const shadow = {
    x: center,
    y: floor,
    w: size * 0.34,
    h: size * (0.031 + Math.abs(sp) * 0.16),
  };
  for (const transparent of [false, true]) {
    for (const { mesh, lift, shade } of pieces) {
      const { points, normals, indices, alpha, surface } = mesh;
      const isGlass = alpha < 0.995;
      if (isGlass !== transparent) continue;
      const tint = shade ? hexColor(shade) : mesh.tint;
      const count = points.length / 3;
      const xyzd = new Float32Array(count * 5);
      for (let i = 0; i < count; i++) {
        const j = i * 3,
          k = i * 5;
        const x = points[j],
          y = points[j + 1] + lift,
          z = points[j + 2];
        const forward = sin * x + cos * z;
        xyzd[k] = center + (cos * x - sin * z) * size;
        xyzd[k + 1] = floor - (cp * y - sp * forward) * size;
        xyzd[k + 2] = cp * forward + sp * y;
        const nx = cos * normals[j] - sin * normals[j + 2];
        const nz0 = sin * normals[j] + cos * normals[j + 2];
        const ny = cp * normals[j + 1] - sp * nz0,
          nz = sp * normals[j + 1] + cp * nz0;
        const key = Math.max(0, -0.46 * nx + 0.68 * ny + 0.57 * nz);
        const fill = Math.max(0, 0.75 * nx + 0.32 * ny + 0.36 * nz);
        // Vertical falloff makes broad powder-coated panels read under a softbox.
        const rise = Math.min(
          1,
          Math.max(0, points[j + 1] / (lift ? 0.226 : spec.height)),
        );
        const across = points[j] * 1.5 - points[j + 2] * 0.6;
        xyzd[k + 3] =
          (0.54 + 0.43 * key + 0.14 * fill + 0.1 * ny) *
          (0.87 + 0.23 * rise + 0.065 * across);
        const specular = Math.max(0, -0.25 * nx + 0.39 * ny + 0.887 * nz);
        xyzd[k + 4] =
          (transparent ? 55 : 12 + mesh.metal * 30) *
          Math.pow(specular, 7 + mesh.gloss * 14);
        if (transparent) {
          // Two long area lights reflected by the curved feeder lid.
          const reflection = Math.max(0, -0.19 * nx + 0.47 * ny + 0.86 * nz);
          xyzd[k + 4] +=
            520 * Math.pow(reflection, 100) + 52 * (1 - Math.max(0, nz)) ** 3;
        }
      }
      for (let j = 0; j < indices.length; j += 3) {
        const a = indices[j] * 5,
          b = indices[j + 1] * 5,
          c = indices[j + 2] * 5;
        const ax = xyzd[a],
          ay = xyzd[a + 1],
          bx = xyzd[b],
          by = xyzd[b + 1],
          cx = xyzd[c],
          cy = xyzd[c + 1];
        const dx1 = bx - ax,
          dy1 = by - ay,
          dx2 = cx - ax,
          dy2 = cy - ay;
        const area = dx1 * dy2 - dy1 * dx2;
        if (area >= -0.00001) continue;
        const left = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
        const right = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
        const top = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
        const bottom = Math.min(h - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
        const du = dy2 / area,
          dv = -dy1 / area;
        const dz1 = xyzd[b + 2] - xyzd[a + 2],
          dz2 = xyzd[c + 2] - xyzd[a + 2];
        const dl1 = xyzd[b + 3] - xyzd[a + 3],
          dl2 = xyzd[c + 3] - xyzd[a + 3];
        const dg1 = xyzd[b + 4] - xyzd[a + 4],
          dg2 = xyzd[c + 4] - xyzd[a + 4];
        for (let y = top; y <= bottom; y++) {
          const yy = y + 0.5 - ay,
            xx = left + 0.5 - ax;
          let u = (xx * dy2 - yy * dx2) / area,
            v = (yy * dx1 - xx * dy1) / area;
          for (let x = left; x <= right; x++, u += du, v += dv) {
            if (u < 0 || v < 0 || u + v > 1) continue;
            const i = y * w + x,
              z = xyzd[a + 2] + u * dz1 + v * dz2;
            if (z <= depth[i]) continue;
            const light = xyzd[a + 3] + u * dl1 + v * dl2;
            const gloss = xyzd[a + 4] + u * dg1 + v * dg2;
            const offset = i * 4;
            if (!transparent) {
              for (let ch = 0; ch < 3; ch++)
                pixels[offset + ch] = tint[ch] * light + gloss;
              pixels[offset + 3] = 255;
              depth[i] = z;
            } else {
              // Composite glass against already drawn interior geometry or the white studio.
              const uScreen = (x - center) / size,
                vScreen = (floor - y) / size;
              const door = surface === "Door glass" || surface === "Top glass";
              const band = door
                ? Math.max(
                    0,
                    1 - Math.abs((uScreen + vScreen * 0.55 + 0.052) * 9),
                  ) **
                    2 *
                  11
                : 0;
              for (let ch = 0; ch < 3; ch++) {
                const bg = pixels[offset + 3] ? pixels[offset + ch] : 255;
                pixels[offset + ch] =
                  bg * (1 - alpha) + (tint[ch] * light + gloss) * alpha + band;
              }
              pixels[offset + 3] = 255;
            }
          }
        }
      }
    }
  }
  ctx.putImageData(frame, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = "destination-over";
  ctx.translate(shadow.x, shadow.y);
  ctx.scale(shadow.w, shadow.h);
  const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  gradient.addColorStop(0, "rgba(0,0,0,.24)");
  gradient.addColorStop(0.55, "rgba(0,0,0,.12)");
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

export class DevicePortrait extends HTMLElement {
  connectedCallback() {
    if (this.observer) return;
    this.canvas = document.createElement("canvas");
    this.append(this.canvas);
    this.angle = FRONT;
    this.pitch = PITCH;
    this.observer = new ResizeObserver(() => this.schedule());
    this.observer.observe(this);
    this.canvas.onpointerdown = (event) => {
      if (!this.interactive || event.button !== 0) return;
      this.pointer = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
      this.canvas.setPointerCapture(event.pointerId);
    };
    this.canvas.onpointermove = (event) => {
      if (event.pointerId !== this.pointer?.id) return;
      this.angle -= (event.clientX - this.pointer.x) * 0.012;
      this.pitch = Math.min(
        0.92,
        Math.max(-0.1, this.pitch + (event.clientY - this.pointer.y) * 0.008),
      );
      this.pointer.x = event.clientX;
      this.pointer.y = event.clientY;
      this.schedule();
    };
    this.canvas.onlostpointercapture = () => {
      this.pointer = null;
      this.schedule();
    };
    this.canvas.onkeydown = (event) => {
      if (!this.interactive) return;
      if (event.key === "ArrowLeft") this.angle -= 0.18;
      else if (event.key === "ArrowRight") this.angle += 0.18;
      else if (event.key === "ArrowUp")
        this.pitch = Math.min(0.92, this.pitch + 0.1);
      else if (event.key === "ArrowDown")
        this.pitch = Math.max(-0.1, this.pitch - 0.1);
      else if (event.key === "Home") {
        this.angle = FRONT;
        this.pitch = PITCH;
      } else return;
      event.preventDefault();
      this.schedule();
    };
  }
  disconnectedCallback() {
    this.observer?.disconnect();
    this.observer = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas?.remove();
  }
  async configure(model, accessory, loads, interactive = false) {
    this.spec = printerModel(model);
    this.loads = loads;
    this.accessory = accessory === "ams-2-pro";
    this.interactive = interactive;
    this.canvas.tabIndex = interactive ? 0 : -1;
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute(
      "aria-label",
      model +
        (this.accessory ? " with AMS 2 Pro" : "") +
        (interactive ? ". Drag or use arrow keys to rotate." : ""),
    );
    const ticket = Symbol();
    this.ticket = ticket;
    this.pieces = null;
    if (!this.spec) return;
    try {
      const [body, feeder] = await Promise.all([
        loadMesh(this.spec.asset),
        this.accessory ? loadMesh("ams-2-pro") : [],
      ]);
      if (ticket !== this.ticket || !this.isConnected) return;
      this.pieces = [
        ...body.map((mesh) => ({ mesh, lift: 0 })),
        ...feeder.map((mesh) => ({ mesh, lift: this.spec.height + 0.006 })),
      ];
      this.schedule();
    } catch {
      if (ticket === this.ticket && this.isConnected)
        this.replaceChildren(document.createTextNode("Model unavailable"));
    }
  }
  schedule() {
    if (!this.pieces || this.raf || !this.isConnected) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      draw(
        this.canvas,
        this.visibleParts,
        this.spec,
        this.accessory,
        this.angle,
        this.pitch,
        this.interactive,
        Boolean(this.pointer),
      );
    });
  }
  get visibleParts() {
    return this.pieces?.flatMap(({ mesh, lift }) => {
      const spool = this.loads[mesh.part];
      if (mesh.part !== "Printer" && mesh.part !== "AMS 2 Pro" && !spool)
        return [];
      const shade =
        mesh.surface === "Filament"
          ? spool?.color
          : mesh.surface === "Carrier"
            ? spool?.carrier
            : null;
      return [{ mesh, lift, shade }];
    });
  }
  faceRear(rear) {
    this.angle = rear ? REAR : FRONT;
    this.pitch = PITCH;
    this.schedule();
  }
}
customElements.define("device-portrait", DevicePortrait);
