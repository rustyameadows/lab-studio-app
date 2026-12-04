import { catalog, formats, profileFor } from "./catalog-data.js";
import { drawModel } from "./models.js";
import { reelMesh } from "./reels.js";
import { surface } from "./surfaces.js";
import { esc } from "./ui.js";

// One fixed view of the actual carrier mesh, shared by every instance of a tile.
const thumbnailCache = new Map();
const visibleCarriers = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    visibleCarriers.unobserve(target);
    const p = profileFor(target.dataset.profile);
    if (!thumbnailCache.has(p.id)) {
      const canvas = document.createElement("canvas");
      const mat = surface(p);
      drawModel(
        canvas,
        reelMesh(p, null, 0),
        "#ffffff",
        -0.92,
        -0.25,
        mat,
        { width: 110, height: 74 },
        p.format === "refill" ? mat.barrel : 1,
      );
      thumbnailCache.set(p.id, canvas.toDataURL());
    }
    const img = new Image();
    img.alt = "";
    img.src = thumbnailCache.get(p.id);
    target.replaceChildren(img);
  }
});
customElements.define(
  "carrier-preview",
  class extends HTMLElement {
    connectedCallback() {
      if (!this.firstChild) visibleCarriers.observe(this);
    }
    disconnectedCallback() {
      visibleCarriers.unobserve(this);
    }
  },
);

export function carrierArt(id) {
  const p = id && profileFor(id);
  if (!p || p.format === "unspecified" || p.appearance.face === "unverified")
    return '<span class="carrier-symbol" aria-hidden="true">?</span>';
  if (
    p.format === "coil" ||
    (p.format === "refill" && p.appearance.core === "none")
  )
    return '<span class="carrier-symbol carrier-none" aria-hidden="true"></span>';
  return (
    '<carrier-preview aria-hidden="true" data-profile="' +
    esc(id) +
    '"></carrier-preview>'
  );
}

export function carrierLabel(p, detail = false) {
  if (!p) return "Unknown package";
  if (p.format === "coil") return "No packaging";
  if (p.format === "refill" && p.appearance.core === "none")
    return detail ? p.name + " · Coreless" : "Coreless refill";
  return detail ? p.name : formats[p.format];
}

export function inventoryCarrierName(profile) {
  if (!profile) return "Unknown package";
  if (profile.maker !== "Other") return profile.name;
  return profile.format === "coil" ? "No packaging" : "Generic spool";
}

export function carrierTile(group, id, label, selected) {
  return `<label class="carrier-tile" title="${esc(label)}"><input type="radio" name="${esc(group)}" value="${esc(id)}" ${id === selected ? "checked" : ""}><span class="carrier-face">${carrierArt(id)}<span>${esc(label)}</span></span></label>`;
}

export function packageTiles(group, options, selected) {
  const profiles = [...new Set(options.map((o) => o.profile_id))].map(
    profileFor,
  );
  return profiles
    .map((p) => {
      const shared = profiles.some(
        (other) => other.id !== p.id && other.format === p.format,
      );
      return carrierTile(group, p.id, carrierLabel(p, shared), selected);
    })
    .join("");
}

function chipPaint(colors) {
  if (!colors?.length) return "";
  if (colors.length === 1) return colors[0];
  return (
    "linear-gradient(110deg, " +
    colors
      .map(
        (hex, i) =>
          hex +
          " " +
          (100 * i) / colors.length +
          "% " +
          (100 * (i + 1)) / colors.length +
          "%",
      )
      .join(",") +
    ")"
  );
}
export function shadeTiles(material, names, selected, group) {
  const choices = names.map((name) => {
    const unavailable =
      (material.color_origins?.[name] || material.color_basis) ===
      "unavailable";
    const colors = material.color_components?.[name] || [material.colors[name]];
    const paint = unavailable ? "" : chipPaint(colors);
    return [name, paint, unavailable ? "?" : ""];
  });
  choices.push(["", "", "+"]);
  return choices
    .map(([name, paint, mark]) => {
      const label = name || "Custom color";
      return `<label class="shade-tile" title="${esc(label)}"><input type="radio" name="${esc(group)}" value="${esc(name)}" aria-label="${esc(label)}" ${selected === name ? "checked" : ""}><span class="shade-face" aria-hidden="true" style="${paint ? "background:" + esc(paint) : ""}">${mark}</span></label>`;
    })
    .join("");
}

export function inventoryPackages(selected) {
  const makers = [
    ...new Set(
      catalog.profiles.filter((p) => p.maker !== "Other").map((p) => p.maker),
    ),
  ].sort();
  const rows = (profiles, maker) => {
    const tiles = profiles.map((p) =>
      carrierTile("profile_id", p?.id || "", inventoryCarrierName(p), selected),
    );
    const heading = maker ? "<h4>" + esc(maker) + "</h4>" : "";
    return `<div class="carrier-group">${heading}<div class="carrier-grid">${tiles.join("")}</div></div>`;
  };
  return `<details class="package-disclosure wide"><summary><span>Physical package</span><span class="package-current"></span></summary><fieldset class="package-scroll" aria-label="Physical package"><div>${rows([profileFor("generic-coil"), profileFor("generic-reel"), null])}${makers
    .map((m) =>
      rows(
        catalog.profiles.filter(
          (p) =>
            p.maker === m &&
            ((p.format !== "unspecified" && !p.legacy) || p.id === selected),
        ),
        m,
      ),
    )
    .join("")}</div></fieldset></details>`;
}
