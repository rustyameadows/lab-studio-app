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
      host=spawn("python3", ["-u","-c","from labstudio.demo import serve_demo; serve_demo(0)"],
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
    await page.getByRole("button",{name:"Paint surface",exact:true}).click();
    await page.getByRole("button",{name:"Preview suggestions"}).click();
    await page.getByRole("button",{name:"Use groups"}).click();
    const select=page.locator("#mask-selected"), name=page.locator("#mask-name");
    await select.selectOption({label:"Shirt"});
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
    await page.locator("#mask-cancel").click();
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
