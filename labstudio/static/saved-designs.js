import { mountDesignPreviews } from "./design-previews.js";
import { esc, modal, notice, q } from "./ui.js";

async function read(path, signal) {
  const response = await fetch("/api/v1/" + path, { signal });
  if (!response.ok) throw new Error("Could not open the saved design library.");
  return response.json();
}

export function openSavedDesigns(catalog, filaments, readMesh, cache, chooseDesign) {
  modal("Saved designs", '<div class="dialog-body saved-designs"><p role="status">Loading designs…</p></div>');
  const grid = q(".saved-designs"), dialog = q("#dialog");
  const life = new AbortController();
  const { signal } = life;
  let dispose, opening = 0;
  const loadDesign = (d, signal) => read("design/documents/" + d.id, signal);
  const cacheKey = d => d.id + "@" + d.revision;
  read("design", signal).then(fresh => {
    if (signal.aborted) return;
    Object.assign(catalog, fresh);
    if (!fresh.designs.length) {
      grid.textContent = "Use Save design in the editor to add your first design.";
      return;
    }
    grid.innerHTML = fresh.designs.map(d => `<button type="button" class="saved-design-card"
      data-design-preview data-document="${d.id}" aria-label="${esc(d.name)}">
      <span class="saved-design-stage"><canvas aria-hidden="true"></canvas><small>Loading preview…</small></span>
      <b>${esc(d.name)}</b></button>`).join("");
    dispose = mountDesignPreviews({grid, viewport:dialog, designs:fresh.designs, filaments,
      readMesh, loadDesign, cacheKey, cache, async chooseDesign(design, preview) {
        const token = ++opening;
        try {
          const doc = await loadDesign(design, signal);
          if (!signal.aborted && token === opening) {
            chooseDesign(doc, (preview?.doc.revision === doc.revision ? preview : cache.get(cacheKey(doc)))?.mesh);
          }
        } catch (e) { if (!signal.aborted && token === opening) notice(e.message); }
      }});
  }).catch(e => { if (!signal.aborted) grid.textContent = e.message; });
  function close() { life.abort(); dispose?.(); }
  dialog.addEventListener("close", close, {once:true, signal});
  return close;
}
