import { canvasFor, mountModels, paintedPose, rgb } from "./gallery.js";
import { swatchMesh } from "./models.js";
import { api } from "./ui.js";

// Drafts, saved cards and the inspector often share exactly the same mesh.
const meshes = new Map();
function geometry(parts, layout) {
  const key = JSON.stringify([layout, parts]);
  if (!meshes.has(key)) {
    if (meshes.size >= 64) meshes.delete(meshes.keys().next().value);
    const pending = api("previews/palette", "POST", {parts, layout})
      .then(response => response.arrayBuffer())
      .then(buffer => swatchMesh(buffer, true))
      .catch(error => {
        if (meshes.get(key) === pending) meshes.delete(key);
        throw error;
      });
    meshes.set(key, pending);
  }
  return meshes.get(key);
}

class PaletteSwatch extends HTMLElement {
  show(members, layout) {
    const parts = members.map(m => m.parts);
    const colors = members.map(m => m.color);
    const key = JSON.stringify([parts, colors, layout]);
    if (this.key === key) return;
    this.key = key;
    const pose = paintedPose(this.querySelector("canvas")) || [-0.43, 0.80, 0];
    this.stop?.();
    const interactive = !this.closest("button");
    const label = layout === "pieces" ? "Separate palette swatch pieces" : "Joined palette swatch";
    this.innerHTML = canvasFor(0, colors[0], interactive ? label : "");
    const canvas = this.firstElementChild;
    this.stop = mountModels(this, "swatches", [], {
      pose, palette: colors.map(rgb),
      loadMesh: async () => {
        try { return await geometry(parts, layout); }
        catch (error) {
          if (canvas.isConnected && this.firstElementChild === canvas) {
            this.stop?.();
            this.textContent = error.message;
            this.key = null;
          }
          throw error;
        }
      },
    });
  }

  disconnectedCallback() {
    this.stop?.();
    this.key = null;
  }
}
customElements.define("palette-swatch", PaletteSwatch);
