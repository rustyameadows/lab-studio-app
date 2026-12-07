import "./palette-swatch.js";
import { profileChoice, profileRequest } from "./print-profiles.js";
import { download } from "./download.js";
import {
  api,
  esc,
  header,
  icon,
  idLabel,
  modal,
  notice,
  q,
} from "./ui.js";

const defaultLayout = focus => focus === "Material" ? "pieces" : "chip";

export function showPalettes(state, addSpool, openLatest, reload) {
  const rows = state.palettes,
    available = state.filaments.length >= 2;
  q("#main").innerHTML =
    header(
      "Palettes",
      `<button class="primary" id="new-palette">${available ? "New palette" : "Add filament"}</button>`,
    ) +
    (rows.length
      ? '<div class="palette-list">' + rows.map(r =>
          `<button class="palette-card" data-id="${r.id}"><palette-swatch aria-hidden="true"></palette-swatch>
            <span class="palette-info"><b>${esc(r.name)}</b><small>${esc(r.focus)}</small></span>
            <span class="palette-colors">${esc(r.members.map(m => r.focus === "Material" ? [m.material, m.name].join(" · ") : m.name).join(" / "))}</span>
          </button>`).join("") + "</div>"
      : `<p class="queue-empty">${available ? "No palettes yet." : "Add two filaments to create a palette."}</p>`);
  q("#new-palette").onclick = () =>
    available ? editPalette(state, null, reload) : addSpool();
  document.querySelectorAll(".palette-card").forEach((button, index) => {
    const palette = rows[index];
    q("palette-swatch", button).show(palette.members, defaultLayout(palette.focus));
    button.onclick = () => openLatest(button, "palettes", row => inspectPalette(state, row, reload));
  });
}
function inspectPalette(state, row, reload) {
  const total = row.members.reduce((sum, m) => sum + m.parts, 0);
  modal(row.name, `<div class="dialog-body palette-preview">
    <palette-swatch></palette-swatch>
    <div class="palette-settings"><label class="field"><span>Swatch layout</span><select aria-label="Swatch layout" id="palette-layout"><option value="chip">Joined chip</option>
    <option value="pieces" ${row.focus === "Material" ? "selected" : ""}>Separate pieces</option></select></label>
    <div class="palette-profile">${profileChoice(state.preferences)}</div></div>
    <ul class="palette-recipe">${row.members.map(m => `<li><i class="recipe-color" style="background:${esc(m.color)}" aria-hidden="true"></i><div><b>${esc(m.name)}</b><small>${esc([m.material, m.role].filter(Boolean).join(" · "))}</small></div>
      <span>${m.parts}/${total}</span><small data-load="${m.spool_id}"></small></li>`).join("")}</ul>
    ${row.notes ? `<p>${esc(row.notes)}</p>` : ""}
    <p class="error" role="alert"></p></div>
    <div class="dialog-foot"><button class="secondary" id="edit-palette">Edit palette</button><div class="bench-actions">
    <button class="secondary" id="palette-slicer" hidden>Open in slicer</button>
    <button class="primary" id="make-palette">Download 3MF</button></div></div>`);
  const root = q(".palette-preview"), error = q(".error", root);
  const layout = q("#palette-layout", root);
  const preview = q("palette-swatch", root);
  const showLayout = () => preview.show(row.members, layout.value);
  layout.onchange = showLayout;
  showLayout();
  const profileBox = q(".palette-profile", root);
  const outputButton = q("#make-palette");
  outputButton.disabled = true;
  api("process-presets").then(r => r.json()).then(choices => {
    const available = ["P2S","P1S"].filter(m => choices.machines[m]?.length);
    const preferred = available.find(m => state.devices.some(d => d.model === m)) || available[0] || "";
    profileBox.innerHTML = profileChoice(state.preferences, preferred, available);
  }).catch(() => {}).finally(() => {outputButton.disabled = false;});
  const request = () => ({palette_id:row.id, version:row.version, layout:layout.value, ...profileRequest(root,state.preferences)});
  q("#edit-palette").onclick = () => editPalette(state, row, reload);
  q("#make-palette").onclick = e => download(e.currentTarget, "palette", request(), "palette.3mf", error);
  const open = q("#palette-slicer");
  api("slicer").then(r => r.json()).then(s => {open.hidden = !s.name;}).catch(() => {});
  open.onclick = async () => {
    open.disabled = true;
    try { const result = await (await api("slicer", "POST", {kind:"palette", ...request()})).json(); notice("Opened in " + result.name + "."); }
    catch (e) { error.textContent = e.message; } finally { open.disabled = false; }
  };
  api("printer-status").then(r => r.json()).then(live => {
    const loads = new Map();
    for (const d of state.devices) {
      const observed = live[d.id]?.ams_matches || {};
      for (const slot of new Set([...Object.keys(d.loads || {}), ...Object.keys(observed)])) {
        const match = observed[slot];
        const id = match ? match.effective_id : d.loads[slot];
        if (!id) continue;
        const name = slot === "rear" ? "rear" : "AMS " + slot.slice(3);
        const source = match?.state === "confirmed" ? "matched" : "recorded";
        loads.set(id, [...(loads.get(id) || []), `${d.name} · ${name} (${source})`]);
      }
    }
    for (const el of root.querySelectorAll("[data-load]")) el.textContent = loads.get(Number(el.dataset.load))?.join(", ") || "No known load";
  }).catch(() => {for (const el of root.querySelectorAll("[data-load]")) el.textContent = "Load status unavailable";});
}

function editPalette(state, row, reload) {
  const spools = state.filaments;
  const members = row
    ? row.members.map((m) => ({ ...m }))
    : spools.slice(0, 2).map((s) => ({ spool_id: s.id, role: "", parts: 1 }));
  const lookup = (id) => spools.find((s) => s.id === id);
  modal(
    row ? "Edit palette" : "New palette",
    '<form id="palette-form"><div class="dialog-body"><div class="form-grid"><label class="field"><span>Palette name</span><input name="name" required maxlength="120" value="' +
      esc(row?.name) +
      '"></label>' +
      '<label class="field"><span>Palette type</span><select name="focus">' +
      ["Color", "Material", "Color & material"]
        .map(
          (v) =>
            "<option " +
            ((row?.focus || "Color & material") === v ? "selected" : "") +
            ">" +
            esc(v) +
            "</option>",
        )
        .join("") +
      "</select></label></div>" +
      '<palette-swatch></palette-swatch><div class="field-label">Spools and proportions</div>' +
      '<div id="members"></div><button id="add-member" type="button" class="secondary">' +
      "Add spool</button>" +
      '<label class="field"><span>Notes</span><textarea name="notes" rows="3" maxlength="2000" >' +
      esc(row?.notes) +
      '</textarea></label><p id="palette-error" class="error" role="alert"></p></div>' +
      '<div class="dialog-foot">' +
      (row
        ? '<button type="button" class="danger" id="delete-palette">Delete</button>'
        : "") +
      '<button class="primary save" type="submit">Save palette</button></div></form>',
  );
  const form = q("#palette-form"),
    error = q("#palette-error");
  function preview() {
    const recipe = members.map(m => ({
      parts: m.parts,
      color: lookup(m.spool_id).color,
    }));
    q("palette-swatch", form).show(recipe, defaultLayout(form.elements.focus.value));
  }
  form.elements.focus.onchange = preview;
  function draw() {
    q("#members").innerHTML = members
      .map(
        (m, i) =>
          '<div class="palette-line" data-index="' +
          i +
          '"><label class="member-spool"><span>Spool ' +
          (i + 1) +
          '</span><color-select><select data-key="spool_id">' +
          spools
            .map(
              (s) =>
                '<option value="' +
                s.id +
                '" ' +
                (s.id === m.spool_id
                  ? "selected"
                  : members.some((other) => other.spool_id === s.id)
                    ? "disabled"
                    : "") +
                ">" +
                esc(s.name) +
                " · " +
                esc(s.material) +
                " · " +
                idLabel(s.id) +
                "</option>",
            )
            .join("") +
          "</select></color-select></label>" +
          '<label><span>Role</span><input data-key="role" maxlength="120" placeholder="e.g. accent" value="' +
          esc(m.role) +
          '"></label>' +
          '<label><span>Parts</span><input data-key="parts" type="number" min="1" max="99" required value="' +
          Number(m.parts) +
          '"></label>' +
          '<div class="member-tools"><button type="button" class="plain earlier" aria-label="Move spool ' +
          (i + 1) +
          ' earlier" ' +
          (i === 0 ? "hidden" : "") +
          '>↑</button><button type="button" class="plain drop" aria-label="Remove spool ' +
          (i + 1) +
          '" ' +
          (members.length <= 2 ? "hidden" : "") +
          ">" +
          icon("x", 13) +
          "</button></div></div>",
      )
      .join("");
    q("#add-member").hidden = members.length >= Math.min(spools.length, 32);
    preview();
  }
  q("#members").oninput = (e) => {
    const key = e.target.dataset.key;
    if (!key) return;
    const rowIndex = Number(e.target.closest("[data-index]").dataset.index);
    members[rowIndex][key] =
      key === "role" ? e.target.value : Number(e.target.value);
    if (key === "spool_id") {
      draw();
      q(`[data-index="${rowIndex}"] [data-key="spool_id"]`, form).focus();
    }
    else preview();
  };
  q("#members").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const i = Number(b.closest("[data-index]").dataset.index);
    if (b.classList.contains("earlier"))
      [members[i - 1], members[i]] = [members[i], members[i - 1]];
    if (b.classList.contains("drop")) members.splice(i, 1);
    draw();
    const position = b.classList.contains("earlier") ? i - 1 : Math.min(i, members.length - 1);
    q(`[data-index="${position}"] [data-key="spool_id"]`, form).focus();
  };
  q("#add-member").onclick = () => {
    const next = spools.find((s) => !members.some((m) => m.spool_id === s.id));
    if (next) {
      members.push({ spool_id: next.id, role: "", parts: 1 });
      draw();
      q(`[data-index="${members.length - 1}"] [data-key="spool_id"]`, form).focus();
    }
  };
  if (row)
    q("#delete-palette").onclick = async (e) => {
      const b = e.currentTarget;
      if (!b.dataset.confirm) {
        b.dataset.confirm = "1";
        b.textContent = "Confirm delete";
        return;
      }
      b.disabled = true;
      try {
        await api("palettes/" + row.id + "?version=" + row.version, "DELETE");
        q("#dialog").close();
        await reload();
        q("#new-palette")?.focus({preventScroll: true});
        notice("Deleted palette.");
      } catch (err) {
        error.textContent = err.message;
        b.disabled = false;
      }
    };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = q(".save", form);
    b.disabled = true;
    const data = { ...Object.fromEntries(new FormData(form)), members };
    if (row) data.version = row.version;
    try {
      const response = await api(
        "palettes" + (row ? "/" + row.id : ""),
        row ? "PUT" : "POST",
        data,
      );
      q("#dialog").close();
      await reload();
      const saved = await response.json();
      q(`.palette-card[data-id="${saved.id}"]`)?.focus({preventScroll: true});
      notice("Saved palette.");
    } catch (err) {
      error.textContent = err.message;
      b.disabled = false;
    }
  };
  draw();
}
