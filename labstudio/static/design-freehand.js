import { esc, notice } from "./ui.js";

const nozzle = 0.4; // Both supported Studio print profiles use a 0.4 mm nozzle.
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const option = (value, label, current) =>
  `<option value="${value}" ${value === current ? "selected" : ""}>${esc(label)}</option>`;

// Keep corners, creases and changes in depth while dropping redundant pointer samples.
function simplify(points, doc, tolerance) {
  if (points.length < 3) return points;
  const xyz = points.map(p => [p[0]*doc.width, p[1]*doc.width, p[2]*doc.height]);
  const kept = new Set([0, points.length-1]);
  const stack = [[0,points.length-1]];
  while (stack.length) {
    const [a,b] = stack.pop();
    const axis = xyz[b].map((v,k) => v-xyz[a][k]), length = dot(axis,axis);
    let worst = 1, split;
    for (let i=a+1; i<b; i++) {
      const d = xyz[i].map((v,k) => v-xyz[a][k]);
      const t = length ? Math.min(1,Math.max(0,dot(d,axis)/length)) : 0;
      const error = Math.hypot(...d.map((v,k) => v-t*axis[k]))/tolerance;
      const n = points[i].slice(3);
      const normalError = Math.hypot(...n.map((v,k) => v-(1-t)*points[a][k+3]-t*points[b][k+3]))/.08;
      const deviation = Math.max(error, normalError);
      if (deviation > worst) {
        worst = deviation;
        split = i;
      }
    }
    if (split !== undefined) {
      kept.add(split);
      stack.push([a,split], [split,b]);
    }
  }
  return [...kept].sort((a,b)=>a-b).map(i=>points[i]);
}

function footprint(anchor, stroke, doc, view) {
  const [x,y,z,nx,ny,nz] = anchor;
  const horizontal = Math.hypot(nx,ny);
  const u = horizontal > 1e-8 ? [-ny/horizontal,nx/horizontal,0] : [1,0,0];
  const side = horizontal >= Math.abs(nz);
  const v = side ? [-nx*nz/horizontal**2,-ny*nz/horizontal**2,1] : [-nz*u[1],nz*u[0],nx*u[1]-ny*u[0]];
  const h = stroke.height_layers*doc.layer;
  const wholeLayer = Math.floor(z*doc.height/doc.layer-stroke.height_layers/2+.5);
  const top = Math.ceil(doc.height/doc.layer-1e-8);
  const bedZ = side
    ? (Math.max(0,Math.min(wholeLayer,top-stroke.height_layers))+stroke.height_layers/2)*doc.layer
    : z*doc.height;
  const dz=bedZ-z*doc.height;
  const center = [x*doc.width+v[0]*dz,y*doc.width+v[1]*dz,bedZ-doc.height/2];
  const project = (vec,r) => [view.scale*dot(vec,view.right)*r,-view.scale*dot(vec,view.up)*r];
  const [cx,cy] = project(center, 1);
  const a = project(u, stroke.width_mm/2);
  const b = project(v, (side ? h : Math.hypot(stroke.width_mm*nz, h*horizontal))/2);
  return Array.from({length:16},(_,i)=>{
    const angle=i*Math.PI/8;
    return [view.width/2+cx+a[0]*Math.cos(angle)+b[0]*Math.sin(angle),
      view.height/2+cy+a[1]*Math.cos(angle)+b[1]*Math.sin(angle)];
  });
}

export function freehandTool({stage,pane,canvas,getDoc,filaments,selectedPart,change,faceMode}) {
  const layer = document.createElement("canvas");
  layer.className="freehand-overlay";
  layer.setAttribute("aria-hidden","true");
  stage.append(layer);
  const ctx=layer.getContext("2d"), workspace=stage.closest(".design-workspace");
  const colors=new Map(filaments.map(f=>[f.id,f.color]));
  let active = false, width = nozzle, levels = 1;
  let ink = null, erase = false, part = null;
  let view, visibleDoc, gesture = null, cursor = null;
  let frame = 0, pending = [];
  const brush=()=>({filament:erase ? 0 : ink,width_mm:width,height_layers:levels,...(part===null?{}:{part})});
  // Each pair of brush footprints sweeps one convex patch. Cache that path as the
  // pointer moves so the browser only builds the newest portion of a long stroke.
  const pathCache=new WeakMap();
  function hull(points) {
    const sorted=points.slice().sort((a,b)=>a[0]-b[0] || a[1]-b[1]);
    const turn=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    function half(vertices) {
      const side=[];
      for(const p of vertices){
        while(side.length>1 && turn(side.at(-2),side.at(-1),p)<=0)side.pop();
        side.push(p);
      }
      side.pop();
      return side;
    }
    return [...half(sorted),...half(sorted.reverse())];
  }
  function polygon(path,points) {
    path.moveTo(...points[0]);
    for(let i=1;i<points.length;i++)path.lineTo(...points[i]);
    path.closePath();
  }
  function renderInk(points,stroke) {
    let cached=pathCache.get(points);
    if(!cached || cached.pose!==view){
      cached={pose:view,path:new Path2D(),count:0,last:null};pathCache.set(points,cached);
    }
    for(let i=cached.count;i<points.length;i++){
      const ring=footprint(points[i],stroke,getDoc(),view);
      polygon(cached.path,hull(cached.last ? [...cached.last,...ring] : ring));
      cached.last=ring;
    }
    cached.count=points.length;
    ctx.fillStyle=colors.get(stroke.filament)||"#aaa";
    ctx.fill(cached.path);
  }
  function draw() {
    frame=0;
    if(!active || !view)return;
    const dpr=Math.min(2,window.devicePixelRatio||1);
    const w=Math.ceil(view.width*dpr),h=Math.ceil(view.height*dpr);
    if(layer.width!==w || layer.height!==h){layer.width=w;layer.height=h;}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,view.width,view.height);
    for(const {stroke,pose} of pending) if(pose===view)renderInk(stroke.points,stroke);
    if(gesture) for(const segment of gesture.paths)renderInk(segment,gesture.brush);
    if(cursor) {
      const ring=new Path2D();
      polygon(ring,footprint(cursor,brush(),getDoc(),view));
      ctx.lineWidth=3;ctx.strokeStyle="white";ctx.stroke(ring);
      ctx.lineWidth=1;ctx.strokeStyle="#191919";ctx.stroke(ring);
    }
  }
  function redraw(){if(!frame)frame=requestAnimationFrame(draw);}
  function panel() {
    if(!active)return false;
    const doc=getDoc(), count=doc.surface_strokes?.length||0;
    pane.innerHTML=`<section class="freehand-controls"><h3>Freehand paint</h3>
      <div class="mask-buttons" role="group" aria-label="Stroke operation"><button id="freehand-ink" aria-pressed="${!erase}">Paint</button><button id="freehand-erase" aria-pressed="${erase}">Erase</button></div>
      <label>Filament<color-select><select id="freehand-filament" ${erase?"disabled":""}>${filaments.map(f=>option(f.id,f.name,ink)).join("")}</select></color-select></label>
      ${doc.layout==="parts"?`<label>Paint on<select id="freehand-part">${option(-1,"All visible parts",part??-1)}${doc.part_names.map((n,i)=>option(i,n,part)).join("")}</select></label>`:""}
      <label>Stroke width · mm<input id="freehand-width" type="number" min="${nozzle}" max="40" step="0.01" value="${width}"></label>
      <small>${nozzle} mm nozzle minimum</small>
      <label>Side height · layers<input id="freehand-height" type="number" min="1" max="100" step="1" value="${levels}"></label>
      <small id="freehand-mm"></small></section>
      <section><h3>Surface strokes <small>${count}</small></h3><p>Drag to paint. Right-drag to orbit.</p>
      <button class="secondary" id="freehand-faces">Edit face masks</button></section>`;
    const get = id => pane.querySelector("#" + id);
    const heightHint = ()=>get("freehand-mm").textContent=`${+(levels*doc.layer).toFixed(3)} mm high · ${doc.layer} mm per layer`;
    heightHint();
    get("freehand-filament").onchange=e=>{ink=+e.target.value;erase=false;redraw();};
    get("freehand-ink").onclick=()=>{erase=false;panel();redraw();};
    get("freehand-erase").onclick=()=>{erase=true;panel();redraw();};
    get("freehand-width").onchange=e=>{
      const value=e.target.valueAsNumber;
      if(Number.isFinite(value))width=Math.min(40,Math.max(nozzle,value));
      e.target.value=width;redraw();
    };
    get("freehand-height").onchange=e=>{
      const value=e.target.valueAsNumber;
      if(Number.isFinite(value))levels=Math.min(100,Math.max(1,Math.round(value)));
      e.target.value=levels;heightHint();redraw();
    };
    if(get("freehand-part"))get("freehand-part").onchange=e=>{part=+e.target.value<0?null:+e.target.value;};
    get("freehand-faces").onclick=()=>faceMode(part);
    return true;
  }
  function pick(x,y) {
    const hit=canvas.hitAt({clientX:x,clientY:y}),doc=getDoc();
    if(!hit || part!==null && hit.part!==part)return null;
    return [hit.point[0]/doc.width,hit.point[1]/doc.width,hit.z/doc.height,...hit.normal];
  }
  function track(e) {
    const x=e.clientX,y=e.clientY;
    if(!gesture) {cursor=pick(x,y);redraw();return;}
    const [sx,sy]=gesture.at, length=Math.hypot(x-sx,y-sy);
    const steps=Math.max(1,Math.ceil(length/Math.max(2,Math.min(6,width*view.scale*.5))));
    const doc=getDoc();
    for(let i=1;i<=steps;i++){
      const anchor=pick(sx+(x-sx)*i/steps,sy+(y-sy)*i/steps);cursor=anchor;
      if(!anchor){gesture.path=null;continue;}
      const prev=gesture.path?.at(-1);
      if(prev){
        const distance=Math.hypot((prev[0]-anchor[0])*doc.width,(prev[1]-anchor[1])*doc.width,(prev[2]-anchor[2])*doc.height);
        if(distance<.015)continue;
        // A drag can cross empty space or jump from the foreground to another surface.
        const depthJump = distance > Math.max(1.5, 4*length/steps/view.scale);
        const oppositeFace = dot(prev.slice(3), anchor.slice(3)) < -.4;
        if (depthJump || oppositeFace) gesture.path = null;
      }
      if(!gesture.path){gesture.path=[];gesture.paths.push(gesture.path);}
      gesture.path.push(anchor);
    }
    gesture.at=[x,y];redraw();
  }
  function stop(e){e.preventDefault();e.stopImmediatePropagation();}
  stage.addEventListener("pointerdown",e=>{
    if(!active || gesture || e.button!==0 || e.altKey || !view)return;
    stop(e);
    if(pane.contains(document.activeElement))document.activeElement.blur();
    const current=getDoc();
    if(["form","width","height","waist","layout"].some(key=>visibleDoc?.[key]!==current[key])){
      notice("The model is updating. Try the stroke when it appears.");return;
    }
    if(!ink && !erase){notice("Add a filament to paint.");return;}
    gesture={id:e.pointerId,paths:[],path:null,at:[e.clientX,e.clientY],brush:brush()};
    stage.setPointerCapture(e.pointerId);track(e);
  },true);
  stage.addEventListener("pointermove",e=>{
    if(!active || (e.buttons && !gesture) || gesture && e.pointerId!==gesture.id)return;
    if(gesture)stop(e);
    track(e);
  },true);
  function cancel(){gesture=null;cursor=null;redraw();}
  function end(e) {
    if(gesture?.id!==e.pointerId)return;
    stop(e);track(e);
    const doc=getDoc(), strokes=doc.surface_strokes||[];
    const additions=gesture.paths.map(points=>({...gesture.brush,id:crypto.randomUUID(),
      points:simplify(points,doc,Math.min(.06,Math.min(width,doc.layer)*.2))}));
    cancel();
    if(!additions.length)return;
    if(strokes.length+additions.length>256 || [...strokes,...additions].reduce((n,s)=>n+s.points.length,0)>8192) {
      notice("This stroke exceeds the design limit of 256 strokes or 8,192 points.");return;
    }
    pending.push(...additions.map(stroke=>({stroke,pose:view})));
    change(()=>{doc.surface_strokes=[...strokes,...additions];});
  }
  stage.addEventListener("pointerup",end,true);
  for(const event of ["lostpointercapture","pointercancel"])stage.addEventListener(event,e=>{
    if(gesture?.id===e.pointerId)cancel();
  });
  stage.addEventListener("pointerleave",()=>{if(!gesture){cursor=null;redraw();}});
  return {
    get active(){return active;},
    open(stroke) {
      if(!active){
        const doc=getDoc(),which=selectedPart();
        part = doc.layout === "parts" ? which : null;
        const undercoat = doc.regions[which]?.filament;
        ink ??= (filaments.find(f=>f.id!==undercoat) || filaments[0])?.id;
        active=true; workspace.setAttribute("data-freehand","");
        canvas.watchPaint((next,mesh,recipe)=>{
          if(view!==next)cursor=null;
          view = next;
          visibleDoc = recipe;
          const rendered = new Set((recipe.surface_strokes||[]).map(s=>s.id));
          const current=new Set((getDoc().surface_strokes||[]).map(s=>s.id));
          pending=pending.filter(p=>current.has(p.stroke.id)&&!rendered.has(p.stroke.id));redraw();
        });
      }
      if (stroke) {
        ink = stroke.filament || ink;
        width = stroke.width_mm;
        levels = stroke.height_layers;
        part = stroke.part ?? null;
        erase = !stroke.filament;
      }
      panel();
    },
    render:panel,
    close(){
      if(!active)return;
      active = false;
      cancel();
      pending = [];
      canvas.watchPaint(null);
      workspace.removeAttribute("data-freehand");
      cancelAnimationFrame(frame);
      frame = 0;
      layer.width = layer.height = 1;
    }
  };
}
