// The depth/face buffer is shared by display, hit testing and visible-only lasso.
export function rasterize(points, triangles, {width, height, azimuth, elevation, scale, isolate}) {
  const ids = new Int32Array(width*height).fill(-1);
  const depths = new Float32Array(ids.length).fill(-Infinity);
  const shades = new Uint8Array(triangles.length / 3);
  const transformed = new Float32Array(points.length);
  const ca = Math.cos(azimuth), sa = Math.sin(azimuth), ce = Math.cos(elevation), se = Math.sin(elevation);
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i], y = points[i+1], z = points[i+2];
    transformed[i] = width/2 + scale*(ca*x + sa*y);
    transformed[i+1] = height/2 - scale*(-sa*se*x + ca*se*y + ce*z);
    transformed[i+2] = scale*(sa*ce*x - ca*ce*y + se*z);
  }
  for (let i = 0; i < triangles.length; i += 3) {
    const face = i/3;
    if (isolate && !isolate[face]) continue;
    const a = triangles[i]*3, b = triangles[i+1]*3, c = triangles[i+2]*3;
    const ax = transformed[a], ay = transformed[a+1], az = transformed[a+2];
    const bx = transformed[b] - ax, by = transformed[b+1] - ay, bz = transformed[b+2] - az;
    const cx = transformed[c] - ax, cy = transformed[c+1] - ay, cz = transformed[c+2] - az;
    const area = bx*cy - by*cx;
    if (area >= -.00001) continue;
    const nx = by*cz - bz*cy, ny = bz*cx - bx*cz, length = Math.hypot(nx, ny, area);
    shades[face] = Math.round(255*(.45 + .55*Math.max(0,(.38*nx - .48*ny - .79*area) / length)));
    const minX = Math.max(0, Math.ceil(ax+Math.min(0,bx,cx)-.5));
    const maxX = Math.min(width-1, Math.floor(ax+Math.max(0,bx,cx)-.5));
    const minY = Math.max(0, Math.ceil(ay+Math.min(0,by,cy)-.5));
    const maxY = Math.min(height-1, Math.floor(ay+Math.max(0,by,cy)-.5));
    for (let y=minY; y<=maxY; y++) {
      for (let x=minX; x<=maxX; x++) {
        const dx=x+.5-ax, dy=y+.5-ay, u=(dx*cy-dy*cx)/area, v=(bx*dy-by*dx)/area;
        if (u<0 || v<0 || u+v>1) continue;
        const z=az + u*bz + v*cz, offset=y*width+x;
        if (z>depths[offset]) {depths[offset]=z; ids[offset]=face;}
      }
    }
  }
  return {ids, shades, width, height};
}
