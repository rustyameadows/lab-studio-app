// The MCP client uses the same meshes, carrier colors and GLB writer as Devices.
import { readFile, writeFile } from "node:fs/promises";
import {
  printerModel,
  printerPieces,
  resolvedLoads,
  visibleParts,
} from "./static/device-scene.js";
import { deviceGlb } from "./static/device-export.js";
import { observedLoads } from "./static/printer-live.js";

const [target] = process.argv.slice(2);
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { printer, filaments, profiles, status } = JSON.parse(
  Buffer.concat(chunks).toString("utf8"),
);
const spec = printerModel(printer.model);
if (!spec) throw new Error("This printer model has no studio portrait.");
const pieces = await printerPieces(
  spec,
  printer.accessory === "ams-2-pro",
  async (name) => {
    const bytes = await readFile(
      new URL("./static/" + name + ".glb", import.meta.url),
    );
    return bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    );
  },
);
const loads = observedLoads(resolvedLoads(printer.loads, filaments, (id) => profiles[id]), status);
const glb = deviceGlb(visibleParts(pieces, loads), printer.name);
await writeFile(target, new Uint8Array(await glb.arrayBuffer()));
