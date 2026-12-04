// Sort by filament color, independent of the material used for the reel.
function colorKey(row) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(row.color.slice(i, i + 2), 16) / 255);
  const high = Math.max(r, g, b), low = Math.min(r, g, b);
  const chroma = high - low, lightness = (high + low) / 2;
  const saturation = chroma ? chroma / (1 - Math.abs(2 * lightness - 1)) : 0;
  const neutral = chroma < 0.045 || saturation < 0.13;
  let hue = 0;
  if (chroma) {
    if (high === r) hue = (g - b) / chroma;
    else if (high === g) hue = 2 + (b - r) / chroma;
    else hue = 4 + (r - g) / chroma;
  }
  return { row, neutral, hue: (hue * 60 + 360) % 360, lightness };
}

export function wheelGroups(rows) {
  const colors = rows.map(colorKey);
  const rainbow = colors.filter(c => !c.neutral).sort((a, b) =>
    a.hue - b.hue || a.lightness - b.lightness || a.row.id - b.row.id);
  const neutrals = colors.filter(c => c.neutral).sort((a, b) =>
    a.lightness - b.lightness || a.row.id - b.row.id);
  // When a library grows, balance the rings so the last one isn't nearly empty.
  const groups = [];
  const count = Math.ceil(rainbow.length / 22);
  for (let i = 0; i < count; i++) {
    const slice = rainbow.slice(Math.round(i * rainbow.length / count),
      Math.round((i + 1) * rainbow.length / count));
    groups.push({ ring: true, rows: slice.map(c => c.row) });
  }
  if (neutrals.length) groups.push({ ring: false, rows: neutrals.map(c => c.row) });
  return groups;
}

const tau = 2 * Math.PI;
export function layoutWheel(groups) {
  const diameter = groups[0].node.clientWidth;
  if (!diameter) return;
  for (const group of groups) {
    const { node, items, ring } = group;
    const width = node.clientWidth;
    const count = items.length;
    const radius = diameter * 0.345;
    const step = tau / count;
    const size = ring ? Math.min(diameter * 0.29, radius * step * 2.05) : diameter * 0.225;
    const pitch = size * 0.51;
    const columns = Math.max(1, Math.floor((width - size) / pitch) + 1);
    node.style.setProperty("--wheel-size", size + "px");
    if (!ring) node.style.height = Math.ceil(count / columns) * size + "px";
    items.forEach((item, i) => {
      const angle = ring ? i * step : 0;
      const col = i % columns, line = Math.floor(i / columns);
      const lineCount = Math.min(columns, count - line * columns);
      const x = ring ? width / 2 + radius * Math.sin(angle)
        : width / 2 + (col - (lineCount - 1) / 2) * pitch;
      const y = ring ? width / 2 - radius * Math.cos(angle) : (line + 0.5) * size;
      Object.assign(item, { angle, radius, step, pitch, line, slot: i });
      item.button.style.left = x + "px";
      item.button.style.top = y + "px";
      item.button.style.setProperty("--wheel-angle", angle + "rad");
    });
  }
}

export function spreadWheel(item, active) {
  const { group, button, angle, radius, step } = item;
  const count = group.items.length;
  let x = 0, y = 0;
  if (active?.group === group && item !== active) {
    let d = item.slot - active.slot;
    if (group.ring) {
      if (Math.abs(d) > count / 2) d -= Math.sign(d) * count;
      // Cross the twelve-o'clock seam exactly as any other pair of neighbors.
      if (Math.abs(d) !== count / 2) {
        const shift = Math.sign(d) * Math.min(0.34, step * 0.52) *
          Math.max(0, 1 - (Math.abs(d) - 1) / 3);
        x = radius * (Math.sin(angle + shift) - Math.sin(angle));
        y = radius * (Math.cos(angle) - Math.cos(angle + shift));
      }
    } else if (item.line === active.line) {
      x = Math.sign(d) * item.pitch * 0.48 * Math.max(0, 1 - (Math.abs(d) - 1) / 3);
    }
  }
  button.style.zIndex = item === active ? 2 : 1;
  button.style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`;
}
