import { bandsOf, containingBand } from "./design-bands.js";
import { designMasks } from "./mask-paint.js";
import { rolesFor } from "./surface-weave.js";

const swatchKinds = ["filament", "surface", "pattern"];
const safeColor = hex => /^#[\da-f]{6}$/i.test(hex) ? hex : "#bcbab6";

function* assignments(doc) {
  const bands = bandsOf(doc);
  for (const [id, region] of doc.regions.entries()) {
    const band = containingBand(bands, id);
    const label = doc.part_names?.[id] || (band.count === 1 ? `Band ${band.index + 1}`
      : `Band ${band.index + 1} · Sector ${id - band.start + 1}`);
    const repeat = !!doc.band_repeats?.[band.index]?.length && !region.pattern && !region.surface_inks;
    yield { region, target: { type: "region", id, label }, repeat };
  }
  for (const {part,region} of designMasks(doc)) {
    if (!region.ranges?.length) continue;
    const label = part === null ? region.name : `${doc.part_names[part]} · ${region.name}`;
    yield { region, target: { type: "mask", id: region.id, part, label } };
  }
}

function* details(doc) {
  for (const [id, face] of Object.entries(doc.face_inlays || {})) {
    if (face) yield [face, { type: "face", id, label: id === "front" ? "Front inlay" : "Back inlay" }];
  }
  for (const [id, stamp] of (doc.stamps || []).entries()) {
    if (stamp.mode !== "recessed") yield [stamp, { type: "stamp", id, label: stamp.name }];
  }
  for (const [id, stroke] of (doc.surface_strokes || []).entries()) {
    if (stroke.filament) yield [stroke, { type: "stroke", id, label: `Surface stroke ${id + 1}` }];
  }
  for (const [id, stroke] of (doc.slice_paint || []).entries()) {
    yield [stroke, { type: "line", id, label: `Layer paint ${id + 1} · Z ${stroke.z} mm` }];
  }
}

const patternFor = (doc, catalog, key) => doc.pattern_specs?.[key] ?? catalog.patterns.get(key);

// These are the sources resolved by surface_colors in design_geometry.py. Ground
// comes from the region or its local override; an unbound accent inherits it.
function surfaceInkFields(region, profile) {
  const local = region.surface_settings?.bindings || {};
  const fields = [{role:"ground", id:local.ground || region.filament, label:profile?.kind === "weave" ? "Ground" : "Base"}];
  for (const [role,label] of profile ? rolesFor(profile) : []) {
    if (role === "ground") continue;
    const id = local[role] ?? profile.bindings?.[role];
    if (id) fields.push({role,id,label});
  }
  return fields;
}

export function swatchesInDesign(doc, catalog) {
  const groups = new Map(swatchKinds.map(kind => [kind, new Map()]));
  const paintedInks = new Map();
  function add(kind, key, props, target) {
    const group = groups.get(kind);
    if (!group.has(key)) group.set(key, {key, ...props, targets:[]});
    group.get(key).targets.push(target);
  }
  function ink(id, target) {
    const f = catalog.library.get(id);
    if (f) add("filament", id, {
      name:f.name, info:f.material, style:"background-color:" + safeColor(f.color),
    }, target);
  }
  for (const {region, target, repeat} of assignments(doc)) {
    const key = region.surface || "";
    const profile = catalog.profiles.get(key);
    add("surface", key, {
      name:profile?.name || (key ? "Saved surface" : "Smooth"), texture:profile?.kind || "smooth",
    }, target);
    if (region.pattern) {
      const pattern = patternFor(doc, catalog, region.pattern);
      add("pattern", region.pattern, { name:pattern?.name || "Saved pattern", pattern }, target);
      if (pattern) {
        if (!paintedInks.has(region.pattern)) paintedInks.set(region.pattern, new Set(pattern.rows.flat()));
        const painted = paintedInks.get(region.pattern);
        pattern.palette.forEach((id, inkIndex) => {
          if (painted.has(inkIndex)) ink(id, {...target, inkIndex, detail:`Ink ${inkIndex + 1}`});
        });
      }
    } else if (region.surface_inks) {
      for (const {id, role, label} of surfaceInkFields(region, profile)) {
        ink(id, {...target, role, detail:label});
      }
    } else {
      ink(region.filament, repeat ? {...target, repeat:true, detail:"Color sequence"} : target);
    }
  }
  for (const [item, target] of details(doc)) ink(item.filament, target);
  return [...groups].map(([kind, values]) => [kind,[...values.values()]]);
}

// A saved printable pattern uses unique filament IDs and indexes those IDs from
// its pixel rows. A replacement can merge two inks without swapping any colors.
function recolored(pattern, palette) {
  const next = structuredClone(pattern);
  next.palette = [...new Set(palette)];
  if (next.palette.length !== palette.length) {
    const index = palette.map(id => next.palette.indexOf(id));
    next.rows = pattern.rows.map(row => row.map(cell => index[cell]));
  }
  return next;
}

function replaceFilament(doc, catalog, from, to) {
  if (!catalog.library.has(to)) throw Error("Choose an owned filament.");
  const regions = [...assignments(doc)].map(({region}) => region);
  const patterns = new Map();
  for (const region of regions) {
    if (region.pattern) {
      const spec = patternFor(doc, catalog, region.pattern);
      if (!spec) throw Error("The assigned pattern is unavailable.");
      if (spec.palette.includes(from) && !patterns.has(region.pattern)) {
        patterns.set(region.pattern, recolored(spec, spec.palette.map(id=>id === from ? to : id)));
      }
    }
    if (region.surface_inks && !catalog.profiles.has(region.surface))
      throw Error("The assigned surface is still loading. Try again when it is available.");
  }
  let changed = false;
  function replace(obj, key) {
    if (obj[key] !== from) return;
    obj[key] = to;
    changed = true;
  }
  for (const region of regions) {
    const local = region.surface_settings?.bindings || {};
    if (region.surface_inks) {
      const profile = catalog.profiles.get(region.surface);
      for (const {id, role} of surfaceInkFields(region, profile)) {
        if (role === "ground" || id !== from || Object.hasOwn(local,role)) continue;
        // Override the pinned library binding only on this design placement.
        region.surface_settings ??= {};
        (region.surface_settings.bindings ??= {})[role] = to;
        changed = true;
      }
    }
    for (const role of Object.keys(local)) replace(local, role);
    replace(region, "filament");
  }
  for (const sequence of doc.band_repeats || []) {
    for (let i=0; i<sequence.length; i++) replace(sequence, i);
  }
  for (const [item] of details(doc)) replace(item, "filament");
  for (const [key, pattern] of patterns) (doc.pattern_specs ??= {})[key] = pattern;
  return changed || patterns.size > 0;
}

function ensureSurfaceFits(doc, catalog, from, to) {
  const raised = region => {
    const current = region.surface || "";
    const key = current === from ? to : current;
    return !!key && catalog.profiles.get(key)?.kind !== "smooth";
  };
  if (doc.surface_masks?.regions?.length && doc.regions.some(raised))
    throw Error("This design has painted masks. Apply the raised finish to a mask in the inspector.");
  for (const [part, masks] of Object.entries(doc.part_masks || {})) {
    if (raised(doc.regions[part]) && masks.regions.some(mask => mask.ranges?.length && raised(mask)))
      throw Error(`Choose a raised finish on ${doc.part_names[part]} or its painted masks. Open one assignment to change it separately.`);
  }
}

export function replaceSwatch(doc, catalog, kind, from, to) {
  if (from === to) return false;
  if (kind === "filament") return replaceFilament(doc,catalog,from,to);
  if (!["surface","pattern"].includes(kind)) throw Error("Unknown swatch type.");
  const uses = [...assignments(doc)].filter(({region}) => (region[kind] || "") === from);
  if (!uses.length) return false;
  if (kind === "pattern") {
    if (to) {
      const pattern = patternFor(doc, catalog, to);
      if (!pattern || pattern.palette.some(id => !catalog.library.has(id)))
        throw Error("Choose a pattern with inks from your filament library.");
      (doc.pattern_specs ??= {})[to] = structuredClone(pattern);
    }
    for (const {region} of uses) {
      region.pattern = to;
      region.surface_inks = false;
    }
  } else {
    const profile = catalog.profiles.get(to);
    if (to && (!profile || profile.kind === "layered_check"))
      throw Error("Choose a surface finish.");
    ensureSurfaceFits(doc, catalog, from, to);
    for (const {region, target} of uses) {
      region.surface = to;
      delete region.surface_settings;
      region.surface_inks = target.type === "region" && !region.pattern && !!Object.keys(profile?.bindings || {}).length;
      if (region.surface_inks && catalog.library.has(profile.bindings.ground))
        region.filament = profile.bindings.ground;
    }
  }
  return true;
}

export function editSwatchPattern(doc, catalog, key, edits) {
  const pattern = patternFor(doc, catalog, key);
  if (!pattern || ![...assignments(doc)].some(({region})=>region.pattern === key)) return false;
  const {palette=pattern.palette, repeats=pattern.repeats, stretch=pattern.stretch} = edits;
  if (!Array.isArray(palette) || palette.length !== pattern.palette.length || palette.some(id=>!catalog.library.has(id)))
    throw Error("Choose an owned filament for each pattern ink.");
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 12)
    throw Error("Use 1 to 12 horizontal repeats.");
  if (!Number.isInteger(stretch) || stretch < 1 || stretch > 8)
    throw Error("Use 1 to 8 layers per course.");
  if (repeats === pattern.repeats && stretch === pattern.stretch && palette.every((id,i)=>id === pattern.palette[i]))
    return false;
  (doc.pattern_specs ??= {})[key] = {...recolored(pattern,palette), repeats, stretch};
  return true;
}
