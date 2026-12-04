import { api } from "./ui.js";
export let catalog;
let pending;
export async function loadCatalog() {
  if (!pending)
    pending = api("spool-catalog")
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
