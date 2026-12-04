import {
  catalog,
  materialFor,
  profileFor,
  packageLabel,
  sampleColor,
} from "./catalog-data.js";
import { canvasFor, mountModels } from "./gallery.js";
import { esc, modal, q } from "./ui.js";

const opt = (v, t) => '<option value="' + esc(v) + '">' + esc(t) + "</option>";
const makers = () => [...new Set(catalog.profiles.map((p) => p.maker))];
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
export function openCatalog(use, materialId, initialOption, initialColor) {
  const material = materialFor(materialId);
  const ids = [...new Set(material.options.map((o) => o.profile_id))];
  modal(
    material.name,
    '<div class="catalog-layout"><div class="catalog-spec">' +
      '<p class="dialog-maker">' +
      esc(material.maker === "Other" ? "Generic material" : material.maker) +
      "</p>" +
      '<label class="field"><span>Package</span><select id="catalog-package">' +
      ids.map((id) => opt(id, packageLabel(profileFor(id)))).join("") +
      "</select></label>" +
      '<label class="field"><span>Strand diameter</span><select id="catalog-diameter"></select></label>' +
      '<label class="field"><span>Filament color</span><select id="catalog-color-name"></select></label>' +
      '<label class="field" id="custom-chip" hidden><span>Custom display color</span><input type="color" id="catalog-color"></label>' +
      '<div id="catalog-facts"></div></div><figure class="catalog-model"><div id="catalog-stage"></div><figcaption>Drag to rotate · Arrow keys for fine adjustments</figcaption></figure></div>' +
      '<div class="dialog-foot"><button type="button" id="use-package" class="primary save">Use for new filament</button></div>',
  );
  const dialog = q("#dialog"),
    pack = q("#catalog-package"),
    diam = q("#catalog-diameter"),
    names = q("#catalog-color-name"),
    custom = q("#catalog-color"),
    stage = q("#catalog-stage");
  dialog.classList.add("catalog-dialog");
  pack.value = initialOption.profile_id;
  let unmount;
  const option = () =>
    material.options.find(
      (o) =>
        o.profile_id === pack.value && o.diameter_mm === Number(diam.value),
    );
  function paint() {
    unmount?.();
    const customColor = !names.value;
    q("#custom-chip").hidden = !customColor;
    if (!customColor) custom.value = material.colors[names.value];
    stage.innerHTML = canvasFor(
      0,
      custom.value,
      material.name + " " + (names.value || "custom color"),
    );
    unmount = mountModels(stage, "spools", [
      {
        id: 0,
        profile_id: pack.value,
        diameter_mm: Number(diam.value),
        finish: material.finish,
      },
    ]);
  }
  function selectDiameter(preferred) {
    const current = option();
    names.innerHTML =
      current.colors.map((n) => opt(n, n)).join("") + opt("", "Custom…");
    names.value = sampleColor(material, current, preferred);
    paint();
  }
  function selectPackage(gauge, preferredColor) {
    const p = profileFor(pack.value);
    const options = material.options.filter((o) => o.profile_id === p.id);
    diam.innerHTML = options
      .map((o) => opt(o.diameter_mm, o.diameter_mm + " mm"))
      .join("");
    if (options.some((o) => o.diameter_mm === gauge))
      diam.value = String(gauge);
    selectDiameter(preferredColor);
    const references = [...new Set([...material.sources, ...p.sources])];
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
      "<p>" +
      esc(
        {
          manufacturer: "Color chips use manufacturer hex values.",
          estimate:
            "Colors are manufacturer-listed. Display shades are approximate.",
          sample: "Sample colors for generic filament.",
        }[material.color_basis],
      ) +
      "</p>" +
      (references.length
        ? "<details><summary>Manufacturer references</summary><ul>" +
          references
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
  }
  function dispose() {
    unmount?.();
    dialog.classList.remove("catalog-dialog");
    dialog.removeEventListener("close", dispose);
  }
  dialog.addEventListener("close", dispose);
  pack.onchange = () => selectPackage(Number(diam.value), names.value);
  diam.onchange = () => selectDiameter(names.value);
  names.onchange = paint;
  custom.oninput = paint;
  q("#use-package").onclick = () => {
    const p = profileFor(pack.value);
    dispose();
    use({
      profile_id: p.id,
      brand: p.maker === "Other" ? "" : p.maker,
      diameter_mm: Number(diam.value),
      color: custom.value,
      name: names.value,
      material: material.material,
      finish: material.finish,
      material_id: material.maker === "Other" ? "" : material.id,
    });
  };
  selectPackage(initialOption.diameter_mm, initialColor);
}
