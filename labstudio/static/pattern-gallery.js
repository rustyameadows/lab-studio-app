import { esc } from "./ui.js";
import { mountForm } from "./pattern-form.js";

// Select distinct spools in a single material family. Assign the closest pair first
// so a scarce dark or light ink isn't consumed by an approximate secondary match.
export function bindStudy(study, filaments, scoreForColor) {
  const groups = new Map();
  for (const f of filaments) {
    const family = (f.material || "")
      .trim()
      .toUpperCase()
      .split(/[ +_-]/)[0];
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push(f);
  }
  const scores = study.inks.map((ink) => scoreForColor(ink.color));
  let palette = Array(scores.length).fill(null),
    most = 0,
    lowest = Infinity;
  for (const group of groups.values()) {
    const pairs = scores.flatMap((score, index) =>
      group.map((f) => ({ index, id: f.id, distance: score(f) })),
    );
    pairs.sort((a, b) => a.distance - b.distance);
    const ids = Array(scores.length).fill(null),
      taken = new Set();
    let total = 0;
    for (const pair of pairs) {
      if (ids[pair.index] !== null || taken.has(pair.id)) continue;
      ids[pair.index] = pair.id;
      taken.add(pair.id);
      total += pair.distance;
      if (taken.size === scores.length) break;
    }
    if (taken.size > most || (taken.size === most && total < lowest)) {
      most = taken.size;
      lowest = total;
      palette = ids;
    }
  }
  return {
    ...study,
    palette,
    rows: study.rows.map((row) => row.slice()),
    inks: study.inks.slice(),
  };
}

// The unwrapped field keeps the width of a column in proportion to a printed course.
// Span is measured at the nominal diameter of round samples, or across one flat face.
const span = {
  cube: 28,
  tile: 42,
  cylinder: 20 * Math.PI,
  sphere: 32 * Math.PI,
  spindle: 26 * Math.PI,
};
function field(canvas, spec, colors) {
  const ctx = canvas.getContext("2d"),
    rows = spec.rows;
  const motif = document.createElement("canvas");
  motif.width = rows[0].length;
  motif.height = rows.length;
  const g = motif.getContext("2d");
  rows.forEach((row, r) =>
    row.forEach((ink, c) => {
      g.fillStyle = colors[ink];
      g.fillRect(c, rows.length - 1 - r, 1, 1);
    }),
  );
  function draw() {
    const ratio = Math.min(2, devicePixelRatio || 1),
      w = Math.round(canvas.clientWidth * ratio),
      h = Math.round(canvas.clientHeight * ratio);
    if (
      !w ||
      !h ||
      (canvas.width === w && canvas.height === h && canvas.dataset.drawn)
    )
      return;
    canvas.width = w;
    canvas.height = h;
    const rw = span[spec.shape] / spec.repeats,
      rh = rows.length * spec.layer * spec.stretch;
    const horizontal = rows.some((row) => row.some((ink) => ink !== row[0]));
    const vertical = rows.some((row) =>
      row.some((ink, c) => ink !== rows[0][c]),
    );
    const scale = Math.min(
      horizontal ? w / (1.85 * rw) : Infinity,
      vertical ? h / (1.4 * rh) : Infinity,
    );
    const dx = horizontal ? rw * scale : w,
      dy = vertical ? rh * scale : h;
    // Resample the complete field at device resolution. No gaps between cells.
    const pattern = ctx.createPattern(motif, "repeat");
    pattern.setTransform(
      new DOMMatrix()
        .translate((w - dx) / 2, (h - dy) / 2)
        .scale(dx / motif.width, dy / motif.height),
    );
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, w, h);
    canvas.dataset.drawn = "true";
  }
  return draw;
}

export function mountCollection(grid, studies, filaments, scoreForColor) {
  const entries = new Map(),
    spoolColors = new Map(filaments.map((f) => [f.id, f.color]));
  const observer = new IntersectionObserver(
    (changes) => {
      for (const { target, isIntersecting } of changes) {
        const item = entries.get(target);
        if (!item) continue;
        if (isIntersecting && !item.view) {
          item.view = mountForm(
            target.querySelector(".collection-model"),
            null,
            () => {},
            false,
          );
          item.view.update(item.spec, item.colors);
        } else if (!isIntersecting && item.view) {
          item.view.dispose();
          item.view = null;
        }
      }
    },
    { rootMargin: "150px" },
  );
  const resize = new ResizeObserver((changes) => {
    for (const { target } of changes) entries.get(target)?.draw();
  });
  for (const study of studies) {
    const spec = bindStudy(study, filaments, scoreForColor);
    const colors = spec.palette.map(
      (id, i) => spoolColors.get(id) || study.inks[i].color,
    );
    const link = document.createElement("a");
    link.href = "#surfaces/patterns/collection/" + study.slug;
    link.innerHTML = `<div class="collection-proof" aria-hidden="true"><canvas></canvas><div class="collection-model"></div></div><h3>${esc(study.name)}</h3>`;
    grid.append(link);
    entries.set(link, {
      spec,
      colors,
      view: null,
      draw: field(link.querySelector("canvas"), spec, colors),
    });
    resize.observe(link);
    observer.observe(link);
  }
  return () => {
    observer.disconnect();
    resize.disconnect();
    for (const item of entries.values()) item.view?.dispose();
    entries.clear();
  };
}
