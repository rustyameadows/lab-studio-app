import { esc } from "./ui.js";
import { defaultColorStops } from "./surface-contours.js";
import { isRelief, rolesFor, unassignedLabel } from "./surface-weave.js";

export const colorPanel = `<section class="cad-inspector surface-colors" aria-label="Color editor" hidden>
  <div class="sc-heading"><h3>Color regions</h3><button type="button" class="secondary" data-color-done>Profile settings</button></div>
  <div class="sc-regions" role="group" aria-label="Select a color region"></div>
  <section class="sc-stops"><h4>Color boundaries</h4>
    <div class="sc-track"><div class="sc-scale" aria-hidden="true"><i></i><i></i><i></i></div>
      ${[0,1].map(i => `<input id="sc-stop-${i}" type="range" step="1" min="0" max="100" data-stop="${i}">`).join("")}
    </div>
    ${[0,1].map(i => `<div class="sc-boundary"><label for="sc-stop-${i}"></label>
      <span><input type="number" data-percent="${i}" step="1"> % · <output for="sc-stop-${i}"></output></span></div>`).join("")}
  </section>
  <section class="sc-library"><h4></h4><input type="search" class="sc-search" aria-label="Search owned filaments" placeholder="Search filaments">
    <button type="button" class="sc-inherit" data-id="0"><i aria-hidden="true"></i><span></span></button>
    <div class="sc-palette" role="group" aria-label="Owned filaments"></div>
    <p class="sc-empty" hidden></p>
  </section>

</section>`;

export function mountColorEditor(panel, profile, filaments, change) {
  const find = s => panel.querySelector(s);
  const byId = new Map(filaments.map(row => [row.id, row]));
  const history = [], future = [];
  let bindings = {...profile.bindings};
  const stops = [...(profile.color_stops || defaultColorStops)];
  const palette = find(".sc-palette"), regions = find(".sc-regions");
  const search = find(".sc-search"), inherit = find(".sc-inherit");
  const rails = [...panel.querySelectorAll("[data-stop]")];
  const empty = find(".sc-empty");
  const undo = panel.closest("form").querySelector("[data-undo-color]");
  const redo = panel.closest("form").querySelector("[data-redo-color]");
  const snapshot = () => ({bindings:{...bindings}, stops:[...stops]});
  function remember() {
    history.push(snapshot());
    if (history.length > 100) history.shift();
    future.length = 0;
  }
  function restore(from,to) {
    if (!from.length) return;
    to.push(snapshot());
    const entry = from.pop();
    bindings = entry.bindings;
    stops.splice(0,2,...entry.stops);
    change();
  }
  undo.onclick = () => restore(history,future);
  redo.onclick = () => restore(future,history);
  panel.closest("form").addEventListener("keydown",event => {
    if (panel.hidden || !(event.ctrlKey || event.metaKey) || event.altKey ||
        event.key.toLowerCase() !== "z" || event.target.matches("textarea,input:not([type=range])")) return;
    event.preventDefault();
    if (event.shiftKey) redo.click(); else undo.click();
  });
  let kind, roles = [], selected = 0;
  palette.innerHTML = filaments.map(f => `<button type="button" class="sc-spool" data-id="${f.id}" title="${esc([f.brand,f.material,f.name,f.code].filter(Boolean).join(" · "))}">
    <i style="background:${esc(f.color)}"></i><span>${esc(f.name)}</span><small>${esc([f.brand, f.material].filter(Boolean).join(" · "))}</small></button>`).join("");
  search.hidden = filaments.length <= 9;
  function filter() {
    const query = search.value.trim().toLowerCase();
    let count = 0;
    for (const button of palette.children) {
      button.hidden = !button.title.toLowerCase().includes(query);
      if (!button.hidden) count++;
    }
    empty.hidden = count > 0;
    empty.textContent = filaments.length ? "No matching filaments." : "Your filament library is empty.";
  }
  search.oninput = filter;
  search.onkeydown = event => {
    if (event.key === "Enter") event.preventDefault();
  };
  filter();
  function select(index) {
    if (!roles[index]) return;
    selected = index;
    for (const [i,button] of [...regions.children].entries())
      button.setAttribute("aria-pressed", String(i === index));
    const [key,label] = roles[index];
    find(".sc-library h4").textContent = "Filament for " + label.split(" · ")[0].toLowerCase();
    inherit.querySelector("span").textContent = unassignedLabel({kind},index);
    inherit.querySelector("i").style.backgroundColor = roles[index][2] ||
      (index ? regions.children[index-1].querySelector("i").style.backgroundColor : "#9C9B97");
    const id = bindings[key] || 0;
    for (const button of [inherit, ...palette.children])
      button.setAttribute("aria-pressed", String(Number(button.dataset.id) === id));
  }
  regions.onclick = event => {
    const button = event.target.closest("[data-region]");
    if (button) select(roles.findIndex(([key]) => key === button.dataset.region));
  };
  find(".sc-library").onclick = event => {
    const button = event.target.closest("button[data-id]");
    if (!button) return;
    const key = roles[selected][0], id = Number(button.dataset.id);
    if (id === (bindings[key] || 0)) return;
    remember();
    if (id) bindings[key] = id;
    else delete bindings[key];
    change();
  };
  for (const [i,rail] of rails.entries()) {
    let editing = false;
    const percent = find(`[data-percent="${i}"]`);
    function setStop(value) {
      const min = i ? stops[0]+1 : 1, max = i ? 99 : stops[1]-1;
      const next = Math.max(min, Math.min(max, value));
      rail.value = next;
      if (next === stops[i]) return;
      if (!editing) remember();
      editing = true;
      stops[i] = next;
      change();
    }
    rail.oninput = () => setStop(rail.valueAsNumber);
    percent.oninput = () => {
      if (percent.value && percent.validity.valid) setStop(percent.valueAsNumber);
    };
    rail.onchange = rail.onblur = percent.onchange = percent.onblur = () => {
      editing = false;
      percent.value = stops[i];
    };
  }
  function update(recipe, colors) {
    if (kind !== recipe.kind) {
      history.length = future.length = 0;
      kind = recipe.kind;
      roles = rolesFor(recipe);
      selected = 0;
      regions.innerHTML = roles.map(([key,label]) => `<button type="button" data-region="${key}">
        <i></i><span><strong>${label}</strong><small></small></span></button>`).join("");
    }
    undo.disabled = !history.length;
    redo.disabled = !future.length;
    if (!roles.length) return;
    const inks = colors || Array(3).fill("#9C9B97");
    roles.forEach(([role],i) => {
      const button = regions.children[i];
      button.querySelector("i").style.backgroundColor = inks[i];
      button.querySelector("small").textContent = bindings[role] ?
        byId.get(bindings[role])?.name || "Missing filament" : unassignedLabel(recipe,i);
    });
    find(".sc-stops").hidden = !isRelief(kind);
    if (isRelief(kind)) {
      const segments = find(".sc-scale").children;
      [stops[0], stops[1] - stops[0], 100 - stops[1]].forEach((share,i) => {
        segments[i].style.flex = share;
        segments[i].style.backgroundColor = inks[i];
      });
      rails.forEach((rail,i) => {
        const row = panel.querySelectorAll(".sc-boundary")[i];
        rail.value = stops[i];
        row.querySelector("label").textContent = roles[i+1][1] + " start";
        const label = stops[i] + "% · " + Number((stops[i]*recipe.height/100).toFixed(3)) + " mm";
        rail.setAttribute("aria-valuetext",label);
        const percent = row.querySelector("input");
        percent.setAttribute("aria-label", roles[i+1][1] + " start percentage");
        percent.min = i ? stops[0]+1 : 1;
        percent.max = i ? 99 : stops[1]-1;
        if (percent.valueAsNumber !== stops[i]) percent.value = stops[i];
        row.querySelector("output").textContent = Number((stops[i]*recipe.height/100).toFixed(3)) + " mm";
      });
    }
    select(selected);
  }
  return { update, select, stops,
    bindingsFor: kind => Object.fromEntries(rolesFor({kind}).filter(([key]) => bindings[key]).map(([key]) => [key,bindings[key]])),
  };
}
