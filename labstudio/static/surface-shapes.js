import { sizeOf, extents, formSizes } from "./sample-dimensions.js";
import { colorContours } from "./surface-contours.js";
import { buildLayeredCheck } from "./layered-check.js";
import { api } from "./ui.js";
import { groupRibbons, isRelief } from "./surface-weave.js";
import { BASE, buildField, fitSample, textureField } from "./surface-field.js";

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
let choices = {};
try {choices = JSON.parse(localStorage.getItem(pref+".dimensions")) || {};} catch {}
export const sampleSize = () => sizeOf(choices[selected] || {});
export const resolvedSize = (recipe,size=sampleSize()) => size.sample_layers
  ? {...size,sample_height_mm:Number((size.sample_layers*(recipe.layer || .16)).toFixed(6))} : size;
export function defaults(shape, recipe) {
  return shape==="tile" && recipe.kind!=="layered_check" ? [42,42,Number((BASE+(recipe.height || 0)).toFixed(6))] : formSizes[shape];
}
export function dimensions(shape, recipe, size=sampleSize()) {
  const [w,d,h]=extents(shape,{...recipe,...size},defaults(shape,recipe));
  return shape==="cylinder" || shape==="sphere" ? `Ø${w} × ${h} mm` : `${w} × ${d} × ${h} mm`;
}
class SurfaceShape extends HTMLElement {
  connectedCallback() {
    this.innerHTML='<label>Swatch shape<select aria-label="Swatch shape">'+
      Object.entries(shapes).map(([id,s])=>`<option value="${id}">${s.name}</option>`).join("")+
      '</select></label><details class="sample-options"><summary>Sample dimensions</summary><sample-dimensions></sample-dimensions></details>';
    const select=this.querySelector("select");
    this.sizes=this.querySelector("sample-dimensions");
    this.recipe={layer:.16};
    this.syncShape=()=>{
      if(!this.isConnected)return;
      select.value=selected;
      this.setProfile(this.recipe);
      this.dispatchEvent(new Event("shapechange"));
    };
    const notify=()=>{
      const dialog=this.closest("dialog[open]");
      for(const control of document.querySelectorAll("surface-shape")){
        if(dialog && !dialog.contains(control)) dialog.addEventListener("close",control.syncShape,{once:true});
        else control.syncShape();
      }
    };
    select.value=selected;
    this.setProfile(this.recipe);
    select.onchange=e=>{
      e.stopPropagation();selected=select.value;
      try{localStorage.setItem(pref,selected);}catch{}
      notify();
    };
    this.sizes.addEventListener("sizechange",e=>{
      choices[selected]=e.detail;
      try{localStorage.setItem(pref+".dimensions",JSON.stringify(choices));}catch{}
      notify();
    });
  }
  setProfile(recipe) {
    this.recipe=recipe;
    this.sizes.configure(selected, recipe.layer || .16,sampleSize(),defaults(selected,recipe),.05);
  }
}
customElements.define("surface-shape", SurfaceShape);

const templates = new Map();
export function formTemplate(shape, size={}) {
  const query = new URLSearchParams();
  for(const axis of ["height","width","depth","diameter"]) if(size["sample_"+axis+"_mm"]) query.set(axis,size["sample_"+axis+"_mm"]);
  const key = shape + (query.size ? "?"+query : "");
  if (!templates.has(key)) {
    const pending = api("surfaces/forms/" + key)
      .then((r) => r.arrayBuffer())
      .then((buffer) => {
        const header = new DataView(buffer);
        const count = header.getUint32(0, true),
          length = header.getUint32(4, true);
        return {
          shape,
          points: new Float32Array(buffer, 8, count * 10),
          indices: count>65535 ? new Uint32Array(buffer,8+count*40,length) : new Uint16Array(buffer, 8 + count * 40, length),
        };
      });
    if (templates.size >= 12) templates.delete(templates.keys().next().value);
    templates.set(key, pending);
    pending.catch(() => templates.delete(key));
  }
  return templates.get(key);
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
  return levels ? colorContours(mesh, levels, recipe.color_stops) : mesh;
}

// A section across the forward face or the front half of the equator, in mm.
export function solidSection(shape, sample, recipe) {
  const [w,d,h] = extents(shape,recipe);
  const half = Math.max(1.2,h) / 2, radius=w/2, sphere=shape==="sphere";
  const span = shape==="cube" ? w : Math.PI*radius;
  const label = shape==="cube" ? "Front face" : sphere ? "Equator" : "Barrel";
  function relief(x) {
    if(shape==="cube") return sample(x,half,Math.min(1,x/.85,(w-x)/.85,half/.85),0);
    const v=sphere ? -Math.asin(-14/16)*radius : half;
    return sample(span+x,v,sphere ? Math.min(1,half*14/15/2.6) : Math.min(1,half/.85),2*span);
  }
  function point(x,height) {
    const displacement=height*relief(x);
    if(shape==="cube") return [x-w/2,-d/2-displacement,0];
    const theta=Math.PI+x/radius;
    return [(radius+displacement)*Math.cos(theta),(radius+displacement)*Math.sin(theta),sphere ? -half/15 : 0];
  }
  return {span,label,relief,point};
}

export function previewRadius(shape,recipe) {
  const original=shapes[shape].radius || 21;
  if (!Object.keys(sizeOf(recipe)).length) return original;
  const [w,d,h]=extents(shape,recipe,defaults(shape,recipe));
  return Math.max(w,d,h,shape==="cube" ? Math.hypot(w,d)*.9 : 0)/2;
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
      : formTemplate(shape, recipe),
    noises.get(recipe.seed),
  ]);
  const tile = shape === "tile" && recipe.kind !== "layered_check";
  const mesh = fitSample(
    recipe.kind === "layered_check"
      ? buildLayeredCheck(recipe, shape)
      : tile
        ? buildField(recipe, noise)
        : buildSolid(recipe, noise, template),recipe);
  const {vertices, indices, groups} = mesh;
  const base = recipe.sample_height_mm ?? BASE;
  const data = new Float32Array(indices.length * 7),
    radius = previewRadius(shape,recipe);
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
      const top = !mesh.solid && vertices[v + 5] > 0.5;
      data[k + 1] = vertices[v + 1] / radius;
      data[k + 2] =
        (mesh.solid ? vertices[v+2] : (top ? base + vertices[v + 2] * recipe.height : vertices[v + 2]) - base / 2) /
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
