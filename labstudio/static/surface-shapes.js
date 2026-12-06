import { colorContours } from "./surface-contours.js";
import { buildLayeredCheck } from "./layered-check.js";
import { api } from "./ui.js";
import { groupRibbons, isRelief } from "./surface-weave.js";
import { BASE, buildField, textureField } from "./surface-field.js";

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
  const warp =
    recipe.kind === "weave" &&
    textureField({ ...recipe, warpOnly: true }, noise);
  function sample(u, v, rim, circumference, texture = field) {
    if (rim <= 0 || recipe.kind === "smooth") return 0;
    if (circumference && recipe.kind === "weave") {
      const angle = (recipe.angle * Math.PI) / 180,
        c = Math.cos(angle),
        s = Math.sin(angle);
      const turns = circumference / (2 * recipe.pitch);
      const du = Math.round(turns * c) / turns - c,
        dv = Math.round(-turns * s) / turns + s;
      return (
        rim * texture(u + u * (du * c - dv * s), v + u * (du * s + dv * c))
      );
    }
    let value = texture(u, v);
    const t = 1 - (circumference - u) / recipe.pitch;
    if (circumference && t > 0)
      value += t * t * (3 - 2 * t) * (texture(u - circumference, v) - value);
    return rim * value;
  }
  const { points } = template;
  const indices = warp ? template.indices.slice() : template.indices;
  const exposed = warp && new Uint8Array(points.length / 10);
  const levels = isRelief(recipe.kind) && recipe.colors && new Float32Array(points.length / 10);
  const vertices = new Float32Array((points.length / 10) * 6);
  function displacement(i, texture) {
    const rim = points[i + 8];
    let amount = sample(
      points[i + 6],
      points[i + 7],
      rim,
      points[i + 9],
      texture,
    );
    if (template.shape === "sphere" && rim && Math.abs(points[i + 5]) > 0.55) {
      const t = Math.min(1, (Math.abs(points[i + 5]) - 0.55) / 0.3);
      amount +=
        t *
        t *
        (3 - 2 * t) *
        (rim * texture(points[i], points[i + 1]) - amount);
    }
    return amount;
  }
  for (let i = 0, k = 0; i < points.length; i += 10, k += 6) {
    const amount = displacement(i, field);
    if (levels) levels[i / 10] = amount;
    if (warp)
      exposed[i / 10] =
        amount < 0.0001 ? 0 : amount - displacement(i, warp) > 0.0001 ? 2 : 1;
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
  const groups = warp ? groupRibbons(indices, exposed) : null;
  const mesh = { vertices, indices, sample, groups, solid: true };
  return levels ? colorContours(mesh, levels) : mesh;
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
    shape === "tile" || recipe.kind === "layered_check"
      ? null
      : formTemplate(shape),
    noises.get(recipe.seed),
  ]);
  const tile = shape === "tile" && recipe.kind !== "layered_check";
  const { vertices, indices, groups } =
    recipe.kind === "layered_check"
      ? buildLayeredCheck(recipe, shape)
      : tile
        ? buildField(recipe, noise)
        : buildSolid(recipe, noise, template);
  const data = new Float32Array(indices.length * 7),
    radius = shape === "tile" ? 21 : shapes[shape].radius;
  let g = 0;
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i] * 6,
      k = i * 7;
    data[k] = vertices[v] / radius;
    data[k + 1] = vertices[v + 2] / radius;
    data[k + 2] = -vertices[v + 1] / radius;
    data[k + 3] = vertices[v + 3];
    data[k + 4] = vertices[v + 5];
    data[k + 5] = -vertices[v + 4];
    if (tile) {
      const top = vertices[v + 5] > 0.5;
      data[k + 1] = vertices[v + 1] / radius;
      data[k + 2] =
        ((top ? BASE + vertices[v + 2] * recipe.height : vertices[v + 2]) -
          BASE / 2) /
        radius;
      const dx = vertices[v + 3] * (top ? recipe.height : 1),
        dy = vertices[v + 4] * (top ? recipe.height : 1),
        dz = vertices[v + 5];
      const n = Math.hypot(dx, dy, dz) || 1;
      data[k + 3] = dx / n;
      data[k + 4] = dy / n;
      data[k + 5] = dz / n;
    }
    while (
      groups &&
      g < groups.length - 1 &&
      i >= groups[g].offset + groups[g].count
    )
      g++;
    data[k + 6] = 8 + g;
  }
  data.shadowRadius = shape === "cylinder" ? 0.5 : 0.88;
  return data;
}
