import { software } from "./surface-renderer.js";

// Use the same rasterizer on WebKit versions without OffscreenCanvas support.
const context = {
  createImageData: (w, h) => new ImageData(w, h),
  putImageData(image) {
    const pixels = image.data.slice();
    self.postMessage({pixels, width:image.width, height:image.height}, [pixels.buffer]);
  },
};
const target = {getContext: () => context};
const renderer = software(target, true);
let mesh, camera, palette;
self.onmessage = ({data}) => {
  mesh = data.mesh || mesh;
  camera = data.camera || camera;
  palette = data.palette || palette;
  target.width = data.width;
  target.height = data.height;
  renderer.draw(mesh, data.modelHeight, camera, palette, data.cut);
};
