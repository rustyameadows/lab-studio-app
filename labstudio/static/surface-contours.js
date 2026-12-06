// Clip the exposed triangles at the same two normalized relief heights used by
// the 3MF cutter. Interpolating on each edge keeps curved color boundaries clean.
export const defaultColorStops = [18, 62];

export function colorContours(mesh, levels, stops = defaultColorStops) {
  const vertices = Array.from(mesh.vertices);
  const heights = Array.from(levels);
  const bands = [[], [], []];
  const cuts = stops.map(percent => percent / 100);
  function split(polygon, threshold) {
    const low = [], high = [];
    let prev = polygon[polygon.length - 1];
    for (const curr of polygon) {
      if ((heights[prev] < threshold && heights[curr] > threshold) ||
          (heights[prev] > threshold && heights[curr] < threshold)) {
        const t = (threshold - heights[prev]) / (heights[curr] - heights[prev]);
        const id = heights.length;
        heights.push(threshold);
        for (let k = 0; k < 6; k++) {
          const from = vertices[prev * 6 + k];
          vertices.push(from + t * (vertices[curr * 6 + k] - from));
        }
        low.push(id);
        high.push(id);
      }
      if (heights[curr] <= threshold) low.push(curr);
      if (heights[curr] >= threshold) high.push(curr);
      prev = curr;
    }
    return [low, high];
  }
  function triangulate(band, poly) {
    for (let j = 1; j + 1 < poly.length; j++)
      bands[band].push(poly[0], poly[j], poly[j + 1]);
  }
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2];
    const min = Math.min(heights[a], heights[b], heights[c]);
    const max = Math.max(heights[a], heights[b], heights[c]);
    let polygon = [a, b, c];
    for (let j = 0; j < cuts.length; j++) {
      if (min >= cuts[j]) continue;
      if (max <= cuts[j]) { triangulate(j, polygon); polygon = []; break; }
      const [below, above] = split(polygon, cuts[j]);
      triangulate(j, below);
      polygon = above;
    }
    triangulate(2, polygon);
  }
  let offset = 0;
  const indices = new Uint32Array(bands.reduce((sum, band) => sum + band.length, 0));
  const groups = bands.map((band, role) => {
    const group = {role, offset, count: band.length};
    indices.set(band, offset);
    offset += band.length;
    return group;
  });
  return {...mesh, vertices: new Float32Array(vertices), indices, groups};
}
