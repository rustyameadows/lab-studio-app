import { api } from "./ui.js";
export let catalog;
let pending;
export async function loadCatalog() {
  if (!pending)
    pending = api("filament-catalog")
      .then((r) => r.json())
      .then((value) => (catalog = value))
      .catch((error) => {
        pending = null;
        throw error;
      });
  return pending;
}
export function profileFor(id) {
  return (
    catalog.profiles.find((p) => p.id === id) || {
      ...catalog.profiles.find((p) => p.id === "generic-coil"),
      id: "",
      name: "Reel appearance unverified",
      format: "unspecified",
      appearance: { face: "unverified", core: "none" },
    }
  );
}

export const formats = {
  spool: "Mounted spool",
  refill: "Refill",
  coil: "No packaging (loose filament)",
  unspecified: "Package unspecified",
};
export const makerLabel = (maker) =>
  maker === "Other" ? "Generic materials" : maker;
export const materialFor = (id) => catalog.materials.find((m) => m.id === id);

export const diameterLabel = (d) => (d === 3 ? "3.00" : String(d));

export function catalogDraft(material, option, name, color, code = "") {
  const profile = profileFor(option.profile_id);
  const codes = option.codes?.[name] || [];
  const source = Object.entries(option.listings || {}).find(([, names]) =>
    names.includes(name),
  )?.[0];
  return {
    material_id: material.maker === "Other" ? "" : material.id,
    brand: material.maker === "Other" ? "" : material.maker,
    material: material.material,
    finish: material.finish,
    profile_id: profile.format === "unspecified" ? "" : profile.id,
    diameter_mm: option.diameter_mm,
    name,
    color,
    code:
      code ||
      (codes.length === 1
        ? codes[0]
        : material.maker === "Bambu Lab"
          ? codes.find((c) => /^\d{5}$/.test(c)) || ""
          : ""),
    url: source ? catalog.sources[source].url : "",
  };
}

export function variantsByCode(code) {
  if (!code) return [];
  const normalized = code.toLowerCase();
  const matches = [];
  for (const material of catalog.materials)
    for (const option of material.options)
      for (const [name, codes] of Object.entries(option.codes || {}))
        if (codes.some((c) => c.toLowerCase() === normalized))
          matches.push(
            catalogDraft(material, option, name, material.colors[name], code),
          );
  return matches;
}

export function packageLabel(profile) {
  if (profile.format === "unspecified") return formats.unspecified;
  return formats[profile.format] + " · " + profile.name;
}

// Keep each randomly selected chip stable across filters, dialogs and view changes.
const samples = new Map();
export function clearSamples() {
  samples.clear();
}
export function sampleColor(material, option, preferred) {
  if (!option.colors.length) return "";
  const key = [material.id, option.profile_id, option.diameter_mm].join("/");
  if (preferred && option.colors.includes(preferred))
    samples.set(key, preferred);
  if (!option.colors.includes(samples.get(key))) {
    const used = new Set(samples.values());
    const unused = option.colors.filter((color) => !used.has(color));
    const pool = unused.length ? unused : option.colors;
    samples.set(key, pool[Math.floor(Math.random() * pool.length)]);
  }
  return samples.get(key);
}
