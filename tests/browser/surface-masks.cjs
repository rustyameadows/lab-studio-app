// Set MASK_STUDIO_URL for an existing disposable demo, or run against a temporary studio.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { chromium } = require("playwright");

async function withStudio(run) {
  let host, lines, browser;
  try {
    let url=process.env.MASK_STUDIO_URL;
    if(!url) {
      host=spawn("python3", ["-u","-c","from labstudio.demo import serve_demo\ntry: serve_demo(0)\nexcept KeyboardInterrupt: pass"],
        {cwd:path.resolve(__dirname,"../.."),stdio:["ignore","pipe","inherit"]});
      lines=createInterface({input:host.stdout});
      const [message]=await Promise.race([once(lines,"line"),once(host,"exit").then(()=>{throw Error("Demo exited early");})]);
      url=message.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    }
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE_PATH});
    const page=await browser.newPage({viewport:{width:1280,height:880}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(url+"/#design");
    await run(page,url);
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();lines?.close();
    if(host && host.exitCode===null){host.kill("SIGINT");await once(host,"exit");}
  }
}

test("paint, refine and reopen a shirt and eyes on the fused monster", {timeout:180000}, () =>
  withStudio(async (page,url) => {
    await page.getByRole("button",{name:"Reference forms",exact:true}).click();
    await page.locator('[data-object="fused-monster"]').click();
    const view=page.locator(".design-camera select");
    await page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false && !document.querySelector("#design-status").textContent);
    await view.selectOption("Front");
    await page.waitForFunction(()=>document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length===1 && !document.querySelector('.camera-cube [data-face="Front"]').hidden);
    const stage=page.locator("#design-model");
    async function clickPoint(target,x,z,painter=false) {
      // A saved relief can still be rebuilding behind the painter. A canvas
      // pick uses the committed mesh once the inline paint tool closes.
      if (!painter) {
        await page.locator("[data-painting]").waitFor({state:"detached"});
        await page.waitForFunction(()=>document.querySelector("#design-status")?.textContent==="");
      }
      const {width,height}=await target.boundingBox();
      const scale=Math.min(.68*width/32.6,.83*height/39.7);
      await target.click({position:{x:width/2+x*scale,y:height/2-(z-39.7/2)*scale}});
    }
    const selection=page.locator("#mask-selected option:checked");
    // Coordinates are measured on the original 32.6 x 39.7 mm figure. The eye
    // and pupil sit in front of the head at the same projected coordinates.
    await clickPoint(stage,-4.75,31);
    await page.waitForFunction(()=>document.querySelector("#mask-selected option:checked")?.textContent==="Left eye");
    assert.equal(await page.locator('[data-tool="select"]').getAttribute("aria-pressed"),"true");
    const overlay=page.locator(".mask-stage canvas:last-of-type");
    const raster=page.locator(".mask-stage canvas:first-of-type");
    await page.waitForFunction(()=>document.querySelector(".mask-stage canvas")?.dataset.frame);
    const landmarks=[[-4.75,31,"Left eye"],[4.75,31,"Right eye"],[-4.3,28.2,"Pupils"],
      [0,33,"Head"],[0,12,"Shirt"],[-5,3.5,"Left foot"],[5,3.5,"Right foot"]];
    async function checkPoints(points) {
      for(const [x,z,part] of points){
        await clickPoint(overlay,x,z,true);
        assert.equal(await selection.textContent(),part,`visible surface at X=${x}, Z=${z}`);
      }
    }
    await checkPoints(landmarks);
    // Turn to the rear. The head now occludes the same eyes. Feet swap sides.
    async function orbitLeft(count){
      const frame=await raster.getAttribute("data-frame");
      await overlay.focus();for(let step=0;step<count;step++){ await overlay.press("ArrowLeft"); await page.waitForFunction(n=>+document.querySelector(".mask-stage canvas").dataset.frame>n,Number(frame)+step); }
      await page.waitForFunction(n=>+document.querySelector(".mask-stage canvas").dataset.frame>=n,Number(frame)+count);
    }
    await orbitLeft(17);
    await checkPoints([[-4.75,31,"Head"],[4.75,28.2,"Head"],[0,12,"Shirt"],[-5,3.5,"Right foot"],[5,3.5,"Left foot"]]);
    const rearFrame=Number(await raster.getAttribute("data-frame"));
    await view.selectOption("Front");
    await page.waitForFunction(n=>+document.querySelector(".mask-stage canvas").dataset.frame>n,rearFrame);
    await page.getByRole("button",{name:"Preview suggestions"}).click();
    await page.getByRole("button",{name:"Use groups"}).click();
    const select=page.locator("#mask-selected"), name=page.locator("#mask-name");
    await select.selectOption({label:"Shirt"});
    await page.getByText("Select print layers",{exact:true}).click();
    await page.locator("#mask-first-layer").fill("60");await page.locator("#mask-last-layer").fill("75");
    await page.getByRole("button",{name:"Create layer mask"}).click();
    assert.equal(await selection.textContent(),"Shirt · Layers 60–75");
    await page.locator("#mask-undo").click();
    assert.equal(await selection.textContent(),"Shirt");
    const before=await page.locator(".mask-count").textContent();
    await page.locator("#mask-shrink").click();
    const shrunk=await page.locator(".mask-count").textContent();assert.notEqual(shrunk,before);
    await page.locator("#mask-undo").click();assert.equal(await page.locator(".mask-count").textContent(),before);
    await page.locator("#mask-redo").click();assert.equal(await page.locator(".mask-count").textContent(),shrunk);
    await page.locator("#mask-undo").click();
    await name.fill("Ribbed shirt");await name.press("Tab");
    const inks=await page.locator("#mask-filament option").evaluateAll(list=>list.map(x=>[x.value,x.label]));
    const ground=await page.locator("#mask-filament").inputValue();
    const palette=inks.filter(([id])=>id!=="0" && id!==ground);
    await page.locator("#mask-filament").selectOption(palette[1][0]);
    await page.locator("#mask-surface").selectOption("5@1");
    await select.selectOption({label:"Left eye"});
    await page.locator("#mask-filament").selectOption(palette[0][0]);
    await select.selectOption({label:"Right eye"});
    await page.locator("#mask-filament").selectOption(palette[0][0]);
    // A visible lasso over a genuinely painted eye, followed by a brush stroke and undo.
    await page.locator("#mask-isolate").click();
    const faceCount=await page.locator(".mask-count").textContent();
    const [x,y]=await page.waitForFunction(()=>{
      if(document.querySelector(".mask-stage canvas:last-of-type").getAttribute("aria-busy")!=="false")return false;
      const c=document.querySelector(".mask-stage canvas"), {width:w,height:h}=c;
      const pixels=c.getContext("2d").getImageData(0,0,w,h).data;
      const visible=[];
      for(let i=0;i<pixels.length;i+=4)if(pixels[i+3])visible.push(i/4);
      if(!visible.length||visible.length>w*h*.10)return false;
      const i=visible[Math.floor(visible.length/2)], b=c.getBoundingClientRect();
      return [b.x+(i%w)*b.width/w,b.y+Math.floor(i/w)*b.height/h];
    }).then(h=>h.jsonValue());
    await page.locator('[data-tool="brush"]').click();
    await page.locator("#mask-erase").click();
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+3,y);await page.mouse.up();
    assert.notEqual(await page.locator(".mask-count").textContent(),faceCount);
    await page.locator("#mask-undo").click();assert.equal(await page.locator(".mask-count").textContent(),faceCount);
    await page.locator("#tool-lasso").click();
    await page.waitForFunction(()=>document.querySelector(".mask-stage canvas:last-of-type")?.getAttribute("aria-busy")==="false");
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x,y-5);await page.mouse.move(x+9,y+3);await page.mouse.move(x-5,y+6);await page.mouse.up();
    assert.notEqual(await page.locator(".mask-count").textContent(),faceCount);
    await page.locator("#mask-isolate").click();
    await select.selectOption({label:"Ribbed shirt"});
    await page.locator("#mask-add").click();
    const dir=process.env.MASK_EVIDENCE_DIR;
    if(dir)await page.screenshot({path:path.join(dir,"fused-monster-painter.png")});
    await page.locator("#mask-apply").click();
    await page.locator("#design-save").click();
    await page.locator('#object-save-form [name="name"]').fill("Painted fused monster");
    await page.locator('#object-save-form button.primary').click();
    await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")).id);
    const draft=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    const saved=await (await page.request.get(url+"/api/v1/design/documents/"+draft.id)).json();
    assert.equal(saved.name,"Painted fused monster");
    const shirt=saved.surface_masks.regions.find(r=>r.name==="Ribbed shirt");
    assert.equal(shirt.surface,"5@1");assert.equal(shirt.filament,+palette[1][0]);
    assert.ok(saved.surface_masks.regions.find(r=>r.name==="Right eye").ranges.length);
    if(dir) {
      await page.waitForFunction(()=>document.querySelector("#design-status")?.textContent==="",
        null,{timeout:120000});
      await page.screenshot({path:path.join(dir,"fused-monster-relief.png")});
    }
    await page.reload();await page.getByRole("button",{name:"Edit face masks",exact:true}).click();
    await page.locator("#mask-selected").selectOption({label:"Ribbed shirt"});
    assert.equal(await page.locator("#mask-filament").inputValue(),palette[1][0]);
    assert.equal(await page.locator("#mask-surface").inputValue(),"5@1");
    // Existing native masks map exactly to finer children. A new small stroke
    // is allowed to own a subset of a source face and remains undoable.
    await page.locator('[data-tool="brush"]').click();
    const count=()=>page.locator(".mask-count").innerText().then(t=>t.replaceAll(",", "").match(/\d+/g).map(Number));
    const coarse=await count();await page.locator("#mask-finer").click();
    await page.waitForFunction(()=>document.querySelector(".mask-resolution strong")?.textContent==="2");
    assert.deepEqual(await count(),coarse.map(n=>n*4));
    await page.locator("#mask-new").click();
    await page.waitForFunction(()=>document.querySelector(".mask-stage canvas")?.dataset.frame);
    await page.locator("#mask-radius").fill("1");
    const box=await overlay.boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    const [painted,total]=await count();assert.ok(painted>0 && painted<5,`1px stroke painted ${painted} faces at ${total} faces`);
    await page.locator("#mask-undo").click();assert.equal((await count())[0],0);
    await page.locator("#mask-cancel").click();
    await view.selectOption("Front");
    await page.waitForFunction(()=>document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length===1 && !document.querySelector('.camera-cube [data-face="Front"]').hidden);
    for (const [x,z,label] of [[-4.75,31,"Left eye"],[0,12,"Ribbed shirt"],[5,3.5,"Right foot"]]) {
      await clickPoint(stage,x,z);await page.locator("#design-panel-body #mask-selected").waitFor();assert.equal(await selection.textContent(),label);
      await page.locator("#mask-cancel").click();
      await page.locator("[data-painting]").waitFor({state:"detached"});
    }
    if(dir) {
      await fs.promises.writeFile(path.join(dir,"fused-monster-recipe.json"),JSON.stringify(saved));
      console.log("Verified saved mask design",saved.id,"shirt filament",palette[1][1],"eye filament",palette[0][1]);
    }
  }));

test("paint, lasso and fill a selected part without leaving the design canvas", {timeout:90000}, () =>
  withStudio(async (page,url) => {
    await page.getByRole("button",{name:"Reference forms",exact:true}).click();
    await page.locator('[data-object="pocket-monster"]').click();
    await page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false && !document.querySelector("#design-status").textContent);
    await page.locator(".design-camera select").selectOption("Front");
    await page.getByRole("button",{name:"Shirt",exact:true}).click();
    const stage=page.locator("#design-model");
    const before=await stage.boundingBox();
    await page.locator("#tool-brush").click();
    await page.locator("#freehand-faces").click();
    const paint=stage.locator('canvas[aria-label="Paint visible faces"]');
    const ready=()=>page.waitForFunction(()=>document.querySelector('#design-model canvas[aria-label="Paint visible faces"]')?.getAttribute("aria-busy")==="false");
    await ready();
    assert.equal(await page.locator("#mask-part option:checked").textContent(),"Shirt");
    assert.equal(await page.locator("dialog[open]").count(),0);
    assert.deepEqual(await stage.boundingBox(),before);
    assert.equal(await page.locator(".design-camera select").inputValue(),"Front");
    const box=await paint.boundingBox(), scale=Math.min(.68*box.width/32.6,.83*box.height/39.7);
    const at=(x,z)=>[box.x+box.width/2+x*scale,box.y+box.height/2-(z-39.7/2)*scale];
    const count=async()=>Number((await page.locator(".mask-count").innerText()).replaceAll(",","").match(/\d+/)[0]);
    await page.locator("#mask-name").fill("Shirt detail");
    await page.locator("#mask-filament").selectOption({label:"Scarlet Red"});
    await page.mouse.click(...at(0,12));
    const dab=await count();assert.ok(dab>0);
    await page.locator("#tool-lasso").click();
    for(const [i,pt] of [[-5,13],[0,14],[2,11],[-5,11]].entries()){
      await page.mouse.move(...at(...pt));
      if(i===0)await page.mouse.down();
    }
    await page.mouse.up();
    const lasso=await count();assert.ok(lasso>dab);
    await page.locator("#tool-fill").click();
    await page.mouse.click(...at(4,12));
    assert.ok(await count()>lasso);
    assert.equal(await page.locator("#tool-fill").getAttribute("aria-pressed"),"true");
    if(process.env.MASK_EVIDENCE_DIR)
      await page.screenshot({path:path.join(process.env.MASK_EVIDENCE_DIR,"multipart-shirt-fill.png")});
    // A click on the eye must not paint the head underneath it.
    await page.locator("#mask-part").selectOption({label:"Head"});
    await page.waitForFunction(()=>document.querySelector("#design-status").textContent==="");
    await ready();
    await page.locator('[data-tool="brush"]').click();
    await page.locator("#mask-radius").fill("1");
    await page.mouse.click(...at(-4.75,31));
    assert.equal(await count(),0);
    await page.mouse.click(...at(0,33));
    assert.ok(await count()>0);
    await page.locator("#mask-filament").selectOption({label:"Lavender Purple"});
    await page.locator("#mask-apply").click();
    await page.locator("[data-painting]").waitFor({state:"detached"});
    await page.locator("#design-save").click();
    await page.locator('#object-save-form [name="name"]').fill("Multipart paint test");
    await page.locator('#object-save-form button.primary').click();
    await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")).id);
    const id=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")).id);
    const saved=await (await page.request.get(url+"/api/v1/design/documents/"+id)).json();
    assert.deepEqual(Object.keys(saved.part_masks),["0","1"]);
    assert.ok(saved.part_masks[0].regions[0].ranges.length);
    assert.equal(saved.part_masks[1].regions[0].name,"Shirt detail");
    assert.notEqual(saved.part_masks[0].regions[0].filament,saved.part_masks[1].regions[0].filament);
    await page.reload();
    await page.getByRole("button",{name:"Shirt",exact:true}).click();
    await page.locator("#paint-surface").click();
    await ready();
    assert.equal(await page.locator("#mask-name").inputValue(),"Shirt detail");
    assert.equal(await page.locator("#mask-filament option:checked").textContent(),"Scarlet Red");
    await page.locator("#mask-cancel").click();
    await page.locator("#design-export").click();
    const [file]=await Promise.all([page.waitForEvent("download"),page.locator("#design-download").click()]);
    assert.equal(await file.failure(),null);
    assert.match(file.suggestedFilename(),/\.3mf$/);
    assert.ok((await fs.promises.stat(await file.path())).size>10000);
  }));

// Measure the actual canvas pixels, including occlusion, lighting and camera transforms.
async function middleBandInks(page, stage, doc) {
  const box=await stage.boundingBox();
  const scale=Math.min(.68*box.width/doc.width,.83*box.height/Math.max(doc.height,.85*doc.width));
  const center=box.height/2+doc.height*scale/2;
  const clip={x:Math.round(box.x+box.width*.30), width:Math.floor(box.width*.40),
    y:Math.ceil(box.y+center-doc.cuts[1]*scale+2), height:Math.floor((doc.cuts[1]-doc.cuts[0])*scale-4)};
  const png=await page.screenshot({clip});
  return page.evaluate(async encoded=>{
    const image=new Image();image.src="data:image/png;base64,"+encoded;await image.decode();
    const tile=document.createElement("canvas");tile.width=image.width;tile.height=image.height;
    const ctx=tile.getContext("2d");ctx.drawImage(image,0,0);
    const pixels=ctx.getImageData(0,0,tile.width,tile.height).data;
    let red=0,blue=0;
    for(let i=0;i<pixels.length;i+=4) {
      const [r,g,b]=[pixels[i],pixels[i+1],pixels[i+2]];
      if(r>1.45*g && r>1.45*b)red++;
      if(b>1.12*r && g>1.12*r)blue++;
    }
    return {red,blue};
  },png.toString("base64"));
}

for(const painted of [false,true]) {
  const kind=painted?"painted":"plain";
  test("a print pattern is visible on the middle height band of a "+kind+" fused monster", {timeout:180000}, () =>
    withStudio(async page=>{
      const stage=page.locator("#design-model");
      const stock=page.locator('[data-object="fused-monster"]');
      await page.locator("#object-library").click();await stock.click();
      const ready=()=>page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false && !document.querySelector("#design-status").textContent);
      await ready();
      if(painted) {
        await page.locator("#paint-surface").click();
        await page.locator("#mask-selected").selectOption({label:"Head"});
        await page.locator("#mask-filament").selectOption({label:"Lavender Purple"});
        await page.locator("#mask-selected").selectOption({label:"Shirt"});
        await page.locator("#mask-filament").selectOption({label:"Mint Green"});
        await page.locator("#mask-apply").click();await ready();
      }
      await page.locator(".design-camera select").selectOption("Front");
      await page.locator("#form-bands").fill("3");await page.locator("#form-bands").press("Tab");
      await page.locator("#design-band").selectOption("1");
      await page.locator("#region-pattern").selectOption({label:"Herringbone"});
      await page.locator("[data-ink='0']").selectOption({label:"Scarlet Red"});
      await page.locator("[data-ink='1']").selectOption({label:"Ice Blue"});
      await ready();
      const draft=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
      assert.equal(draft.regions.length,3);
      assert.equal(draft.regions[1].pattern,"study-herringbone");
      const inks=await middleBandInks(page,stage,draft);
      const dir=process.env.MASK_EVIDENCE_DIR;
      if(dir)await page.screenshot({path:path.join(dir,kind+"-middle-band-design.png")});
      assert.ok(Math.min(inks.blue,inks.red)>100,kind+" exterior "+JSON.stringify(inks));
      await page.locator("#tool-brush").click();
      await page.locator(".freehand-controls").waitFor();
      const whilePainting=await middleBandInks(page,stage,draft);
      assert.ok(Math.min(whilePainting.blue,whilePainting.red)>100,kind+" brush overlay "+JSON.stringify(whilePainting));
      await page.locator("#tool-select").click();
      if(process.env.VERIFY_BAND_SLICE) {
        const sliced=page.waitForResponse(r=>r.url().endsWith("/design/slice"),{timeout:150000});
        await page.locator("#design-slice").click();
        const response=await sliced;assert.equal(response.ok(),true,response.ok()?"":await response.text());
        const packet=await response.body();
        const header=JSON.parse(packet.subarray(4,4+packet.readUInt32LE(0)).toString("utf8"));
        assert.ok(header.layers.length>50);assert.ok(header.channels.length>=2);
        await page.locator("[data-slice-ready]").waitFor();
        const roads=await middleBandInks(page,stage,draft);
        if(dir)await page.screenshot({path:path.join(dir,kind+"-middle-band-slice.png")});
        assert.ok(Math.min(roads.blue,roads.red)>100,kind+" sliced exterior "+JSON.stringify(roads));
        console.log(kind,"design pixels",inks,"slice pixels",roads,"layers",header.layers.length);
        await page.locator("#design-slice").click();
      }
      await page.locator("#region-pattern").selectOption("");
      await ready();
      const restored=await middleBandInks(page,stage,draft);
      assert.ok(restored.blue<inks.blue*.1 && restored.red<inks.red*.1,
        "Removing the pattern restores the original "+kind+" surface "+JSON.stringify(restored));
    }));
}

test("curved paint faces shade smoothly while a sharp box edge stays crisp", async () => {
  const {rasterize}=await import("../../labstudio/static/mask-raster.js");
  function shadeRange(sides) {
    const points=[],faces=[];
    for(let i=0;i<sides;i++) {
      const a=2*Math.PI*i/sides;
      for(const z of [-1,1])points.push(Math.cos(a),Math.sin(a),z);
      const b=i*2,c=(i+1)%sides*2;
      faces.push(b,c,b+1,c,c+1,b+1);
    }
    const frame=rasterize(points,faces,{width:200,height:200,azimuth:.13,elevation:.04,scale:80});
    const ranges=new Map();
    for(let i=0;i<frame.ids.length;i++) {
      const face=frame.ids[i];if(face<0)continue;
      const levels=ranges.get(face)||new Set();levels.add(frame.shades[i]);ranges.set(face,levels);
    }
    return Math.max(...Array.from(ranges.values(),v=>v.size));
  }
  assert.equal(shadeRange(4),1);
  assert.ok(shadeRange(16)>8,"interpolated lighting resolves more than eight light levels within one curved triangle");
});

test("freehand paint follows the pawn base and snaps a side stripe to print layers", {timeout:180000}, () =>
  withStudio(async (page,url) => {
    await page.locator("#object-library").click();
    await page.locator('[data-object="pawn"]').click();
    const ready=()=>page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false && document.querySelector("#design-status")?.textContent==="");
    await ready();
    const draft=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    await page.locator("#region-filament").selectOption({label:"Ice Blue · ELEGOO · PLA"});
    await ready();
    const initial=await draft();
    const stage=page.locator("#design-model"),camera=page.locator(".design-camera select");
    const b=await stage.boundingBox(),cx=b.x+b.width/2,cy=b.y+b.height/2;
    const scale=Math.min(.68*b.width/initial.width,.83*b.height/Math.max(initial.height,.85*initial.width));
    await page.locator("#tool-brush").click();
    await page.locator("#freehand-filament").selectOption({label:"Scarlet Red"});
    const red=Number(await page.locator("#freehand-filament").inputValue());
    const snap=async(name)=>{
      await camera.selectOption(name);
      await page.waitForFunction(n=>document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length===1 &&
        document.querySelector('.camera-cube [data-face="'+n+'"]')?.hidden===false,name);
    };
    async function line(points){
      const [first,...rest]=points;
      await page.mouse.move(...first);await page.mouse.down();
      for(const point of rest)await page.mouse.move(...point,{steps:3});
      await page.mouse.up();await ready();
    }
    const bottom=(x,y)=>[cx+x*scale,cy+y*scale];
    await snap("Bottom");
    await page.locator("#freehand-width").fill("0.1");
    await page.locator("#freehand-width").press("Tab");
    assert.equal(await page.locator("#freehand-width").inputValue(),"0.4");
    await line([bottom(-4,5),bottom(4,5)]);
    const first=(await draft()).surface_strokes[0];
    assert.equal(first.width_mm,.4);assert.equal(first.filament,red);
    assert.ok(first.points.every(p=>Math.abs(p[2])<.0001 && p[5]<-.99));
    const drawing=[[0,-7],[1.6,-2.6],[6.1,-2.6],[2.6,.2],[4,4],[0,1.5],[-4,4],[-2.6,.2],[-6.1,-2.6],[-1.6,-2.6],[0,-7]];
    await page.locator("#freehand-width").fill("0.9");
    await line(drawing.map(([x,y])=>bottom(x,y)));
    assert.equal((await draft()).surface_strokes[1].width_mm,.9);
    assert.ok((await draft()).surface_strokes[1].points.length>=10);
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    await page.mouse.move(5,5);
    const dir=process.env.MASK_EVIDENCE_DIR;
    if(dir)await page.screenshot({path:path.join(dir,"pawn-bottom.png")});
    const image=await page.screenshot({clip:{x:Math.round(cx-7*scale),y:Math.round(cy-8*scale),width:Math.round(14*scale),height:Math.round(15*scale)}});
    const redArea=await page.evaluate(async data=>{
      const img=new Image();img.src="data:image/png;base64,"+data;await img.decode();
      const c=document.createElement("canvas");c.width=img.width;c.height=img.height;
      const ctx=c.getContext("2d");ctx.drawImage(img,0,0);
      const pixels=ctx.getImageData(0,0,c.width,c.height).data;
      let red=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]>1.5*pixels[i+1] && pixels[i]>1.5*pixels[i+2])red++;
      return red/(c.width*c.height);
    },image.toString("base64"));
    assert.ok(redArea>.10 && redArea<.42,"unbounded or invisible paint: "+redArea);
    await snap("Front");
    await page.locator("#freehand-filament").selectOption({label:"Lemon Yellow"});
    await page.locator("#freehand-height").fill("10");await page.locator("#freehand-height").press("Tab");
    assert.match(await page.locator("#freehand-mm").textContent(),/2 mm high/);
    await page.locator("#freehand-height").fill("1");await page.locator("#freehand-height").press("Tab");
    const y=cy+(initial.height/2-1.1)*scale;
    await line([[cx-4*scale,y],[cx+4*scale,y]]);
    let strokes=(await draft()).surface_strokes;
    assert.equal(strokes.length,3);assert.equal(strokes[2].height_layers,1);
    assert.ok(strokes[2].points.every(p=>Math.abs(p[2]*initial.height-1.1)<.02));
    await page.locator("#design-undo").click();await ready();assert.equal((await draft()).surface_strokes.length,2);
    await page.locator("#design-redo").click();await ready();assert.equal((await draft()).surface_strokes.length,3);
    await page.mouse.move(10,10);
    if(dir)await page.screenshot({path:path.join(dir,"pawn-side.png")});
    await page.locator("#design-save").click();
    await page.locator('#object-save-form [name="name"]').fill("Freehand pawn");
    await page.locator('#object-save-form button.primary').click();
    await page.waitForFunction(()=>!!JSON.parse(sessionStorage.getItem("lab-object-design-v1")).id);
    const saved=await (await page.request.get(url+"/api/v1/design/documents/"+(await draft()).id)).json();
    assert.equal(saved.surface_strokes.length,3);
    if(process.env.VERIFY_FREEHAND_SLICE) {
      const sliced=page.waitForResponse(r=>r.url().endsWith("/design/slice"),{timeout:150000});
      await page.locator("#design-slice").click();
      const response=await sliced;assert.ok(response.ok(),response.ok()?"":await response.text());
      const bytes=await response.body(),size=bytes.readUInt32LE(0),meta=JSON.parse(bytes.subarray(4,4+size));
      const study={meta,paths:new Float32Array(Uint8Array.from(bytes.subarray(4+size)).buffer)};
      const {layerRoads}=await import("../../labstudio/static/slice-paint-lines.js");
      const tool=name=>meta.channels.find(c=>c.name===name)?.id;
      const roads=level=>layerRoads(study,level).list.filter(r=>r.valid && r.line.every(v=>Math.abs(v)<13));
      assert.ok(roads(0).some(r=>r.tool===tool("Scarlet Red") && r.line.some((v,i)=>i%2 && Math.abs(v-5)<.3)),"minimum-width first-layer line");
      const side=meta.layers.map((l,i)=>roads(i).some(r=>r.tool===tool("Lemon Yellow"))?l.z:0).filter(Boolean);
      assert.deepEqual(side,[1.2],"sidewall stripe belongs to one layer");
    }
  }));

test("freehand can stay on a named part and right-drag to another view", {timeout:60000}, () =>
  withStudio(async page=>{
    await page.locator("#object-library").click();
    await page.locator('[data-object="pocket-monster"]').click();
    await page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false && !document.querySelector("#design-status").textContent);
    const camera=page.locator(".design-camera select");
    await camera.selectOption("Front");
    await page.waitForFunction(()=>!document.querySelector('.camera-cube [data-face="Front"]').hidden);
    await page.getByRole("button",{name:"Shirt",exact:true}).click();
    await page.locator("#tool-brush").click();
    assert.equal(await page.locator("#freehand-part option:checked").textContent(),"Shirt");
    const box=await page.locator("#design-model").boundingBox();
    const scale=Math.min(.68*box.width/32.6,.83*box.height/39.7);
    const at=(x,z)=>[box.x+box.width/2+x*scale,box.y+box.height/2-(z-39.7/2)*scale];
    const strokes=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")).surface_strokes||[]);
    await page.mouse.click(...at(-4.75,31));assert.equal((await strokes()).length,0);
    await page.mouse.click(...at(0,12));const [dab]=await strokes();
    assert.equal(dab.points.length,1);assert.equal(dab.part,+await page.locator("#freehand-part").inputValue());
    await page.waitForFunction(()=>!document.querySelector("#design-status").textContent);
    await page.locator("#freehand-part").selectOption("-1");
    await page.mouse.click(...at(-4.75,31));assert.equal((await strokes()).length,2);assert.equal((await strokes())[1].part,undefined);
    await page.mouse.move(...at(0,15));await page.mouse.down({button:"right"});
    await page.mouse.move(...at(3,15),{steps:4});await page.mouse.up({button:"right"});
    await page.waitForFunction(()=>document.querySelector(".design-camera select").value==="");
    assert.equal((await strokes()).length,2);
  }));

test("swatch rail replaces a filament across bands and edits shared or individual pattern placements", {timeout:120000}, () =>
  withStudio(async (page, url) => {
    await page.setViewportSize({width:1196, height:1090});
    const all = await (await page.request.get(url + "/api/v1/filaments")).json();
    const pla = all.filter(f => f.material?.startsWith("PLA"));
    const pink = pla.find(f => /pink/i.test(f.name));
    const blue = pla.find(f => /blue/i.test(f.name));
    assert.ok(pink && blue, "fixture needs distinct pink and blue filaments");
    const accents = pla.filter(f => f.id !== pink.id && f.id !== blue.id).slice(0,4);
    assert.equal(accents.length,4);
    const key = "study-herringbone";
    const region = (ink, pattern = "") => ({filament:ink.id, surface:"", pattern});
    const design = {
      name:"Swatch rail study", form:"pawn", height:24, width:18, waist:100, layer:0.2,
      cuts:[8,16], sectors:1, band_sectors:[1,1,5], rotation:0,
      regions:[region(pink,key), region(pink,key), region(pink), region(blue),
        region(accents[1]), region(accents[2]), region(accents[3])],
      pattern_specs:{[key]:{name:"Herringbone", shape:"cylinder", layer:0.2, phase:0,
        rows:[[0,0,1,1],[0,1,1,0],[1,1,0,0],[0,1,1,0]],
        palette:[pink.id,accents[0].id], repeats:1, stretch:1}},
    };
    const storageKey = "lab-object-design-v1";
    // Seed only this Playwright tab. Never add a fixture to the running studio's library.
    await page.waitForSelector("#design-title");
    await page.evaluate(([k,doc]) => {
      sessionStorage.setItem(k,JSON.stringify(doc));
      sessionStorage.setItem(k + "-dirty","true");
    },[storageKey,design]);
    await page.reload();
    const ready = () => page.waitForFunction(() =>
      document.querySelector("#design-title")?.textContent === "Swatch rail study" &&
      document.querySelector(".design-camera select")?.disabled === false &&
      document.querySelector("#design-status")?.textContent === "");
    await ready();
    const draft = () => page.evaluate(k => JSON.parse(sessionStorage.getItem(k)),storageKey);
    const rail = page.locator(".design-in-use");
    const chip = (kind, id) => rail.locator('[data-kind="' + kind + '"][data-key="' + id + '"]');
    const colors = rail.locator('[data-kind="filament"]');
    assert.equal(await colors.count(),6);
    assert.equal(await colors.evaluateAll(nodes => nodes.every(node => {
      const r = node.getBoundingClientRect();
      return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight &&
        document.elementFromPoint(r.left + r.width/2, r.top + r.height/2)?.closest("button") === node;
    })),true,"all six colors are visible and reachable");
    const menu = page.locator(".in-use-menu:popover-open");
    async function pick(select, filament) {
      await select.click();
      const row = menu.locator("#filament-color-options").getByRole("option",{name:filament.name,exact:true});
      assert.equal(await row.locator("i").evaluate(el => getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)"),true);
      await row.click();
      assert.equal(await select.inputValue(),String(filament.id));
    }
    const evidence = process.env.SWATCH_EVIDENCE_DIR;
    async function screenshot(filename) {
      if (!evidence) return;
      fs.mkdirSync(evidence,{recursive:true});
      await page.screenshot({path:path.join(evidence,filename)});
    }
    await chip("filament",pink.id).click();
    assert.deepEqual(await menu.locator("[data-target] span").allTextContents(),
      ["Band 1","Band 2","Band 3 · Sector 1"]);
    await screenshot("filament-swatch-assignments.png");
    await pick(menu.locator("#in-use-replacement"),blue);
    const apply = menu.getByRole("button",{name:"Apply to design"});
    const close = menu.getByRole("button",{name:"Close swatch editor"});
    await apply.click();
    await close.click();
    async function assertReplacement(ink) {
      const doc = await draft();
      assert.deepEqual(doc.pattern_specs[key].palette,[ink.id,accents[0].id]);
      assert.deepEqual(doc.regions.slice(0,2).map(r => r.pattern),[key,key]);
      assert.equal(doc.regions[2].filament,ink.id);
    }
    await assertReplacement(blue);
    assert.equal(await chip("filament",pink.id).count(),0);
    await page.locator("#design-undo").click();
    await assertReplacement(pink);
    await page.locator("#design-redo").click();
    await assertReplacement(blue);

    await chip("pattern",key).click();
    await pick(menu.locator('[data-pattern-ink="1"]'),accents[1]);
    await menu.locator('[name="repeats"]').fill("3");
    await menu.locator('[name="stretch"]').fill("2");
    await apply.click();
    await close.click();
    const shared = await draft();
    assert.deepEqual(shared.pattern_specs[key].palette,[blue.id,accents[1].id]);
    assert.equal(shared.pattern_specs[key].repeats,3);
    assert.equal(shared.pattern_specs[key].stretch,2);
    await page.locator("#design-undo").click();
    const reverted = await draft();
    assert.deepEqual(reverted.pattern_specs[key].palette,[blue.id,accents[0].id]);
    assert.equal(reverted.pattern_specs[key].repeats,1);
    assert.equal(reverted.pattern_specs[key].stretch,1);
    await page.locator("#design-redo").click();
    await ready();
    await chip("pattern",key).click();
    await screenshot("pattern-swatch-editor.png");
    await menu.locator("[data-target]").filter({hasText:"Band 1"}).click();
    assert.equal(await page.locator("#design-band").inputValue(),"0");
    await page.locator('[data-ink="1"]').selectOption(String(accents[2].id));
    await ready();
    const local = await draft();
    const firstBand = local.regions[0].pattern;
    assert.notEqual(firstBand,key);
    assert.equal(local.regions[1].pattern,key);
    assert.deepEqual(local.pattern_specs[firstBand].palette,[blue.id,accents[2].id]);
    assert.deepEqual(local.pattern_specs[key],shared.pattern_specs[key]);
    await page.locator("#design-undo").click();
    assert.deepEqual((await draft()).regions.slice(0,2).map(r => r.pattern),[key,key]);

    await chip("surface","").click();
    assert.equal(await menu.locator("[data-target]").count(),design.regions.length);
    const finish = menu.locator("#in-use-replacement");
    const selectedFinish = await finish.selectOption({label:"Smooth Show Face"});
    await apply.click();
    await close.click();
    assert.ok((await draft()).regions.every(r => r.surface === selectedFinish[0]));
    await page.locator("#design-undo").click();
    assert.ok((await draft()).regions.every(r => r.surface === ""));
  }));

test("Paint selects an existing surface stroke from the inspector or canvas and recolors only that stroke", {timeout:90000}, () =>
  withStudio(async (page,url) => {
    await page.setViewportSize({width:1196,height:1090});
    await page.locator("#object-library").click();
    await page.locator('[data-object="pawn"]').click();
    const ready = () => page.waitForFunction(() =>
      document.querySelector(".design-camera select")?.disabled === false &&
      document.querySelector("#design-status")?.textContent === "");
    const draft = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    await ready();
    await page.locator("#region-filament").selectOption({label:"Ice Blue · ELEGOO · PLA"});
    await ready();
    await page.locator("#tool-brush").click();
    const camera = page.locator(".design-camera select");
    await camera.selectOption("Bottom");
    await page.waitForFunction(() => document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length === 1 &&
      document.querySelector('.camera-cube [data-face="Bottom"]')?.hidden === false);
    const brush = page.locator("#freehand-filament");
    await brush.selectOption({label:"Scarlet Red"});
    const red = Number(await brush.inputValue());
    await page.locator("#freehand-width").fill("1");
    await page.locator("#freehand-width").press("Tab");
    const {width,height} = await draft(), box = await page.locator("#design-model").boundingBox();
    const scale = Math.min(.68*box.width/width,.83*box.height/Math.max(height,.85*width));
    const at = (x,y) => [box.x+box.width/2+x*scale,box.y+box.height/2+y*scale];
    async function draw(points) {
      await page.mouse.move(...at(...points[0]));
      await page.mouse.down();
      for (const p of points.slice(1)) await page.mouse.move(...at(...p),{steps:4});
      await page.mouse.up();
      await ready();
    }
    await draw([[-6,-2],[-3,-5],[0,-2],[3,-5],[6,-2]]);
    await draw([[-6,2],[-3,4],[0,4],[3,4],[6,2]]);
    const originals = (await draft()).surface_strokes;
    assert.equal(originals.length,2);
    assert.ok(originals.every(s=>s.filament===red && s.points.every(p=>p[2]<.0001 && p[5]<-.99)));
    const row = id => page.locator('[data-stroke-id="'+id+'"]');
    const editor = page.locator("#freehand-stroke-filament");
    await row(originals[1].id).click();
    assert.equal(await row(originals[1].id).getAttribute("aria-pressed"),"true");
    assert.equal(await editor.inputValue(),String(red));
    async function strokePixels(x,y) {
      const [sx,sy]=at(x,y);
      return page.screenshot({clip:{x:Math.round(sx)-1,y:Math.round(sy)-1,width:3,height:3}});
    }
    const beforeSelected=await strokePixels(0,4), beforeOther=await strokePixels(0,-2);
    const rebuilds=[];
    page.on("request",request=>{
      if(request.url().endsWith("/design/preview"))rebuilds.push(request.url());
    });
    await editor.click();
    const orangeOption = page.locator(".color-options").getByRole("option",{name:"Pumpkin Orange",exact:true});
    await orangeOption.click();
    const orange = Number(await editor.inputValue());
    assert.ok(orange>0 && orange!==red);
    await ready();
    const recolored = [originals[0],{...originals[1],filament:orange}];
    assert.deepEqual((await draft()).surface_strokes,recolored);
    assert.notDeepEqual(await strokePixels(0,4),beforeSelected,"the selected mark changes color on the canvas");
    assert.deepEqual(await strokePixels(0,-2),beforeOther,"the neighboring mark keeps its color");
    await page.locator("#design-undo").click();
    await ready();
    assert.deepEqual((await draft()).surface_strokes,originals);
    assert.deepEqual(await strokePixels(0,4),beforeSelected,"undo restores the rendered filament");
    await page.locator("#design-redo").click();
    await ready();
    assert.deepEqual((await draft()).surface_strokes,recolored);
    assert.deepEqual(rebuilds,[],"recoloring existing stroke geometry does not reslice the model");
    assert.equal(await camera.inputValue(),"Bottom");
    await page.locator("#freehand-ink").click();
    await page.mouse.click(...at(0,-2));
    assert.equal(await row(originals[0].id).getAttribute("aria-pressed"),"true");
    assert.equal(await editor.inputValue(),String(red));
    assert.deepEqual((await draft()).surface_strokes,recolored,"picking adds no paint");
    if (process.env.STROKE_EVIDENCE_DIR) {
      fs.mkdirSync(process.env.STROKE_EVIDENCE_DIR,{recursive:true});
      await page.mouse.move(10,10);
      await page.screenshot({path:path.join(process.env.STROKE_EVIDENCE_DIR,"surface-stroke-selection.png")});
    }
    await page.locator("#freehand-ink").click();
    await draw([[0,-2],[0,1]]);
    const final = (await draft()).surface_strokes;
    assert.equal(final.length,3,"dragging from an existing mark can paint over it");
    assert.deepEqual(final.slice(0,2),recolored);
    assert.equal(final[2].filament,red);
    if (!process.env.MASK_STUDIO_URL) {
      await page.locator("#design-save").click();
      await page.locator('#object-save-form [name="name"]').fill("Recolored surface strokes");
      await page.locator('#object-save-form button.primary').click();
      await page.waitForFunction(()=>!!JSON.parse(sessionStorage.getItem("lab-object-design-v1")).id);
      const saved = await (await page.request.get(url+"/api/v1/design/documents/"+(await draft()).id)).json();
      assert.deepEqual(saved.surface_strokes.map(s=>[s.id,s.filament]),final.map(s=>[s.id,s.filament]));
    }
    await page.reload();
    await ready();
    await page.locator("#tool-brush").click();
    await row(originals[1].id).click();
    assert.equal(await editor.inputValue(),String(orange));
    await page.locator("#tool-select").click();
    await camera.selectOption("Bottom");
    await page.waitForFunction(()=>document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length===1 &&
      document.querySelector('.camera-cube [data-face="Bottom"]')?.hidden===false);
    await page.mouse.click(...at(0,4));
    assert.equal(await editor.inputValue(),String(orange),"Select opens the same stroke editor");
    await page.locator('.design-in-use [data-kind="filament"][data-key="'+orange+'"]').click();
    await page.locator(".in-use-menu [data-target]").filter({hasText:"Surface stroke 2"}).click();
    assert.equal(await row(originals[1].id).getAttribute("aria-pressed"),"true","the swatch usage opens the same stroke");
  }));

test("custom stamp grid and SVG lettering can be placed and reused", {timeout:140000}, () =>
  withStudio(async (page) => {
    await page.click("#object-library");
    await page.click("[data-object='espresso-cup']");
    await page.getByLabel("Camera view").selectOption("Front");
    await page.click("#stamp-add");
    await page.click("#stamp-create");
    const form = page.locator(".stamp-designer");
    await form.locator("input[name=name]").fill("Drawn corner");
    const grid = form.locator("canvas"), box = await grid.boundingBox();
    const cell = (x,y) => [box.x+(x+.5)*box.width/16, box.y+(y+.5)*box.height/16];
    await page.mouse.move(...cell(4,3));
    await page.mouse.down();
    await page.mouse.move(...cell(4,10),{steps:5});
    await page.mouse.move(...cell(9,10),{steps:5});
    await page.mouse.up();
    await form.getByRole("button",{name:"Use stamp"}).click();
    await page.waitForFunction(() => document.querySelector("#stamp-name")?.value === "Drawn corner");
    await page.click("#stamp-import");
    await form.locator("input[type=file]").setInputFiles({
      name:"BO.svg", mimeType:"image/svg+xml",
      buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 170 100"><text x="0" y="83" font-size="94" font-family="sans-serif" font-weight="bold">BO</text></svg>'),
    });
    await form.getByRole("button",{name:"Use stamp"}).click();
    await page.waitForFunction(() => document.querySelector("#stamp-name")?.value === "BO");
    assert.equal((await page.locator('.stamp-entry[aria-pressed=true] path').getAttribute('d')).match(/M/g).length,5);
    const stage = page.locator("#design-model"), size = await stage.boundingBox();
    await stage.click({position:{x:size.width*.57,y:size.height*.52}});
    await page.fill("#stamp-size","8");
    await page.click("#stamp-apply");
    await page.waitForFunction(()=>!document.querySelector("#stamp-form") || document.querySelector(".stamp-error")?.textContent,{},{timeout:90000});
    const stamp = await page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")).stamps[0]);
    assert.equal(stamp.shape,"custom");
    assert.equal(stamp.contours.length,5);
    await page.reload();
    await page.click("#stamp-add");
    await page.getByRole("button",{name:"Drawn corner",exact:true}).click();
    assert.equal(await page.locator("#stamp-name").inputValue(),"Drawn corner");
    await page.click("#stamp-create");
    await form.getByRole("button",{name:"Cancel"}).click();
    assert.equal(await page.locator("#stamp-name").inputValue(),"Drawn corner");
  })
);

test("import the LAB blob logo as a reusable stamp", {timeout:120000}, () =>
  withStudio(async (page,url) => {
    await page.click("#object-library");
    await page.click("[data-object='espresso-cup']");
    await page.getByLabel("Camera view").selectOption("Front");
    await page.click("#stamp-add");
    await page.click("#stamp-import");
    const form = page.locator(".stamp-designer");
    await form.locator("input[type=file]").setInputFiles(process.env.LAB_BLOB_SVG || path.resolve(__dirname,"../../labstudio/static/lab-seal.svg"));
    await form.locator(".stamp-art-preview svg").waitFor();
    await form.locator("input[name=name]").fill("LAB blob");
    await form.getByRole("button",{name:"Use stamp"}).click();
    await page.waitForFunction(() => document.querySelector("#stamp-name")?.value === "LAB blob");
    const shelf = await (await page.request.get(url+"/api/v1/design/stamp-shapes")).json();
    const logo = shelf.items.find(s => s.name === "LAB blob");
    assert.equal(logo.source,"lab-seal.svg");
    assert.equal(logo.contours.length,1);
    assert.ok(logo.contours[0].length>16);
    await page.fill("#stamp-size","12");
    const color=await page.locator("#stamp-filament option").nth(2).getAttribute("value");
    await page.selectOption("#stamp-filament",color);
    const stage=page.locator("#design-model"), box=await stage.boundingBox();
    await stage.click({position:{x:box.width*.49,y:box.height*.51}});
    await page.click("#stamp-apply");
    await page.waitForFunction(()=>!document.querySelector("#stamp-form") || document.querySelector(".stamp-error")?.textContent,{},{timeout:90000});
    const doc=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    assert.deepEqual(doc.stamps[0].contours,logo.contours);
    if(process.env.STAMP_SHOTS) {
      const artDir=process.env.STAMP_SHOTS;
      fs.mkdirSync(artDir,{recursive:true});
      await page.locator("[data-stamp-index='0']").click();
      await page.screenshot({path:path.join(artDir,"LAB-blob-stamp.png")});
    }
  })
);

test("background drags orbit and surface drags edit in Paint, Lasso, Fill and Stamp", {timeout:120000}, () =>
  withStudio(async page => {
    await page.click("#object-library");
    await page.click("[data-object='pawn']");
    const camera = page.locator(".design-camera select");
    const ready = () => page.waitForFunction(() =>
      document.querySelector(".design-camera select")?.disabled === false &&
      document.querySelector("#design-status")?.textContent === "");
    await ready();
    const box = await page.locator("#design-model").boundingBox();
    const point = (x,y) => [box.x+x*box.width, box.y+y*box.height];
    const middle = point(.5,.5), background = point(.10,.52);
    async function drag(points, button="left") {
      await page.mouse.move(...points[0]);
      await page.mouse.down({button});
      for (const xy of points.slice(1)) await page.mouse.move(...xy,{steps:5});
      await page.mouse.up({button});
    }
    async function snap(name) {
      await camera.selectOption(name);
      await page.waitForFunction(n => document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length === 1 &&
        document.querySelector('.camera-cube [data-face="'+n+'"]')?.hidden === false, name);
      await page.waitForFunction(() => !document.querySelector('.mask-stage canvas[aria-busy="true"]'));
    }
    async function orbit(points, button) {
      const orientation = () => page.locator(".camera-cube [data-face]:visible").evaluateAll(faces =>
        faces.map(face => [face.dataset.face, face.style.transform]));
      const before = await orientation();
      await drag(points,button);
      await page.waitForFunction(() => document.querySelector(".design-camera select").value === "");
      assert.notDeepEqual(await orientation(),before);
    }
    const strokeCount = () => page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("lab-object-design-v1")).surface_strokes?.length || 0);
    await page.click("#tool-brush");
    await snap("Bottom");
    await orbit([background,middle]);
    assert.equal(await strokeCount(),0,"orbit crossing onto the base must not paint");
    await snap("Bottom");
    await drag([middle,background]);
    await page.waitForFunction(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")).surface_strokes?.length === 1);
    assert.equal(await camera.inputValue(),"Bottom","a brush stroke leaving the base keeps the camera steady");
    await ready();
    await page.click("#design-undo");
    await ready();
    assert.equal(await strokeCount(),0);

    // Face masks have their own hit raster over the same canvas and camera.
    await page.click("#freehand-faces");
    await page.waitForSelector('.mask-stage canvas[aria-busy="false"]');
    const faceCount = async () => Number((await page.locator(".mask-count").innerText()).replaceAll(",","").match(/\d+/)[0]);
    for (const tool of ["brush","lasso","fill"]) {
      if (tool === "brush") await page.locator('[data-tool="brush"]').click();
      else await page.click("#tool-"+tool);
      await snap("Bottom");
      assert.equal(await faceCount(),0);
      await orbit([background,middle,point(.52,.56)]);
      assert.equal(await faceCount(),0,tool+" must not edit when starting outside the model");
      await snap("Bottom");
      await drag([middle,point(.55,.5),point(.55,.56),background]);
      await page.waitForFunction(() => parseInt(document.querySelector(".mask-count")?.textContent.replaceAll(",",""),10)>0);
      assert.equal(await camera.inputValue(),"Bottom");
      await page.click("#mask-undo");
    }
    await page.click("#mask-cancel");
    await page.click("#tool-stamp");
    await snap("Front");
    await page.mouse.click(...background);
    assert.equal(await page.locator("#stamp-apply").isDisabled(),true);
    assert.equal(await camera.inputValue(),"Front");
    await orbit([background,middle]);
    assert.equal(await page.locator("#stamp-apply").isDisabled(),true);
    await snap("Front");
    await drag([middle,background]);
    assert.equal(await page.locator("#stamp-apply").isDisabled(),true,"dropping in empty space cancels placement");
    assert.equal(await camera.inputValue(),"Front");
    await orbit([middle,point(.57,.54)],"right");
    assert.equal(await page.locator("#stamp-apply").isDisabled(),true);
    await snap("Front");
    await page.keyboard.down("Alt");
    try { await orbit([middle,point(.57,.54)]); } finally { await page.keyboard.up("Alt"); }
    assert.equal(await page.locator("#stamp-apply").isDisabled(),true);
    await snap("Front");
    await drag([middle,point(.5,.66)]);
    assert.equal(await camera.inputValue(),"Front");
    assert.equal(await page.locator("#stamp-apply").isEnabled(),true);
    const z = Number((await page.locator("#stamp-instruction").innerText()).match(/Z ([\d.]+)/)[1]);
    assert.ok(z<20 && z>5,"a dragged stamp lands on the lower pawn at release, Z="+z);
  })
);

test("a stamp placement pass saves, edits and undoes several impressions as one group", {timeout:120000}, () =>
  withStudio(async (page,url) => {
    await page.click("#object-library");
    await page.click("[data-object='espresso-cup']");
    const stage = page.locator("#design-model");
    const camera = page.getByLabel("Camera view");
    const recipe = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    const ready = () => page.waitForFunction(() =>
      !document.querySelector(".design-camera select")?.disabled && document.querySelector("#design-status")?.textContent==="");
    async function snap(name) {
      await camera.selectOption(name);
      await page.waitForFunction(n => document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length===1 &&
        document.querySelector('.camera-cube [data-face="'+n+'"]')?.hidden===false, name);
    }
    async function place(x,y) {
      const box = await stage.boundingBox();
      await stage.click({position:{x:x*box.width,y:y*box.height}});
    }
    async function apply() {
      await page.click("#stamp-apply");
      await page.waitForFunction(() => !document.querySelector("#stamp-form") || !!document.querySelector(".stamp-error")?.textContent,
        undefined, {timeout:60000});
      assert.deepEqual(await page.locator(".stamp-error").allTextContents(),[]);
      await ready();
    }
    const choices = page.locator("#stamp-placement option");
    await ready();
    await snap("Front");
    await page.click("#tool-stamp");
    await page.fill("#stamp-size","4");
    await page.fill("#stamp-name","Constellation");
    await place(.43,.48);
    await place(.55,.55);
    assert.equal(await choices.count(),2);
    assert.equal((await recipe()).stamps?.length||0,0);

    const box = await stage.boundingBox();
    await page.mouse.move(box.x+box.width*.06,box.y+box.height*.52);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.5,box.y+box.height*.52,{steps:6});
    await page.mouse.up();
    assert.equal(await camera.inputValue(),"");
    assert.equal(await choices.count(),2);
    await snap("Rear");
    await place(.44,.48);
    await place(.56,.54);
    assert.equal(await choices.count(),4);
    if(process.env.STAMP_SHOTS) {
      await page.locator("#stamp-placement").scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(process.env.STAMP_SHOTS,"stamp-placement-pass.png")});
    }
    await apply();

    const [original] = (await recipe()).stamps;
    assert.equal((await recipe()).stamps.length,1);
    assert.equal(original.placements.length,4);
    assert.equal(original.name,"Constellation");
    assert.ok(original.placements[0].normal[1]<-.5 && original.placements[2].normal[1]>.5);
    await page.click("#design-undo");
    await ready();
    assert.equal((await recipe()).stamps?.length||0,0);
    await page.click("#design-redo");
    await ready();
    assert.deepEqual((await recipe()).stamps,[original]);

    await page.click('[data-stamp-index="0"]');
    await snap("Front");
    await page.selectOption("#stamp-placement","1");
    await page.click("#stamp-move");
    await place(.48,.36);
    await page.selectOption("#stamp-placement","2");
    await page.click("#stamp-delete-placement");
    await page.click('[data-stamp-shape="heart"]');
    await page.fill("#stamp-depth","0.45");
    assert.equal(await choices.count(),3);
    assert.deepEqual((await recipe()).stamps,[original],"editing the draft must leave the committed group intact");
    await apply();
    const [edited] = (await recipe()).stamps;
    assert.equal(edited.id,original.id);
    assert.equal(edited.shape,"heart");
    assert.equal(edited.depth,.45);
    assert.equal(edited.placements.length,3);
    assert.deepEqual(edited.placements[0],original.placements[0]);
    assert.notDeepEqual(edited.placements[1].anchor,original.placements[1].anchor);
    assert.deepEqual(edited.placements[2],original.placements[3]);
    await page.click("#design-undo");
    await ready();
    assert.deepEqual((await recipe()).stamps,[original],"one undo restores the moved, removed and restyled placements");
    await page.click("#design-redo");
    await ready();
    assert.deepEqual((await recipe()).stamps,[edited]);

    if(!process.env.MASK_STUDIO_URL) {
      await page.click("#design-save");
      await page.locator('#object-save-form [name="name"]').fill("Placement pass cup");
      await page.locator("#object-save-form .primary").click();
      await page.waitForFunction(() => !!JSON.parse(sessionStorage.getItem("lab-object-design-v1")).id);
      const response = await page.request.get(url+"/api/v1/design/documents/"+(await recipe()).id);
      assert.ok(response.ok());
      assert.deepEqual((await response.json()).stamps,[edited]);
    }
    await page.reload();
    await ready();
    await page.click('[data-stamp-index="0"]');
    assert.equal(await choices.count(),3);
    assert.equal(await page.locator("#stamp-name").inputValue(),"Constellation");
  })
);
