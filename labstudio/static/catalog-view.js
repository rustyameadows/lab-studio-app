import {
  catalog,
  catalogDraft,
  diameterLabel,
  formats,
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
            .filter(
              (p) =>
                p.maker === m && (p.format !== "unspecified" || p.id === id),
            )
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
  const gauges = [...new Set(material.options.map((o) => o.diameter_mm))].sort(
    (a, b) => a - b,
  );
  modal(
    material.name,
    '<div class="catalog-layout"><div class="catalog-spec">' +
      '<p class="dialog-maker">' +
      esc(material.maker === "Other" ? "Generic material" : material.maker) +
      "</p>" +
      '<label class="field"><span>Strand diameter</span><select id="catalog-diameter">' +
      gauges.map((d) => opt(d, diameterLabel(d) + " mm")).join("") +
      "</select></label>" +
      '<label class="field"><span>Filament color</span><select id="catalog-color-name"></select></label>' +
      '<label class="field" id="custom-chip" hidden><span>Custom display color</span><input type="color" id="catalog-color"></label>' +
      '<label class="field"><span>Package</span><select id="catalog-package"></select></label>' +
      '<div id="catalog-identity"></div><div id="catalog-facts"></div></div><figure class="catalog-model"><div id="catalog-stage"></div><figcaption>Drag to rotate · Arrow keys for fine adjustments</figcaption></figure></div>' +
      '<div class="dialog-foot"><button type="button" id="use-package" class="primary save">Use for new filament</button></div>',
  );
  const dialog = q("#dialog"),
    pack = q("#catalog-package"),
    diam = q("#catalog-diameter"),
    names = q("#catalog-color-name"),
    custom = q("#catalog-color"),
    stage = q("#catalog-stage");
  dialog.classList.add("catalog-dialog");
  diam.value = String(initialOption.diameter_mm);
  let unmount;
  const option = () =>
    material.options.find(
      (o) =>
        o.profile_id === pack.value && o.diameter_mm === Number(diam.value),
    );
  function paint() {
    showIdentity();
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
  function selectPackage(preferredColor) {
    const current = option();
    if (!current.colors.length) custom.value = "#999999";
    names.innerHTML =
      current.colors.map((n) => opt(n, n)).join("") + opt("", "Custom…");
    names.value = sampleColor(material, current, preferredColor);
    paint();
    showPackageDetails(profileFor(current.profile_id));
  }
  function selectDiameter(profileId, preferredColor) {
    const options = material.options.filter(
      (o) => o.diameter_mm === Number(diam.value),
    );
    const profiles = options.map((o) => profileFor(o.profile_id));
    pack.innerHTML = profiles
      .map((p) => {
        const siblings = profiles.filter((other) => other.format === p.format);
        return opt(
          p.id,
          siblings.length === 1 ? formats[p.format] : packageLabel(p),
        );
      })
      .join("");
    if (options.some((o) => o.profile_id === profileId)) pack.value = profileId;
    selectPackage(preferredColor);
  }
  function sourceLink(key, label) {
    const ref = catalog.sources[key];
    return `<a href="${esc(ref.url)}" target="_blank" rel="noopener noreferrer">${esc(label || ref.title)}</a>`;
  }
  function showIdentity() {
    const name = names.value,
      selected = option();
    const basis = name
      ? material.color_origins?.[name] || material.color_basis
      : "custom";
    const descriptions = {
      manufacturer: "Manufacturer color chip",
      sampled: "Preview sampled from the manufacturer’s swatch",
      estimate: "Manufacturer-listed color · approximate preview",
      unavailable: "Manufacturer-listed color · neutral preview",
      sample: "Generic sample color",
      custom: "Custom display color",
    };
    const family = material.family_reference;
    const codes = selected.codes?.[name] || [];
    const links = Object.entries(selected.listings || {})
      .filter(([, colors]) => !name || colors.includes(name))
      .map(([id]) => id);
    const sourceSettings = links.map(
      (key) => catalog.sources[key].print_settings,
    );
    const listedSettings =
      sourceSettings.length &&
      sourceSettings.every(
        (s) => JSON.stringify(s) === JSON.stringify(sourceSettings[0]),
      )
        ? sourceSettings[0]
        : null;
    const settings = listedSettings || material.print_settings || {};
    const specs = [
      ["Nozzle", settings.nozzle_c],
      ["Bed", settings.bed_c],
    ]
      .filter(([, values]) => values)
      .map(
        ([label, values]) =>
          label + " " + [...new Set(values)].join("–") + " °C",
      );
    const guide = material.guide_source;
    q("#catalog-identity").innerHTML = [
      `<p>${esc(descriptions[basis] || "")}</p>`,
      material.color_components?.[name]?.length
        ? "<p>Listed color components · " +
          material.color_components[name].map(esc).join(" / ") +
          "</p>"
        : "",
      codes.length
        ? `<p>Product codes · ${codes.map(esc).join(" / ")}</p>`
        : "",
      selected.note ? `<p>${esc(selected.note)}</p>` : "",
      family
        ? `<details><summary>Manufacturer color chart (${Object.keys(family.colors).length})</summary><p>${Object.keys(family.colors).map(esc).join(" · ")}</p><p>${sourceLink(family.source)}</p></details>`
        : "",
      specs.length
        ? `<p><b>Manufacturer settings</b><br>${esc(specs.join(" · "))}</p>`
        : "",
      ...[...new Set([...(guide ? [guide] : []), ...links])].map(
        (key) => `<p>${sourceLink(key)}</p>`,
      ),
    ].join("");
  }
  function showPackageDetails(p) {
    if (p.format === "unspecified") {
      q("#catalog-facts").innerHTML = "";
      return;
    }
    const facts = Object.entries(dimensionLabels)
      .map(([key, label]) => {
        const measured = p.published_mm[key] != null;
        return `<tr><th>${key === "barrel" && p.appearance.core === "none" ? "Winding inner diameter" : label}</th><td>${p.published_mm[key] ?? p.estimated_mm[key]} mm</td><td>${measured ? "Published" : "Estimated"}</td></tr>`;
      })
      .join("");
    const references = [
      ...new Set([
        ...material.sources.filter(
          (key) => !material.options.some((o) => o.listings?.[key]),
        ),
        ...p.sources,
      ]),
    ];
    q("#catalog-facts").innerHTML =
      `<details><summary>Package specifications</summary>
      <p>${esc(p.name)}${p.net_g ? " · " + p.net_g + " g net" : ""}</p><p>${esc(p.notes)}</p>
      <table aria-label="Package dimensions"><tbody>${facts}</tbody></table>
      ${references.length ? "<ul>" + references.map((key) => "<li>" + sourceLink(key) + "</li>").join("") + "</ul>" : ""}
      </details>`;
  }
  function dispose() {
    unmount?.();
    dialog.classList.remove("catalog-dialog");
    dialog.removeEventListener("close", dispose);
  }
  dialog.addEventListener("close", dispose);
  pack.onchange = () => selectPackage(names.value);
  diam.onchange = () => selectDiameter(pack.value, names.value);
  names.onchange = paint;
  custom.oninput = paint;
  q("#use-package").onclick = () => {
    const draft = catalogDraft(material, option(), names.value, custom.value);
    dispose();
    use(draft);
  };
  selectDiameter(initialOption.profile_id, initialColor);
}
