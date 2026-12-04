import { catalog } from "./catalog-data.js";
import { dimensionLabels, openCatalog, previewColor } from "./catalog-view.js";
import { canvasFor, mountGallery } from "./gallery.js";
import { esc, header, icon, q } from "./ui.js";

const formats = {
  spool: "Mounted spool",
  refill: "Refill",
  coil: "Loose coil",
};
const filters = { maker: "", format: "", query: "", view: "models" };
const makerLabel = (maker) => (maker === "Other" ? "Generic packages" : maker);
const weight = (p) =>
  p.net_g === 1000 ? "1 kg" : p.net_g ? p.net_g + " g" : "—";
const diameters = (p) =>
  p.diameters_mm.length ? p.diameters_mm.join(" / ") + " mm" : "—";
const option = (value, name) =>
  `<option value="${esc(value)}">${esc(name)}</option>`;
const searchable = (text) =>
  text.toLowerCase().replace(/(\d)\s*(mm|kg|g)\b/g, "$1 $2");

function inspectButton(p, arrow = false) {
  return `<button class="inspect-package" data-inspect="${esc(p.id)}"
    aria-label="Inspect ${esc(makerLabel(p.maker) + " " + p.name)}">
    ${esc(p.name)}${arrow ? icon("arrow", 16) : ""}</button>`;
}

function modelCard(p) {
  const specs = [formats[p.format]];
  if (p.net_g) specs.push(weight(p));
  if (p.diameters_mm.length) specs.push(diameters(p));
  return `<article class="index-card" data-profile="${esc(p.id)}">
    <div class="gallery-frame">${canvasFor(p.id, previewColor, makerLabel(p.maker) + " " + p.name)}</div>
    <h3>${inspectButton(p, true)}</h3><p>${esc(specs.join(" · "))}</p></article>`;
}

function specRow(p) {
  const dimensions = Object.keys(dimensionLabels)
    .map((key) => {
      const published = p.published_mm[key] != null;
      const value = published ? p.published_mm[key] : p.estimated_mm[key];
      return `<td><span title="${published ? "Published" : "Estimated"}">${published ? "" : "≈ "}${esc(value)}</span></td>`;
    })
    .join("");
  return `<tr data-profile="${esc(p.id)}"><th scope="row">${inspectButton(p)}</th>
    <td>${esc(formats[p.format])}</td><td>${weight(p)}</td><td>${esc(diameters(p))}</td>${dimensions}</tr>`;
}

export function showCatalog(use) {
  const groups = new Map();
  for (const profile of catalog.profiles) {
    if (!groups.has(profile.maker)) groups.set(profile.maker, []);
    groups.get(profile.maker).push(profile);
  }
  const makers = [...groups.keys()].sort((a, b) => {
    if (a === "Other" || b === "Other")
      return Number(a === "Other") - Number(b === "Other");
    return a.localeCompare(b);
  });
  const makerCount = makers.filter((m) => m !== "Other").length;
  const searchText = new Map(
    catalog.profiles.map((p) => [
      p.id,
      searchable(
        [
          p.maker,
          makerLabel(p.maker),
          p.name,
          p.id,
          formats[p.format],
          p.notes,
          p.appearance.core === "none" ? "coreless" : p.appearance.core,
          weight(p),
          p.net_g ? p.net_g + " g" : "",
          diameters(p),
          ...Object.values({ ...p.estimated_mm, ...p.published_mm }).map(
            (v) => v + " mm",
          ),
        ].join(" "),
      ),
    ]),
  );
  const models = makers
    .map(
      (m) =>
        `<section class="maker-section" data-maker="${esc(m)}"><h2>${esc(makerLabel(m))}</h2>
      <div class="index-grid">${groups.get(m).map(modelCard).join("")}</div></section>`,
    )
    .join("");
  const specs = makers
    .map(
      (m) =>
        `<tbody data-maker="${esc(m)}"><tr><th colspan="8" scope="rowgroup">${esc(makerLabel(m))}</th></tr>
      ${groups.get(m).map(specRow).join("")}</tbody>`,
    )
    .join("");

  const root = q("#main");
  root.innerHTML =
    header(
      "Spool catalog",
      `<a class="secondary catalog-download" href="/api/v1/spool-catalog" download="spool-catalog.json">${icon("download", 16)} Download JSON</a>`,
    ) +
    `<div class="section-title"><div class="index-count spool-count" role="status"></div>
    <div class="view-switch" role="group" aria-label="Catalog view">
      <button data-mode="models">Models</button><button data-mode="specs">Specifications</button>
    </div></div>
    <div class="filters"><label class="search">${icon("search", 17)}
      <input type="search" aria-label="Search packages" placeholder="Search packages, materials, diameters…"></label>
      <select aria-label="Filter by maker">${option("", "All makers")}${makers.map((m) => option(m, makerLabel(m))).join("")}</select>
      <select aria-label="Filter by format">${option("", "All formats")}${Object.entries(
        formats,
      )
        .map(([k, v]) => option(k, v))
        .join("")}</select>
    </div>
    <div class="index-models">${models}</div>
    <div class="index-specs" hidden><p id="dimension-note">Dimensions in millimeters. ≈ marks an estimate. For a coreless package, core diameter is the inside of the winding.</p>
      <div class="table-wrap" role="region" aria-label="Package specifications" tabindex="0">
      <table aria-describedby="dimension-note"><thead><tr><th scope="col">Package</th><th scope="col">Format</th><th scope="col">Net weight</th><th scope="col">Strand diameter</th>
      ${Object.values(dimensionLabels)
        .map((label) => `<th scope="col">${esc(label)}</th>`)
        .join("")}</tr></thead>${specs}</table></div></div>
    <div class="empty" hidden><h2>No matching packages</h2><button class="text-action">Clear filters</button></div>`;

  const modelsRoot = q(".index-models", root);
  const specsRoot = q(".index-specs", root);
  const search = q("input[type=search]", root);
  const [makerSelect, formatSelect] = root.querySelectorAll(".filters select");
  const buttons = root.querySelectorAll("[data-mode]");
  const profileNodes = root.querySelectorAll("[data-profile]");
  const sections = root.querySelectorAll("[data-maker]");
  const empty = q(".empty", root);
  function update() {
    const terms = searchable(filters.query).trim().split(/\s+/).filter(Boolean);
    const found = catalog.profiles.filter(
      (p) =>
        (!filters.maker || p.maker === filters.maker) &&
        (!filters.format || p.format === filters.format) &&
        terms.every((term) => searchText.get(p.id).includes(term)),
    );
    const ids = new Set(found.map((p) => p.id));
    const visibleMakers = new Set(found.map((p) => p.maker));
    for (const node of profileNodes)
      node.hidden = !ids.has(node.dataset.profile);
    for (const section of sections)
      section.hidden = !visibleMakers.has(section.dataset.maker);
    for (const b of buttons)
      b.setAttribute("aria-pressed", String(filters.view === b.dataset.mode));
    modelsRoot.hidden = filters.view !== "models" || !found.length;
    specsRoot.hidden = filters.view !== "specs" || !found.length;
    empty.hidden = found.length > 0;
    q(".index-count", root).textContent =
      ids.size === catalog.profiles.length
        ? ids.size + " packages · " + makerCount + " makers"
        : ids.size + " of " + catalog.profiles.length + " packages";
  }
  function clear() {
    search.value = makerSelect.value = formatSelect.value = "";
    filters.query = filters.maker = filters.format = "";
    update();
    search.focus();
  }
  search.value = filters.query;
  makerSelect.value = filters.maker;
  formatSelect.value = filters.format;
  search.oninput = () => {
    filters.query = search.value;
    update();
  };
  makerSelect.onchange = () => {
    filters.maker = makerSelect.value;
    update();
  };
  formatSelect.onchange = () => {
    filters.format = formatSelect.value;
    update();
  };
  for (const button of buttons)
    button.onclick = () => {
      filters.view = button.dataset.mode;
      update();
    };
  q("button", empty).onclick = clear;
  for (const button of root.querySelectorAll("[data-inspect]"))
    button.onclick = () => openCatalog(use, button.dataset.inspect);
  update();
  mountGallery(
    modelsRoot,
    "spools",
    catalog.profiles.map((p) => ({
      id: p.id,
      profile_id: p.id,
      diameter_mm: p.diameters_mm[0],
    })),
  );
}
