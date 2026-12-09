import { esc, icon } from "./ui.js";
import { swatchesInDesign } from "./design-swatch-edits.js";

const plural = { filament: "Filaments", surface: "Surfaces", pattern: "Patterns" };
const singular = { filament: "Filament", surface: "Surface", pattern: "Print pattern" };
const safeColor = hex => /^#[\da-f]{6}$/i.test(hex) ? hex : "#bcbab6";
const selectorOption = (key, label, selected) =>
  `<option value="${esc(key)}" ${String(key) === String(selected) ? "selected" : ""}>${esc(label)}</option>`;

function motif(rows, colors) {
  if (!rows?.length || !rows[0]?.length) return "";
  const canvas = document.createElement("canvas");
  canvas.width = rows[0].length;
  canvas.height = rows.length;
  const ctx = canvas.getContext("2d");
  rows.forEach((row,y) => row.forEach((ink,x) => {
    ctx.fillStyle = colors[ink];
    ctx.fillRect(x, canvas.height-1-y, 1, 1);
  }));
  return `background-image:url(${canvas.toDataURL()});background-size:85% 85%`;
}

function chip(item) {
  return `<i aria-hidden="true" class="in-use-chip" data-texture="${esc(item.texture || "")}" style="${esc(item.style || "")}"></i>`;
}

export function designSwatches(workspace, catalog, {choose, apply}) {
  const rail = workspace.querySelector(".design-in-use");
  const menu = document.createElement("div");
  menu.className = "in-use-menu";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-labelledby", "in-use-title");
  workspace.append(menu);
  const tiles = new Map();
  let groups = new Map(), selected, previous, updating = false;
  const lookup = (kind, key) => groups.get(kind)?.find(item=>String(item.key)===String(key));
  const anchorFor = (kind,key) => Array.from(rail.querySelectorAll("button")).find(
    b=>b.dataset.kind===kind && b.dataset.key===String(key));
  const focus = element => element?.focus({preventScroll:true});

  function position() {
    if (!selected || !menu.matches(":popover-open")) return;
    const anchor = anchorFor(selected.kind,selected.key);
    if (!anchor) return;
    const a = anchor.getBoundingClientRect(), box = menu.getBoundingClientRect();
    const left = a.left >= box.width+16 ? a.left-box.width-8 : a.right+8;
    menu.style.left = Math.max(8, Math.min(left, innerWidth-box.width-8))+"px";
    menu.style.top = Math.max(8, Math.min(a.top+(a.height-box.height)/2, innerHeight-box.height-8))+"px";
  }

  function choices(kind,item) {
    const entries = new Map();
    if (kind === "filament") {
      for (const f of catalog.library.values()) entries.set(f.id,f.name);
    } else if (kind === "surface") {
      entries.set("", "Smooth");
      for (const [key,profile] of catalog.profiles)
        if (profile.kind !== "layered_check") entries.set(key,profile.name);
    } else {
      entries.set("", "Solid filament");
      for (const [key,pattern] of catalog.patterns) entries.set(key,pattern.name);
      for (const other of groups.get("pattern") || []) entries.set(other.key,other.name);
    }
    if (!entries.has(item.key)) entries.set(item.key,item.name);
    return [...entries].map(([key,name])=>selectorOption(key,name,item.key)).join("");
  }

  function form(kind,item) {
    const select = `<select id="in-use-replacement">${choices(kind,item)}</select>`;
    const pattern = item.pattern;
    const patternControls = kind === "pattern" && pattern ? `<div class="in-use-pattern-fields">
      <div class="in-use-inks">${pattern.palette.map((id,i)=>`<label>Ink ${i+1}<color-select><select data-pattern-ink="${i}">${[...catalog.library.values()].map(f=>selectorOption(f.id,f.name,id)).join("")}</select></color-select></label>`).join("")}</div>
      <div class="in-use-scale"><label>Wrap repeats<input name="repeats" type="number" min="1" max="12" step="1" value="${pattern.repeats??4}" required></label>
      <label>Layers per course<input name="stretch" type="number" min="1" max="8" step="1" value="${pattern.stretch??1}" required></label></div></div>` : "";
    return `<form class="in-use-editor"><label>${kind === "pattern" ? "Pattern" : "Replace with"}
      ${kind === "filament" ? "<color-select>"+select+"</color-select>" : select}</label>${patternControls}
      <button class="primary" type="submit" disabled>Apply to design</button><p role="alert" hidden></p></form>`;
  }

  function render(kind,item) {
    const n = item.targets.length;
    menu.innerHTML = `<header>${chip(item)}<div><small>${singular[kind]}</small><h3 id="in-use-title">${esc(item.name)}</h3></div>
      <button type="button" data-close aria-label="Close swatch editor">${icon("x",16)}</button></header>
      ${form(kind,item)}
      <section class="in-use-assignments"><h4>Used in <span>${n}</span></h4><div class="in-use-targets">
      ${item.targets.map((t,i)=>`<button type="button" data-target="${i}"><span>${esc(t.label)}</span><small>${esc(t.detail || "")}</small>${icon("arrow",13)}</button>`).join("")}
      </div></section>`;
    const editor = menu.querySelector("form"), replace = editor.querySelector("#in-use-replacement");
    const settings = editor.querySelector(".in-use-pattern-fields"), button = editor.querySelector('[type="submit"]');
    const inputs = [...editor.querySelectorAll("[data-pattern-ink]")];
    function edits() {
      return { palette: inputs.map(el=>Number(el.value)), repeats:editor.elements.repeats.valueAsNumber,
        stretch:editor.elements.stretch.valueAsNumber };
    }
    function sync() {
      const replacing = String(item.key) !== replace.value;
      let dirty = replacing;
      if (settings) {
        settings.hidden = replacing;
        for (const field of settings.querySelectorAll("input,select")) field.disabled = replacing;
        if (!replacing) {
          const next = edits(), current = item.pattern;
          dirty = next.palette.some((ink,i)=>ink!==current.palette[i]) ||
            next.repeats !== (current.repeats??4) || next.stretch !== (current.stretch??1);
        }
      }
      button.disabled = !dirty;
      position();
    }
    editor.oninput = editor.onchange = sync;
    menu.querySelector("[data-close]").onclick = () => {
      menu.hidePopover();
      focus(anchorFor(kind,item.key));
    };
    menu.querySelector(".in-use-targets").onclick = e => {
      const row = e.target.closest("[data-target]");
      if (!row) return;
      const target = item.targets[Number(row.dataset.target)];
      menu.hidePopover();
      choose(target, kind, item.key);
    };
    editor.onsubmit = e => {
      e.preventDefault();
      if (button.disabled) return;
      const dest = kind === "filament" ? Number(replace.value) : replace.value;
      const replacement = item.key !== dest;
      const alert = editor.querySelector('[role="alert"]');
      updating = true;
      try {
        const ok = apply(kind, item.key, dest, !replacement && settings ? edits() : null);
        if (!ok) return;
        const next = lookup(kind,dest);
        if (next) open(kind,next);
        else {
          menu.hidePopover();
          focus(rail.querySelector("button") || workspace.querySelector("#tool-select"));
        }
      } catch(error) {
        alert.textContent = error.message;
        alert.hidden = false;
        position();
      } finally { updating = false; }
    };
  }

  function open(kind,item) {
    selected = {kind,key:item.key,signature:JSON.stringify(item)};
    render(kind,item);
    menu.showPopover();
    rail.querySelectorAll("[aria-expanded=true]").forEach(el=>el.setAttribute("aria-expanded","false"));
    anchorFor(kind,item.key)?.setAttribute("aria-expanded","true");
    position();
    focus(menu.querySelector("#in-use-replacement"));
  }
  rail.onclick = e => {
    const b = e.target.closest("button[data-kind]");
    if (!b) return;
    const item = lookup(b.dataset.kind,b.dataset.key);
    if (item) open(b.dataset.kind,item);
  };
  menu.addEventListener("toggle", () => {
    if (menu.matches(":popover-open")) return;
    selected = null;
    rail.querySelectorAll("[aria-expanded=true]").forEach(el=>el.setAttribute("aria-expanded","false"));
  });
  const observer = new ResizeObserver(position);
  observer.observe(rail);
  observer.observe(workspace);
  observer.observe(menu);
  rail.addEventListener("scroll",position,{passive:true});
  return {
    dispose() { observer.disconnect(); },
    update(doc) {
      const next = swatchesInDesign(doc,catalog);
      const signature = JSON.stringify(next);
      if (signature === previous) return;
      previous = signature;
      groups = new Map(next);
      const scroll = rail.scrollTop;
      for (const [kind,items] of groups) for (const item of items) {
        if (kind === "filament") item.style = "background-color:"+safeColor(catalog.library.get(item.key)?.color);
        if (item.pattern) {
          const colors = item.pattern.palette.map(id=>safeColor(catalog.library.get(id)?.color));
          const key = JSON.stringify([item.pattern.rows,colors]);
          if (!tiles.has(key)) {
            if (tiles.size >= 64) tiles.clear();
            tiles.set(key,motif(item.pattern.rows,colors));
          }
          item.style = tiles.get(key);
        }
      }
      rail.innerHTML = [...groups].filter(([,items])=>items.length).map(([kind,items])=>
        `<div class="in-use-group" role="group" aria-label="${plural[kind]}">${items.map(item=>
          `<button type="button" data-kind="${kind}" data-key="${esc(item.key)}" title="${esc(item.name)} · ${plural[kind]}" aria-label="${esc(item.name)} · ${plural[kind]}" aria-haspopup="dialog" aria-expanded="false">${chip(item)}</button>`).join("")}</div>`
      ).join("");
      rail.scrollTop = scroll;
      if (!updating && selected && menu.matches(":popover-open")) {
        const item = lookup(selected.kind,selected.key);
        if (!item) menu.hidePopover();
        else if (JSON.stringify(item) !== selected.signature) open(selected.kind,item);
        else {
          anchorFor(selected.kind,item.key)?.setAttribute("aria-expanded","true");
          position();
        }
      }
    }
  };
}
