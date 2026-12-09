import { rasterize } from "./mask-raster.js";
let points, faces;
self.onmessage = ({data}) => {
  if (data.points) {
    points = data.points;
    faces = data.faces;
  }
  const result = rasterize(points, faces, data.view);
  self.postMessage({...result, sequence:data.sequence}, [result.ids.buffer, result.shades.buffer]);
};
