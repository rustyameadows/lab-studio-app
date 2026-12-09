import { api, esc, notice } from "./ui.js";
import { mountDesignPreviews } from "./design-previews.js";

const types = { length: "Length", filament: "Filament", surface: "Surface" };
const targetTypes = { cut: "length", region_filament: "filament", region_surface: "surface" };
const read = async (path, method, body) => (await api(path, method, body)).json();
const designPath = (id) => "design/documents/" + id;
const opt = (value, label, selected) =>
  `<option value="${esc(value)}" ${String(value) === String(selected) ? "selected" : ""}>${esc(label)}</option>`;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Carry only the shared values changed by a collection edit into the working
// recipe. Local hand edits to other controls and the design's undo stack survive.
export function mergeCollectionChange(local, before, after) {
  if (eq(before, after)) return local;
  if (eq(local, before) || !after || !before || typeof after !== "object" || typeof before !== "object")
    return structuredClone(after);
  if (Array.isArray(after)) {
    if (!Array.isArray(local) || after.length !== before.length || local.length !== before.length)
      return structuredClone(after);
    return after.map((v, i) => mergeCollectionChange(local[i], before[i], v));
  }
  const result = { ...local };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (eq(before[key], after[key])) continue;
    if (!(key in after)) delete result[key];
    else result[key] = mergeCollectionChange(local?.[key], before[key], after[key]);
  }
  return result;
}

export function designCollections({
  button,
  page,
  catalog,
  filaments,
  surfaces,
  readMesh,
  cache,
  getDoc,
  isDirty,
  save,
  choose,
  reconcile,
  updateInspector = () => {},
}) {
  let collections = page?.collections || [],
    selected = page?.collection.id || Number(sessionStorage.getItem("lab-design-collection")) || 0;
  let root = page?.root,
    disposeCards,
    life = 0,
    busy = false,
    form = null,
    adding = false;
  const library = new Map(filaments.map((f) => [f.id, f]));
  const revision = (s) => s.id + "@" + s.revision;
  const current = () => collections.find((c) => c.id === selected);
  const membership = () => collections.filter((c) => c.members.includes(getDoc()?.id));
  const isOpen = () => page ? !!root?.isConnected : root?.open;
  function linkFor(target, index) {
    const doc = getDoc();
    for (const group of membership()) {
      const link = group.bindings.find(
        (b) => b.design_id === doc.id && b.target === target && b.index === index,
      );
      if (link) return group.variables.find((v) => v.key === link.variable);
    }
  }
  function incompatibleLink(doc) {
    for (const group of membership()) {
      for (const link of group.bindings) {
        if (link.design_id !== doc.id) continue;
        const variable = group.variables.find((v) => v.key === link.variable);
        const region = doc.regions[link.index];
        const value =
          link.target === "cut"
            ? doc.cuts[link.index]
            : link.target === "region_surface"
              ? region?.surface
              : region?.filament;
        if (
          value !== variable.value ||
          (link.target === "region_filament" && (region?.pattern || region?.surface_inks))
        )
          return variable.name;
      }
    }
  }
  function syncButton() {
    if (!button) return;
    const active = membership().find((c) => c.id === selected) || membership()[0];
    const label = button.querySelector("[data-collection-name],span") || button;
    label.textContent = active?.name || "Collections";
    button.title = active ? "Open collection · " + active.name : "Open collections";
    button.setAttribute("aria-label", button.title);
  }
  function select(id) {
    selected = id;
    sessionStorage.setItem("lab-design-collection", String(id));
    syncButton();
  }
  function close() {
    if (page) {
      life++;
      stopCards();
      root?.replaceChildren();
      root = null;
    } else root?.close();
  }
  async function load() {
    const response = await read("design/collections");
    collections = response.collections;
    syncButton();
  }
  const loaded = page ? null : load()
    .then(() => {
      if (button.isConnected) updateInspector();
    })
    .catch(() => {});
  function stopCards() {
    disposeCards?.();
    disposeCards = null;
  }
  function error(message) {
    const e = root?.querySelector(".collection-error");
    if (e) e.textContent = message;
    else notice(message);
  }
  function later(fn) {
    return async (event) => {
      event?.preventDefault?.();
      if (busy) return;
      const sequence = life;
      busy = true;
      try {
        await fn(event);
      } catch (e) {
        if (sequence === life) error(e.message);
      } finally {
        busy = false;
      }
    };
  }
  function record(c) {
    collections = collections.filter((it) => it.id !== c.id).concat(c);
    collections.sort((a, b) => a.name.localeCompare(b.name));
    select(c.id);
  }
  function variableValue(v) {
    if (v.type === "length") return `${v.value} mm`;
    if (v.type === "filament") return library.get(v.value)?.name || "Unassigned";
    return surfaces.find((s) => revision(s) === v.value)?.name || v.value || "Smooth";
  }
  function swatch(v) {
    const col = library.get(v.value)?.color;
    return v.type === "filament" && /^#[\da-f]{6}$/i.test(col || "")
      ? `<i class="collection-swatch" style="background:${col}"></i>`
      : "";
  }
  async function write(c, changes, affected = []) {
    const doc = getDoc(),
      touches = doc?.id && affected.includes(doc.id);
    const before = touches ? await read(designPath(doc.id)) : null;
    if (
      before &&
      isDirty() &&
      (before.revision !== doc.revision ||
        doc.cuts.length !== before.cuts.length ||
        doc.regions.length !== before.regions.length)
    )
      throw Error("Save your changes to this design before updating its shared variables.");
    const fresh = await read("design/collections/" + c.id, "PUT", { ...c, ...changes });
    record(fresh);
    if (before) {
      const after = await read(designPath(doc.id));
      const live = getDoc();
      if (live?.id === after.id && (before.revision !== after.revision || live.revision !== after.revision))
        reconcile(before, after);
    }
    const list = await read("design");
    Object.assign(catalog, list);
    syncButton();
    updateInspector();
    render();
    return fresh;
  }
  function valueField(v) {
    if (v.type === "length")
      return `<label>Value · mm<input name="value" type="number" step="any" min="0.001" required value="${esc(v.value)}"></label>`;
    if (v.type === "filament")
      return `<label>Filament<color-select><select name="value">${opt(0, "Unassigned", v.value)}${filaments.map((f) => opt(f.id, f.name, v.value)).join("")}</select></color-select></label>`;
    const historical =
      v.value && !surfaces.some((s) => revision(s) === v.value)
        ? opt(v.value, "Saved surface · " + v.value, v.value)
        : "";
    return `<label>Surface<select name="value">${opt("", "Smooth", v.value)}${historical}${surfaces.map((s) => opt(revision(s), s.name, v.value)).join("")}</select></label>`;
  }
  function variableForm() {
    if (!form || form.kind !== "variable") return "";
    const v = form.variable;
    return `<form class="collection-form" id="collection-variable-form"><h4>${form.existing ? "Edit variable" : "New variable"}</h4>
      <label>Name<input name="name" maxlength="60" required placeholder="e.g. Collar height" value="${esc(v.name)}"></label>
      <label>Type<select name="type" ${form.existing ? "disabled" : ""}>${Object.entries(types)
        .map(([key, name]) => opt(key, name, v.type))
        .join("")}</select></label>
      ${valueField(v)}<div><button class="secondary" type="button" data-cancel-form>Cancel</button><button class="primary">${form.existing ? "Save variable" : "Create variable"}</button></div></form>`;
  }
  function render() {
    if (!isOpen()) return;
    stopCards();
    const col = current(),
      doc = getDoc();
    const members =
      col?.members.map((id) => catalog.designs.find((d) => d.id === id)).filter(Boolean) || [];
    const available = catalog.designs.filter((d) => !col?.members.includes(d.id));
    const isMember = col?.members.includes(doc?.id);
    const picker = `<label>Collection<select id="collection-select">${collections.map((c) => opt(c.id, c.name, selected)).join("")}</select></label>`;
    const create = `<form class="collection-form" id="collection-create"><label>Collection name<input name="name" maxlength="80" placeholder="New collection" required></label><div>${collections.length ? '<button class="secondary" type="button" data-cancel-form>Cancel</button>' : ""}<button class="primary">Create collection</button></div></form>`;
    const header = page ? "" : '<header><button type="button" class="text-action" data-back>← Back to design</button><h2>Collections</h2></header>';
    const toolbar = page ? "" : `<div class="collection-toolbar">${collections.length ? `${picker}<button type="button" class="secondary" id="collection-new">New collection</button>` : ""}</div>
      ${form?.kind === "collection" || !collections.length ? create : ""}`;
    root.innerHTML = `${header}<div class="collection-body">${toolbar}
      <p class="collection-error" role="alert"></p>${
        col
          ? `<div class="collection-columns"><section class="collection-designs"><h3>Designs <small>${members.length}</small></h3>
        ${page && !members.length ? `<p class="collection-empty">${available.length ? "Add a saved design to this collection." : 'Start from a <a href="#objects/forms"><u>reference form</u></a>, then save your design to add it here.'}</p>` : ""}
        <div class="collection-members">${members
          .map(
            (
              d,
            ) => `<article><button type="button" class="saved-design-card" aria-label="Open ${esc(d.name)}" data-design-preview>
        <span class="saved-design-stage"><canvas aria-hidden="true"></canvas><small>Loading preview…</small></span><b>${esc(d.name)}</b></button>
        <button class="collection-remove" type="button" data-remove="${d.id}" title="Remove from collection" aria-label="Remove ${esc(d.name)} from collection">×</button></article>`,
          )
          .join("")}</div>
        <div class="collection-add-actions">${!page && !isMember ? `<button class="secondary" type="button" id="collection-add-current">${doc.id ? "Add current design" : "Save and add current design"}</button>` : ""}
        ${available.length ? '<button class="secondary" type="button" id="collection-add-saved">Add saved design</button>' : ""}</div>
        ${adding && available.length ? `<form class="collection-form" id="collection-add-form"><label>Saved design<select name="design" aria-label="Saved design">${available.map((d) => opt(d.id, d.name, 0)).join("")}</select></label><div><button type="button" class="secondary" data-cancel-form>Cancel</button><button class="primary">Add design</button></div></form>` : ""}
        </section><section class="collection-variables"><h3>Variables<button class="text-action" id="collection-new-variable">Add variable</button></h3>
        ${!col.variables.length && form?.kind !== "variable" ? '<p class="collection-empty">Share a cut height, filament or surface across these designs.</p>' : ""}
        ${col.variables.map((v, i) => `<button type="button" class="collection-variable" data-variable="${i}"><b>${esc(v.name)}</b><small>${types[v.type]}</small><span>${swatch(v)}${esc(variableValue(v))}</span></button>`).join("")}
        ${variableForm()}</section></div>`
          : ""
      }</div>`;
    const $ = (s) => root.querySelector(s);
    if (!page) $("[data-back]").onclick = close;
    if ($("#collection-new"))
      $("#collection-new").onclick = () => {
        form = { kind: "collection" };
        adding = false;
        render();
        $("#collection-create input").focus();
      };
    if ($("#collection-select"))
      $("#collection-select").onchange = (e) => {
        select(+e.target.value);
        form = null;
        adding = false;
        updateInspector();
        render();
      };
    root.querySelectorAll("[data-cancel-form]").forEach(
      (b) =>
        (b.onclick = () => {
          form = null;
          adding = false;
          render();
        }),
    );
    if ($("#collection-create"))
      $("#collection-create").onsubmit = later(async (e) => {
        const name = e.target.elements.name.value.trim();
        const created = await read("design/collections", "POST", {
          name,
          members: [],
          variables: [],
          bindings: [],
        });
        record(created);
        form = null;
        adding = false;
        render();
        updateInspector();
      });
    if (!col) return;
    if ($("#collection-add-current"))
      $("#collection-add-current").onclick = later(async () => {
        const item = getDoc().id ? getDoc() : await save();
        await write(col, { members: [...col.members, item.id] });
      });
    if ($("#collection-add-saved"))
      $("#collection-add-saved").onclick = () => {
        adding = true;
        form = null;
        render();
      };
    if ($("#collection-add-form"))
      $("#collection-add-form").onsubmit = later(async (e) => {
        const id = +e.target.elements.design.value;
        adding = false;
        await write(col, { members: [...col.members, id] });
      });
    root.querySelectorAll("[data-remove]").forEach(
      (b) =>
        (b.onclick = later(() => {
          const id = +b.dataset.remove;
          return write(col, {
            members: col.members.filter((x) => x !== id),
            bindings: col.bindings.filter((x) => x.design_id !== id),
          });
        })),
    );
    $("#collection-new-variable").onclick = () => {
      form = {
        kind: "variable",
        existing: false,
        variable: { key: crypto.randomUUID(), name: "", type: "length", value: 1 },
      };
      render();
      $("#collection-variable-form input").focus();
    };
    root.querySelectorAll("[data-variable]").forEach(
      (b) =>
        (b.onclick = () => {
          form = {
            kind: "variable",
            existing: true,
            variable: { ...col.variables[+b.dataset.variable] },
          };
          render();
          $("#collection-variable-form input").focus();
        }),
    );
    const vf = $("#collection-variable-form");
    if (vf) {
      vf.elements.type.onchange = (e) => {
        const v = form.variable;
        v.name = vf.elements.name.value;
        v.type = e.target.value;
        v.value = v.type === "length" ? 1 : v.type === "filament" ? filaments[0]?.id || 0 : "";
        render();
      };
      vf.onsubmit = later(async (e) => {
        const controls = e.target.elements,
          v = {
            ...form.variable,
            name: controls.name.value.trim(),
            value: controls.type.value === "surface" ? controls.value.value : +controls.value.value,
          };
        const vars = form.existing
          ? col.variables.map((other) => (other.key === v.key ? v : other))
          : [...col.variables, v];
        await write(
          col,
          { variables: vars },
          col.bindings.filter((b) => b.variable === v.key).map((b) => b.design_id),
        );
        form = null;
        render();
      });
    }
    if (members.length)
      disposeCards = mountDesignPreviews({
        grid: $(".collection-members"),
        viewport: page ? null : $(".collection-body"),
        designs: members,
        filaments: library,
        cache,
        readMesh,
        loadDesign: (d, signal) =>
          fetch("/api/v1/" + designPath(d.id), { signal }).then((r) => {
            if (!r.ok) throw Error("Could not open design.");
            return r.json();
          }),
        cacheKey: (d) => d.id + "@" + d.revision,
        chooseDesign: later(async (item) => {
          const sequence = life;
          const next = await read(designPath(item.id));
          if (sequence !== life || !isOpen()) return;
          if (page) select(col.id);
          else close();
          await choose(next);
        }),
      });
  }
  async function open() {
    if (page || isOpen()) return;
    const dialog = document.createElement("dialog");
    root = dialog;
    dialog.className = "design-collections";
    dialog.setAttribute("aria-label", "Design collections");
    dialog.innerHTML = '<p role="status">Opening collections…</p>';
    document.body.append(dialog);
    dialog.showModal();
    const sequence = ++life;
    dialog.addEventListener(
      "close",
      () => {
        dialog.remove();
        if (root !== dialog) return;
        life++;
        stopCards();
        root = null;
        form = null;
        adding = false;
        syncButton();
      },
      { once: true },
    );
    try {
      await loaded;
      const [list] = await Promise.all([read("design"), load()]);
      if (sequence !== life) return;
      Object.assign(catalog, list);
      const active =
        membership().find((c) => c.id === selected) || membership()[0] || current() || collections[0];
      select(active?.id || 0);
      render();
    } catch (e) {
      if (sequence === life) {
        dialog.innerHTML = `<button class="secondary">Back to design</button><p role="alert">${esc(e.message)}</p>`;
        dialog.querySelector("button").onclick = close;
      }
    }
  }
  function bindInspector(pane, region, band) {
    const doc = getDoc(),
      groups = membership(),
      col = groups.find((c) => c.id === selected) || groups[0];
    if (!col) return;
    const targets = [
      { target: "cut", index: band - 1, label: "Lower cut", input: "#band-from" },
      { target: "cut", index: band, label: "Upper cut", input: "#band-to" },
      { target: "region_filament", index: region, label: "Filament", input: "#region-filament" },
      { target: "region_surface", index: region, label: "Surface", input: "#region-surface" },
    ].filter((t) => pane.querySelector(t.input)?.matches("input, select"));
    if (!targets.length) return;
    const panel = document.createElement("section");
    panel.className = "collection-links";
    panel.innerHTML = `<h3>Collection links<button class="text-action" type="button">${esc(col.name)}</button></h3>`;
    panel.querySelector("button").onclick = () => {
      select(col.id);
      open();
    };
    for (const item of targets) {
      const { target, index, input, label } = item,
        isTarget = (b) => b.design_id === doc.id && b.target === target && b.index === index;
      const owner = groups.find((g) => g.bindings.some(isTarget)),
        binding = owner?.bindings.find(isTarget);
      const vars = (owner || col).variables.filter((v) => v.type === targetTypes[target]);
      if (!vars.length) continue;
      const row = document.createElement("label");
      const control = pane.querySelector(input);
      row.innerHTML = `${label}<select data-link-target="${target}" data-link-index="${index}" ${owner && owner.id !== col.id ? "disabled" : ""}>${opt("", "Independent", binding?.variable || "")}${vars.map((v) => opt(v.key, v.name + " · " + variableValue(v), binding?.variable)).join("")}</select>`;
      if (binding) {
        control.disabled = true;
        control.title = `Linked to ${owner.name} · ${owner.variables.find((v) => v.key === binding.variable)?.name}`;
      }
      const field = row.querySelector("select");
      field.onchange = later(async () => {
        const variable = field.value,
          bindings = col.bindings.filter((b) => !isTarget(b));
        if (variable) bindings.push({ design_id: doc.id, target, index, variable });
        try {
          await write(col, { bindings }, [doc.id]);
        } catch (e) {
          field.value = binding?.variable || "";
          throw e;
        }
      });
      panel.append(row);
    }
    pane.append(panel);
  }
  if (page) {
    root.classList.add("collection-page");
    render();
  } else button.onclick = open;
  return { close, bindInspector, syncButton, linkFor, incompatibleLink };
}
