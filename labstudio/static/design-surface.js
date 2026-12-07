import { esc } from "./ui.js";
import { reliefParameters } from "./surface-parameters.js";
import { defaultColorStops } from "./surface-contours.js";
import { isRelief, rolesFor } from "./surface-weave.js";

const has = (obj) => Object.keys(obj).length > 0;

// Return a new region so live slider previews and neighboring sectors cannot
// mutate the saved assignment. Only differences from the pinned profile persist.
function adjusted(region, profile, key, value) {
  const next = { ...region };
  const settings = { ...region.surface_settings };
  const base = profile[key] ?? (key === "color_stops" ? defaultColorStops : undefined);
  if (JSON.stringify(value) === JSON.stringify(base)) delete settings[key];
  else settings[key] = value;
  if (has(settings)) next.surface_settings = settings;
  else delete next.surface_settings;
  return next;
}

function setInk(region, profile, role, id) {
  const bindings = { ...region.surface_settings?.bindings };
  const saved = profile.bindings || {};
  // Starting from a single filament keeps dormant saved accents switched off.
  if (!region.surface_inks) {
    for (const [other] of rolesFor(profile)) {
      if (other !== "ground" && saved[other]) bindings[other] = 0;
      else delete bindings[other];
    }
  }
  const fallback = role === "ground" ? 0 : (saved[role] || 0);
  if (id === fallback) delete bindings[role];
  else bindings[role] = id;
  const next = { ...region, surface_inks: true, surface_settings: { ...region.surface_settings } };
  if (has(bindings)) next.surface_settings.bindings = bindings;
  else delete next.surface_settings.bindings;
  if (!has(next.surface_settings)) delete next.surface_settings;
  return next;
}

export function editRegionSurface(pane, profile, region, filaments, context, { commit, back }) {
  const settings = region.surface_settings || {};
  const effective = { ...profile, ...settings };
  let stops = effective.color_stops || defaultColorStops;
  const sliders = [];
  function control(key, label, unit, min, max, step, value, integer = false) {
    sliders.push(key);
    const id = "design-surf-" + key;
    return `<div class="design-surface-control">
      <label for="${id}">${esc(label)}</label>
      <span><input id="${id}" type="number" min="${min}" max="${max}" step="${integer ? 1 : 0.001}" value="${value}" required><small>${unit}</small></span>
      <input type="range" id="${id}-range" aria-label="${esc(label)} slider" min="${min}" max="${max}" step="${step}" value="${value}"></div>`;
  }
  const dimensions = reliefParameters.filter(({key}) => key !== "band_width" || profile.kind === "weave")
    .map(p => control(p.key, p.key === "pitch" ? "Spacing" : p.label, p.unit, p.min, p.max, p.step, effective[p.key])).join("");
  const roles = rolesFor(profile);
  const library = new Map(filaments.map(f => [f.id, f]));
  const baseColor = library.get(region.filament)?.color || "#C4C0B8";
  const colors = {ground: baseColor};
  const rows = roles.map(([role, label], i) => {
    const binding = role === "ground" ? settings.bindings?.ground
      : (settings.bindings?.[role] ?? profile.bindings?.[role]);
    const selected = region.surface_inks ? (binding || 0) : 0;
    const parent = role === "crest" ? "relief" : "ground";
    const inherited = i === 0 ? baseColor : colors[parent];
    colors[role] = library.get(selected)?.color || inherited;
    const inherit = i === 0 ? (library.has(region.filament) ? "Region · " + library.get(region.filament).name : "Region filament") : "Same as " + roles.find(([r]) => r === parent)[1].toLowerCase();
    return `<label class="design-ink-row">${esc(label)}<color-select><select id="design-ink-${role}"><option value="0" data-colors="${esc(inherited)}">${esc(inherit)}</option>
      ${selected && !library.has(selected) ? `<option selected value="${selected}">Missing filament</option>` : ""}
      ${filaments.map(f => `<option value="${f.id}" ${selected === f.id ? "selected" : ""}>${esc([f.name,f.brand,f.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></color-select></label>`;
  }).join("");
  const contour = isRelief(profile.kind) && !region.pattern && region.surface_inks &&
    ["relief","crest"].some(role => (settings.bindings?.[role] ?? profile.bindings?.[role]) > 0);
  const customized = () => has(region.surface_settings || {}) || (!region.pattern && !!region.surface_inks !== has(profile.bindings || {}));
  pane.innerHTML = `<section class="design-surface-head">
    <button type="button" id="design-surface-back" class="text-action">← ${esc(context)}</button>
    <h3>${esc(profile.name)}</h3></section>
    <section class="design-surface-shape" aria-label="Surface geometry">${dimensions}
    ${profile.kind === "stipple" ? `<label class="design-seed">Pattern seed<input type="number" id="design-surf-seed" min="0" max="65535" step="1" required value="${effective.seed}"></label>` : ""}</section>
    <section class="design-surface-inks"><h3>Filaments</h3>${region.pattern ?
      '<p>The print pattern supplies this region’s colors.</p><button id="design-use-inks" class="text-action">Use surface colors</button>' : rows}
    </section>${contour ? `<section class="design-surface-shape"><h3>Color boundaries<span>% of relief</span></h3>${control("stop0", roles[1][1]+" start", "%", 1, stops[1]-1, 1, stops[0], true)}${control("stop1", roles[2][1]+" start", "%", stops[0]+1, 99, 1, stops[1], true)}</section>` : ""}
    <button class="text-action design-surface-reset" id="design-reset-surface" ${customized() ? "" : "hidden"}>Reset to library settings</button>`;
  pane.querySelector("#design-surface-back").onclick = back;
  function setting(key, value) {
    if (key === "stop0" || key === "stop1") {
      const next = [...stops];
      next[key === "stop0" ? 0 : 1] = value;
      return adjusted(region, profile, "color_stops", next);
    }
    return adjusted(region, profile, key, value);
  }
  sliders.forEach(key => {
    const input = pane.querySelector("#design-surf-" + key);
    const range = pane.querySelector("#design-surf-" + key + "-range");
    const wire = (field, peer) => {
      let gesture;
      function update() {
        if (!field.validity.valid || !pane.contains(field)) return;
        peer.value = field.value;
        region = setting(key, field.valueAsNumber);
        gesture ??= {};
        commit(region, true, gesture);
        restore.hidden = !customized();
        if (key.startsWith("stop")) {
          stops = region.surface_settings?.color_stops || profile.color_stops || defaultColorStops;
          for (const suffix of ["", "-range"]) {
            pane.querySelector("#design-surf-stop0"+suffix).max = stops[1] - 1;
            pane.querySelector("#design-surf-stop1"+suffix).min = stops[0] + 1;
          }
        }
      }
      field.oninput = update;
      field.onchange = () => { gesture = null; };
      field.onblur = () => {
        gesture = null;
        if (!field.validity.valid) {
          const current = key === "stop0" ? stops[0] : key === "stop1" ? stops[1] : (region.surface_settings?.[key] ?? profile[key]);
          field.value = peer.value = current;
        }
      };
    };
    wire(input, range); wire(range, input);
  });
  const seed = pane.querySelector("#design-surf-seed");
  if (seed) seed.onchange = () => {
    if (seed.reportValidity()) commit(setting("seed", seed.valueAsNumber));
  };
  for (const [role] of roles) {
    const select = pane.querySelector("#design-ink-" + role);
    if (select) select.onchange = () => commit(setInk(region, profile, role, +select.value));
  }
  const use = pane.querySelector("#design-use-inks");
  if (use) use.onclick = () => commit({...region, pattern:"", surface_inks:true});
  const restore = pane.querySelector("#design-reset-surface");
  if (restore) restore.onclick = () => {
    const next = {...region, surface_inks: !region.pattern && has(profile.bindings || {})};
    delete next.surface_settings;
    if (next.surface_inks && library.has(profile.bindings.ground)) next.filament = profile.bindings.ground;
    commit(next);
  };
}
