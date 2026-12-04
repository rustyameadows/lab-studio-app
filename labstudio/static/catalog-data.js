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
    catalog.profiles.find((p) => p.id === id) ||
    catalog.profiles.find((p) => p.id === "generic-reel")
  );
}

export const formats = {
  spool: "Mounted spool",
  refill: "Refill",
  coil: "Loose coil",
};
export const makerLabel = (maker) =>
  maker === "Other" ? "Generic materials" : maker;
export const materialFor = (id) => catalog.materials.find((m) => m.id === id);

export function packageLabel(profile) {
  return formats[profile.format] + " · " + profile.name;
}

// Keep each randomly selected chip stable across filters, dialogs and view changes.
const samples = new Map();
export function clearSamples() {
  samples.clear();
}
export function sampleColor(material, option, preferred) {
  const key = [material.id, option.profile_id, option.diameter_mm].join("/");
  if (preferred && option.colors.includes(preferred))
    samples.set(key, preferred);
  if (!samples.has(key)) {
    const used = new Set(samples.values());
    const unused = option.colors.filter((color) => !used.has(color));
    const pool = unused.length ? unused : option.colors;
    samples.set(key, pool[Math.floor(Math.random() * pool.length)]);
  }
  return samples.get(key);
}
