import { bandsOf } from "./design-bands.js";
import { esc } from "./ui.js";

const groove = 27.2 / 39;
const title = side => side === "front" ? "Front" : "Back";
export const defaultChipInlay = filament => ({filament, layers:3, diameter_ratio:groove});

function layerCapacity(height, layer, ratio) {
  const slope = Math.min(1, Math.max(0, (ratio * 19.5 - 13.6) / 0.3));
  return Math.floor((height * (1 - .25 * slope) + .000001) / layer);
}

function availableLayers(height, layer, ratio, opposite) {
  const full = layerCapacity(height, layer, ratio);
  if (!opposite) return full;
  const overlap = Math.min(ratio, opposite.diameter_ratio);
  return Math.max(0, Math.min(full, layerCapacity(height, layer, overlap) - opposite.layers));
}

export function inlaysFit(doc, height, layer) {
  const {front, back} = doc.face_inlays || {};
  return [front, back].every((f, i) => !f || f.layers <= availableLayers(height, layer, f.diameter_ratio, i ? front : back));
}

export function chipFaceAt(doc, region, [x, y, centeredZ]) {
  if (doc.form !== "poker-chip") return null;
  if (region === -1) return "front";
  if (region === -2) return "back";
  const z = centeredZ + doc.height / 2;
  const side = z >= doc.height * 2.8 / 3.2 - 0.0001 ? "front" : z <= doc.height * 0.4 / 3.2 + 0.0001 ? "back" : null;
  const ratio = doc.face_inlays?.[side]?.diameter_ratio ?? groove;
  return side && Math.hypot(x, y) <= ratio * doc.width / 2 ? side : null;
}

export function editChipFace(pane, doc, side, filaments, change, selectFace) {
  const other = side === "front" ? "back" : "front";
  const all = doc.face_inlays || {};
  const face = all[side];
  const available = availableLayers(doc.height, doc.layer, face?.diameter_ratio ?? groove, all[other]);
  const mm = ratio => +(ratio * doc.width).toFixed(3);
  const bands = bandsOf(doc);
  const band = side === "back" ? bands[0] : bands.at(-1);
  const library = new Map(filaments.map(f => [f.id, f.color]));
  const sectorColors = doc.regions.slice(band.start, band.start + band.count).flatMap(r =>
    (doc.pattern_specs?.[r.pattern]?.palette || [(r.surface_inks && r.surface_settings?.bindings?.ground) || r.filament])
      .map(id => library.get(id) || "#C4C0B8"));
  const pick = id => pane.querySelector("#" + id);
  pane.innerHTML = `<section><button type="button" id="face-back" class="text-action">← Regions</button>
    <h3>${title(side)} center <button type="button" class="text-action" id="face-switch">${title(other)} center</button></h3>
    <label>Filament<color-select><select id="face-filament"><option value="" data-colors="${esc(sectorColors.join(" "))}">Inherit sectors</option><option value="0" ${face?.filament === 0 ? "selected" : ""}>Unassigned</option>${filaments.map(f => `<option value="${f.id}" ${face?.filament === f.id ? "selected" : ""}>${esc([f.name,f.brand,f.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></color-select></label>
    ${face ? `<div class="design-pair"><label>Diameter · mm<input id="face-diameter" type="number" step="any" min="${doc.width*.05}" max="${doc.width*.95}" value="${mm(face.diameter_ratio)}"></label>
    <label>Depth · layers<input id="face-layers" type="number" step="1" min="1" max="${available}" value="${face.layers}"></label></div>
    <div class="design-adjust-row"><button type="button" class="text-action" id="face-groove">Fit to groove</button><small>${+(face.layers * doc.layer).toFixed(3)} mm deep</small></div>
    <button type="button" class="secondary" id="face-copy" ${face.layers > availableLayers(doc.height, doc.layer, face.diameter_ratio, face) ? "disabled" : ""}>Apply to ${other} center</button>` : available ? "" : "<small>The opposite inlay uses the full thickness.</small>"}
    </section>`;
  function put(which, value) {
    change(() => {
      doc.face_inlays = {...doc.face_inlays};
      if (value) doc.face_inlays[which] = value;
      else delete doc.face_inlays[which];
      if (!Object.keys(doc.face_inlays).length) delete doc.face_inlays;
    });
  }
  pick("face-back").onclick = () => selectFace(null);
  pick("face-switch").onclick = () => selectFace(other);
  const select = pick("face-filament");
  select.disabled = !available && !face;
  select.onchange = () => put(side, select.value ? {...(face || {diameter_ratio:groove, layers:Math.min(3,available)}), filament:+select.value} : null);
  if (!face) return;
  for (const [id, update] of [["face-diameter", n => ({diameter_ratio:n/doc.width})], ["face-layers", n => ({layers:n})]]) {
    const input = pick(id);
    input.oninput = () => input.setCustomValidity("");
    input.onchange = () => {
      if (!Number.isFinite(input.valueAsNumber) || !input.reportValidity()) return;
      const next = {...face, ...update(input.valueAsNumber)};
      if (next.layers > availableLayers(doc.height, doc.layer, next.diameter_ratio, all[other])) {
        input.setCustomValidity("Reduce the inlay depth to fit across the groove.");
        input.reportValidity();
        return;
      }
      put(side, next);
    };
  }
  pick("face-groove").onclick = () => put(side, {...face, diameter_ratio:groove});
  pick("face-copy").onclick = () => put(other, {...face});
}
