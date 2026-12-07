// Region IDs follow the printable volumes: bottom to top, then counterclockwise.
export function bandsOf(doc) {
  let start = 0;
  return [...doc.cuts, doc.height].map((to, index) => {
    const count = doc.band_sectors?.[index] ?? doc.sectors;
    const band = { index, start, count, from: doc.cuts[index - 1] || 0, to };
    start += count;
    return band;
  });
}

export function containingBand(bands, region) {
  return (
    bands.find((b) => region < b.start + b.count) || bands[bands.length - 1]
  );
}

export function applySequences(doc) {
  if (!doc.band_repeats) return;
  for (const { index, start, count } of bandsOf(doc)) {
    const seq = doc.band_repeats[index];
    if (!seq?.length) continue;
    for (let i = 0; i < count; i++) {
      const region = doc.regions[start + i];
      if (!region.pattern && !region.surface_inks)
        region.filament = seq[i % seq.length];
    }
  }
}

export function writeSequences(doc, sequences) {
  if (sequences.some((seq) => seq.length)) doc.band_repeats = sequences;
  else delete doc.band_repeats;
}

// Each planned span remembers which existing band supplies its region settings.
export function planBands(doc, number, target) {
  const spans = bandsOf(doc).map(source => ({from:source.from, to:source.to, source}));
  const height = span => span.to - span.from;
  while (spans.length > number) {
    // Merge the shortest span into its taller neighbor. Other cuts stay put.
    const small = spans.reduce((a, b) => height(a) <= height(b) ? a : b);
    const i = spans.indexOf(small);
    const below = spans[i - 1], above = spans[i + 1];
    if (below && (!above || height(below) >= height(above))) below.to = small.to;
    else above.from = small.from;
    spans.splice(i, 1);
  }
  while (spans.length < number) {
    const regions = spans.reduce((total, span) => total + span.source.count, 0);
    const candidates = target ? [spans[target.index]] : [...spans].sort((a, b) => height(b) - height(a));
    let found = false;
    for (const span of candidates) {
      if (!span || regions + span.source.count > 96 || spans.length >= 48) continue;
      const level = target?.z ?? (span.from + span.to) / 2;
      const first = Math.ceil((span.from - .00001) / doc.layer) + 1;
      const last = Math.floor((span.to + .00001) / doc.layer) - 1;
      if (first > last) continue;
      let layer = Math.round(level / doc.layer);
      if (!target) layer = Math.min(last, Math.max(first, layer));
      if (layer < first || layer > last) continue;
      const cut = +(layer * doc.layer).toFixed(4);
      spans.splice(spans.indexOf(span), 1, {...span, to:cut}, {...span, from:cut});
      found = true;
      break;
    }
    if (!found) return null;
  }
  return spans;
}

// Retain the source sector occupying the new sector's leading edge. Unaffected
// bands keep their assignments, cuts and sequence even if their ID offsets move.
export function resizeBands(doc, cuts, sources, counts, active) {
  const old = bandsOf(doc);
  const oldActive = containingBand(old, active);
  const next = [];
  const sequences = [];
  let selection = 0;
  const z = (oldActive.from + oldActive.to) / 2;
  counts.forEach((count, index) => {
    const source = sources[index];
    if (z >= (cuts[index - 1] || 0) && z <= (cuts[index] ?? doc.height)) {
      selection =
        next.length +
        Math.min(
          count - 1,
          Math.floor(((active - oldActive.start) * count) / oldActive.count),
        );
    }
    for (let i = 0; i < count; i++) {
      const original = doc.regions[source.start + Math.floor((i * source.count) / count)];
      next.push(structuredClone(original));
    }
    sequences.push([...(doc.band_repeats?.[source.index] || [])]);
  });
  doc.cuts = cuts;
  doc.sectors = counts[0];
  if (counts.some((n) => n !== counts[0])) doc.band_sectors = counts;
  else delete doc.band_sectors;
  doc.regions = next;
  writeSequences(doc, sequences);
  return selection;
}
