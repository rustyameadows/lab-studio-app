import { esc } from "./ui.js";

const groove = 27.2 / 39;
const title = side => side === "front" ? "Front" : "Back";
const maxLayers = (height, layer) => Math.floor((height * 2.8 / 3.2 + 0.000001) / layer);

export function inlaysFit(doc, height, layer) {
  const used = Object.values(doc.face_inlays || {}).reduce((sum, f) => sum + f.layers, 0);
  return used <= maxLayers(height, layer);
}

export function chipFaceAt(doc, region, [x, y, centeredZ]) {
  if (doc.form !== "poker-chip") return null;
  if (region === -1) return "front";
  if (region === -2) return "back";
  const z = centeredZ + doc.height / 2;
  const side = z >= doc.height * 2.8 / 3.2 - 0.0001 ? "front" : z <= 0.0001 ? "back" : null;
  const ratio = doc.face_inlays?.[side]?.diameter_ratio ?? groove;
  return side && Math.hypot(x, y) <= ratio * doc.width / 2 ? side : null;
}

export function editChipFace(pane, doc, side, filaments, change, selectFace) {
  const other = side === "front" ? "back" : "front";
  const all = doc.face_inlays || {};
  const face = all[side];
  const total = maxLayers(doc.height, doc.layer);
  const available = total - (all[other]?.layers || 0);
  const mm = ratio => +(ratio * doc.width).toFixed(3);
  const pick = id => pane.querySelector("#" + id);
  pane.innerHTML = `<section><button type="button" id="face-back" class="text-action">← Regions</button>
    <h3>${title(side)} center <button type="button" class="text-action" id="face-switch">${title(other)} center</button></h3>
    <label>Filament<select id="face-filament"><option value="">Inherit sectors</option>${filaments.map(f => `<option value="${f.id}" ${face?.filament === f.id ? "selected" : ""}>${esc([f.name,f.brand,f.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></label>
    ${face ? `<div class="design-pair"><label>Diameter · mm<input id="face-diameter" type="number" step="any" min="${doc.width*.05}" max="${doc.width*.95}" value="${mm(face.diameter_ratio)}"></label>
    <label>Depth · layers<input id="face-layers" type="number" step="1" min="1" max="${available}" value="${face.layers}"></label></div>
    <div class="design-adjust-row"><button type="button" class="text-action" id="face-groove">Fit to groove</button><small>${+(face.layers * doc.layer).toFixed(3)} mm deep</small></div>
    <button type="button" class="secondary" id="face-copy" ${face.layers*2 > total ? "disabled" : ""}>Apply to ${other} center</button>` : available ? "" : "<small>The opposite inlay uses the full thickness.</small>"}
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
    input.onchange = () => {
      if (Number.isFinite(input.valueAsNumber) && input.reportValidity()) put(side, {...face, ...update(input.valueAsNumber)});
    };
  }
  pick("face-groove").onclick = () => put(side, {...face, diameter_ratio:groove});
  pick("face-copy").onclick = () => put(other, {...face});
}
