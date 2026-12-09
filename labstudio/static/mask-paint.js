// Preview groups and exported volumes list base parts first, then their painted masks.
export function designMasks(doc) {
  if (doc.layout === "parts")
    return Object.entries(doc.part_masks || {}).flatMap(([part, masks]) =>
      masks.regions.map(region => ({ part:Number(part), region })));
  return (doc.surface_masks?.regions || []).map(region => ({ part:null, region }));
}

// Face identity and edit operations are independent of the current camera and display color.
export function decodeArray(text, Type) {
  if (Uint8Array.fromBase64) return new Type(Uint8Array.fromBase64(text).buffer);
  const raw=atob(text), bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  return new Type(bytes.buffer);
}

export function faceOwners(masks, size) {
  const owners = new Int16Array(size).fill(-1);
  masks.forEach((mask, i) => {
    for (const [lo, hi] of mask.ranges) owners.fill(i, lo, hi+1);
  });
  return owners;
}

export function packRanges(owners, count) {
  const result = Array.from({length:count}, () => []);
  for (let first=0; first<owners.length;) {
    let last = first;
    while (last+1<owners.length && owners[last+1]===owners[first]) last++;
    if (owners[first]>=0) result[owners[first]].push([first,last]);
    first=last+1;
  }
  return result;
}

export function normalsFor(points, faces) {
  const normals = new Float32Array(faces.length);
  for (let i=0; i<faces.length; i+=3) {
    const a=3*faces[i], b=3*faces[i+1], c=3*faces[i+2];
    const u=[points[b]-points[a],points[b+1]-points[a+1],points[b+2]-points[a+2]];
    const v=[points[c]-points[a],points[c+1]-points[a+1],points[c+2]-points[a+2]];
    const n=[u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
    const len=Math.hypot(...n)||1;
    normals.set(n.map(x=>x/len), i);
  }
  return normals;
}

export function connected(start, neighbors, allowed) {
  const result=new Set([start]), queue=[start];
  for (let i=0;i<queue.length;i++) {
    const from=queue[i];
    for(let j=0;j<3;j++) {
      const face=neighbors[3*from+j];
      if(face>=0 && !result.has(face) && allowed(from,face)) {
        result.add(face); queue.push(face);
      }
    }
  }
  return result;
}

export function modifyBoundary(owners, current, neighbors, grow) {
  const changed=[];
  for(let i=0;i<owners.length;i++) {
    if(owners[i]!==current) continue;
    for(let j=0;j<3;j++) {
      const n=neighbors[3*i+j];
      if(n>=0 && owners[n]!==current) changed.push(grow ? n : i);
    }
  }
  for(const i of changed) owners[i]=grow ? current : -1;
}

export function visibleLasso(path, raster) {
  const {width,height,ids}=raster, found=new Set();
  const ys = path.map(p=>p[1]);
  for(let y=Math.max(0,Math.floor(Math.min(...ys))); y<=Math.min(height-1,Math.ceil(Math.max(...ys))); y++) {
    const intersections=[];
    for(let i=0,j=path.length-1;i<path.length;j=i++) {
      const a=path[i], b=path[j];
      if((a[1]>y+.5)!==(b[1]>y+.5)) intersections.push(a[0]+(y+.5-a[1])*(b[0]-a[0])/(b[1]-a[1]));
    }
    intersections.sort((a,b)=>a-b);
    for(let k=0;k+1<intersections.length;k+=2) {
      for(let x=Math.max(0,Math.ceil(intersections[k]-.5));x<=Math.min(width-1,Math.floor(intersections[k+1]-.5));x++) {
        if(ids[y*width+x]>=0) found.add(ids[y*width+x]);
      }
    }
  }
  return found;
}
