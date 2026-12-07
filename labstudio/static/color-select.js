// Keep the native field for labels, forms and change events. The popup renders
// the same options with their filament colors on both WebKit and Chromium.
let library = new Map();
export function setFilamentColors(filaments) {
  library = new Map(filaments.map(f => [String(f.id), f.color]));
  for (const field of document.querySelectorAll("color-select")) field.refresh();
}

function paint(option) {
  if (!option) return "";
  const colors = (option.dataset.colors ?? library.get(option.value) ?? "").split(/\s+/)
    .filter(hex => /^#[a-f\d]{6}$/i.test(hex));
  if (colors.length < 2) return colors[0] || "";
  const stops = colors.map((hex, i) => hex + " " + (100 * i / colors.length) + "% " + (100 * (i + 1) / colors.length) + "%");
  return "linear-gradient(90deg, " + stops.join(",") + ")";
}

let active = null;
function close() {
  if (!active) return;
  const restoreFocus = document.activeElement === active.menu ? active.returnFocus : null;
  active.select.setAttribute("aria-expanded", "false");
  active.select.removeAttribute("aria-controls");
  active.select.removeAttribute("aria-activedescendant");
  active.menu.remove();
  active = null;
  restoreFocus?.focus({preventScroll:true});
}
function highlight(index) {
  const row = active?.menu.querySelector('[data-index="' + index + '"]');
  if (!row || row.getAttribute("aria-disabled") === "true") return;
  active.menu.querySelector("[data-active]")?.removeAttribute("data-active");
  row.setAttribute("data-active", "");
  active.index = index;
  (active.returnFocus ? active.menu : active.select).setAttribute("aria-activedescendant", row.id);
  row.scrollIntoView({block:"nearest"});
}
function choose(index) {
  const {select} = active;
  const changed = select.selectedIndex !== index;
  if (!select.options[index] || select.options[index].matches(":disabled")) return;
  close();
  if (!changed) return;
  select.selectedIndex = index;
  select.dispatchEvent(new Event("input", {bubbles:true}));
  select.dispatchEvent(new Event("change", {bubbles:true}));
  // An Inspector change can replace the entire section during the change event.
  if (!select.isConnected && document.activeElement === document.body) {
    const replacement = select.id ? document.getElementById(select.id) :
      select.hasAttribute("data-ink") && document.querySelector('select[data-ink="' + Number(select.dataset.ink) + '"]');
    replacement?.focus?.({preventScroll:true});
  }
}
export function openColorSelect(select, {anchor, returnFocus} = {}) {
  close();
  if (select.disabled || !select.options.length) return;
  const menu = document.createElement("div");
  menu.id = "filament-color-options";
  menu.className = "color-options";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", select.getAttribute("aria-label") || "Color options");
  let group;
  for (const option of select.options) {
    if (option.hidden) continue;
    if (option.parentElement !== group) {
      group = option.parentElement;
      if (group.tagName === "OPTGROUP") {
        const heading = document.createElement("div");
        heading.className = "color-option-group";
        heading.textContent = group.label;
        menu.append(heading);
      }
    }
    const row = document.createElement("div");
    row.id = menu.id + "-" + option.index;
    row.dataset.index = option.index;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(option.selected));
    if (option.matches(":disabled")) row.setAttribute("aria-disabled", "true");
    const chip = document.createElement("i");
    chip.setAttribute("aria-hidden", "true");
    chip.style.background = paint(option);
    row.append(chip, document.createTextNode(option.label));
    menu.append(row);
  }
  if (!anchor) select.focus({preventScroll:true});
  (select.closest("dialog[open]") || document.body).append(menu);
  active = {select, menu, returnFocus, index: -1, prefix:"", typedAt:0};
  select.setAttribute("aria-controls", menu.id);
  select.setAttribute("aria-expanded", "true");
  const box = anchor ? {left:anchor.x, top:anchor.y, bottom:anchor.y, width:220} : select.getBoundingClientRect();
  const gap = 4, edge = 8;
  menu.style.minWidth = Math.min(box.width, innerWidth - 2 * edge) + "px";
  const below = innerHeight - box.bottom - edge - gap, above = box.top - edge - gap;
  const upwards = below < menu.offsetHeight && above > below;
  menu.style.maxHeight = Math.min(320, upwards ? above : below) + "px";
  menu.style.left = Math.max(edge, Math.min(box.left, innerWidth - edge - menu.offsetWidth)) + "px";
  menu.style.top = (upwards ? box.top - gap - menu.offsetHeight : box.bottom + gap) + "px";
  menu.onmousedown = e => e.preventDefault(); // Keep focus on the combobox.
  menu.onclick = e => {
    const row = e.target.closest("[data-index]");
    if (row) choose(+row.dataset.index);
  };
  if (anchor) {
    menu.tabIndex = -1;
    menu.onkeydown = event => keydown(event, select);
    menu.focus({preventScroll:true});
  }
  highlight(select.selectedIndex);
}

function keydown(event, select) {
  if (!active || active.select !== select) {
    if (![" ", "Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    openColorSelect(select);
    return;
  }
  const {index, menu} = active;
  const selectable = [...menu.querySelectorAll('[data-index]:not([aria-disabled="true"])')];
  const at = selectable.findIndex(row => +row.dataset.index === index);
  let row;
  switch (event.key) {
    case "Tab": close(); return;
    case "Escape": close(); event.stopPropagation(); break;
    case "Enter": case " ": choose(index); break;
    case "ArrowDown": row = selectable[Math.min(at + 1, selectable.length - 1)]; break;
    case "ArrowUp": row = selectable[Math.max(0, at - 1)]; break;
    case "Home": row = selectable[0]; break;
    case "End": row = selectable.at(-1); break;
    default: {
      if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
      const now = performance.now();
      active.prefix = (now - active.typedAt < 650 ? active.prefix : "") + event.key.toLowerCase();
      active.typedAt = now;
      row = selectable.find(el => el.textContent.trim().toLowerCase().startsWith(active.prefix));
    }
  }
  event.preventDefault();
  if (row) highlight(+row.dataset.index);
}

document.addEventListener("pointerdown", e => {
  if (active && !active.menu.contains(e.target) && e.target !== active.select) close();
}, true);
document.addEventListener("scroll", e => {
  if (active && !active.menu.contains(e.target)) close();
}, true);
document.addEventListener("close", close, true);
window.addEventListener("resize", close);

class ColorSelect extends HTMLElement {
  connectedCallback() {
    this.observer = new MutationObserver(() => this.refresh());
    this.observer.observe(this, {childList:true, subtree:true, attributes:true, attributeFilter:["selected","data-colors","disabled"]});
    this.oninput = this.onchange = () => queueMicrotask(() => this.refresh());
    this.onfocusout = () => { if (active?.select === this.querySelector("select")) close(); };
    this.onmousedown = e => {
      if (e.button || !e.target.matches("select:enabled")) return;
      e.preventDefault();
      if (active?.select === e.target) close(); else openColorSelect(e.target);
    };
    this.onkeydown = e => { if (e.target.matches("select:enabled")) keydown(e, e.target); };
    queueMicrotask(() => this.refresh());
  }
  refresh() {
    const color = paint(this.querySelector("select")?.selectedOptions[0]);
    let chip = this.querySelector(".choice-chip");
    if (!chip) {
      chip = document.createElement("i");
      chip.className = "choice-chip";
      chip.setAttribute("aria-hidden", "true");
      this.prepend(chip);
    }
    chip.hidden = !color;
    chip.style.background = color;
    this.toggleAttribute("data-painted", !!color);
  }
  disconnectedCallback() {
    this.observer.disconnect();
    if (active && this.contains(active.select)) close();
  }
}
customElements.define("color-select", ColorSelect);
