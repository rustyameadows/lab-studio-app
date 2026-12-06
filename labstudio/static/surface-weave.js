// Three filament roles are shared by the profile, the CAD preview and the print.
export const roles = [
  ["ground", "Ground", "#F3EDDE"],
  ["warp", "Warp · vertical", "#E99A43"],
  ["weft", "Weft · horizontal", "#79B9E6"],
];

const checkRoles = [
  ["ground", "Ground", "#FBF9F2"],
  ["warp", "Column", "#EB923D"],
  ["weft", "Band", "#6EAFE1"],
];
const featureNames = {
  ribs: ["Ribs", "Rib tops"], bumps: ["Bumps", "Bump tops"],
  stipple: ["Stipple", "Peaks"], knurl: ["Diamonds", "Peaks"],
};
export const isRelief = kind => Object.hasOwn(featureNames, kind);
export function rolesFor({kind}) {
  if (kind === "layered_check") return checkRoles;
  if (kind === "weave") return roles;
  if (!isRelief(kind)) return [];
  const [feature, tops] = featureNames[kind];
  return [["ground", "Base"], ["relief", feature], ["crest", tops]];
}

export function unassignedLabel({kind}, index) {
  if (isRelief(kind)) return ["Swatch filament", "Same as base", "Same as " + featureNames[kind][0].toLowerCase()][index];
  const examples = kind === "layered_check" ? ["White", "Orange", "Blue"] : ["Ivory", "Apricot", "Sky blue"];
  return "Example · " + examples[index];
}

export function weaveColors(profile, filaments) {
  if (isRelief(profile.kind)) {
    const color = key => filaments.find(row => row.id === profile.bindings?.[key])?.color;
    const base = color("ground"), raised = color("relief"), crest = color("crest");
    if (!base && !raised && !crest) return null;
    const ground = base || "#9C9B97";
    return [ground, raised || ground, crest || raised || ground];
  }
  if (profile.kind === "smooth") return null;
  return rolesFor(profile).map(
    ([key, , example]) =>
      filaments.find((row) => row.id === profile.bindings?.[key])?.color ||
      example,
  );
}

export function nearestFilament(filaments, color) {
  const channels = (hex) =>
    [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
  const target = channels(color);
  const distance = (row) =>
    channels(row.color).reduce((sum, n, k) => sum + (n - target[k]) ** 2, 0);
  return filaments.reduce(
    (best, row) => (!best || distance(row) < distance(best) ? row : best),
    null,
  );
}

// Match the print host's crowned ribbons and alternating crossing height.
export function weaveHeight(u, v, width, warpOnly) {
  const ribbon = (t) => {
    const d = (Math.abs(t - Math.floor(t + 0.5)) * 200) / width;
    return (
      Math.max(0, Math.min(1, (1 - d) * 6)) * (1 - 0.1 * Math.min(d, 1) ** 2)
    );
  };
  const cross = Math.cos(Math.PI * u) * Math.cos(Math.PI * v);
  const warp = ribbon(u) * (0.65 + 0.35 * cross);
  return warpOnly ? warp : Math.max(warp, ribbon(v) * (0.65 - 0.35 * cross));
}

// Group triangles by the exposed material for hard color boundaries in both renderers.
export function groupRibbons(indices, exposed) {
  const groups = [[], [], []];
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2];
    const roles = [exposed[a], exposed[b], exposed[c]];
    const majority = roles[1] === roles[2] ? roles[1] : roles[0];
    groups[majority].push(a, b, c);
  }
  let start = 0;
  return groups.map((group, role) => {
    const offset = start;
    indices.set(group, start);
    start += group.length;
    return { role, offset, count: group.length };
  });
}
