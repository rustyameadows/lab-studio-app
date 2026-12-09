import { cameraBasis } from "./design-camera.js";
import { normalsFor } from "./mask-paint.js";

// Angle weighting keeps narrow triangles from pulling a smooth corner toward
// their normals. A crease retains the flat lighting of each side.
export function shadingNormals(points, triangles) {
  const flat = normalsFor(points, triangles), incident = new Array(points.length / 3);
  const angles = new Float32Array(triangles.length);
  for (let i = 0; i < triangles.length; i++) {
    const vertex = triangles[i], start = i - i % 3, j = i % 3;
    (incident[vertex] ??= []).push(i);
    const a = 3*vertex, b = 3*triangles[start+(j+1)%3], c = 3*triangles[start+(j+2)%3];
    const bx=points[b]-points[a], by=points[b+1]-points[a+1], bz=points[b+2]-points[a+2];
    const cx=points[c]-points[a], cy=points[c+1]-points[a+1], cz=points[c+2]-points[a+2];
    angles[i] = Math.atan2(Math.hypot(by*cz-bz*cy,bz*cx-bx*cz,bx*cy-by*cx), bx*cx+by*cy+bz*cz);
  }
  const corners = new Float32Array(triangles.length*3);
  for (let i=0; i<triangles.length; i++) {
    const f=i-i%3;
    let x=0, y=0, z=0;
    for (const j of incident[triangles[i]]) {
      const n=j-j%3, nx=flat[n], ny=flat[n+1], nz=flat[n+2];
      if (nx*flat[f]+ny*flat[f+1]+nz*flat[f+2] < .65) continue;
      x+=nx*angles[j]; y+=ny*angles[j]; z+=nz*angles[j];
    }
    const length=Math.hypot(x,y,z)||1;
    corners.set([x/length,y/length,z/length], i*3);
  }
  return corners;
}

// The same pixel wins both display and picking. Depth increases toward the eye.
export function rasterize(points, triangles, {width,height,azimuth,elevation,basis,scale,isolate}, normals=shadingNormals(points,triangles), blockers=null) {
  const ids=new Int32Array(width*height).fill(-1), depths=new Float32Array(ids.length).fill(-Infinity);
  const shades=new Uint8Array(ids.length);
  const {right,up,eye}=basis || cameraBasis(azimuth,elevation);
  const key=eye.map((n,i)=>-.63*right[i]+.54*up[i]+.56*n);
  const fill=eye.map((n,i)=>.72*right[i]-.22*up[i]+.66*n);
  const unit=normals instanceof Int8Array ? 1/127 : 1;
  function light(n) {
    const x=normals[n]*unit, y=normals[n+1]*unit, z=normals[n+2]*unit;
    return 255*(.36+.47*Math.max(0,x*key[0]+y*key[1]+z*key[2])+.20*Math.max(0,x*fill[0]+y*fill[1]+z*fill[2]));
  }
  function draw(points, triangles, editable) {
    const transformed=new Float32Array(points.length);
    for (let i=0;i<points.length;i+=3) {
      const x=points[i], y=points[i+1], z=points[i+2];
      transformed[i]=width/2+scale*(right[0]*x+right[1]*y+right[2]*z);
      transformed[i+1]=height/2-scale*(up[0]*x+up[1]*y+up[2]*z);
      transformed[i+2]=eye[0]*x+eye[1]*y+eye[2]*z;
    }
    for (let i=0;i<triangles.length;i+=3) {
      const face=i/3;
      if (editable && isolate && !isolate[face]) continue;
      const a=triangles[i]*3, b=triangles[i+1]*3, c=triangles[i+2]*3;
      const ax=transformed[a], ay=transformed[a+1], az=transformed[a+2];
      const bx=transformed[b]-ax, by=transformed[b+1]-ay, bz=transformed[b+2]-az;
      const cx=transformed[c]-ax, cy=transformed[c+1]-ay, cz=transformed[c+2]-az;
      const area=bx*cy-by*cx;
      if (area>=-.00001) continue;
      const shade=editable ? light(3*i) : 0, db=editable ? light(3*i+3)-shade : 0, dc=editable ? light(3*i+6)-shade : 0;
      const minX=Math.max(0,Math.ceil(ax+Math.min(0,bx,cx)-.5)), maxX=Math.min(width-1,Math.floor(ax+Math.max(0,bx,cx)-.5));
      const minY=Math.max(0,Math.ceil(ay+Math.min(0,by,cy)-.5)), maxY=Math.min(height-1,Math.floor(ay+Math.max(0,by,cy)-.5));
      for(let y=minY;y<=maxY;y++) for(let x=minX;x<=maxX;x++) {
        const dx=x+.5-ax, dy=y+.5-ay, u=(dx*cy-dy*cx)/area, v=(bx*dy-by*dx)/area;
        if(u<0 || v<0 || u+v>1)continue;
        const z=az+u*bz+v*cz, j=y*width+x;
        if(z>depths[j]) {depths[j]=z;if(editable){ids[j]=face;shades[j]=Math.min(255,Math.round(shade+u*db+v*dc));}}
      }
    }
  }
  // Other assembly parts participate in depth testing and never receive a paint face ID.
  if(blockers && !isolate) draw(blockers.points,blockers.faces,false);
  draw(points,triangles,true);
  return {ids,shades,width,height};
}
