import { api } from "./ui.js";
import { textureField } from "./surface-field.js";

export const shapes = {
  tile: { name: "Tile", dimensions: "42 × 42 mm" },
  cylinder: {
    name: "Cylinder",
    dimensions: "Ø20 × 52 mm",
    halfHeight: 26,
    radius: 28,
  },
  cube: {
    name: "Cube",
    dimensions: "28 × 28 × 28 mm",
    halfHeight: 14,
    radius: 23,
  },
  sphere: {
    name: "Sphere",
    dimensions: "Ø32 mm · 30 mm tall",
    halfHeight: 15,
    radius: 18,
  },
};
const pref = "lab-studio.surface-shape";
let selected = "tile";
try {
  const stored = localStorage.getItem(pref);
  if (Object.hasOwn(shapes, stored)) selected = stored;
} catch {
  /* Session selection still works. */
}
export const selectedShape = () => selected;

class SurfaceShape extends HTMLElement {
  connectedCallback() {
    this.innerHTML =
      '<label>Swatch shape<select aria-label="Swatch shape">' +
      Object.entries(shapes)
        .map(([id, s]) => '<option value="' + id + '">' + s.name + "</option>")
        .join("") +
      "</select></label>";
    const select = this.querySelector("select");
    select.value = selected;
    this.syncShape = () => {
      if (!this.isConnected) return;
      select.value = selected;
      this.dispatchEvent(new Event("shapechange"));
    };
    select.onchange = (event) => {
      event.stopPropagation();
      selected = select.value;
      try {
        localStorage.setItem(pref, selected);
      } catch {
        /* Session only. */
      }
      const dialog = this.closest("dialog[open]");
      for (const control of document.querySelectorAll("surface-shape")) {
        if (dialog && !dialog.contains(control)) {
          dialog.addEventListener("close", control.syncShape, { once: true });
        } else {
          control.syncShape();
        }
      }
    };
  }
}
customElements.define("surface-shape", SurfaceShape);

const templates = new Map();
export function formTemplate(shape) {
  if (!templates.has(shape)) {
    const pending = api("surfaces/forms/" + shape)
      .then((r) => r.arrayBuffer())
      .then((buffer) => {
        const header = new DataView(buffer);
        const count = header.getUint32(0, true),
          length = header.getUint32(4, true);
        return {
          shape,
          points: new Float32Array(buffer, 8, count * 10),
          indices: new Uint16Array(buffer, 8 + count * 40, length),
        };
      });
    templates.set(shape, pending);
    pending.catch(() => templates.delete(shape));
  }
  return templates.get(shape);
}

export function buildSolid(recipe, noise, template) {
  const field = textureField(recipe, noise);
  function sample(u, v, rim, circumference) {
    if (rim <= 0 || recipe.kind === "smooth") return 0;
    let value = field(u, v);
    const t = 1 - (circumference - u) / recipe.pitch;
    if (circumference && t > 0)
      value += t * t * (3 - 2 * t) * (field(u - circumference, v) - value);
    return rim * value;
  }
  const { points, indices } = template;
  const vertices = new Float32Array((points.length / 10) * 6);
  for (let i = 0, k = 0; i < points.length; i += 10, k += 6) {
    const rim = points[i + 8];
    let amount = sample(points[i + 6], points[i + 7], rim, points[i + 9]);
    if (template.shape === "sphere" && rim && Math.abs(points[i + 5]) > 0.55) {
      const t = Math.min(1, (Math.abs(points[i + 5]) - 0.55) / 0.3);
      amount +=
        t * t * (3 - 2 * t) * (rim * field(points[i], points[i + 1]) - amount);
    }
    const height = recipe.height * amount;
    for (let axis = 0; axis < 3; axis++)
      vertices[k + axis] = points[i + axis] + height * points[i + 3 + axis];
  }
  // Area-weighted normals light the displaced surface, including its silhouette.
  for (let i = 0; i < indices.length; i += 3) {
    const a = 6 * indices[i],
      b = 6 * indices[i + 1],
      c = 6 * indices[i + 2];
    const ux = vertices[b] - vertices[a],
      uy = vertices[b + 1] - vertices[a + 1],
      uz = vertices[b + 2] - vertices[a + 2];
    const vx = vertices[c] - vertices[a],
      vy = vertices[c + 1] - vertices[a + 1],
      vz = vertices[c + 2] - vertices[a + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (let j = i; j < i + 3; j++) {
      const k = 6 * indices[j] + 3;
      vertices[k] += nx;
      vertices[k + 1] += ny;
      vertices[k + 2] += nz;
    }
  }
  for (let i = 3; i < vertices.length; i += 6) {
    const length =
      Math.hypot(vertices[i], vertices[i + 1], vertices[i + 2]) || 1;
    vertices[i] /= length;
    vertices[i + 1] /= length;
    vertices[i + 2] /= length;
  }
  return { vertices, indices, sample, solid: true };
}

// A section across the forward face or the front half of the equator, in mm.
export function solidSection(shape, sample) {
  const radius = shape === "sphere" ? 16 : 10;
  const span = shape === "cube" ? 28 : Math.PI * radius;
  const label =
    shape === "cube"
      ? "Front face"
      : shape === "cylinder"
        ? "Barrel"
        : "Equator";
  function relief(x) {
    if (shape === "cube")
      return sample(x, 14, Math.min(1, x / 0.85, (28 - x) / 0.85), 0);
    const v = shape === "sphere" ? -16 * Math.asin(-14 / 16) : 26;
    return sample(span + x, v, 1, 2 * span);
  }
  function point(x, height) {
    const h = height * relief(x);
    if (shape === "cube") return [x - 14, -14 - h, 0];
    const angle = Math.PI + x / radius;
    return [
      (radius + h) * Math.cos(angle),
      (radius + h) * Math.sin(angle),
      shape === "sphere" ? -1 : 0,
    ];
  }
  return { span, label, relief, point };
}

const noises = new Map();
export async function gallerySolid(recipe, shape) {
  if (recipe.kind === "stipple" && !noises.has(recipe.seed)) {
    if (noises.size >= 4) noises.delete(noises.keys().next().value);
    const pending = api("surfaces/stipple-noise?seed=" + recipe.seed)
      .then((r) => r.arrayBuffer())
      .then((b) => new Float32Array(b));
    noises.set(recipe.seed, pending);
    pending.catch(() => {
      if (noises.get(recipe.seed) === pending) noises.delete(recipe.seed);
    });
  }
  const [template, noise] = await Promise.all([
    formTemplate(shape),
    noises.get(recipe.seed),
  ]);
  const { vertices, indices } = buildSolid(recipe, noise, template);
  const data = new Float32Array(indices.length * 7),
    radius = shapes[shape].radius;
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 6,
      k = i * 7;
    data[k] = vertices[v] / radius;
    data[k + 1] = vertices[v + 2] / radius;
    data[k + 2] = -vertices[v + 1] / radius;
    data[k + 3] = vertices[v + 3];
    data[k + 4] = vertices[v + 5];
    data[k + 5] = -vertices[v + 4];
    data[k + 6] = 8;
  }
  data.shadowRadius = shape === "cylinder" ? 0.5 : 0.88;
  return data;
}
