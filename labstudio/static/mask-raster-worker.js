import { rasterize, shadingNormals } from "./mask-raster.js";
let points, faces, normals, blockers;
self.onmessage = ({data}) => {
  if (data.points) {
    points = data.points;
    faces = data.faces;
    normals = data.cornerNormals || shadingNormals(points,faces);
  }
  if ("blockers" in data) blockers=data.blockers;
  const result = rasterize(points,faces,data.view,normals,blockers);
  self.postMessage({...result, sequence:data.sequence}, [result.ids.buffer,result.shades.buffer]);
};
