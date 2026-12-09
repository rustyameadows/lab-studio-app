import { cameraBasis } from "./design-camera.js";
import { rasterize, shadingNormals } from "./mask-raster.js";
import { connected, visibleLasso } from "./mask-paint.js";

export function maskViewport(canvas, layer, points, faces, options) {
  delete canvas.dataset.frame;
  layer.setAttribute("aria-busy","true");
  const ctx=canvas.getContext("2d"), gesture=layer.getContext("2d");
  const opening=options.camera?.basis || cameraBasis(-.18,.16);
  let basis=opening, zoom=options.camera?.zoom || 1, raster, serial=0, pending, busy=false, worker, fallbackNormals;
  function rotate(across,up) {
    for (const [a,b,angle] of [["right","eye",across],["up","eye",up]]) {
      const c=Math.cos(angle),s=Math.sin(angle), old=basis[a],other=basis[b];
      basis={...basis,[a]:old.map((x,i)=>c*x-s*other[i]),[b]:other.map((x,i)=>c*x+s*old[i])};
    }
  }
  let pointer=null, renderFrame=0, first=true, disposed=false, visible=new Set();
  let previewFaces=null, hoverOwner=-1;
  function show(result) {
    busy=false;
    if (disposed) return;
    if (result.sequence===serial) {
      raster=result; visible=new Set(raster.ids); visible.delete(-1);
      redraw();
    }
    schedule();
  }
  try {
    worker=new Worker(new URL("./mask-raster-worker.js",import.meta.url),{type:"module"});
    worker.onmessage=e=>show(e.data);
    worker.onerror=()=>{worker.terminate();worker=null;busy=false;requestView();};
  } catch {worker=null;}
  function schedule() {
    if(!pending || busy || disposed) return;
    const view=pending; pending=null; busy=true;
    if(worker) {
      worker.postMessage({view,sequence:serial,...(first?{points,faces,cornerNormals:options.cornerNormals}:{})});
      first=false;
    } else {
      const sequence=serial;
      requestAnimationFrame(()=>{if(!disposed) show({...rasterize(points,faces,view,fallbackNormals??=options.cornerNormals||shadingNormals(points,faces)),sequence});});
    }
  }
  function requestView() {
    if(disposed) return;
    layer.setAttribute("aria-busy","true");
    const width=Math.max(1,Math.round(canvas.clientWidth)), height=Math.max(1,Math.round(canvas.clientHeight));
    // Supersample the silhouette on ordinary screens, retaining native density on HiDPI.
    const ratio=Math.min(Math.max(1.5,window.devicePixelRatio||1),Math.sqrt(1500000/(width*height)));
    const w=Math.max(1,Math.round(width*ratio)), h=Math.max(1,Math.round(height*ratio));
    if(canvas.width!==w || canvas.height!==h){canvas.width=layer.width=w;canvas.height=layer.height=h;}
    previewFaces=null;hoverOwner=-1;options.hover(-1);
    const {owners,active,isolate}=options.state();
    pending={width:canvas.width,height:canvas.height,basis,
      scale:zoom*.83*Math.min(canvas.width/options.size[0],canvas.height/options.size[1]),
      isolate:isolate ? Uint8Array.from(owners, v=>+(v===active)):null};
    serial++;schedule();
  }
  function redraw() {
    if(renderFrame || !raster) return;
    renderFrame=requestAnimationFrame(()=>{
      renderFrame=0;
      if(disposed || !raster || raster.width!==canvas.width || raster.height!==canvas.height) return;
      const {owners,active,colors}=options.state(), {width,height,ids,shades}=raster;
      const frame=ctx.createImageData(width,height);
      const ownerAt=k=>k<0 || k>=ids.length || ids[k]<0 ? -2 : owners[ids[k]];
      const rgb=colors.map(hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)));
      for(let j=0;j<ids.length;j++) {
        const f=ids[j]; if(f<0)continue;
        const owner=owners[f], color=rgb[owner+1] || rgb[0], pos=j*4;
        const outline=owner>=0 && (owner===active || owner===hoverOwner) &&
          (ownerAt(j-1)!==owner || ownerAt(j+1)!==owner || ownerAt(j-width)!==owner || ownerAt(j+width)!==owner);
        const shade=shades[j]/255, preview=previewFaces?.has(f);
        for(let i=0;i<3;i++) {
          const ink=color[i]*shade;
          frame.data[pos+i]=outline ? 45 : preview ? ink*.57+[31,134,215][i]*.43 : ink;
        }
        frame.data[pos+3]=255;
      }
      ctx.putImageData(frame,0,0);
      canvas.dataset.frame=String(raster.sequence);
      layer.setAttribute("aria-busy",String(raster.sequence!==serial));
    });
  }
  function point(e) {
    const box=layer.getBoundingClientRect();
    return [(e.clientX-box.left)*layer.width/box.width,(e.clientY-box.top)*layer.height/box.height];
  }
  function centerAt(p) {
    if(!raster || raster.sequence!==serial) return -1;
    const x=Math.floor(p[0]), y=Math.floor(p[1]);
    return x>=0 && x<raster.width && y>=0 && y<raster.height ? raster.ids[y*raster.width+x] : -1;
  }
  function footprint(p,center) {
    const {width,height,ids}=raster, radius=options.state().radius*layer.width/layer.clientWidth, hit=new Set([center]);
    for(let row=Math.max(0,Math.ceil(p[1]-radius-.5));row<=Math.min(height-1,Math.floor(p[1]+radius-.5));row++) {
      const dx=Math.sqrt(Math.max(0,radius**2-(row+.5-p[1])**2));
      for(let col=Math.max(0,Math.ceil(p[0]-dx-.5));col<=Math.min(width-1,Math.floor(p[0]+dx-.5));col++) {
        const f=ids[row*width+col]; if(f>=0)hit.add(f);
      }
    }
    // A single dab cannot jump a gap in depth onto another limb behind the brush.
    return connected(center,options.neighbors,(_from,n)=>hit.has(n));
  }
  function paintAt(p) {
    const center=centerAt(p);
    if(center<0)return;
    const tool=options.state().tool;
    if(tool==="select")options.select(center);
    else if(tool==="fill" || tool==="split")options.apply(null,center,visible);
    else if(tool==="brush")options.apply(footprint(p,center),center,visible);
  }
  function guide(p) {
    gesture.clearRect(0,0,layer.width,layer.height);
    const {tool,radius,owners}=options.state();
    const center=p?centerAt(p):-1;
    const owner=tool==="select" && center>=0 ? owners[center] : -1;
    const next=tool==="brush" && center>=0 && !pointer?.orbit ? footprint(p,center) : null;
    if(owner!==hoverOwner)options.hover(owner);
    if(hoverOwner!==owner || next || previewFaces) {hoverOwner=owner;previewFaces=next;redraw();}
    if(!p)return;
    gesture.lineWidth=1.5*layer.width/layer.clientWidth;gesture.strokeStyle="#111";gesture.setLineDash([4,3]);gesture.beginPath();
    if(tool==="brush") gesture.arc(...p,radius*layer.width/layer.clientWidth,0,2*Math.PI);
    else if(tool==="lasso" && pointer?.path.length) {
      gesture.moveTo(...pointer.path[0]);for(const pt of pointer.path.slice(1)) gesture.lineTo(...pt);
      gesture.closePath();
    }
    gesture.stroke();
  }
  layer.onpointerdown=e=>{
    if(pointer || (e.button!==0 && e.button!==2))return;
    const p=point(e), tool=options.state().tool, orbit=tool==="orbit" || e.button===2 || e.altKey;
    if(!orbit && (!raster || raster.sequence!==serial)) return;
    layer.setPointerCapture(e.pointerId);
    pointer={id:e.pointerId,orbit,last:p,path:[p],editing:!orbit && tool!=="select"};
    if(pointer.editing)options.begin();
    if(!orbit && tool!=="lasso")paintAt(p);
    guide(p);e.preventDefault();
  };
  layer.onpointermove=e=>{
    const p=point(e); if(pointer?.id===e.pointerId) {
      if(pointer.orbit) {
        const factor=layer.clientWidth/layer.width;
        rotate(-(p[0]-pointer.last[0])*.009*factor,(p[1]-pointer.last[1])*.009*factor);
        requestView();
      } else if(options.state().tool==="lasso") {
        if(Math.hypot(p[0]-pointer.last[0],p[1]-pointer.last[1])>1) pointer.path.push(p);
      } else if(options.state().tool==="brush") {
        const dx=p[0]-pointer.last[0],dy=p[1]-pointer.last[1];
        const steps=Math.max(1,Math.ceil(Math.hypot(dx,dy)/Math.max(2,options.state().radius*.7)));
        for(let i=1;i<=steps;i++) paintAt([pointer.last[0]+dx*i/steps,pointer.last[1]+dy*i/steps]);
      }
      pointer.last=p;
    }
    guide(p);
  };
  layer.onpointerup=e=>{
    if(pointer?.id!==e.pointerId)return;
    if(!pointer.orbit && options.state().tool==="lasso" && pointer.path.length>2)
      options.apply(visibleLasso(pointer.path,raster),-1,visible);
    if(pointer.editing)options.end();pointer=null;guide(null);
  };
  layer.onlostpointercapture=layer.onpointercancel=e=>{
    if(pointer?.id!==e.pointerId) return;
    if(pointer.editing)options.end();pointer=null;guide(null);
  };
  layer.onpointerleave=()=>{if(!pointer)guide(null);};
  layer.oncontextmenu=e=>e.preventDefault();
  layer.onwheel=e=>{e.preventDefault();zoom=Math.max(.5,Math.min(4,zoom*Math.exp(-e.deltaY*.0015)));requestView();};
  layer.onkeydown=e=>{
    if(e.key==="Home"){basis=opening;zoom=options.camera?.zoom||1;}
    else if(e.key==="ArrowLeft")rotate(-.18,0); else if(e.key==="ArrowRight")rotate(.18,0);
    else if(e.key==="ArrowUp")rotate(0,.18);
    else if(e.key==="ArrowDown")rotate(0,-.18);else return;
    e.preventDefault();requestView();
  };
  const observer=new ResizeObserver(requestView);observer.observe(canvas);
  return {redraw,requestView,visibleFaces:()=>raster?.sequence===serial?visible:null,pose:()=>({basis,zoom}),dispose(){disposed=true;observer.disconnect();worker?.terminate();cancelAnimationFrame(renderFrame);}};
}
