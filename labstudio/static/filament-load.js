import { api, esc, notice } from "./ui.js";
import { slotNames } from "./devices.js";

const slotLabel = (slot) => (slot === "rear" ? "Rear spool" : "AMS slot " + slot.slice(3));

export function bindFilamentLoad(button, output, row, state, addPrinter) {
  const locations = state.devices.flatMap((device) =>
    slotNames(device)
      .filter((slot) => device.loads?.[slot] === row.id)
      .map((slot) => device.name + " · " + slotLabel(slot)),
  );
  output.textContent = locations.length ? "Loaded on " + locations.join(" / ") : "";
  if (state.devices.length !== 1 || slotNames(state.devices[0]).length > 1) {
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
  }
  button.onclick = () =>
    openLoadMenu({
      row,
      anchor: button,
      state,
      addPrinter,
      report(message) {
        output.textContent = message;
      },
    });
}

function destinations(devices, filaments, row, assign) {
  const owned = new Map(filaments.map((f) => [f.id, f]));
  function slotItem(device, slot) {
    const id = device.loads?.[slot];
    const occupant = owned.get(id);
    return {
      label: slotLabel(slot),
      detail: occupant?.name || (id ? "Loaded filament" : "Empty"),
      color: occupant?.color,
      current: id === row.id,
      run: () => assign(device, slot),
    };
  }
  function printerItem(device) {
    const slots = slotNames(device).map((slot) => slotItem(device, slot));
    if (slots.length === 1)
      return { ...slots[0], label: device.name, detail: slots[0].label + " · " + slots[0].detail };
    return { label: device.name, detail: "AMS 2 Pro", children: slots };
  }
  if (devices.length === 1) {
    const slots = slotNames(devices[0]).map((slot) => slotItem(devices[0], slot));
    if (slots.length === 1)
      return { ...slots[0], label: "Load filament", detail: devices[0].name + " · " + slots[0].detail };
    return { label: "Load filament", children: slots };
  }
  return { label: "Load filament", children: devices.map(printerItem) };
}

let dismiss;
export function closeLoadMenu() {
  dismiss?.();
}

// Keep the menu outside the moving gallery. Inside a modal, portal it to the dialog
// itself so it stays above the sheet and outside its scroll container.
async function openLoadMenu({ row, anchor, point, state, addPrinter, report }) {
  if (!point && anchor.getAttribute("aria-expanded") === "true") {
    dismiss?.(true);
    return;
  }
  closeLoadMenu();
  const dialog = anchor.closest("dialog[open]");
  const host = document.createElement("div");
  host.className = "filament-load-menu";
  (dialog || document.body).append(host);
  const events = new AbortController();
  const signal = events.signal;
  const panels = [];
  let hoverTimer,
    saving = false;
  function close(restore = false) {
    if (signal.aborted) return;
    clearTimeout(hoverTimer);
    events.abort();
    host.remove();
    if (dismiss === close) dismiss = undefined;
    if (anchor.hasAttribute("aria-expanded")) anchor.setAttribute("aria-expanded", "false");
    if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  dismiss = close;
  if (!point && anchor.hasAttribute("aria-haspopup")) anchor.setAttribute("aria-expanded", "true");
  const tell = (message) => {
    if (report && anchor.isConnected && dialog?.open) report(message);
    else notice(message);
  };

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!host.contains(event.target) && (point || !anchor.contains(event.target))) close();
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "focusin",
    (event) => {
      if (event.target !== anchor && !host.contains(event.target)) close();
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    },
    { capture: true, signal },
  );
  // Modal focus can scroll its own sheet after the opening click. Dismiss on
  // deliberate scrolling outside the menu, not on that layout adjustment.
  for (const type of ["wheel", "touchmove"])
    document.addEventListener(
      type,
      (event) => {
        if (!host.contains(event.target)) close();
      },
      { capture: true, passive: true, signal },
    );
  window.addEventListener("resize", () => close(), { signal });
  window.addEventListener("blur", () => close(), { signal });
  window.addEventListener("hashchange", () => close(), { signal });
  dialog?.addEventListener("close", () => close(), { signal });

  function popTo(depth) {
    clearTimeout(hoverTimer);
    while (panels.length > depth) {
      const entry = panels.pop();
      entry.parent?.setAttribute("aria-expanded", "false");
      entry.menu.remove();
    }
    if (panels.length) panels[panels.length - 1].menu.hidden = false;
  }
  function back(entry) {
    popTo(panels.indexOf(entry));
    entry.parent?.focus({ preventScroll: true });
  }
  function show(items, parent, depth, focus = true) {
    if (panels[depth]?.parent === parent && parent) {
      if (focus) {
        popTo(depth + 1);
        panels[depth].menu.querySelector("button:not(.load-back)").focus({ preventScroll: true });
      }
      return;
    }
    popTo(depth);
    const menu = document.createElement("div");
    menu.className = "load-panel";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", parent?.querySelector(".load-name")?.textContent || "Load filament");
    const entry = { menu, parent };
    panels.push(entry);
    host.append(menu);
    menu.onpointerenter = () => clearTimeout(hoverTimer);
    for (const item of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.tabIndex = -1;
      button.innerHTML =
        '<span class="load-copy"><span class="load-name">' +
        esc(item.label) +
        "</span>" +
        (item.detail
          ? '<span class="load-detail">' +
            (item.color ? '<i aria-hidden="true"></i>' : "") +
            esc(item.detail) +
            "</span>"
          : "") +
        "</span>";
      if (item.color) button.querySelector("i").style.backgroundColor = item.color;
      if (item.current) {
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("aria-label", item.label + " · " + item.detail + " · Already loaded");
        button.insertAdjacentHTML("beforeend", '<span aria-hidden="true">✓</span>');
      }
      if (item.children) {
        button.setAttribute("aria-haspopup", "menu");
        button.setAttribute("aria-expanded", "false");
        button.insertAdjacentHTML("beforeend", '<span class="load-chevron" aria-hidden="true"></span>');
      }
      button.onpointerenter = (event) => {
        if (event.pointerType !== "mouse" || matchMedia("(max-width: 680px)").matches) return;
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(
          () => (item.children ? show(item.children, button, depth + 1, false) : popTo(depth + 1)),
          130,
        );
      };
      button.onpointerleave = () => clearTimeout(hoverTimer);
      button.onclick = () => {
        if (saving || item.current) return;
        if (item.children) show(item.children, button, depth + 1);
        else item.run();
      };
      menu.append(button);
    }
    const margin = 5;
    const rect = menu.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    let x = point?.x ?? box.left,
      y = point?.y ?? box.bottom + 4;
    if (!point && y + rect.height > innerHeight - margin && box.top >= rect.height + margin)
      y = box.top - rect.height - 4;
    if (parent) {
      const from = parent.getBoundingClientRect();
      const ancestors = panels
        .slice(0, -2)
        .filter((p) => !p.menu.hidden)
        .map((p) => p.menu.getBoundingClientRect());
      const fits = (left) =>
        left >= margin &&
        left + rect.width <= innerWidth - margin &&
        !ancestors.some((r) => left < r.right - 2 && left + rect.width > r.left + 2);
      const right = from.right + 1,
        left = from.left - rect.width - 1;
      if (innerWidth > 680 && (fits(right) || fits(left))) {
        x = fits(right) ? right : left;
        y = from.top - 4;
      } else {
        const previous = panels[depth - 1].menu;
        const base = previous.getBoundingClientRect();
        x = base.left;
        y = base.top;
        previous.hidden = true;
        focus = true;
        const goBack = document.createElement("button");
        goBack.type = "button";
        goBack.className = "load-back";
        goBack.setAttribute("role", "menuitem");
        goBack.tabIndex = -1;
        goBack.textContent = "‹ Back";
        goBack.onclick = () => back(entry);
        menu.prepend(goBack);
      }
      parent.setAttribute("aria-expanded", "true");
    }
    menu.style.left = Math.max(margin, Math.min(x, innerWidth - rect.width - margin)) + "px";
    menu.style.top = Math.max(margin, Math.min(y, innerHeight - menu.offsetHeight - margin)) + "px";
    if (focus) menu.querySelector("button:not(.load-back)").focus({ preventScroll: true });
    menu.onkeydown = (event) => {
      const buttons = [...menu.children];
      const index = buttons.indexOf(document.activeElement);
      switch (event.key) {
        case "ArrowDown":
          buttons[(index + 1) % buttons.length].focus();
          break;
        case "ArrowUp":
          buttons[(index - 1 + buttons.length) % buttons.length].focus();
          break;
        case "Home":
          buttons[0].focus();
          break;
        case "End":
          buttons.at(-1).focus();
          break;
        case "ArrowRight":
          if (event.target.hasAttribute("aria-haspopup")) event.target.click();
          break;
        case "ArrowLeft":
          if (parent) back(entry);
          break;
        case "Tab":
          close(true);
          return;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
  }

  async function assign(device, slot) {
    if (saving) return;
    saving = true;
    close(true);
    try {
      // The picker shows this revision's occupants. A concurrent change must
      // prompt a fresh choice before we replace a different spool.
      const saved = await (
        await api("devices/" + device.id, "PUT", {
          ...device,
          loads: { ...device.loads, [slot]: row.id },
        })
      ).json();
      state.devices = state.devices.map((d) => (d.id === saved.id ? saved : d));
      tell(row.name + " loaded on " + device.name + " · " + slotLabel(slot) + ".");
    } catch (error) {
      tell(error.message);
    }
  }
  try {
    const [devices, filaments] = await Promise.all(
      ["devices", "filaments"].map(async (kind) => (await api(kind)).json()),
    );
    if (signal.aborted || !anchor.isConnected) {
      close();
      return;
    }
    state.devices = devices;
    const action = devices.length
      ? destinations(devices, filaments, row, assign)
      : {
          label: "Add printer…",
          detail: "No printers in Devices",
          run: () => {
            close();
            addPrinter();
          },
        };
    if (!point && devices.length === 1 && !action.children) {
      anchor.removeAttribute("aria-haspopup");
      anchor.removeAttribute("aria-expanded");
      if (!action.current) return action.run();
      close(true);
      tell(row.name + " is already loaded on " + devices[0].name + " · Rear spool.");
      return;
    }
    if (!point) {
      anchor.setAttribute("aria-haspopup", "menu");
      anchor.setAttribute("aria-expanded", "true");
    }
    show(!point && action.children ? action.children : [action], null, 0);
  } catch (error) {
    if (!signal.aborted) {
      close(true);
      tell(error.message);
    }
  }
}

export function bindLibraryLoadMenu(root, state, addPrinter) {
  function open(event) {
    const item = event.target.closest("[data-open], .gallery-card, tbody tr");
    const anchor = item?.matches("button") ? item : item?.querySelector("button[data-open], button[data-id]");
    if (!anchor) return;
    const row = state.filaments.find((f) => f.id === Number(anchor.dataset.open || anchor.dataset.id));
    if (!row) return;
    event.preventDefault();
    const keyboard = event.type === "keydown" || (!event.clientX && !event.clientY);
    const rect = anchor.getBoundingClientRect();
    const point = keyboard ? { x: rect.left, y: rect.bottom } : { x: event.clientX, y: event.clientY };
    openLoadMenu({ row, anchor, point, state, addPrinter });
  }
  root.oncontextmenu = open;
  root.onkeydown = (event) => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) open(event);
  };
}
