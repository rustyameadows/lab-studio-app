import { rasterize } from "./mask-raster.js";
import { visibleLasso } from "./mask-paint.js";

export function maskViewport(canvas, layer, points, faces, options) {
  const ctx=canvas.getContext("2d"), gesture=layer.getContext("2d");
  let azimuth=-.18, elevation=.16, zoom=1, raster, serial=0, pending, busy=false, worker;
  let pointer=null, renderFrame=0, first=true, disposed=false, visible=new Set();
  const image=document.createElement("canvas"), imageCtx=image.getContext("2d");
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
      worker.postMessage({view,sequence:serial,...(first?{points,faces}:{})});
      first=false;
    } else {
      const sequence=serial;
      requestAnimationFrame(()=>{if(!disposed) show({...rasterize(points,faces,view),sequence});});
    }
  }
  function requestView() {
    if(disposed) return;
    const width=Math.max(1,Math.round(canvas.clientWidth)), height=Math.max(1,Math.round(canvas.clientHeight));
    const ratio=Math.min(1,900/width,850/height);
    canvas.width=layer.width=Math.round(width*ratio);
    canvas.height=layer.height=Math.round(height*ratio);
    const {owners,active,isolate}=options.state();
    pending={width:canvas.width,height:canvas.height,azimuth,elevation,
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
      const frame=new ImageData(width,height);
      const ownerAt=k=>k<0 || k>=ids.length || ids[k]<0 ? -2 : owners[ids[k]];
      const rgb=colors.map(hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)));
      for(let j=0;j<ids.length;j++) {
        const f=ids[j]; if(f<0)continue;
        const owner=owners[f], color=rgb[owner+1] || rgb[0], pos=j*4;
        const outline=owner===active && active>=0 &&
          (ownerAt(j-1)!==owner || ownerAt(j+1)!==owner || ownerAt(j-width)!==owner || ownerAt(j+width)!==owner);
        const shade=shades[f]/255;
        for(let i=0;i<3;i++) frame.data[pos+i]=outline ? 35 : color[i]*shade;
        frame.data[pos+3]=255;
      }
      image.width=width;image.height=height;imageCtx.putImageData(frame,0,0);
      ctx.clearRect(0,0,width,height);ctx.drawImage(image,0,0);
    });
  }
  function point(e) {
    const box=layer.getBoundingClientRect();
    return [(e.clientX-box.left)*layer.width/box.width,(e.clientY-box.top)*layer.height/box.height];
  }
  function paintAt(p) {
    if(!raster || raster.sequence!==serial) return;
    const {width,height,ids}=raster, x=Math.floor(p[0]), y=Math.floor(p[1]);
    if(x<0 || y<0 || x>=width || y>=height) return;
    const state=options.state(), center=ids[y*width+x];
    if(state.tool==="fill" || state.tool==="split") {
      if(center>=0) options.apply(null,center,visible);
      return;
    }
    const radius=state.radius * (layer.width/layer.clientWidth), hit=new Set();
    for(let row=Math.max(0,Math.floor(y-radius));row<=Math.min(height-1,Math.ceil(y+radius));row++) {
      const dx=Math.sqrt(Math.max(0,radius**2-(row-y)**2));
      for(let col=Math.max(0,Math.ceil(x-dx));col<=Math.min(width-1,Math.floor(x+dx));col++) {
        const f=ids[row*width+col]; if(f>=0)hit.add(f);
      }
    }
    options.apply(hit,center,visible);
  }
  function guide(p) {
    gesture.clearRect(0,0,layer.width,layer.height);
    if(!p)return;
    const {tool,radius}=options.state();
    gesture.lineWidth=1.5;gesture.strokeStyle="#111";gesture.setLineDash([4,3]);gesture.beginPath();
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
    pointer={id:e.pointerId,orbit,last:p,path:[p]};
    if(!orbit) {options.begin();if(tool!=="lasso")paintAt(p);}
    guide(p);e.preventDefault();
  };
  layer.onpointermove=e=>{
    const p=point(e); if(pointer?.id===e.pointerId) {
      if(pointer.orbit) {
        azimuth-=(p[0]-pointer.last[0])*.009;
        elevation=Math.max(-Math.PI/2,Math.min(Math.PI/2,elevation+(p[1]-pointer.last[1])*.009));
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
    if(!pointer.orbit) options.end();pointer=null;guide(null);
  };
  layer.onlostpointercapture=layer.onpointercancel=e=>{
    if(pointer?.id!==e.pointerId) return;
    if(!pointer.orbit) options.end();pointer=null;guide(null);
  };
  layer.onpointerleave=()=>{if(!pointer)guide(null);};
  layer.oncontextmenu=e=>e.preventDefault();
  layer.onwheel=e=>{e.preventDefault();zoom=Math.max(.5,Math.min(4,zoom*Math.exp(-e.deltaY*.0015)));requestView();};
  layer.onkeydown=e=>{
    if(e.key==="Home"){azimuth=-.18;elevation=.16;zoom=1;}
    else if(e.key==="ArrowLeft")azimuth-=.18; else if(e.key==="ArrowRight")azimuth+=.18;
    else if(e.key==="ArrowUp")elevation=Math.min(Math.PI/2,elevation+.18);
    else if(e.key==="ArrowDown")elevation=Math.max(-Math.PI/2,elevation-.18);else return;
    e.preventDefault();requestView();
  };
  const observer=new ResizeObserver(requestView);observer.observe(canvas);
  return {redraw,requestView,dispose(){disposed=true;observer.disconnect();worker?.terminate();cancelAnimationFrame(renderFrame);}};
}
