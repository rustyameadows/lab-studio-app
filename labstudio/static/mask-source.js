import { api } from "./ui.js";
import { decodeArray } from "./mask-paint.js";

let cachedKey, cached;
export async function readMaskSource(doc, detail=doc.surface_masks?.detail || 0, part=null) {
  const query=new URLSearchParams({detail,width:doc.width,height:doc.height,waist:doc.waist??100});
  if(part!==null)query.set("part",part);
  if(doc.monster_shape)query.set("shape",doc.monster_shape);
  const url="design/objects/"+encodeURIComponent(doc.form)+"/mask-topology?"+query;
  const key=url;
  if(key===cachedKey)return cached;
  cachedKey=key;
  cached=(async()=>{
    const {corner_normals:packedNormals,...data}=await (await api(url)).json();
    const points=decodeArray(data.points,Float32Array),faces=decodeArray(data.faces,Uint32Array),neighbors=decodeArray(data.neighbors,Int32Array);
    const cornerNormals=packedNormals?decodeArray(packedNormals,Int8Array):null;
    if(data.placed) {
      for(let i=2;i<points.length;i+=3)points[i]-=doc.height/2;
      return {...data,points,faces,neighbors,cornerNormals};
    }
    const low=[Infinity,Infinity,Infinity], high=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<points.length;i++) {const axis=i%3;low[axis]=Math.min(low[axis],points[i]);high[axis]=Math.max(high[axis],points[i]);}
    const xy=doc.width/Math.max(high[0]-low[0],high[1]-low[1]), z=doc.height/(high[2]-low[2]);
    for(let i=0;i<points.length;i+=3) {
      const t=Math.max(0,Math.min(1,((points[i+2]-low[2])*z/doc.height-.18)/.48));
      const waist=doc.waist && doc.waist!==100 ? 1+(doc.waist/100-1)*Math.sin(Math.PI*t)**2 : 1;
      points[i]*=xy*waist;points[i+1]*=xy*waist;points[i+2]=(points[i+2]-low[2])*z-doc.height/2;
    }
    return {...data,points,faces,neighbors,cornerNormals};
  })();
  try{return await cached;}catch(error){if(key===cachedKey)cachedKey=cached=null;throw error;}
}

// A neutral painted region can share both geometry and filament with its base.
// Recover its source-face identity from the normal canvas hit, without adding
// material seams or extra volumes to the 3MF just to support selection.
export function maskAtPoint(source,groups,point,eye) {
  const {points,faces}=source, [x,y,z]=point;
  let nearest=-1, front=-Infinity;
  for(let i=0;i<faces.length;i+=3) {
    const a=3*faces[i], b=3*faces[i+1], c=3*faces[i+2];
    const bx=points[b]-points[a],by=points[b+1]-points[a+1],bz=points[b+2]-points[a+2];
    const cx=points[c]-points[a],cy=points[c+1]-points[a+1],cz=points[c+2]-points[a+2];
    const nx=by*cz-bz*cy,ny=bz*cx-bx*cz,nz=bx*cy-by*cx;
    const det=nx*eye[0]+ny*eye[1]+nz*eye[2];
    if(det<=1e-12)continue;
    const dx=x-points[a], dy=y-points[a+1], dz=z-points[a+2];
    const du=((dy*cz-dz*cy)*eye[0]+(dz*cx-dx*cz)*eye[1]+(dx*cy-dy*cx)*eye[2])/det;
    const dv=((by*dz-bz*dy)*eye[0]+(bz*dx-bx*dz)*eye[1]+(bx*dy-by*dx)*eye[2])/det;
    if(du<0 || dv<0 || du+dv>1)continue;
    const depth=-(nx*dx+ny*dy+nz*dz)/det;
    if(depth>front){front=depth;nearest=i/3;}
  }
  return groups.find(g=>g.ranges.some(([lo,hi])=>nearest>=lo && nearest<=hi))?.id;
}
