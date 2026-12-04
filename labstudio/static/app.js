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
import { editRecord } from "./forms.js";
import { showFilament } from "./filament-detail.js";
import { showBench } from "./bench.js";

import {
  configureSwatchPreviews,
  emptyPreview,
  gallery,
  libraryViews,
  savedView,
  setView,
  stopGallery,
} from "./gallery.js";
import { showPalettes } from "./palettes.js";

import { loadCatalog } from "./catalog-data.js";
import { showCatalog } from "./catalog-index.js";

const views = {
  library: "Filament library",
  palettes: "Palettes",
  bench: "Swatch bench",
  devices: "Devices",
  preferences: "Print preferences",
};
const state = {
  filaments: [],
  devices: [],
  preferences: [],
  palettes: [],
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
const openEditor = (kind, row, dismiss) =>
  editRecord(kind, row, state, async () => {
    if (view === "library" && row?.id)
      libraryReturn = { id: row.id, y: window.scrollY };
    await refresh();
    render();
  }, dismiss);
function openFilament(row, opening, animate = false) {
  showFilament(
    row,
    state.display === "swatches" ? "swatches" : "spools",
    (dismiss) => openEditor("filaments", row, dismiss),
    () => {
      state.selected = row.id;
    },
    { opening, animate },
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
    '<div class="dialog-body"><h3>Host on Linux</h3><p>This window uses the studio at <code>' +
      esc(location.origin) +
      "</code>. Keep the host running to work from a second computer.</p><h3>Open from your Mac</h3><p>Forward a local port over SSH to the Linux host, then open the same loopback address on your Mac.</p><pre>ssh -NT -L 127.0.0.1:" +
      location.port +
      ":127.0.0.1:" +
      location.port +
      " user@linux-host</pre><h3>Connect an agent</h3><p>The optional Lab Studio MCP bridge reads filament, palette, device and preference records. The repository includes setup instructions and a client configuration in <code>docs/connections.md</code>.</p></div>",
  );

async function refresh() {
  const number = ++refreshNumber;
  const kinds = ["filaments", "devices", "preferences", "palettes"];
  await loadCatalog();
  const [house, ...result] = await Promise.all(
    ["swatch-style", ...kinds].map(async k => (await api(k)).json()),
  );
  if (number !== refreshNumber) return;
  let changed = state.house?.version !== house.version;
  state.house = house;
  configureSwatchPreviews(house);
  kinds.forEach((kind, i) => {
    const previous = state[kind];
    const rows = result[i];
    if (
      rows.length !== previous.length ||
      rows.some(
        (row, j) =>
          row.id !== previous[j].id || row.version !== previous[j].version,
      )
    ) {
      state[kind] = rows;
      changed = true;
    }
  });
  ready = true;
  q("#light").className = "online";
  q("#host-text").textContent = "Host connected";
  return changed;
}
function errorView(err) {
  q("#light").className = "";
  q("#host-text").textContent = "Host unavailable";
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
function render() {
  needsRefreshRender = false;
  stopGallery();
  view = location.hash.slice(1);
  if (view === "catalog") {
    history.replaceState(null, "", "#library/catalog");
    view = "library/catalog";
  }
  const catalogPage = view === "library/catalog";
  const oldDetail = /^library\/filament\/([1-9]\d*)$/.exec(view);
  if (oldDetail) history.replaceState(null, "", "#library");
  if (!catalogPage && !Object.hasOwn(views, view)) view = "library";
  q("#dialog").close();
  document.title =
    (catalogPage ? "Filament catalog" : views[view]) + " · Lab Studio";
  document.querySelectorAll("nav a").forEach((a) => {
    if (a.dataset.view === (catalogPage ? "library" : view))
      a.setAttribute("aria-current", catalogPage ? "location" : "page");
    else a.removeAttribute("aria-current");
  });
  if (view === "bench") showBench(state, () => openEditor("filaments"), refresh);
  else if (catalogPage) showCatalog((draft) => openEditor("filaments", draft));
  else if (view === "palettes")
    showPalettes(
      state,
      () => openEditor("filaments"),
      async () => {
        await refresh();
        render();
      },
    );
  else if (view === "library") {
    library();
    if (oldDetail) {
      const row = state.filaments.find((f) => f.id === Number(oldDetail[1]));
      if (row) openFilament(row);
      else notice("This filament is no longer in the library.");
    }
  } else records(view);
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

function library() {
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
  renderSpools();
}
let searchVersion = 0,
  filteredLibrary;
async function renderSpools() {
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
    gallery(root, rows, state.display, openFilament);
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
        undefined,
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
function records(kind) {
  const device = kind === "devices",
    rows = state[kind];
  q("#main").innerHTML =
    header(views[kind], addBtn(device ? "Add printer" : "Add preference")) +
    '<p class="intro">' +
    (device
      ? "Keep track of your Bambu Lab printers and where they live."
      : "Record the slicer settings, support choices and material preferences you use.") +
    "</p>" +
    (rows.length
      ? '<div class="records">' +
        rows
          .map(
            (r) =>
              '<button class="record" data-id="' +
              r.id +
              '"><span class="record-icon">' +
              icon(device ? "devices" : "preferences", 23) +
              "</span><div><small>" +
              esc(
                device
                  ? "Bambu Lab · " + r.model
                  : [r.category, r.material, r.printer]
                      .filter(Boolean)
                      .join(" · "),
              ) +
              "</small><h3>" +
              esc(r.name) +
              "</h3><p>" +
              esc(
                device
                  ? [r.location, r.notes].filter(Boolean).join(" · ")
                  : r.notes,
              ) +
              "</p></div>" +
              icon("edit", 16) +
              "</button>",
          )
          .join("") +
        "</div>"
      : '<div class="empty"><span class="empty-icon">' +
        icon(kind, 30) +
        "</span><h3>" +
        (device
          ? "Register your first printer"
          : "Save your first preference") +
        "</h3><p>" +
        (device
          ? "Give it a nickname, model and a place in your studio."
          : "A note can apply to your whole studio, a material or a printer.") +
        "</p></div>");
  q("#new-record").onclick = () => openEditor(kind);
  document.querySelectorAll(".record").forEach(
    (el) =>
      (el.onclick = () =>
        openEditor(
          kind,
          rows.find((r) => r.id === Number(el.dataset.id)),
        )),
  );
}
window.addEventListener("hashchange", () => {
  if (ready) {
    render();
    window.scrollTo(0, 0);
    if (!q("#dialog").open) q("#main").focus({ preventScroll: true });
  }
});
let needsRefreshRender = false;
let pointerDown = false;
function applyRefresh() {
  if (
    needsRefreshRender &&
    !pointerDown &&
    !q("#dialog").open &&
    view !== "library/catalog" &&
    document.activeElement?.tagName !== "INPUT"
  )
    render();
}
document.addEventListener(
  "pointerdown",
  () => {
    pointerDown = true;
  },
  true,
);
for (const event of ["pointerup", "pointercancel"]) {
  document.addEventListener(
    event,
    () => {
      pointerDown = false;
      if (needsRefreshRender) requestAnimationFrame(applyRefresh);
    },
    true,
  );
}
window.addEventListener("blur", () => {
  pointerDown = false;
});
q("#dialog").addEventListener("close", applyRefresh);
window.addEventListener("focus", () => {
  if (
    ready &&
    !q("#dialog").open &&
    view !== "library/catalog"
  ) {
    refresh()
      .then((changed) => {
        needsRefreshRender ||= Boolean(changed);
        applyRefresh();
      })
      .catch(errorView);
  }
});
start();
