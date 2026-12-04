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
function place(item, x, y, angle) {
  item.angle = angle;
  item.button.style.left = x + "px";
  item.button.style.top = y + "px";
  item.button.style.setProperty("--wheel-angle", angle + "rad");
}

function layoutRing(group) {
  const diameter = group.node.clientWidth;
  const radius = diameter * 0.345, step = tau / group.items.length;
  const size = Math.min(diameter * 0.29, radius * step * 2.05);
  group.node.style.setProperty("--wheel-size", size + "px");
  group.items.forEach((item, slot) => {
    const angle = slot * step;
    Object.assign(item, { radius, step, slot });
    place(item, diameter / 2 + radius * Math.sin(angle),
      diameter / 2 - radius * Math.cos(angle), angle);
  });
}

function layoutNeutrals(group, rings, stage, sideStrips) {
  const { node, items } = group;
  const lastRing = rings.at(-1);
  const diameter = (lastRing?.node || node).clientWidth;
  const size = diameter * 0.225, pitch = size * 0.51;
  node.style.setProperty("--wheel-size", size + "px");
  const perStrip = 1 + Math.floor((diameter * 0.94 - size) / pitch);
  const sideCount = sideStrips ? Math.min(items.length, rings.length * 2 * perStrip) : 0;
  const below = items.length - sideCount;
  const perRow = Math.max(1, 1 + Math.floor((diameter - size) / pitch));
  const rowHeight = Math.ceil(below / perRow) * size;
  const gap = parseFloat(getComputedStyle(stage).rowGap);
  const midlines = sideStrips ? rings.map(ring => ring.node.offsetTop + ring.node.offsetHeight / 2) : [];
  const rowTop = sideStrips ? lastRing.node.offsetTop + lastRing.node.offsetHeight + gap : 0;
  const center = node.clientWidth / 2;
  node.style.height = sideStrips ? "0px" : rowHeight + "px";
  stage.style.setProperty("--wheel-extra", (sideStrips && below ? gap + rowHeight : 0) + "px");

  items.forEach((item, slot) => {
    item.slot = slot;
    item.pitch = pitch;
    if (slot < sideCount) {
      const strip = Math.floor(slot / perStrip), index = slot % perStrip;
      const ringIndex = Math.floor(strip / 2);
      const count = Math.min(perStrip, sideCount - strip * perStrip);
      const side = strip % 2 === 0 ? -1 : 1;
      item.line = strip;
      item.label = rings[ringIndex].label;
      place(item, center + side * diameter * 0.64,
        midlines[ringIndex] + (index - (count - 1) / 2) * pitch, side * Math.PI / 2);
    } else {
      const index = slot - sideCount, col = index % perRow, row = Math.floor(index / perRow);
      const count = Math.min(perRow, below - row * perRow);
      // Negative row IDs keep hover spread local when rows follow two full strips.
      item.line = -1 - row;
      item.label = group.label;
      place(item, center + (col - (count - 1) / 2) * pitch,
        rowTop + (row + 0.5) * size, 0);
    }
  });
}

export function layoutWheel(groups, stage) {
  const width = stage.clientWidth;
  if (!width) return;
  const rings = groups.filter(group => group.ring);
  const neutrals = groups.find(group => !group.ring);
  // Use the workspace below the filters, independent of the current scroll position.
  const availableHeight = innerHeight - (stage.getBoundingClientRect().top + scrollY);
  const sideStrips = !!neutrals && rings.length > 0 && width >= 480 && width > availableHeight;
  // Leave room for the neutral row in portrait and use the extra height beside the strips.
  const heightShare = neutrals && !sideStrips ? 0.74 : 0.92;
  stage.style.setProperty("--wheel-diameter",
    Math.max(340, Math.min(800, (availableHeight - 32) * heightShare)) + "px");
  stage.classList.toggle("wheel-with-strips", sideStrips);
  rings.forEach(layoutRing);
  if (neutrals) layoutNeutrals(neutrals, rings, stage, sideStrips);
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
      const shift = Math.sign(d) * item.pitch * 0.48 * Math.max(0, 1 - (Math.abs(d) - 1) / 3);
      if (item.angle) y = shift;
      else x = shift;
    }
  }
  button.style.zIndex = item === active ? 2 : 1;
  button.style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`;
}
