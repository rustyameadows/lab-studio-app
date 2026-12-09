import { rasterize, shadingNormals } from "./mask-raster.js";
let points, faces, normals;
self.onmessage = ({data}) => {
  if (data.points) {
    points = data.points;
    faces = data.faces;
    normals = data.cornerNormals || shadingNormals(points,faces);
  }
  const result = rasterize(points,faces,data.view,normals);
  self.postMessage({...result, sequence:data.sequence}, [result.ids.buffer,result.shades.buffer]);
};
