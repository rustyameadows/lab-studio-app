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
import { setFilamentColors } from "./color-select.js";
import { deviceList, inspectPrinter } from "./devices.js";
import { bindFilamentLoad, bindLibraryLoadMenu, closeLoadMenu } from "./filament-load.js";
import { editRecord } from "./forms.js";
import { showFilament } from "./filament-detail.js";
import { showDesigner, leaveDesigner } from "./pattern-designer.js";
import { showSurfaces } from "./surface-profiles.js";
import { showSpoolMaker } from "./spool-maker.js";
import { showPrintQueue } from "./print-queue.js";
import { showBench } from "./bench.js";

import {
  configureSwatchPreviews,
  emptyPreview,
  gallery,
  libraryViews,
  paintedPose,
  savedView,
  setView,
  stopGallery,
} from "./gallery.js";
import { showObjectDesign, leaveObjectDesign } from "./object-design.js";
import { showParts } from "./parts.js";
import { showPalettes } from "./palettes.js";

import { loadCatalog } from "./catalog-data.js";
import { showCatalog } from "./catalog-index.js";

const views = {
  library: "Filament library",
  surfaces: "Surface library",
  parts: "Parts library",
  design: "Design",
  palettes: "Palettes",
  bench: "Swatch bench",
  queue: "Print queue",
  devices: "Devices",
  preferences: "Print preferences",
};
const state = {
  filaments: [],
  devices: [],
  preferences: [],
  palettes: [],
  parts: [],
  partsQuery: "",
  "custom-swatches": [],
  "surface-profiles": [],
  query: "",
  material: "",
  swatch: "",
  selected: null,
  display: savedView(),
};
let view,
  ready = false,
  refreshNumber = 0;
let libraryReturn;
let lastStudioRoute;
let syncPosition;
let openingRecord;
let refreshBench;
const openEditor = (kind, row, dismiss) =>
  editRecord(kind, row, state, async () => {
    if (view === "library" && row?.id)
      libraryReturn = { id: row.id, y: window.scrollY };
    await refresh();
    render();
    if (kind === view && ["devices", "preferences", "parts"].includes(kind))
      (q(`button[data-id="${row?.id}"]`, q("#main")) || q("#new-record"))?.focus({preventScroll: true});
  }, dismiss);
function addLoadPrinter() {
  window.addEventListener("hashchange", () => openEditor("devices"), {once: true});
  location.hash = "devices";
}
function openFilament(row, opening, animate = false) {
  showFilament(
    row,
    state.display === "swatches" ? "swatches" : "spools",
    (dismiss) => openEditor("filaments", row, dismiss),
    () => {
      state.selected = row.id;
    },
    {
      opening,
      animate,
      bindLoad: (button, output) => bindFilamentLoad(button, output, row, state, addLoadPrinter),
    },
  );
}
q("#navigation").innerHTML = Object.entries(views)
  .map(
    ([key, label]) =>
      '<a href="#' +
      key +
      '" data-view="' +
      key +
      '">' +
      icon(key) +
      "<span>" +
      label +
      "</span></a>",
  )
  .join("");
q('[data-icon="link"]').innerHTML = icon("link", 17);
q("#connections").onclick = () =>
  modal(
    "Studio connections",
    `<div class="dialog-body connections-body"><h3>Studio address</h3><p><code>${esc(location.origin)}</code></p>
      <h3>Connect from another computer</h3><p>Forward this port over SSH, then open the studio address on that computer.</p>
      <pre>ssh -NT -L 127.0.0.1:${Number(location.port)}:127.0.0.1:${Number(location.port)} user@linux-host</pre>
      <h3>Agent access</h3><p>Set <code>LAB_STUDIO_PORT=${Number(location.port)}</code> for the MCP bridge. Client setup is in <code>docs/connections.md</code>.</p></div>`,
  );

async function refresh(background = false) {
  const number = ++refreshNumber;
  const kinds = ["filaments", "devices", "preferences", "palettes", "custom-swatches", "parts", "surface-profiles"];
  await loadCatalog();
  const snapshot = await (await api("sync/snapshot")).json();
  if (number !== refreshNumber || (background && !canRefresh())) return;
  const { swatch_style: house, stand_style: stand, collections, studio_id, cursor } = snapshot;
  const switched = syncPosition && syncPosition.studio_id !== studio_id;
  const changed = new Set();
  if (switched || state.house?.version !== house.version) changed.add("swatch-style");
  if (switched || state.stand?.version !== stand.version) changed.add("stand-style");
  state.stand = stand;
  state.house = house;
  for (const kind of kinds) {
    const previous = state[kind];
    const rows = collections[kind] || [];
    if (
      // Palette members include the current names and colors of their filaments.
      switched || (kind === "palettes" && changed.has("filaments")) ||
      rows.length !== previous.length ||
      rows.some(
        (row, j) =>
          row.id !== previous[j].id || row.version !== previous[j].version || row.revision !== previous[j].revision,
      )
    ) {
      state[kind] = rows;
      if (kind === "filaments") setFilamentColors(rows);
      changed.add(kind);
    }
  }
  syncPosition = { studio_id, cursor };
  configureSwatchPreviews(house, state.filaments);
  ready = true;
  setHostAvailable(true);
  return changed;
}
function setHostAvailable(available) {
  const label = available ? "Host connected" : "Host unavailable";
  if (q("#host-text").textContent === label) return;
  q("#light").className = available ? "online" : "";
  q("#host-text").textContent = label;
}
function errorView(err) {
  setHostAvailable(false);
  q("#main").innerHTML =
    header("Connection interrupted") +
    "<p>" +
    esc(err.message) +
    '</p><button id="retry" class="secondary">Reconnect</button>';
  q("#retry").onclick = start;
}
async function start() {
  try {
    await refresh();
    render();
  } catch (e) {
    errorView(e);
  }
}
function render(poses) {
  leaveObjectDesign();
  leaveDesigner();
  closeLoadMenu();
  needsRefreshRender = false;
  refreshBench = null;
  stopGallery();
  view = location.hash.slice(1);
  if (view === "catalog") {
    history.replaceState(null, "", "#library/catalog");
    view = "library/catalog";
  }
  if (/^bench\/surfaces(?:\/[1-9]\d*)?$/.test(view)) {
    view = view.slice("bench/".length);
    history.replaceState(null, "", "#" + view);
  }
  const patternPage = /^surfaces\/patterns(?:\/(new|twill|collection\/[a-z][a-z0-9-]*|[1-9]\d*|from\/[1-9]\d*))?$/.exec(view);
  const surfacePage = /^surfaces(?:\/([1-9]\d*)(?:\/(paint|colors))?)?$/.exec(view);
  const spoolPage = view === "library/spool-maker";
  const catalogPage = view === "library/catalog";
  const queuePage = /^queue(?:\/([1-9]\d*))?$/.exec(view);
  if (queuePage) view = "queue";
  const printerLink = /^devices\/([1-9]\d*)$/.exec(view);
  if (printerLink) {
    view = "devices";
    history.replaceState(null, "", "#devices");
  }
  const oldDetail = /^library\/filament\/([1-9]\d*)$/.exec(view);
  if (oldDetail) history.replaceState(null, "", "#library");
  if (!patternPage && !surfacePage && !catalogPage && !spoolPage && !Object.hasOwn(views, view)) view = "library";
  q("#dialog").close();
  document.title =
    (spoolPage ? "Spool maker" : patternPage ? "Pattern designer" : surfacePage ? views.surfaces : catalogPage ? "Filament catalog" : views[view]) + " · Lab Studio";
  document.querySelectorAll("nav a").forEach((a) => {
    if (a.dataset.view === (surfacePage || patternPage ? "surfaces" : catalogPage || spoolPage ? "library" : view))
      a.setAttribute("aria-current", catalogPage || spoolPage || surfacePage?.[1] ? "location" : "page");
    else a.removeAttribute("aria-current");
  });
  if (view !== "design") lastStudioRoute = location.hash || "#library";
  if (patternPage) showDesigner(state, patternPage[1]);
  else if (surfacePage) {
    if (surfacePage[2]) {
      view = "surfaces/" + surfacePage[1];
      history.replaceState(null, "", "#" + view);
    }
    showSurfaces(state, Number(surfacePage[1]) || null, surfacePage[2]);
  }
  else if (view === "design") {
    const returnTo = history.state?.designReturn || lastStudioRoute || "#library";
    if (!history.state?.designReturn)
      history.replaceState({ ...history.state, designReturn: returnTo }, "");
    showObjectDesign(state, returnTo);
  }
  else if (queuePage) showPrintQueue(state.devices, Number(queuePage[1]) || null);
  else if (view === "bench") refreshBench = showBench(state, () => openEditor("filaments"), refresh);
  else if (spoolPage) showSpoolMaker(state);
  else if (catalogPage) showCatalog((draft) => openEditor("filaments", draft));
  else if (view === "parts") showParts(state, openEditor, openLatest);
  else if (view === "palettes")
    showPalettes(
      state,
      () => openEditor("filaments"),
      openLatest,
      async () => {
        await refresh();
        render();
      },
    );
  else if (view === "library") {
    library(poses);
    if (oldDetail) {
      const row = state.filaments.find((f) => f.id === Number(oldDetail[1]));
      if (row) openFilament(row);
      else notice("This filament is no longer in the library.");
    }
  } else {
    records(view);
    if (printerLink) {
      const button = q(`.device-card[data-id="${printerLink[1]}"]`);
      if (button) button.click();
      else notice("This printer is no longer in Devices.");
    }
  }
}
const addBtn = (label) => primary("new-record", label);

function bindLibraryViewPicker() {
  const picker = q("#view-picker");
  const trigger = picker.querySelector("summary");
  const buttons = [...picker.querySelectorAll("[data-view]")];
  let openedByHover = false;

  picker.onpointerenter = (event) => {
    if (event.pointerType === "mouse" && !picker.open) {
      openedByHover = true;
      picker.open = true;
    }
  };
  picker.onpointerleave = (event) => {
    if (
      event.pointerType === "mouse" &&
      openedByHover &&
      !buttons.includes(document.activeElement)
    )
      picker.open = false;
    openedByHover = false;
  };
  trigger.onclick = (event) => {
    // A mouse click on a hover-open picker keeps it open for selection.
    if (event.detail && openedByHover && picker.open) event.preventDefault();
    openedByHover = false;
  };
  picker.onfocusout = (event) => {
    if (!picker.contains(event.relatedTarget)) picker.open = false;
  };
  picker.onkeydown = (event) => {
    const index = buttons.indexOf(document.activeElement);
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    picker.open = true;
    openedByHover = false;
    let next;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else if (index < 0)
      next = buttons.findIndex((b) => b.dataset.view === state.display);
    else
      next =
        (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
        buttons.length;
    buttons[next].focus();
  };
  for (const button of buttons) {
    button.onmousedown = (event) => {
      // A pointer click in WebKit can blur the focused option without focusing
      // the clicked button. Keep the picker open until click restores focus.
      if (event.button === 0) event.preventDefault();
    };
    button.onclick = () => {
      trigger.focus();
      picker.open = false;
      openedByHover = false;
      if (button.dataset.view === state.display) return;
      state.display = button.dataset.view;
      setView(state.display);
      q("#view-name").textContent = libraryViews[state.display];
      for (const option of buttons)
        option.setAttribute("aria-pressed", String(option === button));
      renderSpools();
    };
  }
}

document.addEventListener("pointerdown", (event) => {
  const picker = q("#view-picker[open]");
  if (picker && !picker.contains(event.target)) picker.open = false;
});
document.addEventListener("keydown", (event) => {
  const picker = q("#view-picker[open]");
  if (picker && event.key === "Escape") {
    if (picker.contains(document.activeElement))
      picker.querySelector("summary").focus();
    picker.open = false;
  }
});

function library(poses) {
  const count = state.filaments.length;
  const materials = [...new Set(state.filaments.map((r) => r.material))].sort();
  if (!materials.includes(state.material)) state.material = "";
  q("#main").innerHTML =
    `<header class="page-head library-head">
      <h1>Filament library <span class="library-total">${count}<span class="sr-only"> ${count === 1 ? "spool" : "spools"}</span></span></h1>
      <div class="library-actions">
        <details id="view-picker" class="view-picker">
          <summary class="secondary"><span class="sr-only">Library view, </span><span id="view-name">${libraryViews[state.display]}</span></summary>
          <div class="view-options" role="group" aria-label="Library views">
            ${Object.entries(libraryViews)
              .map(
                ([id, name]) =>
                  `<button type="button" data-view="${id}" aria-pressed="${id === state.display}">${name}</button>`,
              )
              .join("")}
          </div>
        </details>
        <a class="secondary" href="#library/spool-maker">Spool maker</a>
        <a id="filament-catalog" class="secondary" href="#library/catalog">Filament catalog</a>
        ${addBtn("Add filament")}
      </div>
    </header>` +
    '<section class="shelf"><div class="filters"><label class="search">' +
    icon("search", 17) +
    '<input type="search" aria-label="Search filaments" placeholder="Search color, material, brand…" id="query" value="' +
    esc(state.query) +
    '"></label>' +
    '<select aria-label="Filter by material" id="material"><option value="">All materials</option>' +
    materials
      .map(
        (m) =>
          "<option " +
          (m === state.material ? "selected" : "") +
          ">" +
          esc(m) +
          "</option>",
      )
      .join("") +
    "</select>" +
    '<select aria-label="Filter by swatch status" id="swatch"><option value="">All swatch statuses</option><option value="todo">To swatch</option><option value="done">Swatched</option></select></div><div id="spools"></div></section>';
  bindLibraryViewPicker();
  bindLibraryLoadMenu(q("#spools"), state, addLoadPrinter);
  q("#new-record").onclick = () => openEditor("filaments");
  q("#swatch").value = state.swatch;
  const find = () => {
    if (
      state.query === q("#query").value &&
      state.material === q("#material").value &&
      state.swatch === q("#swatch").value
    )
      return;
    state.query = q("#query").value;
    state.material = q("#material").value;
    state.swatch = q("#swatch").value;
    renderSpools();
  };
  q("#query").oninput = find;
  q("#material").onchange = find;
  q("#swatch").onchange = find;
  renderSpools(poses);
}
let searchVersion = 0,
  filteredLibrary;
async function renderSpools(poses) {
  closeLoadMenu();
  const version = ++searchVersion;
  const root = q("#spools");
  let rows = state.filaments;
  if (state.query.trim() || state.material) {
    const args = new URLSearchParams({
      q: state.query,
      material: state.material,
    });
    try {
      const key = args.toString();
      const source = state.filaments;
      if (filteredLibrary?.source === source && filteredLibrary.key === key) {
        rows = filteredLibrary.rows;
      } else {
        rows = await (await api("filaments?" + args)).json();
        if (version === searchVersion) filteredLibrary = { source, key, rows };
      }
    } catch (e) {
      if (version === searchVersion) root.textContent = e.message;
      return;
    }
  }
  if (version !== searchVersion || !root.isConnected) return;
  const dialog = q("#dialog");
  if (dialog.open && root.firstElementChild) {
    dialog.addEventListener(
      "close",
      () => {
        if (version === searchVersion && root.isConnected) renderSpools();
      },
      { once: true },
    );
    return;
  }
  rows = rows.filter(
    (r) => !state.swatch || r.swatched === (state.swatch === "done"),
  );
  stopGallery();
  if (!rows.length) {
    if (
      !state.filaments.length &&
      ["spools", "swatches"].includes(state.display)
    ) {
      emptyPreview(root, state.display, () => openEditor("filaments"));
      return;
    }
    const empty = !state.filaments.length;
    root.innerHTML =
      '<div class="empty"><span class="empty-icon">' +
      (empty
        ? '<span class="mini-spool empty-roll"></span>'
        : icon("search", 28)) +
      "</span><h3>" +
      (empty ? "No spools yet" : "No matching spools") +
      "</h3><p>" +
      (empty
        ? "Start with its color and material. You can add a photo of the spool label, too."
        : "Try a different search or clear your filters.") +
      '</p><button class="text-action" id="empty-action">' +
      (empty ? "Add your first spool" : "Clear filters") +
      " " +
      icon("arrow", 15) +
      "</button></div>";
    q("#empty-action").onclick = () => {
      if (empty) openEditor("filaments");
      else {
        state.query = "";
        state.material = "";
        state.swatch = "";
        library();
      }
    };
    return;
  }
  if (state.display !== "list") {
    gallery(root, rows, state.display, openFilament, poses);
    restoreLibraryPosition(root);
    return;
  }
  root.innerHTML =
    '<div class="table-wrap"><table><thead><tr><th>Spool</th><th>Material</th><th>Location</th><th>Remaining</th><th>Swatch</th></tr></thead><tbody>' +
    rows
      .map(
        (r) =>
          '<tr><td><button class="row-btn" data-id="' +
          r.id +
          '"><span class="mini-spool" style="--chip:' +
          esc(r.color) +
          '"></span><span><b>' +
          esc(r.name) +
          "</b><small>" +
          esc([idLabel(r.id), r.brand, r.finish].filter(Boolean).join(" · ")) +
          "</small></span></button></td><td>" +
          esc(r.material) +
          "</td><td>" +
          esc(r.location || "—") +
          "</td><td>" +
          (r.grams === null ? "—" : r.grams + " g") +
          '</td><td><span class="status ' +
          (r.swatched ? "done" : "") +
          '">' +
          (r.swatched ? "Swatched" : "To swatch") +
          "</span></td></tr>",
      )
      .join("") +
    "</tbody></table></div>";
  root.querySelector("tbody").onclick = (event) => {
    const row = event.target.closest("tr");
    if (row)
      openFilament(
        rows.find(
          (r) => r.id === Number(row.querySelector("button").dataset.id),
        ),
        { trigger: row.querySelector("button") },
        event.detail > 0,
      );
  };
  restoreLibraryPosition(root);
}
function restoreLibraryPosition(root) {
  if (!libraryReturn) return;
  const { id, y } = libraryReturn;
  libraryReturn = null;
  requestAnimationFrame(() => {
    if (!root.isConnected) return;
    root
      .querySelector(`button[data-open="${id}"], button[data-id="${id}"]`)
      ?.focus({ preventScroll: true });
    window.scrollTo(0, y);
  });
}
async function openLatest(button, kind, open) {
  const request = { button };
  openingRecord = request;
  try {
    // Another client may have edited this record while its list was open.
    const rows = await (await api(kind)).json();
    if (openingRecord !== request || !button.isConnected || q("#dialog").open) return;
    const row = rows.find(r => r.id === Number(button.dataset.id));
    if (row) {
      button.focus({ preventScroll: true });
      open(row);
    } else {
      await refresh();
      if (openingRecord === request && button.isConnected) {
        render();
        notice("This item was removed in another window.");
      }
    }
  } catch (error) {
    if (openingRecord === request) notice(error.message);
  } finally {
    if (openingRecord === request) openingRecord = null;
  }
}
function records(kind) {
  const device = kind === "devices",
    rows = state[kind];
  const main = q("#main");
  main.innerHTML = header(views[kind], `${device ? "" : '<button id="new-profile" class="secondary">New print profile</button>'}<button id="new-record" class="primary">${device ? "Add printer" : "Add preference"}</button>`);
  if (!rows.length) {
    main.insertAdjacentHTML("beforeend", `<p class="queue-empty">${device ? "No printers yet." : "No print preferences yet."}</p>`);
  } else if (device) {
    deviceList(main, rows, state.filaments);
  } else {
    main.insertAdjacentHTML("beforeend", '<div class="records">' + rows.map(r => {
      const context = r.print_profile ? [r.print_profile.machine, r.print_profile.preset, r.print_profile.plate] : [r.category, r.material, r.printer];
      return `<button class="record" data-id="${r.id}">
        <span class="record-name">${esc(r.name)}</span><span class="record-context">${esc(context.filter(Boolean).join(" · "))}</span>
        ${r.notes ? `<span class="record-note">${esc(r.notes)}</span>` : ""}</button>`;
    }).join("") + "</div>");
  }
  if (!device) q("#new-profile").onclick = () => openEditor(kind, {print_profile:{}});
  q("#new-record").onclick = () => openEditor(kind);
  for (const button of document.querySelectorAll(".record"))
    button.onclick = () => openLatest(button, kind, row => {
      if (!device) return openEditor(kind, row);
      inspectPrinter(row, state.filaments, draft => openEditor(kind, draft), (saved, colors) => {
        state.devices = state.devices.map(device => device.id === saved.id ? saved : device);
        const portrait = button.querySelector("device-portrait");
        if (portrait) { portrait.loads = colors; portrait.schedule(); }
      });
    });
}
window.addEventListener("hashchange", () => {
  if (ready) {
    // A top-bar shortcut can refer to a printer added while the window was hidden.
    if (/^#devices\/[1-9]\d*$/.test(location.hash)) {
      start();
      return;
    }
    render();
    window.scrollTo(0, 0);
    if (!q("#dialog").open) q("#main").focus({ preventScroll: true });
  }
});
let needsRefreshRender = false;
const pressedPointers = new Set();
let polling = false;
const viewCollections = {
  library: ["filaments", "swatch-style"],
  surfaces: ["surface-profiles", "filaments"],
  parts: ["parts"],
  palettes: ["palettes", "filaments"],
  bench: ["filaments", "devices", "preferences", "custom-swatches", "swatch-style"],
  queue: ["devices"],
  devices: ["devices", "filaments"],
  preferences: ["preferences"],
};
function canRefresh() {
  return !document.hidden && document.hasFocus() && !pressedPointers.size &&
    !openingRecord?.button.isConnected && !q("#dialog").open &&
    !q(".filament-load-menu, #view-picker[open], .shelf-reel.is-active") &&
    !document.activeElement?.matches("input, select, textarea, [contenteditable=true]");
}
function applyRefresh() {
  if (!needsRefreshRender || !canRefresh()) return;
  const active = document.activeElement;
  const dataKey = ["id", "open"].find((key) => active?.hasAttribute("data-" + key));
  const tag = active?.classList[0] ? `${active.localName}.${CSS.escape(active.classList[0])}` : active?.localName;
  const focusedControl = active?.id ? `#${CSS.escape(active.id)}` :
    dataKey && `${tag}[data-${dataKey}="${CSS.escape(active.dataset[dataKey])}"]`;
  if (view === "bench" && refreshBench) {
    needsRefreshRender = false;
    refreshBench();
  } else {
    const poses = new Map();
    for (const canvas of document.querySelectorAll("#spools canvas[data-id]")) {
      const pose = paintedPose(canvas);
      if (pose) poses.set(canvas.dataset.id, pose);
    }
    render(poses);
  }
  if (focusedControl && !active.isConnected) q(focusedControl, q("#main"))?.focus({ preventScroll: true });
}
async function pollWorkspace() {
  if (!ready || polling || !canRefresh()) return;
  const position = syncPosition;
  const query = new URLSearchParams({ studio_id: position.studio_id, after: position.cursor });
  polling = true;
  try {
    const changes = await (await api("sync/changes?" + query)).json();
    if (position !== syncPosition) return;
    if (changes.reset || changes.cursor !== position.cursor) {
      const changed = await refresh(true);
      if (changed && viewCollections[view]?.some((kind) => changed.has(kind)))
        needsRefreshRender = true;
    }
    setHostAvailable(true);
    applyRefresh();
  } catch {
    setHostAvailable(false);
  } finally {
    polling = false;
  }
}
document.addEventListener(
  "pointerdown",
  (event) => pressedPointers.add(event.pointerId),
  true,
);
for (const event of ["pointerup", "pointercancel"]) {
  document.addEventListener(
    event,
    (event) => {
      pressedPointers.delete(event.pointerId);
      if (!pressedPointers.size && needsRefreshRender) requestAnimationFrame(applyRefresh);
    },
    true,
  );
}
window.addEventListener("blur", () => {
  pressedPointers.clear();
});
document.addEventListener("focusout", () => {
  if (needsRefreshRender) requestAnimationFrame(applyRefresh);
});
q("#dialog").addEventListener("close", pollWorkspace);
window.addEventListener("focus", pollWorkspace);
document.addEventListener("visibilitychange", pollWorkspace);
setInterval(pollWorkspace, 5000);
start();

// Desktop windows can live in the panel across several host releases.
async function checkBuild() {
  if (!canRefresh()) return;
  try {
    const {build} = await (await api("ui-build")).json();
    if (build !== q('meta[name="studio-build"]').content && canRefresh()) location.reload();
  } catch { /* A restarting host will be ready on the next check. */ }
}
window.addEventListener("focus", checkBuild);
q("#dialog").addEventListener("close", checkBuild);
setInterval(checkBuild, 60000);
