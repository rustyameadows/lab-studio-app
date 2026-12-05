// Serialize the visible parts of a portrait to a self-contained glTF 2.0 scene.
// All source meshes have baked transforms and tightly packed, indexed triangles.
export function deviceGlb(pieces, name) {
  const model = {
    asset: { version: "2.0", generator: "Lab Studio" },
    scene: 0,
    scenes: [{ name, nodes: [] }],
    nodes: [],
    meshes: [],
    materials: [],
    accessors: [],
    bufferViews: [],
    buffers: [],
  };
  const chunks = [],
    groups = new Map(),
    materials = new Map();
  let length = 0;
  function accessor(array, type, target, bounds) {
    const view = model.bufferViews.length;
    model.bufferViews.push({
      buffer: 0,
      byteOffset: length,
      byteLength: array.byteLength,
      target,
    });
    chunks.push([length, array]);
    length += Math.ceil(array.byteLength / 4) * 4;
    const entry = {
      bufferView: view,
      count: array.length / (type === "VEC3" ? 3 : 1),
      type,
      componentType:
        array instanceof Float32Array
          ? 5126
          : array instanceof Uint32Array
            ? 5125
            : 5123,
    };
    if (bounds) {
      entry.min = [Infinity, Infinity, Infinity];
      entry.max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < array.length; i++) {
        const axis = i % 3;
        entry.min[axis] = Math.min(array[i], entry.min[axis]);
        entry.max[axis] = Math.max(array[i], entry.max[axis]);
      }
    }
    return model.accessors.push(entry) - 1;
  }
  for (const { mesh, lift, shade } of pieces) {
    if (!groups.has(mesh.part)) {
      const node = { name: mesh.part, mesh: model.meshes.length };
      if (lift) node.translation = [0, lift, 0];
      model.scenes[0].nodes.push(model.nodes.push(node) - 1);
      const group = { name: mesh.part, primitives: [] };
      model.meshes.push(group);
      groups.set(mesh.part, group);
    }
    const key = mesh.surface + (shade || "");
    if (!materials.has(key)) {
      const material = structuredClone(mesh.material);
      if (shade) {
        const linear = [1, 3, 5].map((i) => {
          const v = parseInt(shade.slice(i, i + 2), 16) / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        material.pbrMetallicRoughness.baseColorFactor = [...linear, 1];
        material.name = mesh.surface + " " + shade.toUpperCase();
      }
      materials.set(key, model.materials.push(material) - 1);
    }
    groups.get(mesh.part).primitives.push({
      attributes: {
        POSITION: accessor(mesh.points, "VEC3", 34962, true),
        NORMAL: accessor(mesh.normals, "VEC3", 34962, false),
      },
      indices: accessor(mesh.indices, "SCALAR", 34963, false),
      material: materials.get(key),
    });
  }
  model.buffers.push({ byteLength: length });
  const json = new TextEncoder().encode(JSON.stringify(model)),
    jsonSize = Math.ceil(json.length / 4) * 4;
  const binStart = 28 + jsonSize;
  const bytes = new Uint8Array(binStart + length),
    header = new DataView(bytes.buffer);
  header.setUint32(0, 0x46546c67, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, bytes.length, true);
  header.setUint32(12, jsonSize, true);
  header.setUint32(16, 0x4e4f534a, true);
  bytes.fill(32, 20, 20 + jsonSize);
  bytes.set(json, 20);
  header.setUint32(20 + jsonSize, length, true);
  header.setUint32(24 + jsonSize, 0x004e4942, true);
  for (const [offset, array] of chunks)
    bytes.set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
      binStart + offset,
    );
  return new Blob([bytes], { type: "model/gltf-binary" });
}
