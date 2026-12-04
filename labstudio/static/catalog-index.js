import {
  catalog,
  clearSamples,
  diameterLabel,
  formats,
  makerLabel,
  materialFor,
  packageLabel,
  profileFor,
  sampleColor,
} from "./catalog-data.js";
import { dimensionLabels, openCatalog } from "./catalog-view.js";
import { canvasFor, mountGallery, stopGallery } from "./gallery.js";
import { esc, header, icon, q } from "./ui.js";

const filters = {
  maker: "",
  type: "",
  format: "",
  diameter: "",
  query: "",
  view: "models",
};
const commonTypes = ["PLA", "PETG", "ABS", "ASA", "TPU", "PC"];
const opt = (v, n) => `<option value="${esc(v)}">${esc(n)}</option>`;
const searchable = (text) =>
  text.toLowerCase().replace(/(\d)\s*(mm|kg|g)\b/g, "$1 $2");
const net = (p) => (p.net_g === 1000 ? "1 kg" : p.net_g ? p.net_g + " g" : "—");

function matchingOption(m, o, terms) {
  const p = profileFor(o.profile_id);
  if (filters.format && filters.format !== p.format) return null;
  if (filters.diameter && Number(filters.diameter) !== o.diameter_mm)
    return null;
  if (!terms.length) return o;
  const dims = Object.values({ ...p.estimated_mm, ...p.published_mm }).map(
    (v) => v + " mm",
  );
  const text = searchable(
    [
      m.id,
      m.maker,
      makerLabel(m.maker),
      m.name,
      m.material,
      m.finish,
      p.id,
      p.name,
      formats[p.format],
      p.appearance.face === "unverified"
        ? "unverified"
        : p.appearance.core === "none"
          ? "coreless"
          : p.appearance.core,
      net(p),
      p.net_g,
      o.diameter_mm + " mm",
      diameterLabel(o.diameter_mm) + " mm",
      ...dims,
    ].join(" "),
  );
  const remaining = terms.filter((term) => !text.includes(term));
  if (!remaining.length) return o;
  if (o.line_specification) {
    const chart = Object.keys(m.family_reference.colors);
    return chart.some((name) =>
      remaining.every((t) => searchable(name).includes(t)),
    )
      ? o
      : null;
  }
  const colors = o.colors.filter((name) => {
    const label = searchable([name, ...(o.codes?.[name] || [])].join(" "));
    return remaining.every((term) => label.includes(term));
  });
  return colors.length ? { ...o, colors } : null;
}

function inspectAttributes(m, o) {
  return `type="button" aria-haspopup="dialog" data-inspect="${esc(m.id)}" data-profile="${esc(o.profile_id)}"
    data-diameter="${o.diameter_mm}" aria-label="Inspect ${esc(makerLabel(m.maker) + " " + m.name)}"`;
}
function modelCard(m, option, rows) {
  const color = sampleColor(m, option);
  rows.push({
    id: m.id,
    profile_id: option.profile_id,
    diameter_mm: option.diameter_mm,
    finish: m.finish,
  });
  const id = esc(m.id);
  const unknown =
    profileFor(option.profile_id).appearance.face === "unverified";
  return `<article class="index-card" data-material="${id}"><h3>
    <button class="catalog-card-button" ${inspectAttributes(m, option)} data-shade="${esc(color)}" aria-describedby="shade-${id} gauge-${id}">
      <span class="gallery-frame">${canvasFor(m.id, m.colors[color] || "#999999")}</span>
      <span class="index-shade" id="shade-${id}"><span>${esc(color || "Shade unconfirmed")}</span>${unknown ? " · Reel unverified" : ""}</span>
      <span class="index-caption"><span class="index-name">${esc(m.name)}</span><span class="index-gauge" id="gauge-${id}">${diameterLabel(option.diameter_mm)} mm</span></span>
    </button></h3></article>`;
}

function specRows(m, options) {
  return [...new Set(options.map((o) => o.profile_id))]
    .map((id) => {
      const p = profileFor(id),
        gauges = options.filter((o) => o.profile_id === id);
      const dims = Object.keys(dimensionLabels)
        .map((key) => {
          if (p.appearance.face === "unverified") return "<td>—</td>";
          const estimate = p.published_mm[key] == null;
          return `<td title="${estimate ? "Estimated" : "Published"}">${estimate ? "≈ " : ""}${esc(p.published_mm[key] ?? p.estimated_mm[key])}</td>`;
        })
        .join("");
      return `<tr data-material="${esc(m.id)}"><th scope="row"><button class="inspect-package" ${inspectAttributes(m, gauges[0])}>${esc(m.name)}</button></th>
      <td>${gauges.map((o) => diameterLabel(o.diameter_mm)).join(" / ")} mm</td><td>${esc(packageLabel(p))}</td><td>${esc(net(p))}</td>${dims}</tr>`;
    })
    .join("");
}

export function showCatalog(use) {
  const makers = [...new Set(catalog.materials.map((m) => m.maker))].sort(
    (a, b) =>
      Number(a === "Other") - Number(b === "Other") || a.localeCompare(b),
  );
  const types = [
    ...new Set(catalog.materials.map((m) => m.material).filter(Boolean)),
  ];
  const moreTypes = types.filter((type) => !commonTypes.includes(type)).sort();
  const root = q("#main");
  root.innerHTML =
    '<a class="catalog-parent" href="#library">← Filament library</a>' +
    header(
      "Filament catalog",
      `<div class="library-actions"><button class="secondary" id="shuffle-colors">Shuffle colors</button>
    <a class="secondary catalog-download" href="/api/v1/filament-catalog" download="filament-catalog.json">${icon("download", 16)} Download JSON</a></div>`,
    ) +
    `<div class="section-title"><div class="index-count spool-count" role="status"></div>
      <div class="view-switch" role="group" aria-label="Catalog view"><button data-mode="models">Models</button><button data-mode="specs">Specifications</button></div></div>
      <div class="filters catalog-filters"><label class="search">${icon("search", 17)}<input type="search" aria-label="Search materials" placeholder="Search name or code"></label>
      <select aria-label="Filter by maker">${opt("", "All makers")}${makers.map((m) => opt(m, makerLabel(m))).join("")}</select>
      <select aria-label="Filter by filament type">${opt("", "All filament types")}${commonTypes
        .filter((type) => types.includes(type))
        .map((type) => opt(type, type))
        .join("")}
        <optgroup label="Other filament types">${opt("other", "All other types")}${moreTypes.map((type) => opt(type, type)).join("")}</optgroup></select>
      <select aria-label="Filter by strand diameter">${opt("", "All diameters")}${[
        ...new Set(
          catalog.materials.flatMap((m) => m.options.map((o) => o.diameter_mm)),
        ),
      ]
        .sort((a, b) => a - b)
        .map((d) => opt(d, diameterLabel(d) + " mm"))
        .join("")}</select>
      <select aria-label="Filter by format">${opt("", "All formats")}${Object.entries(
        formats,
      )
        .map(([k, v]) => opt(k, v))
        .join("")}</select></div>
      <div id="catalog-results"></div>`;
  const results = q("#catalog-results"),
    search = q(".search input", root),
    [maker, type, diameter, format] = root.querySelectorAll(".filters select");
  const modeButtons = root.querySelectorAll("[data-mode]");
  search.value = filters.query;
  maker.value = filters.maker;
  type.value = filters.type;
  format.value = filters.format;
  diameter.value = filters.diameter;

  function render() {
    stopGallery();
    const modelView = filters.view === "models",
      rows = [],
      groups = new Map();
    const terms = searchable(filters.query).trim().split(/\s+/).filter(Boolean);
    let count = 0;
    for (const m of catalog.materials) {
      if (filters.maker && filters.maker !== m.maker) continue;
      if (
        filters.type === "other"
          ? commonTypes.includes(m.material)
          : filters.type && filters.type !== m.material
      )
        continue;
      const options = m.options
        .map((o) => matchingOption(m, o, terms))
        .filter(Boolean);
      if (!options.length) continue;
      if (!groups.has(m.maker)) groups.set(m.maker, []);
      groups
        .get(m.maker)
        .push(
          modelView ? modelCard(m, options[0], rows) : specRows(m, options),
        );
      count++;
    }
    for (const b of modeButtons)
      b.setAttribute("aria-pressed", String(b.dataset.mode === filters.view));
    q("#shuffle-colors").hidden = !modelView;
    q(".index-count", root).textContent =
      count === catalog.materials.length
        ? count +
          " material lines · " +
          makers.filter((m) => m !== "Other").length +
          " makers"
        : count + " of " + catalog.materials.length + " material lines";
    const sections = makers
      .filter((m) => groups.has(m))
      .map((m) =>
        modelView
          ? `<section class="maker-section"><h2>${esc(makerLabel(m))}</h2><div class="index-grid">${groups.get(m).join("")}</div></section>`
          : `<tbody><tr><th colspan="8" scope="rowgroup">${esc(makerLabel(m))}</th></tr>${groups.get(m).join("")}</tbody>`,
      )
      .join("");
    if (!count)
      results.innerHTML =
        '<div class="empty"><h2>No matching materials</h2><button class="text-action" data-clear>Clear filters</button></div>';
    else if (modelView) {
      results.innerHTML = sections;
      mountGallery(results, "spools", rows);
    } else
      results.innerHTML = `<div class="index-specs"><p id="dimension-note">Dimensions in millimeters. ≈ marks an estimate. For coreless packages, core diameter is the inside of the winding.</p><div class="table-wrap" role="region" aria-label="Package specifications" tabindex="0"><table aria-describedby="dimension-note"><thead><tr><th scope="col">Material line</th><th scope="col">Strand diameter</th><th scope="col">Package</th><th scope="col">Net weight</th>${Object.values(
        dimensionLabels,
      )
        .map((l) => `<th scope="col">${esc(l)}</th>`)
        .join("")}</tr></thead>${sections}</table></div></div>`;
  }
  function filter() {
    Object.assign(filters, {
      query: search.value,
      maker: maker.value,
      type: type.value,
      format: format.value,
      diameter: diameter.value,
    });
    render();
  }
  search.oninput =
    maker.onchange =
    type.onchange =
    diameter.onchange =
    format.onchange =
      filter;
  for (const b of modeButtons)
    b.onclick = () => {
      filters.view = b.dataset.mode;
      render();
    };
  q("#shuffle-colors").onclick = () => {
    clearSamples();
    render();
  };
  results.onclick = (e) => {
    if (e.target.closest("[data-clear]")) {
      search.value =
        maker.value =
        type.value =
        diameter.value =
        format.value =
          "";
      filter();
      search.focus();
      return;
    }
    const b = e.target.closest("[data-inspect]");
    if (!b) return;
    const m = materialFor(b.dataset.inspect);
    const o = m.options.find(
      (o) =>
        o.profile_id === b.dataset.profile &&
        o.diameter_mm === Number(b.dataset.diameter),
    );
    const terms = searchable(filters.query).trim().split(/\s+/).filter(Boolean);
    openCatalog(
      use,
      m.id,
      o,
      b.dataset.shade ?? sampleColor(m, matchingOption(m, o, terms) || o),
    );
  };
  render();
}
