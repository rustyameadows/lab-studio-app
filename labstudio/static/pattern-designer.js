import { sizeKeys, isRound, extents } from "./sample-dimensions.js";
import { api, esc, header, notice, q } from "./ui.js";
import { nearestFilament, rolesFor } from "./surface-weave.js";
import { paintedPair, lineRoles } from "./layered-check.js";
import { forms, mountForm } from "./pattern-form.js";
import { bindStudy, mountCollection } from "./pattern-gallery.js";
import { mountDraft } from "./pattern-draft.js";
import { saveResponse } from "./download.js";
import { profileChoice, profileRequest } from "./print-profiles.js";

const path = "surfaces/patterns",
  url = "#" + path;
const opts = (items) =>
  items
    .map(([key, name]) => `<option value="${esc(key)}">${esc(name)}</option>`)
    .join("");
const clone = (value) => JSON.parse(JSON.stringify(value));
const json = async (route, method, body) =>
  (await api(route, method, body)).json();
const back = (href, label) =>
  `<a class="surface-back" href="${href}">← ${label}</a>`;
const brushTools = [
  ["course", "Cell"],
  ["band", "Full row"],
  ["column", "Full column"],
  ["fill", "Fill region"],
  ["alternate", "Alternate layers"],
];
function solid(filaments) {
  const first = nearestFilament(filaments, "#84b5d4");
  return {
    name: "Untitled pattern",
    shape: "spindle",
    palette: [first.id],
    rows: Array.from({ length: 16 }, () => [0, 0, 0, 0]),
    layer: 0.2,
    repeats: 4,
    stretch: 1,
    phase: 0,
  };
}
export function scoreForColor(hex) {
  // Compare hue separately from chroma so pastel oranges still match orange.
  const components = (color) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    const x = r - (g + b) / 2,
      y = ((g - b) * Math.sqrt(3)) / 2;
    return { light: (r + g + b) / 3, x, y, chroma: Math.hypot(x, y) };
  };
  const target = components(hex);
  return (f) => {
    const sample = components(f.color);
    const distance =
      (sample.light - target.light) ** 2 +
      0.5 * (sample.chroma - target.chroma) ** 2;
    if (target.chroma <= 20) return distance;
    if (sample.chroma <= 10) return distance + 10000;
    const cosine =
      (sample.x * target.x + sample.y * target.y) /
      (sample.chroma * target.chroma);
    return distance + 55000 * (1 - cosine);
  };
}
function colorMatch(filaments, hex) {
  const score = scoreForColor(hex);
  return filaments.reduce((best, f) => (score(f) < score(best) ? f : best));
}
function sameMaterial(filaments, base) {
  const family = (f) =>
    f?.material
      ?.trim()
      .toUpperCase()
      .split(/[ +_-]/)[0];
  const available = filaments.filter((f) => family(f) === family(base));
  return available.length ? available : filaments;
}
function twill(filaments) {
  const chosen = [];
  for (const hex of ["#F1ECE0", "#76BFD8", "#F28C3B", "#48446C"]) {
    const pool = filaments.filter((f) => !chosen.includes(f.id));
    if (pool.length)
      chosen.push(
        colorMatch(
          sameMaterial(
            pool,
            filaments.find((f) => f.id === chosen[0]),
          ),
          hex,
        ).id,
      );
  }
  const rows = Array.from({ length: 32 }, (_, r) =>
    Array.from({ length: 4 }, (_, c) => {
      const lane = (c + Math.floor(r / 8)) % 4;
      return (
        (r % 8 === 7 ? 3 : lane === 0 ? 2 : lane === 1 ? 1 : 0) % chosen.length
      );
    }),
  );
  return { ...solid(filaments), name: "Stepped twill", palette: chosen, rows };
}
export function fromCheck(p, filaments) {
  const design = solid(filaments),
    roles = rolesFor(p);
  const ground =
    filaments.find((f) => f.id === p.bindings?.ground) ||
    colorMatch(filaments, roles[0][2]);
  const compatible = sameMaterial(filaments, ground);
  const ids = roles.map(
    ([role, , hex]) =>
      filaments.find((f) => f.id === p.bindings?.[role])?.id ||
      colorMatch(compatible, hex).id,
  );
  const palette = [...new Set(ids)],
    n = p.band_layers,
    e = p.edge_layers;
  const rows = Array.from({ length: n * 2 }, (_, i) => {
    const l = i % n,
      zone =
        i < n ? "plain" : l < e ? "lower" : l >= n - e ? "upper" : "crossing";
    const local =
      zone === "crossing"
        ? l - e + 1
        : zone === "upper"
          ? l - (n - e) + 1
          : l + 1;
    return paintedPair(p, zone, local).map((role) =>
      palette.indexOf(ids[lineRoles.indexOf(role)]),
    );
  });
  return {
    ...design,
    name: p.name,
    shape: "cylinder",
    rows,
    palette,
    layer: p.layer,
    repeats: Math.max(
      1,
      Math.min(12, Math.round((Math.PI * 20) / (2 * p.pitch))),
    ),
  };
}
function thumbnail(d, filaments) {
  const c = document.createElement("canvas");
  c.width = d.rows[0].length * 4;
  c.height = d.rows.length * 2;
  const ctx = c.getContext("2d"),
    colors = d.palette.map(
      (id) => filaments.find((f) => f.id === id)?.color || "#999",
    );
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      ctx.fillStyle =
        colors[
          d.rows[(c.height - 1 - y) % d.rows.length][x % d.rows[0].length]
        ];
      ctx.fillRect(x, y, 1, 1);
    }
  return c;
}
let cleanup;
export function leaveDesigner() {
  cleanup?.();
  cleanup = null;
}
export async function showDesigner(state, route) {
  const root = document.createElement("section");
  root.className = "pattern-workspace";
  q("#main").replaceChildren(root);
  const filaments = state.filaments;
  try {
    if (!route) {
      const [saved, profiles, studies] = await Promise.all([
        json(path),
        json("surfaces/profiles"),
        json(path + "/collection"),
      ]);
      if (!root.isConnected) return;
      const starter =
        profiles.find((p) => p.starter === "layered-check") ||
        profiles.find((p) => p.kind === "layered_check");
      root.innerHTML =
        back("#surfaces", "Surface library") +
        header("Pattern designer") +
        (!filaments.length
          ? '<p>Add a filament to save or export a pattern. <a class="text-action" href="#library">Filament library →</a></p>'
          : '<section class="pattern-library"><h2>Start a pattern</h2><div class="pattern-cards" data-start></div></section>') +
        (saved.length
          ? '<section class="pattern-library"><h2>Saved patterns</h2><div class="pattern-cards" data-saved></div></section>'
          : "") +
        `<section class="pattern-library"><h2>Pattern collection <small>${studies.length}</small></h2><div class="pattern-cards collection-grid" data-collection></div></section>`;
      const stopCollection = mountCollection(
        q("[data-collection]", root),
        studies,
        filaments,
        scoreForColor,
      );
      const portraits = [];
      cleanup = () => {
        stopCollection();
        portraits.forEach((v) => v.dispose());
      };
      function card(container, link, label, d, subtitle) {
        const a = document.createElement("a");
        a.href = link;
        a.innerHTML = `<div class="pattern-thumb"></div><h3>${esc(label)}</h3><p>${esc(subtitle)}</p>`;
        q(container, root).append(a);
        const hero = q(".pattern-thumb", a);
        if (container === "[data-start]") {
          const portrait = mountForm(
            hero,
            document.createElement("span"),
            () => {},
            false,
          );
          portraits.push(portrait);
          portrait.update(
            d,
            d.palette.map(
              (id) => filaments.find((f) => f.id === id)?.color || "#999999",
            ),
          );
        } else hero.append(thumbnail(d, filaments));
      }
      if (filaments.length) {
        card(
          "[data-start]",
          url + "/new",
          "Solid",
          solid(filaments),
          "Build from one filament",
        );
        if (starter)
          card(
            "[data-start]",
            url + "/from/" + starter.id,
            starter.name,
            fromCheck(starter, filaments),
            "Start from the layered repeat",
          );
        card(
          "[data-start]",
          url + "/twill",
          "Stepped twill",
          twill(filaments),
          "Explore a four-column repeat",
        );
      }
      for (const d of saved)
        card(
          "[data-saved]",
          url + "/" + d.id,
          d.name,
          d,
          `${forms[d.shape]} · ${d.rows.length} courses`,
        );
      return;
    }
    const collectionPage = route.startsWith("collection/");
    if (!filaments.length && !collectionPage) {
      root.innerHTML =
        back(url, "Pattern designer") +
        header("Add a library filament") +
        '<a class="secondary" href="#library">Filament library</a>';
      return;
    }
    let spec = collectionPage
      ? bindStudy(await json(path + "/" + route), filaments, scoreForColor)
      : route === "new"
        ? solid(filaments)
        : route === "twill"
          ? twill(filaments)
          : route.startsWith("from/")
            ? fromCheck(
                await json("surfaces/profiles/" + route.slice(5)),
                filaments,
              )
            : await json(path + "/" + route);
    if (!root.isConnected) return;
    let storageKey = "studio-pattern-draft/" + route;
    let dirty = false;
    try {
      const draft = JSON.parse(sessionStorage.getItem(storageKey));
      if (draft && draft.id === spec.id && draft.rows?.length) {
        spec = draft;
        dirty = true;
      }
    } catch {}
    editor(root, state, spec, storageKey, dirty);
  } catch (error) {
    if (root.isConnected)
      root.innerHTML =
        back(url, "Pattern designer") +
        header("Pattern unavailable") +
        `<p role="alert">${esc(error.message)}</p>`;
  }
}

function editor(root, state, initial, storageKey, dirty) {
  let spec = initial,
    brush = 0,
    tool = "course",
    undo = [],
    redo = [],
    before = null,
    modelFrame = 0,
    saving = false,
    exporting = false;
  const filaments = state.filaments,
    find = (id) => filaments.find((f) => f.id === id);
  const colors = () =>
      spec.palette.map(
        (id, i) => find(id)?.color || spec.inks?.[i]?.color || "#888888",
      ),
    names = () =>
      spec.palette.map(
        (id, i) => find(id)?.name || spec.inks?.[i]?.name || "Missing filament",
      );
  root.innerHTML =
    back(url, "Pattern designer") +
    `<header class="pattern-head"><input name="pattern-name" aria-label="Pattern name" maxlength="80"><div class="bench-actions"><button class="text-action" data-copy hidden>Save a copy</button><button class="secondary" data-export>Export 3MF</button><button class="primary" data-save>Save pattern</button></div></header>
    <div class="pattern-desk"><section class="pattern-visual"><header><h2>Form preview</h2><select name="shape" aria-label="Sample form">${opts(Object.entries(forms))}</select></header>
      <div class="pattern-stage" tabindex="0" role="group" aria-label="3D form. Drag or use arrow keys to rotate, and scroll to zoom."></div>
      <div class="pattern-dim"><span>Drag to orbit</span><span data-size></span><span data-repeat-height></span></div>
      <sample-dimensions class="pattern-dimensions"></sample-dimensions>
      <div class="pattern-transform"><label><span data-wrap-label>Wrap repeats</span><input type="range" name="repeats" min="1" max="12"><output data-wrap></output></label>
        <label>Layers per course<input type="range" name="stretch" min="1" max="8"><output data-stretch></output></label></div></section>
    <section class="pattern-inspector"><div class="pattern-section-head"><h2>Repeat draft</h2><div class="pattern-history"><button data-undo>Undo</button><button data-redo>Redo</button></div></div>
    <div class="pattern-grid-settings"><label>Columns<input type="number" min="1" max="8" name="columns"></label><label>Courses<input type="number" min="1" max="192" name="courses"></label><label>Brush<select name="brush-tool">${opts(brushTools)}</select></label></div>
    <div class="pattern-draft-nav"><span data-window>Drag to paint</span><button data-magnify aria-pressed="false">Magnify courses</button></div>
    <canvas class="pattern-draft" tabindex="0" role="group" aria-label="Repeat draft. Drag to paint, or use arrow keys and Space."></canvas>
    <label class="pattern-scroll" hidden>First visible course<input type="range" min="1" value="1" data-scroll><output>1</output></label>
    <div class="pattern-readout"><output data-position></output><span>↑ print direction</span></div>
    <div class="pattern-section-head"><h2>Filament palette</h2><button data-add>Add filament</button></div>
    <div class="pattern-chips" aria-label="Filament brushes"></div>
    <label class="pattern-binding"><span>Brush filament</span><color-select><select name="binding"></select></color-select><button type="button" data-remove hidden>Remove</button></label>
    <p class="collection-binding-note" hidden></p>
    <div class="pattern-physical"><label>Print layer<select name="layer">${opts([0.12, 0.16, 0.2, 0.24, 0.28].map((n) => [n, n.toFixed(2) + " mm"]))}</select></label>
      <label>Starting course<input type="number" name="phase" min="1"></label></div>
    </section></div><div class="pattern-messages" role="status"></div>`;
  const get = (s) => q(s, root),
    field = (n) => get('[name="' + n + '"]'),
    msg = (t) => {
      get(".pattern-messages").textContent = t;
    };
  function persist() {
    dirty = true;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(spec));
    } catch {}
    status();
  }
  function status() {
    const missing = spec.palette.some((id) => !find(id));
    const note = get(".collection-binding-note");
    note.hidden = !missing;
    if (missing)
      note.innerHTML = filaments.length
        ? "Choose a library filament for each unassigned color to save or export."
        : 'Add a <a class="text-action" href="#library">library filament</a> to save or export.';
    get("[data-save]").disabled = missing || saving || (!dirty && !!spec.id);
    get("[data-export]").disabled = missing;
    get("[data-save]").textContent = saving
      ? "Saving…"
      : !dirty && spec.id
        ? "Saved"
        : "Save pattern";
    get("[data-copy]").hidden = !spec.id;
    get("[data-copy]").disabled = missing || saving;
    get("[data-undo]").disabled = !undo.length;
    get("[data-redo]").disabled = !redo.length;
  }
  const stage = mountForm(get(".pattern-stage"), get("[data-size]"), msg);
  function model() {
    if (!modelFrame)
      modelFrame = requestAnimationFrame(() => {
        modelFrame = 0;
        stage.update(spec, colors());
      });
  }
  function begin() {
    if (before === null) before = JSON.stringify(spec);
  }
  function finish() {
    if (before !== null && before !== JSON.stringify(spec)) {
      undo.push(before);
      if (undo.length > 60) undo.shift();
      redo = [];
      persist();
    }
    before = null;
    status();
  }
  const draft = mountDraft(
    get(".pattern-draft"),
    get("[data-position]"),
    () => ({ spec, colors: colors(), names: names(), brush, tool }),
    begin,
    model,
    () => {
      finish();
      chips();
    },
  );
  function chips() {
    brush = Math.min(brush, spec.palette.length - 1);
    get(".pattern-chips").innerHTML = spec.palette
      .map(
        (id, i) =>
          `<button data-brush="${i}" aria-pressed="${i === brush}"><i style="background:${esc(colors()[i])}"></i>${esc(names()[i])}${find(id) ? "" : " · Unassigned"}</button>`,
      )
      .join("");
    field("binding").innerHTML =
      (!find(spec.palette[brush])
        ? '<option disabled value="">Choose filament</option>'
        : "") +
      opts(
        filaments
          .filter(
            (f) =>
              !find(spec.palette[brush]) ||
              f.id === spec.palette[brush] ||
              !spec.palette.includes(f.id),
          )
          .map((f) => [f.id, f.name + " · " + f.brand + " " + f.material]),
      );
    field("binding").value = find(spec.palette[brush])
      ? String(spec.palette[brush])
      : "";
    get("[data-remove]").hidden =
      spec.palette.length === 1 || spec.rows.some((r) => r.includes(brush));
    get("[data-add]").disabled =
      spec.palette.length >= Math.min(8, filaments.length);
  }
  const sizes = get("sample-dimensions");
  sizes.addEventListener("sizechange", event => mutate(() => {
    for (const key of sizeKeys) delete spec[key];
    Object.assign(spec, event.detail);
  }));
  function redraw() {
    sizes.configure(spec.shape, spec.layer, spec);
    field("pattern-name").value = spec.name;
    field("columns").value = spec.rows[0].length;
    field("courses").value = spec.rows.length;
    for (const n of ["repeats", "stretch", "layer", "shape"])
      field(n).value = String(spec[n]);
    get("[data-wrap]").textContent = spec.repeats + "×";
    get("[data-stretch]").textContent = spec.stretch + "×";
    get("[data-wrap-label]").textContent = ["tile", "cube"].includes(spec.shape)
      ? "Repeats per face"
      : "Wrap repeats";
    field("phase").max = spec.rows.length;
    field("phase").value = spec.phase + 1;
    get("[data-repeat-height]").textContent =
      Number((spec.rows.length * spec.layer * spec.stretch).toFixed(2)) +
      " mm repeat";
    chips();
    status();
    draft.schedule();
    model();
  }
  function mutate(fn) {
    begin();
    fn();
    finish();
    redraw();
  }
  function travel(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(spec));
    const { id, revision } = spec;
    spec = { ...JSON.parse(from.pop()), id, revision };
    persist();
    redraw();
  }
  get("[data-undo]").onclick = () => travel(undo, redo);
  get("[data-redo]").onclick = () => travel(redo, undo);
  root.onkeydown = (e) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === "z" &&
      !e.target.matches("input,select")
    ) {
      e.preventDefault();
      if (e.shiftKey) travel(redo, undo);
      else travel(undo, redo);
    }
  };
  get(".pattern-chips").onclick = (e) => {
    const b = e.target.closest("[data-brush]");
    if (b) {
      brush = Number(b.dataset.brush);
      chips();
      get('[data-brush="' + brush + '"]').focus();
    }
  };
  field("binding").onchange = (e) =>
    mutate(() => {
      const id = Number(e.target.value),
        existing = spec.palette.indexOf(id);
      if (existing < 0 || existing === brush) {
        spec.palette[brush] = id;
        return;
      }
      // Explicitly using an already assigned spool merges the two ink slots.
      const removed = brush;
      spec.rows = spec.rows.map((row) =>
        row.map((i) => {
          const n = i === removed ? existing : i;
          return n > removed ? n - 1 : n;
        }),
      );
      spec.palette.splice(removed, 1);
      spec.inks?.splice(removed, 1);
      brush = existing > removed ? existing - 1 : existing;
    });
  get("[data-add]").onclick = () => {
    const unused = filaments.filter((f) => !spec.palette.includes(f.id));
    if (!unused.length) return;
    mutate(() => {
      spec.palette.push(sameMaterial(unused, find(spec.palette[brush]))[0].id);
      brush = spec.palette.length - 1;
    });
    field("binding").focus();
  };
  get("[data-remove]").onclick = () =>
    mutate(() => {
      spec.palette.splice(brush, 1);
      spec.inks?.splice(brush, 1);
      spec.rows = spec.rows.map((r) => r.map((i) => (i > brush ? i - 1 : i)));
      brush = Math.max(0, brush - 1);
    });
  field("brush-tool").onchange = (e) => {
    tool = e.target.value;
  };
  field("pattern-name").oninput = (e) => {
    spec.name = e.target.value;
    persist();
  };
  for (const n of ["shape", "layer", "phase", "columns", "courses"]) {
    field(n).onchange = (e) => {
      if (!e.target.checkValidity() || !e.target.value) {
        redraw();
        return;
      }
      const value = Number(e.target.value);
      if (n === "layer" && (spec.sample_layers * value > 200 || spec.sample_height_mm < value)) {
        e.target.value = String(spec.layer);
        msg("That print layer does not fit the sample height. Adjust the height first.");
        return;
      }
      mutate(() => {
        if (n === "shape") {
          const shape = e.target.value;
          if (isRound(shape) !== isRound(spec.shape)) {
            if (isRound(shape)) {
              const diameter = spec.sample_width_mm ?? spec.sample_depth_mm;
              if (diameter != null) spec.sample_diameter_mm = diameter;
              delete spec.sample_width_mm;
              delete spec.sample_depth_mm;
            } else if (spec.sample_diameter_mm) {
              spec.sample_width_mm = spec.sample_depth_mm = spec.sample_diameter_mm;
              delete spec.sample_diameter_mm;
            }
          }
          spec.shape = shape;
        } else if (n === "phase") spec.phase = value - 1;
        else if (n === "columns")
          spec.rows = spec.rows.map((r) =>
            Array.from({ length: value }, (_, i) => r[i % r.length]),
          );
        else if (n === "courses") {
          const rows = spec.rows;
          spec.rows = Array.from({ length: value }, (_, i) => [
            ...rows[i % rows.length],
          ]);
          spec.phase = Math.min(spec.phase, value - 1);
        } else spec[n] = value;
      });
    };
  }
  for (const n of ["repeats", "stretch"]) {
    field(n).oninput = (e) => {
      begin();
      spec[n] = Number(e.target.value);
      redraw();
    };
    field(n).onchange = () => {
      finish();
    };
  }
  async function save(copy = false) {
    if (saving || !sizes.valid()) return;
    saving = true;
    status();
    msg("");
    const payload = clone(spec),
      oldKey = storageKey;
    try {
      const updating = payload.id && !copy;
      const saved = await json(
        path + (updating ? "/" + payload.id : ""),
        updating ? "PUT" : "POST",
        copy
          ? { ...payload, name: payload.name.slice(0, 75) + " copy" }
          : payload,
      );
      if (!root.isConnected) return;
      const edited = JSON.stringify(spec) !== JSON.stringify(payload);
      sessionStorage.removeItem(oldKey);
      if (copy && spec.name === payload.name) {
        spec.name = saved.name;
        field("pattern-name").value = spec.name;
      }
      spec.id = saved.id;
      spec.revision = saved.revision;
      history.replaceState(null, "", url + "/" + saved.id);
      storageKey = "studio-pattern-draft/" + saved.id;
      dirty = edited;
      if (edited) persist();
      else sessionStorage.removeItem(storageKey);
      msg("");
    } catch (error) {
      msg(error.message);
    } finally {
      saving = false;
      status();
    }
  }
  get("[data-save]").onclick = () => save();
  get("[data-copy]").onclick = () => save(true);
  get("[data-export]").onclick = () => {
    if (exporting || !sizes.valid()) return;
    const btn = get("[data-export]"),
      dialog = q("#dialog"),
      content = q("#dialog-content");
    const layerInfo = spec.sample_layers
      ? `${spec.sample_layers} layers at ${spec.layer} mm`
      : `${spec.layer} mm print layers`;
    content.innerHTML = `<div class="dialog-head"><h2 id="dialog-title">Export pattern</h2><button class="icon-btn" aria-label="Close">×</button></div><form><div class="dialog-body"><p>${esc(spec.name)} · ${forms[spec.shape]} · ${extents(spec.shape,spec).join(" × ")} mm · ${layerInfo}</p>${profileChoice(state.preferences, "", ["P1S", "P2S"])}<p role="alert"></p></div><div class="dialog-foot"><button type="button" class="secondary" data-cancel>Cancel</button><button class="primary">Download 3MF</button></div></form>`;
    const close = () => dialog.close();
    q(".icon-btn", content).onclick = q("[data-cancel]", content).onclick =
      close;
    dialog.showModal();
    dialog.addEventListener("close", () => btn.focus(), { once: true });
    q("form", content).onsubmit = async (e) => {
      e.preventDefault();
      if (exporting) return;
      exporting = true;
      const errorBox = q("[role=alert]", content),
        submit = q(".primary", content);
      submit.disabled = true;
      submit.textContent = "Preparing…";
      errorBox.textContent = "";
      const filename =
        spec.name.replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "Pattern";
      try {
        const res = await api(path + "/export", "POST", {
          ...spec,
          ...profileRequest(content, state.preferences),
        });
        await saveResponse(res, filename + ".3mf", false);
        if (submit.isConnected) close();
      } catch (error) {
        if (errorBox.isConnected) errorBox.textContent = error.message;
        else notice(error.message);
      } finally {
        exporting = false;
        submit.disabled = false;
        submit.textContent = "Download 3MF";
      }
    };
  };
  cleanup = () => {
    draft.dispose();
    stage.dispose();
    cancelAnimationFrame(modelFrame);
  };
  redraw();
}
