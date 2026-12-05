// The portraits use the same portable, metre-scale GLBs as other clients.
// Drawing on demand to a depth buffer also works in the Linux software WebView.
const assets = new Map();
export const printerModels = {
  p1s: {
    height: 0.458,
    asset: "p1s",
    stockNozzle: "Stainless steel",
    maxBed: 100,
  },
  p2s: {
    height: 0.478,
    asset: "p2s",
    stockNozzle: "Hardened steel",
    maxBed: 110,
  },
};
export function printerModel(name) {
  const key = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/^bambu lab\s+/, "");
  return Object.hasOwn(printerModels, key) ? printerModels[key] : undefined;
}

function srgb(v) {
  return (
    255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)
  );
}

async function loadMesh(name, readAsset) {
  if (assets.has(name)) return assets.get(name);
  const promise = (async () => {
    const bytes = await readAsset(name);
    const length = new DataView(bytes).getUint32(12, true);
    const file = JSON.parse(
      new TextDecoder().decode(new Uint8Array(bytes, 20, length)),
    );
    const bin = 28 + length;
    function attribute(index) {
      const entry = file.accessors[index],
        view = file.bufferViews[entry.bufferView];
      const Type = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[
        entry.componentType
      ];
      return new Type(
        bytes,
        bin + (view.byteOffset || 0) + (entry.byteOffset || 0),
        entry.count * (entry.type === "VEC3" ? 3 : 1),
      );
    }
    return file.nodes.flatMap((node) =>
      file.meshes[node.mesh].primitives.map((primitive) => {
        const material = file.materials[primitive.material];
        const pbr = material.pbrMetallicRoughness;
        const base = pbr.baseColorFactor || [1, 1, 1, 1];
        return {
          material,
          part: node.name,
          surface: material.name,
          tint: base.slice(0, 3).map(srgb),
          alpha: base[3],
          gloss: 1 - pbr.roughnessFactor,
          metal: pbr.metallicFactor,
          points: attribute(primitive.attributes.POSITION),
          normals: attribute(primitive.attributes.NORMAL),
          indices: attribute(primitive.indices),
        };
      }),
    );
  })();
  assets.set(name, promise);
  try {
    return await promise;
  } catch (error) {
    assets.delete(name);
    throw error;
  }
}

export async function printerPieces(spec, accessory, readAsset) {
  const [body, feeder] = await Promise.all([
    loadMesh(spec.asset, readAsset),
    accessory ? loadMesh("ams-2-pro", readAsset) : [],
  ]);
  return [
    ...body.map((mesh) => ({ mesh, lift: 0 })),
    ...feeder.map((mesh) => ({ mesh, lift: spec.height + 0.006 })),
  ];
}

export function visibleParts(pieces, loads) {
  return pieces?.flatMap(({ mesh, lift }) => {
    const spool = loads[mesh.part];
    if (mesh.part !== "Printer" && mesh.part !== "AMS 2 Pro" && !spool)
      return [];
    const shade =
      mesh.surface === "Filament"
        ? spool?.color
        : mesh.surface === "Carrier"
          ? spool?.carrier
          : null;
    return [{ mesh, lift, shade }];
  });
}

export function resolvedLoads(loads, filaments, profileFor) {
  return Object.fromEntries(
    Object.entries(loads).flatMap(([slot, id]) => {
      const spool = filaments.find((f) => f.id === id);
      if (!spool) return [];
      const profile = profileFor(spool.profile_id);
      // A refill in a feeder is installed on a reusable carrier.
      const carrier =
        profile?.format === "refill" ? "#d4d3cd" : profile?.appearance?.tone;
      return [[slot, { color: spool.color, carrier }]];
    }),
  );
}
