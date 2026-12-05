import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { faceTexture } from "../labstudio/static/surfaces.js";

const [tools, output] = process.argv.slice(2);
if (!tools || !output) throw new Error("Provide the canvas tools and reel-face output directories.");
const require = createRequire(join(resolve(tools), "package.json"));
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");

// Match the browser's authored font declarations. The fonts stay on the build Mac.
for (const file of ["Arial.ttf", "Arial Bold.ttf"]) {
  GlobalFonts.registerFromPath(join("/System/Library/Fonts/Supplemental", file), "Arial");
}
globalThis.document = {
  createElement(tag) {
    if (tag !== "canvas") throw new Error(`Unexpected element while drawing a reel face: ${tag}`);
    return createCanvas(512, 512);
  },
};

const manifest = new URL("../labstudio/spool-catalog.json", import.meta.url);
const { profiles } = JSON.parse(readFileSync(manifest, "utf8"));
const ids = new Set();
await mkdir(output, { recursive: true });
for (const profile of profiles) {
  if (!/^[a-z][a-z0-9-]*$/.test(profile.id) || ids.has(profile.id)) {
    throw new Error(`Invalid or duplicate reel profile ID: ${profile.id}`);
  }
  ids.add(profile.id);
  const png = await faceTexture(profile).encode("png");
  await writeFile(join(output, `${profile.id}.png`), png);
}
console.log(`Baked ${ids.size} filament reel faces.`);
