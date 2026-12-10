// Observations are computed only from this slice's toolpaths and slicer report.
export function explainSlice(meta, time) {
  const lines = [], use = meta.breakdown?.use || {}, times = meta.breakdown?.feature_seconds || {};
  const grams = n => Number(n.toFixed(2)).toLocaleString() + " g";
  const total = meta.channels.length && meta.channels.every(c => Number.isFinite(c.grams))
    ? meta.channels.reduce((n,c) => n + c.grams, 0) : null;
  if (Number.isFinite(meta.seconds) && meta.seconds > 0) {
    lines.push(`The slicer estimates ${time(meta.seconds)}${total > 0 ? " and " + grams(total) + " of filament" : ""}.`);
  }
  const timing = Object.entries(times).sort((a,b) => b[1]-a[1])[0];
  if (timing) lines.push(`${timing[0] === "Flush" ? "Color-change flushing" : timing[0]} takes the most reported time at ${time(timing[1])}.`);
  if (Number.isFinite(use.purge?.grams) && total > 0) {
    lines.push(`Programmed color-change flush accounts for ${grams(use.purge.grams)} (${Math.round(100 * use.purge.grams/total)}% of plate filament).`);
  }
  const changes = meta.layers.flatMap(l => l.changes || []);
  const byPair = new Map();
  for (const event of changes) {
    if (!Number.isFinite(event.flush_mm) || event.flush_mm <= 0) continue;
    const key = event.from + ">" + event.to, previous = byPair.get(key);
    byPair.set(key,{...event, total:(previous?.total||0)+event.flush_mm, count:(previous?.count||0)+1});
  }
  const biggest = [...byPair.values()].sort((a,b) => b.total-a.total)[0];
  if (biggest) {
    const name = id => meta.channels.find(c => c.id === id)?.name || "Filament " + id;
    lines.push(`${name(biggest.from)} → ${name(biggest.to)} uses the most flush in one direction, totaling ${Math.round(biggest.total).toLocaleString()} mm of filament across ${biggest.count} change${biggest.count===1?"":"s"}.`);
  }
  if (Number.isFinite(use.model?.grams)) lines.push(`The model and its supports are reported together at ${grams(use.model.grams)}.`);
  if (meta.unprinted_filaments?.length) {
    lines.push(`No model toolpath uses ${meta.unprinted_filaments.join(", ")}. Enlarge the colored detail and slice again.`);
  }
  if (meta.slicer_warning) lines.push(meta.slicer_warning);
  return lines;
}

export function preferredPlans(plan, verified) {
  const options = [{label:"Stock plate", seconds:plan.seconds, remaining:plan.available, netGrams:0},
    ...verified.map(result => ({...result, label:result.count + (result.count === 1 ? " receiver" : " receivers")
      + (result.finish ? " with top-up" : " using transitions")}))];
  const fastest = options.filter(o => Number.isFinite(o.seconds)).sort((a,b) => a.seconds-b.seconds)[0];
  const leastFlush = options.filter(o => Number.isFinite(o.remaining)).sort((a,b) =>
    a.remaining-b.remaining || a.netGrams-b.netGrams || a.seconds-b.seconds)[0];
  return {fastest, leastFlush};
}
