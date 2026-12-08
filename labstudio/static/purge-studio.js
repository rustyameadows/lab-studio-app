import { esc, q } from "./ui.js";

function totals(meta) {
  const { use, changes } = meta.breakdown;
  const bead = use.bead?.grams, wiped = use.recovery_wipe?.grams;
  return {
    total: meta.channels.every(c => Number.isFinite(c.grams)) ? meta.channels.reduce((sum, c) => sum + c.grams, 0) : null,
    chute: use.purge?.grams, tower: use.tower?.grams,
    bead: meta.has_bead ? bead : 0,
    recovered: meta.has_bead ? wiped : 0,
    clean: meta.has_bead ? (Number.isFinite(bead) && Number.isFinite(wiped) ? Math.max(0, bead - wiped) : null) : 0,
    seconds: meta.seconds, changes,
  };
}

function grams(value) {
  return Number.isFinite(value) ? value.toFixed(2) + " g" : "—";
}

function comparison(stock, result, time) {
  const net = stock.total - result.total;
  const known = Number.isFinite(stock.total) && Number.isFinite(result.total);
  const rows = [
    ["Total filament", "total", grams], ["Chute flush", "chute", grams], ["Prime tower", "tower", grams],
    ["Bead · purge paths", "recovered", grams], ["Bead · other paths", "clean", grams],
    ["Print time", "seconds", time], ["Tool changes", "changes", v => v ?? "—"],
  ];
  return `<h4>Slice comparison</h4><table class="slice-material"><thead><tr><th>Estimate</th><th>Stock</th><th>Study</th></tr></thead><tbody>${
    rows.map(([label, key, format]) => `<tr><th scope="row">${label}</th><td>${format(stock[key])}</td><td>${format(result[key])}</td></tr>`).join("")
  }</tbody></table><p class="purge-net">${known ? (Math.abs(net) < .005 ? "Same total filament" : grams(Math.abs(net)) + (net > 0 ? " less filament overall" : " more filament overall")) : "Total filament unavailable"}</p>`;
}

export const purgeInspector = `<details class="purge-studio" hidden><summary>Purge Studio</summary>
  <p class="purge-unavailable" hidden>Choose a multicolor PLA design with a prime tower to compare purge settings.</p>
  <form><label class="field">Flush volume · % of profile<input name="percent" type="number" value="100" step="1" min="0" max="100" required></label>
  <details class="purge-pairs"><summary>Directional overrides</summary><div></div></details>
  <label class="purge-check"><input name="bead" type="checkbox"> Add recovery bead</label>
  <div class="purge-size" hidden><label class="field">Height · mm<input name="height" type="number" step="any"></label>
    <label class="field">Diameter · mm<input name="diameter" type="number" step=".1" min="8" max="32" value="16"></label></div>
  <p class="purge-hint">Lower flush volumes can carry the previous color into the next region. The printer profile controls priming.</p>
  <div class="purge-actions"><button type="submit" class="secondary">Slice study</button><button type="button" class="text-button" data-stock hidden>Restore stock</button></div></form>
  <p class="purge-draft" role="status" hidden>Slice the study to apply your edits.</p>
  <div class="purge-compare" role="status"></div>
  <label class="field purge-jump" hidden>Inspect a filament change<select aria-label="Inspect a filament change"></select></label>
</details>`;

export function purgeStudio(root, rebuild, time, jump) {
  const form = q("form", root), fields = form.elements;
  const stockButton = q("[data-stock]", root);
  let key, stock, applied, previousMeta;
  const changeList = q(".purge-jump select", root);
  changeList.onchange = () => { if (changeList.value !== "") jump(Number(changeList.value)); };
  function options(source) {
    return key === source && applied ? {purge_plan: applied} : {};
  }
  function beadHeight() {
    q(".purge-size", form).hidden = !fields.bead.checked;
    fields.diameter.disabled = !fields.bead.checked;
    fields.diameter.required = fields.bead.checked;
    fields.height.disabled = !fields.bead.checked;
    fields.height.required = fields.bead.checked;
  }
  form.oninput = () => { q(".purge-draft", root).hidden = false; };
  fields.bead.onchange = beadHeight;
  function reset() {
    applied = null;
    form.reset();
    beadHeight();
    stockButton.hidden = true;
    q(".purge-draft", root).hidden = true;
    q(".purge-compare", root).replaceChildren();
  }
  stockButton.onclick = () => { reset(); rebuild(); };
  form.onsubmit = event => {
    event.preventDefault();
    const pairs = {};
    for (const field of form.querySelectorAll("[data-pair]"))
      if (field.value !== "") pairs[field.dataset.pair] = field.valueAsNumber;
    applied = {percent: fields.percent.valueAsNumber, pairs,
      bead_height: fields.bead.checked ? fields.height.valueAsNumber : null,
      bead_diameter: fields.bead.checked ? fields.diameter.valueAsNumber : null};
    q(".purge-draft", root).hidden = true;
    stockButton.hidden = false;
    rebuild();
  };
  function show(meta, source, height) {
    if (source !== key) {
      reset();
      key = source;
      stock = null;
    }
    root.hidden = false;
    form.hidden = !meta.purge_matrix;
    q(".purge-unavailable", root).hidden = !form.hidden;
    if (previousMeta !== meta) {
      previousMeta = meta;
      const names = new Map(meta.channels.map(c => [c.id, c.name || "Filament " + c.id]));
      const events = meta.layers.flatMap((l, i) => (l.changes || []).map(e =>
        `<option value="${i}">L${i + 1} · ${esc(names.get(e.from))} → ${esc(names.get(e.to))} · ${e.flush_mm.toFixed(1)} mm flush</option>`));
      changeList.innerHTML = '<option value="">Select a layer…</option>' + events.join("");
      changeList.parentElement.hidden = !events.length;
    }
    if (form.hidden) return;
    if (!applied) {
      if (!stock) {
        const slots = meta.channels, pairs = q(".purge-pairs div", root);
        pairs.innerHTML = slots.flatMap(from => slots.filter(to => from.id !== to.id).map(to => {
          const label = c => `<i aria-hidden="true" style="background:${esc(c.color)}"></i>${esc(c.name || "Filament " + c.id)}`;
          const base = meta.purge_matrix[(from.id - 1) * Math.sqrt(meta.purge_matrix.length) + to.id - 1];
          return `<label><span>${label(from)} → ${label(to)}<small>${base} mm³ at profile setting</small></span>
            <input data-pair="${from.id}>${to.id}" type="number" min="0" max="100" step="1" placeholder="Inherit" aria-label="${esc(from.name || from.id)} to ${esc(to.name || to.id)} flush percent"></label>`;
        })).join("");
        const last = meta.layers.filter(l => l.changes?.length).at(-1);
        fields.height.min = Math.min(height, meta.layers[0].z);
        fields.height.max = height;
        fields.height.defaultValue = Math.min(height, last?.z ?? height);
        beadHeight();
      }
      stock = totals(meta);
    }
    q(".purge-compare", root).innerHTML = applied && stock ? comparison(stock, totals(meta), time) : "";
    q("button[type=submit]", root).disabled = false;
  }
  return {
    options, show,
    pending(source) {
      if (source !== key) root.hidden = true;
      q("button[type=submit]", root).disabled = true;
      q(".purge-compare", root).replaceChildren();
    },
    failed() { q("button[type=submit]", root).disabled = false; },
  };
}
