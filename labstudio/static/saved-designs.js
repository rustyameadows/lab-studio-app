import { mountDesignPreviews } from "./design-previews.js";
import { esc, modal, notice, q } from "./ui.js";

async function read(path, signal) {
  const response = await fetch("/api/v1/" + path, { signal });
  if (!response.ok) throw new Error("Could not open the saved design library.");
  return response.json();
}

export function openSavedDesigns(catalog, filaments, readMesh, cache, chooseDesign) {
  modal("Saved designs", '<div class="dialog-body saved-designs"><p role="status">Loading designs…</p></div>');
  const dialog = q("#dialog");
  const life = new AbortController();
  const grid = dialog.querySelector(".saved-designs");
  let dispose;
  read("design", life.signal).then(fresh => {
    if (life.signal.aborted || !grid.isConnected || !dialog.open) return;
    Object.assign(catalog, fresh);
    dispose = renderDesigns(grid, dialog, catalog.designs, filaments, readMesh, cache, chooseDesign);
  }).catch(error => { if (!life.signal.aborted) grid.textContent = error.message; });
  function close() { life.abort(); dispose?.(); }
  dialog.addEventListener("close", close, { once: true, signal: life.signal });
  return close;
}

export function mountSavedDesigns(root, catalog, filaments, readMesh, cache, chooseDesign) {
  const grid = document.createElement("div");
  grid.className = "saved-designs";
  root.replaceChildren(grid);
  return renderDesigns(grid, null, catalog.designs, filaments, readMesh, cache, chooseDesign);
}

function renderDesigns(grid, viewport, designs, filaments, readMesh, cache, chooseDesign) {
  if (!designs.length) {
    grid.innerHTML = "<p>Use Save design in the editor to add your first design.</p>";
    return () => {};
  }
  grid.innerHTML = designs.map(d => `<button type="button" class="saved-design-card"
    data-design-preview data-document="${esc(d.id)}" aria-label="${esc(d.name)}">
    <span class="saved-design-stage"><canvas aria-hidden="true"></canvas><small>Loading preview…</small></span>
    <b>${esc(d.name)}</b></button>`).join("");
  const life = new AbortController();
  let opening = 0;
  const loadDesign = (d, signal) => read("design/documents/" + d.id, signal);
  const cacheKey = d => d.id + "@" + d.revision;
  const dispose = mountDesignPreviews({ grid, viewport, designs, filaments, readMesh, loadDesign, cacheKey, cache,
    async chooseDesign(design, preview) {
      const token = ++opening;
      try {
        const doc = await loadDesign(design, life.signal);
        if (!life.signal.aborted && grid.isConnected && token === opening) {
          chooseDesign(doc, (preview?.doc.revision === doc.revision ? preview : cache.get(cacheKey(doc)))?.mesh);
        }
      } catch (error) {
        if (!life.signal.aborted && token === opening) notice(error.message);
      }
    }
  });
  return () => { life.abort(); dispose(); };
}
