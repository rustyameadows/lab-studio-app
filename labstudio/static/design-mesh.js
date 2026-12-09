export function decodeDesignMesh(bytes) {
  const n = new DataView(bytes).getUint32(0, true);
  const meta = JSON.parse(
    new TextDecoder().decode(new Uint8Array(bytes, 4, n)),
  );
  return {
    solid: true,
    groups: meta.groups,
    vertices: new Float32Array(bytes, 4 + n, 6 * meta.vertices),
    indices: new Uint32Array(bytes, 4 + n + 24 * meta.vertices),
  };
}

export function filamentColor(library, id) {
  const hex = library.get(id)?.color || "#C4C0B8";
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

export function designColors(mesh, doc, library) {
  const strokes = new Map((doc.surface_strokes || []).map(s => [s.id,s.filament]));
  return mesh.groups.map((g) => {
    if (g.strokeId && strokes.get(g.strokeId)) return filamentColor(library,strokes.get(g.strokeId));
    const r = doc.regions[g.region];
    if (g.region < 0) {
      const face = g.region === -1 ? "front" : "back";
      return filamentColor(
        library,
        doc.face_inlays?.[face]?.filament ?? g.filament,
      );
    }
    if (r?.surface_inks && !r.pattern && g.ink) {
      const local = r.surface_settings?.bindings || {};
      const ground = local.ground || r.filament;
      const relief = (local.relief ?? g.bindings?.relief) || ground;
      const crest = (local.crest ?? g.bindings?.crest) || relief;
      return filamentColor(library, { ground, relief, crest }[g.ink]);
    }
    return filamentColor(
      library,
      r && !r.pattern && !r.surface_inks ? r.filament : g.filament,
    );
  });
}
