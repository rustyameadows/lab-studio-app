import {
  bandsOf,
  containingBand,
  applySequences,
  writeSequences,
} from "./design-bands.js";
import { esc, modal, q } from "./ui.js";

function currentSequence(doc, band, library) {
  const saved = doc.band_repeats?.[band.index];
  if (saved?.length) return saved.slice();
  const colors = doc.regions
    .slice(band.start, band.start + band.count)
    .map((r) => r.filament)
    .filter((id) => library.has(id));
  for (let size = 1; size < colors.length; size++) {
    if (colors.every((id, i) => id === colors[i % size]))
      return colors.slice(0, size);
  }
  return colors;
}

export function editColorRepeat(
  doc,
  active,
  filaments,
  palettes,
  preview,
  commit,
) {
  const bands = bandsOf(doc),
    band = containingBand(bands, active);
  const library = new Map(filaments.map((f) => [f.id, f]));
  let scope = band.index,
    sequence = currentSequence(doc, band, library);
  let replace = false;
  modal(
    "Repeat colors",
    `<div class="dialog-body design-repeat">
    ${
      bands.length > 1
        ? `<label class="field">Apply to<select id="repeat-scope">
      ${bands.map((b) => `<option value="${b.index}" ${b.index === scope ? "selected" : ""}>Band ${b.index + 1} · ${b.count} ${b.count === 1 ? "sector" : "sectors"}</option>`).join("")}
      <option value="-1">All bands</option></select></label>`
        : ""
    }
    <div class="repeat-sequence-head"><h3>Filament sequence</h3><div><button class="text-action" id="clear-repeat">Clear</button><button type="button" id="rotate-repeat" class="text-action">Rotate one step</button></div></div>
    <ol id="repeat-steps"></ol>
    <div class="repeat-sources"><label>Add filament<color-select><select id="repeat-add"><option value="">Choose filament</option>${filaments.map((f) => `<option value="${f.id}">${esc([f.name, f.brand, f.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></color-select></label>
    ${palettes.length ? `<label>Use palette<color-select><select id="repeat-palette"><option value="">Choose palette</option>${palettes.map((p) => `<option value="${p.id}" data-colors="${esc(p.members.map(m => library.get(m.spool_id)?.color).filter(Boolean).join(" "))}">${esc(p.name)}</option>`).join("")}</select></color-select></label>` : ""}</div>
    <label class="repeat-replace" hidden><input type="checkbox" id="repeat-replace"> Replace pattern and surface colors</label>
    <div class="repeat-proof" aria-label="Sector colors"></div>
    ${filaments.length ? "" : "<p>Add a filament to your library to build a sequence.</p>"}
    </div><div class="dialog-foot"><button class="secondary" id="cancel-repeat">Cancel</button><button class="primary" id="apply-repeat">Apply repeat</button></div>`,
  );
  const dialog = q("#dialog"),
    body = q(".design-repeat"),
    steps = q("#repeat-steps");
  const add = q("#repeat-add"),
    palette = q("#repeat-palette");
  const selected = () => (scope < 0 ? bands : [bands[scope]]);
  function draft() {
    const regions = doc.regions.map((r) => ({ ...r }));
    const sequences = bands.map((b) => doc.band_repeats?.[b.index] || []);
    for (const b of selected()) {
      sequences[b.index] = sequence.slice();
      if (replace && sequence.length) {
        for (let i = 0; i < b.count; i++) {
          const r = regions[b.start + i];
          r.pattern = "";
          r.surface_inks = false;
        }
      }
    }
    const copy = { ...doc, regions };
    writeSequences(copy, sequences);
    applySequences(copy);
    return { copy, sequences };
  }
  function render() {
    const targets = selected();
    const { copy } = draft();
    const ownColors = targets.some((b) =>
      doc.regions
        .slice(b.start, b.start + b.count)
        .some((r) => r.pattern || r.surface_inks),
    );
    q(".repeat-replace", body).hidden = !ownColors;
    q("#clear-repeat").disabled = !sequence.length;
    q("#rotate-repeat").disabled = sequence.length < 2;
    add.disabled = sequence.length >= 48 || !filaments.length;
    q("#apply-repeat").disabled =
      !sequence.length &&
      !targets.some((b) => doc.band_repeats?.[b.index]?.length);
    q("#apply-repeat").textContent = sequence.length
      ? "Apply repeat"
      : "Remove repeat";
    steps.innerHTML = sequence
      .map((id, i) => {
        return `<li><span class="repeat-number">${i + 1}</span><color-select><select aria-label="Filament at step ${i + 1}" data-step="${i}">${filaments.map((item) => `<option value="${item.id}" ${id === item.id ? "selected" : ""}>${esc([item.name, item.brand, item.material].filter(Boolean).join(" · "))}</option>`).join("")}</select></color-select><button type="button" data-remove="${i}" aria-label="Remove step ${i + 1}">×</button></li>`;
      })
      .join("");
    q(".repeat-proof", body).innerHTML = targets
      .map(
        (b) =>
          `<div><span>Band ${b.index + 1} · ${b.count}</span><span class="repeat-strip">${copy.regions
            .slice(b.start, b.start + b.count)
            .map((r, i) => {
              const color = library.get(
                copy.pattern_specs?.[r.pattern]?.palette?.[0] ?? r.filament,
              );
              return `<i style="--chip:${esc(color?.color || "#c4c0b8")}" title="Sector ${i + 1} · ${esc(color?.name || "Unassigned")}"></i>`;
            })
            .join("")}</span></div>`,
      )
      .join("");
    preview(copy);
  }
  steps.onchange = (e) => {
    if (!e.target.matches("[data-step]")) return;
    const index = +e.target.dataset.step;
    sequence[index] = +e.target.value;
    render();
    q(`[data-step="${index}"]`, steps).focus();
  };
  steps.onclick = (e) => {
    const button = e.target.closest("[data-remove]");
    if (!button) return;
    const i = +button.dataset.remove;
    sequence.splice(i, 1);
    render();
    (
      q(`[data-remove="${Math.min(i, sequence.length - 1)}"]`, steps) || add
    ).focus();
  };
  if (q("#repeat-scope"))
    q("#repeat-scope").onchange = (e) => {
      scope = +e.target.value;
      // Carry the sequence to the new target for application.
      render();
    };
  q("#repeat-replace").onchange = (e) => {
    replace = e.target.checked;
    render();
  };
  q("#clear-repeat").onclick = () => {
    sequence = [];
    render();
    add.focus();
  };
  q("#rotate-repeat").onclick = () => {
    sequence.push(sequence.shift());
    render();
  };
  add.onchange = () => {
    if (add.value) {
      sequence.push(+add.value);
      add.value = "";
      render();
    }
  };
  if (palette)
    palette.onchange = () => {
      const p = palettes.find((p) => p.id === +palette.value);
      if (p)
        sequence = p.members
          .map((m) => m.spool_id)
          .filter((id) => library.has(id))
          .slice(0, 48);
      palette.value = "";
      render();
    };
  const clear = () => preview(null);
  dialog.addEventListener("close", clear, { once: true });
  q("#cancel-repeat").onclick = () => dialog.close();
  q("#apply-repeat").onclick = () => {
    const { copy, sequences } = draft();
    // Disarm cancellation before committing the preview as one undoable edit.
    dialog.removeEventListener("close", clear);
    clear();
    commit(sequences, copy.regions);
    dialog.close();
  };
  render();
}
