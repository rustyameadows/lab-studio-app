import { rasterSlice } from "./slice-raster.js";
let data;
self.onmessage = ({ data: message }) => {
  if (message.paths) {
    data = message;
    return;
  }
  const pixels = rasterSlice(data, message);
  self.postMessage({ id: message.id, width: message.width, height: message.height, pixels }, [
    pixels.buffer,
  ]);
};
