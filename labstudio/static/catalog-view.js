import { catalog, profileFor } from "./catalog-data.js";
import { canvasFor, mountModels } from "./gallery.js";
import { esc, modal, q } from "./ui.js";

const opt = (v, t) => '<option value="' + esc(v) + '">' + esc(t) + "</option>";
const makers = () => [...new Set(catalog.profiles.map((p) => p.maker))];
export const previewColor = "#478778";
export const dimensionLabels = {
  outer: "Outside diameter",
  width: "Width",
  bore: "Center opening",
  barrel: "Core diameter",
};
export function packageOptions(id) {
  return (
    '<option value="">Unknown / generic reel</option>' +
    makers()
      .map(
        (m) =>
          '<optgroup label="' +
          esc(m) +
          '">' +
          catalog.profiles
            .filter((p) => p.maker === m)
            .map(
              (p) =>
                '<option value="' +
                p.id +
                '" ' +
                (id === p.id ? "selected" : "") +
                ">" +
                esc(m + " · " + p.name) +
                "</option>",
            )
            .join("") +
          "</optgroup>",
      )
      .join("")
  );
}
export function openCatalog(use, selectedId) {
  modal(
    "Package details",
    '<div class="catalog-layout"><div class="catalog-spec">' +
      '<label class="field"><span>Manufacturer</span><select id="catalog-maker">' +
      makers()
        .map((m) => opt(m, m))
        .join("") +
      "</select></label>" +
      '<label class="field"><span>Package</span><select id="catalog-package"></select></label>' +
      '<div class="form-grid"><label class="field"><span>Preview diameter</span><select id="catalog-diameter"></select></label>' +
      '<label class="field"><span>Preview color</span><input type="color" id="catalog-color" value="' +
      previewColor +
      '"></label></div>' +
      '<div id="catalog-facts"></div></div><figure class="catalog-model"><div id="catalog-stage"></div><figcaption>Drag to rotate · Arrow keys for fine adjustments</figcaption></figure></div>' +
      '<div class="dialog-foot"><button type="button" id="use-package" class="primary save">Use for new filament</button></div>',
  );
  const dialog = q("#dialog"),
    maker = q("#catalog-maker"),
    pack = q("#catalog-package"),
    diam = q("#catalog-diameter"),
    color = q("#catalog-color"),
    stage = q("#catalog-stage");
  dialog.classList.add("catalog-dialog");
  let unmount;
  function preview() {
    unmount?.();
    const p = profileFor(pack.value);
    stage.innerHTML = canvasFor(0, color.value, p.maker + " " + p.name);
    unmount = mountModels(stage, "spools", [
      { id: 0, profile_id: p.id, diameter_mm: Number(diam.value) },
    ]);
  }
  function selectPackage() {
    const p = profileFor(pack.value);
    const options = p.diameters_mm.length ? p.diameters_mm : [1.75, 2.85];
    diam.innerHTML = options.map((v) => opt(v, v + " mm")).join("");
    const dimensions = Object.entries(dimensionLabels)
      .map(([key, label]) => {
        const measured = p.published_mm[key] != null,
          v = p.published_mm[key] ?? p.estimated_mm[key];
        return (
          "<tr><th>" +
          (key === "barrel" && p.appearance.core === "none"
            ? "Winding inner diameter"
            : label) +
          "</th><td>" +
          v +
          " mm</td><td>" +
          (measured ? "Published" : "Estimated") +
          "</td></tr>"
        );
      })
      .join("");
    q("#catalog-facts").innerHTML =
      '<p class="package-kind">' +
      esc(
        [
          p.format[0].toUpperCase() + p.format.slice(1),
          p.net_g ? p.net_g + " g net" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ) +
      "</p><p>" +
      esc(p.notes) +
      '</p><table aria-label="Package dimensions"><tbody>' +
      dimensions +
      '</tbody></table><p class="catalog-construction">' +
      esc(
        [
          p.appearance.core === "none"
            ? "Coreless"
            : p.appearance.core[0].toUpperCase() +
              p.appearance.core.slice(1) +
              " core",
          p.appearance.ties ? p.appearance.ties + " retaining bands" : "",
          p.appearance.tag ? "Tag ring" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      ) +
      "</p>" +
      (p.sources.length
        ? "<details><summary>Manufacturer references</summary><ul>" +
          p.sources
            .map((key) => {
              const s = catalog.sources[key];
              return (
                '<li><a href="' +
                esc(s.url) +
                '" target="_blank" rel="noopener noreferrer">' +
                esc(s.title) +
                "</a></li>"
              );
            })
            .join("") +
          "</ul></details>"
        : "");
    preview();
  }
  function selectMaker(id) {
    pack.innerHTML = catalog.profiles
      .filter((p) => p.maker === maker.value)
      .map((p) => opt(p.id, p.name))
      .join("");
    if (id) pack.value = id;
    selectPackage();
  }
  function dispose() {
    unmount?.();
    dialog.classList.remove("catalog-dialog");
    dialog.removeEventListener("close", dispose);
  }
  dialog.addEventListener("close", dispose);
  maker.onchange = () => selectMaker();
  pack.onchange = selectPackage;
  diam.onchange = preview;
  color.onchange = preview;
  q("#use-package").onclick = () => {
    const p = profileFor(pack.value);
    dispose();
    use({
      profile_id: p.id,
      brand: p.maker === "Other" ? "" : p.maker,
      diameter_mm: Number(diam.value),
      color: color.value,
    });
  };
  if (selectedId) maker.value = profileFor(selectedId).maker;
  selectMaker(selectedId);
}
