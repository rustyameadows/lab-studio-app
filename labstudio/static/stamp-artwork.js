// Follow the exposed edges of filled cells. At a diagonal contact turn right,
// keeping each island on its own boundary and preserving the empty corner.
function outlines(mask, w, h) {
  const stride = w + 1;
  const edges = new Uint8Array(stride * (h + 1));
  const steps = [1, stride, -1, -stride];
  let count = 0;
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const index=y*w+x;
    if (!mask[index]) continue;
    const p=y*stride+x;
    if (!y || !mask[index-w]) { edges[p] |= 1; count++; }
    if (x+1===w || !mask[index+1]) { edges[p+1] |= 2; count++; }
    if (y+1===h || !mask[index+w]) { edges[p+stride+1] |= 4; count++; }
    if (!x || !mask[index-1]) { edges[p+stride] |= 8; count++; }
  }
  if (!count) throw Error("Draw a shape or choose an SVG with visible artwork.");
  if (count>65536) throw Error("Simplify the artwork before importing it.");
  const rings=[], corners=new Set();
  for(let p=0;p<edges.length;p++)if(edges[p] & (edges[p]-1))corners.add(p);
  for (let start=0; start<edges.length; start++) while (edges[start]) {
    const ring=[];
    let p=start, direction=steps.findIndex((_,d)=>edges[start] & (1<<d)), previous=-1;
    do {
      if (direction!==previous) ring.push([p%stride,Math.floor(p/stride)]);
      edges[p] &= ~(1<<direction);
      p+=steps[direction];
      previous=direction;
      if (p===start) break;
      direction=[(previous+1)%4,previous,(previous+3)%4].find(d=>edges[p] & (1<<d));
      if (direction===undefined) throw Error("The artwork contains an open boundary.");
    } while (true);
    if (rings.length>=256) throw Error("Use up to 256 outlines, including holes.");
    // A point-only pixel connection produces a nonmanifold edge after
    // extrusion. Bevel just the two opposing corners by 1/32 of a cell.
    rings.push(ring.flatMap(([x,y],i)=>{
      if(!corners.has(y*stride+x))return [[x,y]];
      return [ring[(i+ring.length-1)%ring.length],ring[(i+1)%ring.length]]
        .map(([a,b])=>[x+Math.sign(a-x)/32,y+Math.sign(b-y)/32]);
    }));
  }
  return rings;
}

// Simplify each of the two open arcs of a closed raster contour. A small
// counter or dot that would collapse to a line keeps its original boundary.
function simplify(ring, tolerance) {
  if (ring.length<=4) return ring;
  function dist(p,a,b) {
    const dx=b[0]-a[0],dy=b[1]-a[1];
    const t=Math.min(1, Math.max(0, ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy || 1)));
    return (p[0]-a[0]-t*dx)**2 + (p[1]-a[1]-t*dy)**2;
  }
  let split=1, furthest=0;
  for (let i=1; i<ring.length; i++) {
    const d=dist(ring[i],ring[0],ring[0]);
    if (d>furthest) { furthest=d; split=i; }
  }
  const points=[...ring,ring[0]], keep=new Set([0,split]), stack=[[0,split],[split,ring.length]];
  while(stack.length) {
    const [a,b]=stack.pop();
    let at=-1, worst=tolerance*tolerance;
    for(let i=a+1; i<b; i++) {
      const d=dist(points[i],points[a],points[b]);
      if(d>worst){ worst=d; at=i; }
    }
    if(at>=0){ keep.add(at); stack.push([a,at],[at,b]); }
  }
  return keep.size>=3 ? ring.filter((_,i)=>keep.has(i)) : ring;
}

function normalize(rings) {
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity,n=0;
  for (const ring of rings) for (const [x,y] of ring) {
    n++;
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  if(n>4096) throw Error("Simplify the artwork to 4,096 outline points or fewer.");
  const span=Math.max(right-left,bottom-top), cx=(left+right)/2, cy=(top+bottom)/2;
  return rings.map(ring=>ring.map(([x,y])=>[(x-cx)/span,(cy-y)/span]).reverse());
}

export function gridContours(cells) {
  const h=cells.length, w=cells[0]?.length;
  if(!h || !w || h>256 || w>256 || !cells.every(row=>row.length===w))
    throw Error("Choose a rectangular drawing grid up to 256 cells on each side.");
  return normalize(outlines(Uint8Array.from(cells.flat(),v=>v?1:0),w,h));
}

const geometry = new Set(("svg g defs symbol use path rect circle ellipse line polygon polyline text tspan textPath "+
  "clipPath mask linearGradient radialGradient stop style title desc a").split(" "));
const svgNS="http://www.w3.org/2000/svg";
const localLink=/^#[^\s()'"]+$/;
const supportedAttrs = new Set(("id class d points viewBox preserveAspectRatio transform x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height "+
  "dx dy rotate textLength lengthAdjust startOffset clipPathUnits maskUnits maskContentUnits gradientUnits gradientTransform spreadMethod offset "+
  "pathLength xmlns href version").split(" "));
const paintProperties = new Set(("color fill fill-opacity fill-rule clip-rule opacity display visibility stroke stroke-width stroke-opacity "+
  "stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset vector-effect paint-order clip-path mask mask-type "+
  "font font-family font-size font-weight font-style font-stretch font-variant font-kerning text-anchor letter-spacing word-spacing "+
  "dominant-baseline alignment-baseline baseline-shift text-decoration text-transform white-space direction unicode-bidi writing-mode "+
  "stop-color stop-opacity").split(" "));

function safePaint(value) {
  // Only references to resources defined inside this drawing may be retained.
  const plain=value.replace(/url\(\s*(['"]?)(#[^\s()'"]+)\1\s*\)/gi,"");
  return !/url\s*\(|[\\@]|(?:image-set|image|paint|var)\s*\(/i.test(plain);
}

function declarations(style) {
  const parts=[];
  for(let i=0;i<style.length;i++) {
    const key=style.item(i);
    if(!paintProperties.has(key)) continue;
    const value=style.getPropertyValue(key);
    if(!safePaint(value))throw Error("Use local SVG artwork and convert linked graphics to paths.");
    parts.push(key+":"+value+(style.getPropertyPriority(key)?" !important":""));
  }
  return parts.join(";");
}

// Shared glyphs are common in exported text. Count their expanded content
// before decoding so recursively nested symbols cannot exhaust the renderer.
function checkInstances(root) {
  if(!root.querySelector("use"))return;
  const ids=new Map(Array.from(root.querySelectorAll("[id]"),el=>[el.id,el]));
  const seen=new Set(), cached=new Map();
  function cost(el,depth) {
    if(depth>64 || seen.has(el))throw Error("Expand nested symbols in the SVG before importing.");
    if(cached.has(el))return cached.get(el);
    seen.add(el);
    let size=1 + Math.ceil((el.getAttribute("d")?.length || el.getAttribute("points")?.length || 0)/32);
    if(el.localName==="use") {
      const href=el.getAttribute("href") || el.getAttributeNS("http://www.w3.org/1999/xlink","href");
      const source=href && ids.get(href.slice(1));
      if(source)size+=cost(source,depth+1);
    }
    for(const child of el.children)size+=cost(child,depth+1);
    if(size>100000)throw Error("Simplify repeated symbols in the SVG before importing.");
    seen.delete(el);
    cached.set(el,size);
    return size;
  }
  cost(root,0);
}

function sanitize(xml) {
  if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(xml)) throw Error("Save the drawing as a plain SVG without embedded entities.");
  xml=xml.replace(/<!DOCTYPE[^>]*>/gi,"");
  const doc=new DOMParser().parseFromString(xml,"image/svg+xml"),root=doc.documentElement;
  if(root.localName!=="svg" || root.namespaceURI!==svgNS || doc.querySelector("parsererror"))
    throw Error("Choose a valid SVG file.");
  const nodes=[root,...root.querySelectorAll("*")];
  if(nodes.length>4096) throw Error("Simplify the SVG before importing it.");
  for(const el of nodes) {
    if(!root.contains(el))continue;
    const tag=el.localName;
    if(el.namespaceURI!==svgNS || tag==="metadata"){ el.remove(); continue; }
    if(["image","foreignObject","filter"].includes(tag))
      throw Error("Use vector shapes or text in your SVG. Expand images and effects to paths first.");
    if(!geometry.has(tag)){ el.remove(); continue; }
    if(tag==="style") {
      const sheet=new CSSStyleSheet();
      if(/@import|@font-face/i.test(el.textContent))throw Error("Convert externally styled text to paths before importing.");
      sheet.replaceSync(el.textContent);
      el.textContent=Array.from(sheet.cssRules).filter(rule=>rule.type===CSSRule.STYLE_RULE)
        .map(rule=>rule.selectorText+"{"+declarations(rule.style)+"}").join("\n");
    }
    for(const attr of Array.from(el.attributes)) {
      const key=attr.localName;
      if(attr.namespaceURI==="http://www.w3.org/2000/xmlns/" ||
        (attr.namespaceURI==="http://www.w3.org/XML/1998/namespace" && key==="space"))continue;
      if(attr.namespaceURI && attr.namespaceURI!=="http://www.w3.org/1999/xlink") {
        el.removeAttributeNode(attr);
        continue;
      }
      if(key==="href") {
        if(tag==="a"){ el.removeAttributeNode(attr); continue; }
        if(!localLink.test(attr.value))throw Error("Embed your vector outlines in the SVG instead of linking to another file.");
      } else if(key==="style") {
        const clean=declarations(el.style);
        if(clean)el.setAttribute("style",clean); else el.removeAttributeNode(attr);
      } else if(!supportedAttrs.has(key) && !paintProperties.has(key)) el.removeAttributeNode(attr);
      else if(paintProperties.has(key) && !safePaint(attr.value)) throw Error("The SVG uses an external paint resource.");
    }
  }
  checkInstances(root);
  return root;
}

function pxLength(value) {
  const m=/^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*(px|in|mm|cm|pt|pc|q)?\s*$/i.exec(value || "");
  return m && Number(m[1])*({px:1,in:96,mm:96/25.4,cm:96/2.54,pt:96/72,pc:16,q:96/101.6}[m[2]?.toLowerCase() || "px"]);
}

// Render an isolated SVG image, then trace its alpha silhouette. This flattens
// curves, strokes, nested transforms and font glyphs using the platform's own
// SVG renderer. Raw markup never enters the application's document or recipe.
export async function importStampSvg(file) {
  if(!file || file.size>2*1024*1024) throw Error("Choose an SVG file smaller than 2 MB.");
  const root=sanitize(await file.text());
  const vb=(root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  const hasBox=vb.length===4 && vb.every(Number.isFinite) && vb[2]>0 && vb[3]>0;
  const w=pxLength(root.getAttribute("width")) || (hasBox?vb[2]:300);
  const h=pxLength(root.getAttribute("height")) || (hasBox?vb[3]:150);
  if(!Number.isFinite(w) || !Number.isFinite(h) || Math.min(w,h)<=0)
    throw Error("Give the SVG a positive width and height or viewBox.");
  if(!hasBox)root.setAttribute("viewBox",`0 0 ${w} ${h}`);
  const scale=768/Math.max(w,h);
  const width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale));
  root.setAttribute("width",width);
  root.setAttribute("height",height);
  const src=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)],{type:"image/svg+xml"}));
  try {
    const img=new Image();
    img.src=src;
    try { await img.decode(); } catch { throw Error("This SVG could not be rendered. Export its artwork as paths and try again."); }
    const surface=document.createElement("canvas");
    surface.width=width;surface.height=height;
    const ctx=surface.getContext("2d");
    ctx.drawImage(img,0,0,width,height);
    const rgba=ctx.getImageData(0,0,width,height).data;
    let maxAlpha=0;
    for(let i=3;i<rgba.length;i+=4) maxAlpha=Math.max(maxAlpha,rgba[i]);
    const mask=new Uint8Array(width*height);
    for(let i=0;i<mask.length;i++)mask[i]=rgba[4*i+3]>maxAlpha*.5?1:0;
    return normalize(outlines(mask,width,height).map(ring=>simplify(ring,.82)));
  } finally { URL.revokeObjectURL(src); }
}
