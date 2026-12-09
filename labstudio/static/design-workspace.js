import { icon } from "./ui.js";

export const brandLockup = `<div class="design-brand" aria-label="LAB Studio" role="img">
  <span class="design-brand-mark" aria-hidden="true"><img src="/lab-seal.svg" alt=""><img src="/lab-word.svg" alt=""></span>
  <span aria-hidden="true">Studio</span></div>`;

function tool(id, glyph, label, visible = true, extra = "") {
  return `<button type="button" id="${id}" aria-label="${label}" title="${label}" ${extra}>${icon(glyph, 19)}${visible ? `<span>${label}</span>` : ""}</button>`;
}

export const designDock = `<nav class="design-dock" aria-label="Design tools">
  <div class="dock-scroll">
    <div class="dock-group design-files" role="group" aria-label="Libraries">
      ${tool("object-library", "design", "Reference forms", false)}
      ${tool("saved-designs", "savedDesigns", "Saved designs", false)}
      ${tool("design-explore", "explore", "Explore design variations", false, "hidden")}
    </div>
    <div class="dock-group dock-edit" role="group" aria-label="Editing tools">
      ${tool("tool-select", "select", "Select", true, 'aria-pressed="true"')}
      ${tool("tool-bands", "bands", "Bands", true, 'aria-pressed="false"')}
      ${tool("tool-brush", "brush", "Paint")}
      ${tool("tool-lasso", "lasso", "Lasso")}
      ${tool("tool-fill", "fill", "Fill")}
      ${tool("tool-stamp", "stamp", "Stamp")}
    </div>
    <div class="dock-group" role="group" aria-label="Dimensions">
      ${tool("tool-scale", "scale", "Scale", true, 'aria-pressed="false"')}
      ${tool("design-measure-toggle", "measure", "Measure", true, 'aria-pressed="false"')}
    </div>
  </div>
  <button type="button" id="design-collection" class="design-collection-trigger" title="Collections" aria-label="Collections">${icon("collection", 18)}<span>Collections</span></button>
</nav>`;

export function bindDesignTools(workspace, actions) {
  const get = (id) => workspace.querySelector("#" + id);
  let mode = "select";
  function sync() {
    const parts = actions.current().layout === "parts";
    const bands = get("tool-bands");
    const label = parts ? "Parts" : "Bands";
    bands.querySelector("span").textContent = label;
    bands.setAttribute("aria-label", label);
    bands.title = label;
    const active = actions.stampActive() ? "stamp" : mode;
    for (const tool of ["select", "bands", "scale", "brush", "lasso", "fill", "stamp"])
      get("tool-" + tool).setAttribute("aria-pressed", String(active === tool));
    workspace.dataset.designTool = active;
  }
  function select(tool) {
    // Let the slice painter handle a pending stroke before switching workspaces.
    if (workspace.hasAttribute("data-slicing")) {
      get("design-slice").click();
      if (workspace.hasAttribute("data-slicing")) return false;
    }
    const painting = ["brush", "lasso", "fill"].includes(tool);
    if (!painting && !actions.finishPaint()) return false;
    mode = tool;
    sync();
    if (painting) {
      actions.paint(tool);
      return true;
    }
    actions.resetInspector();
    workspace.querySelector("#design-inspector").scrollTop = 0;
    return true;
  }
  for (const name of ["select", "bands", "scale"])
    get("tool-" + name).onclick = () => select(mode === name ? "select" : name);
  for (const name of ["brush", "lasso", "fill"])
    get("tool-" + name).onclick = () => select(name);
  get("tool-stamp").onclick = () => {
    if (!actions.stampActive() && select("select")) actions.stamp();
  };
  return { select, sync, indicate(tool) { mode = tool; sync(); } };
}
