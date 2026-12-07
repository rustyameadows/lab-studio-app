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
      next.push({
        ...doc.regions[source.start + Math.floor((i * source.count) / count)],
      });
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
