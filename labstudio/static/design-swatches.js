import { designMasks } from "./mask-paint.js";
import { esc, icon } from "./ui.js";
import { bandsOf, containingBand } from "./design-bands.js";

const labels = { filament: "Filaments", surface: "Surfaces", pattern: "Patterns" };
const safeColor = (hex) => (/^#[\da-f]{6}$/i.test(hex) ? hex : "#bcbab6");

function motif(rows, palette) {
  if (!rows?.length || !rows[0]?.length) return "";
  const canvas = document.createElement("canvas");
  const width = (canvas.width = rows[0].length),
    height = (canvas.height = rows.length);
  const ctx = canvas.getContext("2d");
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      ctx.fillStyle = palette[rows[y][x]] || "#aaa";
      ctx.fillRect(x, height - 1 - y, 1, 1);
    }
  return `background-image:url(${canvas.toDataURL()});background-size:85% 85%`;
}

function inUse(doc, library, profiles, patterns) {
  const groups = { filament: new Map(), surface: new Map(), pattern: new Map() };
  const bands = bandsOf(doc);
  function add(kind, key, item, target) {
    const store = groups[kind];
    if (!store.has(key)) store.set(key, { ...item, targets: [] });
    const targets = store.get(key).targets;
    if (!targets.includes(target)) targets.push(target);
  }
  function ink(id, target) {
    const f = library.get(id);
    if (f)
      add(
        "filament",
        id,
        { name: f.name, info: f.material, style: "background-color:" + safeColor(f.color) },
        target,
      );
  }
  function assignment(r, target) {
    const profile = profiles.get(r.surface);
    add(
      "surface",
      r.surface || "",
      {
        name: profile?.name || (r.surface ? "Saved surface" : "Smooth"),
        texture: profile?.kind || "smooth",
      },
      target,
    );
    const pattern =
      doc.pattern_specs?.[r.pattern] || patterns.find((p) => p.id + "@" + p.revision === r.pattern);
    if (pattern) {
      add("pattern", r.pattern, { name: pattern.name, pattern }, target);
      pattern.palette.forEach((id) => ink(id, target));
    } else if (r.surface_inks) {
      const roles = { ...profile?.bindings, ...r.surface_settings?.bindings };
      ink(roles.ground || r.filament, target);
      Object.values(roles).forEach((id) => ink(id, target));
    } else ink(r.filament, target);
  }
  doc.regions.forEach((region, i) => {
    const band = containingBand(bands, i);
    const label =
      doc.part_names?.[i] ||
      (band.count === 1
        ? "Band " + (band.index + 1)
        : `Band ${band.index + 1} · Sector ${i - band.start + 1}`);
    assignment(region, { type: "region", id: i, label });
  });
  for (const {part,region} of designMasks(doc)) {
    if (region.ranges?.length) assignment(region, { type:"mask", id:region.id, part,
      label:part===null?region.name:doc.part_names[part]+" · "+region.name });
  }
  for (const [id, face] of Object.entries(doc.face_inlays || {}))
    if (face)
      ink(face.filament, { type: "face", id, label: (id === "front" ? "Front" : "Back") + " inlay" });
  (doc.stamps || []).forEach((s, i) => ink(s.filament, { type: "stamp", id: i, label: s.name }));
  (doc.surface_strokes || []).forEach((s,i) => {
    if (s.filament) ink(s.filament,{type:"stroke",id:i,label:"Surface stroke "+(i+1)});
  });
  const lines = new Map();
  for (const stroke of doc.slice_paint || [])
    lines.set(stroke.filament, { type: "line", label: "Layer paint" });
  lines.forEach((target, id) => ink(id, target));
  return Object.entries(groups).map(([kind, entries]) => [kind, [...entries.values()]]);
}

function chip(item) {
  return `<i aria-hidden="true" class="in-use-chip" data-texture="${esc(item.texture || "")}" style="${esc(item.style || "")}"></i>`;
}

export function designSwatches(workspace, library, profiles, patterns, choose) {
  const rail = workspace.querySelector(".design-in-use");
  const menu = document.createElement("div");
  menu.className = "in-use-menu";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", "Swatch assignments");
  workspace.append(menu);
  let groups = [],
    previous,
    anchor;
  const signatures = new Map();
  function open(kind, index, button) {
    anchor = button;
    const entries = groups.find(([key]) => key === kind)?.[1] || [];
    const item = entries[index];
    menu.innerHTML =
      `<header><strong>${esc(item?.name || labels[kind])}</strong><button type="button" title="Close" aria-label="Close">${icon("x", 14)}</button></header>` +
      (item
        ? `<small>${esc([item.info, "Used in"].filter(Boolean).join(" · "))}</small>` +
          item.targets
            .map(
              (t, i) =>
                `<button type="button" data-target="${i}">${esc(t.label)}${icon("arrow", 13)}</button>`,
            )
            .join("")
        : entries
            .map(
              (entry, i) =>
                `<button type="button" data-entry="${i}">${chip(entry)}${esc(entry.name)}</button>`,
            )
            .join(""));
    menu.querySelector("header button").onclick = () => {
      menu.hidePopover();
      anchor.focus();
    };
    menu.querySelectorAll("[data-target]").forEach(
      (b) =>
        (b.onclick = () => {
          menu.hidePopover();
          choose(item.targets[+b.dataset.target], kind);
        }),
    );
    menu
      .querySelectorAll("[data-entry]")
      .forEach((b) => (b.onclick = () => open(kind, +b.dataset.entry, button)));
    menu.showPopover();
    const a = button.getBoundingClientRect(),
      box = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(a.left - box.width - 8, innerWidth - box.width - 8)) + "px";
    menu.style.top =
      Math.max(8, Math.min(a.top + (a.height - box.height) / 2, innerHeight - box.height - 8)) + "px";
    menu.querySelector("header button").focus({ preventScroll: true });
  }
  rail.onclick = (e) => {
    const b = e.target.closest("button[data-kind]");
    if (b) open(b.dataset.kind, +b.dataset.index, b);
  };
  return {
    update(doc) {
      const next = inUse(doc, library, profiles, patterns);
      const key = JSON.stringify(next);
      if (key === previous) return;
      previous = key;
      groups = next;
      menu.hidePopover();
      for (const [, items] of groups)
        for (const item of items)
          if (item.pattern) {
            const colors = item.pattern.palette.map((id) => safeColor(library.get(id)?.color));
            const key = JSON.stringify([item.pattern.rows, colors]);
            if (!signatures.has(key)) {
              if (signatures.size > 48) signatures.clear();
              signatures.set(key, motif(item.pattern.rows, colors));
            }
            item.style = signatures.get(key);
          }
      rail.innerHTML = groups
        .filter(([, items]) => items.length)
        .map(
          ([kind, items]) =>
            `<div class="in-use-group" role="group" aria-label="${labels[kind]}">` +
            items
              .slice(0, 4)
              .map(
                (item, i) =>
                  `<button type="button" data-kind="${kind}" data-index="${i}" title="${esc(item.name)} · ${labels[kind]}" aria-label="${esc(item.name)} · ${labels[kind]}" aria-haspopup="dialog">${chip(item)}</button>`,
              )
              .join("") +
            (items.length > 4
              ? `<button type="button" data-kind="${kind}" data-index="-1" aria-label="All ${labels[kind].toLowerCase()}" title="All ${labels[kind].toLowerCase()}">+${items.length - 4}</button>`
              : "") +
            "</div>",
        )
        .join("");
    },
  };
}
