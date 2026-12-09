// Set MASK_STUDIO_URL for an existing disposable demo, or run against a temporary studio.
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const { chromium } = require("playwright");

test("paint, refine and reopen a shirt and eyes on the fused monster", {timeout:180000}, async () => {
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
    await page.getByRole("button",{name:"Reference forms",exact:true}).click();
    await page.locator('[data-object="fused-monster"]').click();
    const view=page.locator(".design-camera select");
    await page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false && !document.querySelector("#design-status").textContent);
    await view.selectOption("Front");
    await page.waitForFunction(()=>document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length===1 && !document.querySelector('.camera-cube [data-face="Front"]').hidden);
    const stage=page.locator("#design-model");
    async function clickPoint(target,x,z,painter=false) {
      // A saved relief can still be rebuilding behind the painter. A canvas
      // pick uses the committed mesh, and an open modal owns pointer events.
      if (!painter) {
        await page.locator("dialog.surface-mask-editor").waitFor({state:"detached"});
        await page.waitForFunction(()=>document.querySelector("#design-status")?.textContent==="");
      }
      const {width,height}=await target.boundingBox();
      const scale=painter ? .83*Math.min(width/32.6,height/39.7):Math.min(.68*width/32.6,.83*height/39.7);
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
      await overlay.focus();for(let step=0;step<count;step++)await overlay.press("ArrowLeft");
      await page.waitForFunction(n=>+document.querySelector(".mask-stage canvas").dataset.frame>=n,Number(frame)+count);
    }
    await orbitLeft(17);
    await checkPoints([[-4.75,31,"Head"],[4.75,28.2,"Head"],[0,12,"Shirt"],[-5,3.5,"Right foot"],[5,3.5,"Left foot"]]);
    const rearFrame=Number(await raster.getAttribute("data-frame"));
    await overlay.press("Home");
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
      const c=document.querySelector(".mask-stage canvas"), {width:w,height:h}=c;
      const pixels=c.getContext("2d").getImageData(0,0,w,h).data;
      const visible=[];
      for(let i=0;i<pixels.length;i+=4)if(pixels[i+3])visible.push(i/4);
      if(!visible.length||visible.length>w*h*.10)return false;
      const i=visible[Math.floor(visible.length/2)], b=c.getBoundingClientRect();
      return [b.x+(i%w)*b.width/w,b.y+Math.floor(i/w)*b.height/h];
    }).then(h=>h.jsonValue());
    await page.locator("[data-tool=brush]").click();
    await page.locator("#mask-erase").click();
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+3,y);await page.mouse.up();
    assert.notEqual(await page.locator(".mask-count").textContent(),faceCount);
    await page.locator("#mask-undo").click();assert.equal(await page.locator(".mask-count").textContent(),faceCount);
    await page.locator("[data-tool=lasso]").click();
    await page.mouse.move(x,y-5);await page.mouse.down();await page.mouse.move(x+9,y+3);await page.mouse.move(x-5,y+6);await page.mouse.up();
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
    await page.reload();await page.getByRole("button",{name:"Paint surface",exact:true}).click();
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
      await clickPoint(stage,x,z);await page.locator("dialog[open] #mask-selected").waitFor();assert.equal(await selection.textContent(),label);
      await page.locator("#mask-cancel").click();
      await page.locator("dialog.surface-mask-editor").waitFor({state:"detached"});
    }
    if(dir) {
      await fs.promises.writeFile(path.join(dir,"fused-monster-recipe.json"),JSON.stringify(saved));
      console.log("Verified saved mask design",saved.id,"shirt filament",palette[1][1],"eye filament",palette[0][1]);
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();lines?.close();
    if(host && host.exitCode===null){host.kill("SIGINT");await once(host,"exit");}
  }
});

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
