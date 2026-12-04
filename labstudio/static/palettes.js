import {
  api,
  esc,
  header,
  icon,
  idLabel,
  modal,
  notice,
  primary,
  q,
} from "./ui.js";

function strip(members) {
  return (
    '<div class="color-strip" aria-hidden="true">' +
    members
      .map(
        (m) =>
          '<i style="background:' +
          esc(m.color) +
          ";flex:" +
          Number(m.parts) +
          '"></i>',
      )
      .join("") +
    "</div>"
  );
}
export function showPalettes(state, addSpool, reload) {
  const rows = state.palettes,
    available = state.filaments.length >= 2;
  q("#main").innerHTML =
    header(
      "Palettes",
      primary("new-palette", available ? "New palette" : "Add filament"),
    ) +
    '<p class="intro">Save color and material combinations using spools on your shelf.</p>' +
    (rows.length
      ? '<div class="palette-list">' +
        rows
          .map(
            (r) =>
              '<button class="palette-card" data-id="' +
              r.id +
              '">' +
              strip(r.members) +
              '<div class="palette-info"><small>' +
              esc(r.focus) +
              "</small><h2>" +
              esc(r.name) +
              "</h2><p>" +
              esc(
                r.members
                  .map((m) =>
                    [
                      m.name,
                      m.material,
                      m.role,
                      m.parts + (m.parts === 1 ? " part" : " parts"),
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  )
                  .join(" / "),
              ) +
              "</p>" +
              (r.notes
                ? '<p class="palette-note">' + esc(r.notes) + "</p>"
                : "") +
              '<div class="palette-foot"><small>' +
              r.members.length +
              " spools</small>" +
              icon("edit", 15) +
              "</div></div></button>",
          )
          .join("") +
        "</div>"
      : '<div class="empty"><span class="empty-icon">' +
        icon("palettes", 30) +
        "</span><h3>Build your first palette</h3><p>" +
        (available
          ? "Choose your spools, then give each a role and relative share."
          : "Add at least two spools to start pairing colors and materials.") +
        "</p></div>");
  q("#new-palette").onclick = () =>
    available ? editPalette(state, null, reload) : addSpool();
  document.querySelectorAll(".palette-card").forEach(
    (b) =>
      (b.onclick = () =>
        editPalette(
          state,
          rows.find((r) => r.id === Number(b.dataset.id)),
          reload,
        )),
  );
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
      '<div id="palette-strip"></div><div class="field-label">Spools and proportions</div><p class="hint">Use relative parts to show the balance. Three parts base and one part accent gives a 75/25 split.</p>' +
      '<div id="members"></div><button id="add-member" type="button" class="text-action">' +
      icon("plus", 15) +
      "Add spool to palette</button>" +
      '<label class="field"><span>Notes</span><textarea name="notes" rows="3" maxlength="2000" placeholder="What works well together?">' +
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
    q("#palette-strip").innerHTML = strip(
      members.map((m) => ({
        ...m,
        color: lookup(m.spool_id)?.color || "#888888",
        parts: m.parts || 1,
      })),
    );
  }
  function draw() {
    q("#members").innerHTML = members
      .map(
        (m, i) =>
          '<div class="palette-line" data-index="' +
          i +
          '"><label class="member-spool"><span>Spool ' +
          (i + 1) +
          '</span><select data-key="spool_id">' +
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
          "</select></label>" +
          '<label><span>Role</span><input data-key="role" maxlength="120" placeholder="e.g. accent" value="' +
          esc(m.role) +
          '"></label>' +
          '<label><span>Parts</span><input data-key="parts" type="number" min="1" max="99" required value="' +
          Number(m.parts) +
          '"></label>' +
          '<div class="member-tools"><button type="button" class="plain earlier" aria-label="Move spool ' +
          (i + 1) +
          ' earlier" ' +
          (i === 0 ? "disabled" : "") +
          '>↑</button><button type="button" class="plain drop" aria-label="Remove spool ' +
          (i + 1) +
          '" ' +
          (members.length <= 2 ? "disabled" : "") +
          ">" +
          icon("x", 13) +
          "</button></div></div>",
      )
      .join("");
    q("#add-member").disabled = members.length >= Math.min(spools.length, 32);
    preview();
  }
  q("#members").oninput = (e) => {
    const key = e.target.dataset.key;
    if (!key) return;
    const rowIndex = Number(e.target.closest("[data-index]").dataset.index);
    members[rowIndex][key] =
      key === "role" ? e.target.value : Number(e.target.value);
    if (key === "spool_id") draw();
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
  };
  q("#add-member").onclick = () => {
    const next = spools.find((s) => !members.some((m) => m.spool_id === s.id));
    if (next) {
      members.push({ spool_id: next.id, role: "", parts: 1 });
      draw();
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
      await api(
        "palettes" + (row ? "/" + row.id : ""),
        row ? "PUT" : "POST",
        data,
      );
      q("#dialog").close();
      await reload();
      notice("Saved palette.");
    } catch (err) {
      error.textContent = err.message;
      b.disabled = false;
    }
  };
  draw();
}
