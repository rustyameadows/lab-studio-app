const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {createHash} = require("node:crypto");
const {once} = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const {createInterface} = require("node:readline");
const test = require("node:test");
const {chromium} = require("playwright");

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const source = "lab-object-design-v1";
const draft = page => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), source);

async function sculptControls(page) {
  const pane = page.locator(".monster-sculpt");
  if (!await pane.evaluate(el => el.open)) await pane.locator("summary").click();
  return pane;
}

async function build(page, title) {
  await page.locator("[data-sculpt]").click();
  await page.waitForFunction(name => document.querySelector("#design-title")?.textContent === name, title);
  await page.waitForFunction(() => document.querySelector("#design-status")?.textContent === "",null,{timeout:120000});
}

async function save(page) {
  await page.locator("#design-save").click();
  const result = page.waitForResponse(response => response.request().method()==="POST" &&
    new URL(response.url()).pathname==="/api/v1/design/documents");
  await page.locator("#object-save-form .primary").click();
  const response = await result;
  assert.equal(response.ok(), true, await response.statusText());
  await page.locator("#object-save-form").waitFor({state:"hidden"});
  return response.json();
}

function assertSameStudy(saved, original) {
  for (const key of ["form","name","monster_shape","width","height","layer","regions"])
    assert.deepEqual(saved[key],original[key],saved.name+" "+key);
  for (const key of ["detail","topology","version"])
    assert.deepEqual(saved.surface_masks[key],original.surface_masks[key],saved.name+" "+key);
  const originalByName = new Map(original.surface_masks.regions.map(region => [region.name,region]));
  assert.equal(saved.surface_masks.regions.length,originalByName.size,saved.name);
  for (const region of saved.surface_masks.regions) {
    const reference=originalByName.get(region.name);
    assert.ok(reference,saved.name+" "+region.name);
    assert.equal(region.filament,reference.filament,saved.name+" filament on "+region.name);
    assert.equal(digest(region.ranges),digest(reference.ranges),saved.name+" faces on "+region.name);
  }
}

test("named monster markings survive a native save, a custom expression and undo", {timeout:600000}, async () => {
  let browser, host, lines;
  try {
    let url = process.env.MONSTER_STUDIO_TEST_URL;
    if (!url) {
      host = spawn("python3",["-u","-c","from labstudio.demo import serve_demo\ntry: serve_demo(0)\nexcept KeyboardInterrupt: pass"],
        {cwd:path.resolve(__dirname,"../.."),stdio:["ignore","pipe","inherit"]});
      lines=createInterface({input:host.stdout});
      const [message]=await Promise.race([once(lines,"line"),once(host,"exit").then(()=>{throw Error("Demo exited early");})]);
      url=message.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    }
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE_PATH,args:["--enable-unsafe-swiftshader"]});
    const page=await browser.newPage({viewport:{width:1280,height:880}});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/*",route=>{
      const address=route.request().url();
      return address.startsWith(url+"/") || address.startsWith("data:") ? route.continue() : route.abort();
    });
    const account=await(await page.request.get(url+"/api/v1/assistance/status")).json();
    assert.equal(account.account_exists,false);
    await page.goto(url+"/#design");
    await page.getByRole("button",{name:"Reference forms",exact:true}).click();
    await page.locator('[data-object="fused-monster"]').click();
    const dir=process.env.MONSTER_STUDIO_RECIPES;
    const names=dir ? (await fs.readdir(dir)).filter(file=>/^[A-Za-z]+\.json$/.test(file)).map(file=>file.slice(0,-5)) : ["Miso"];
    await sculptControls(page);
    const options=await page.locator("#monster-study option").allTextContents();
    assert.equal(options.length,16);
    if (dir) assert.deepEqual([...options.slice(1)].sort(),[...names].sort());
    for (const name of names) {
      await sculptControls(page);
      await page.locator("#monster-study").selectOption({label:name});
      await build(page,name);
      const saved=await save(page);
      if (dir) {
        const original=JSON.parse(await fs.readFile(path.join(dir,name+".json"),"utf8"));
        assertSameStudy(saved,original);
        console.log(name,saved.monster_shape,saved.surface_masks.regions.length+" original region assignments verified");
      }
      if (name!=="Miso") continue;
      const regions=saved.surface_masks.regions;
      const mark=regions.find(region=>region.name==="Freckles");
      assert.ok(mark);
      assert.equal(digest(mark.ranges),"21e14d77b5fd4c3ec6fedf1483612818cc938665ac7f5b74be6da65811139c90");
      assert.equal(mark.filament,regions.find(region=>region.name==="Left cheek").filament);
      const previous=await draft(page);
      await sculptControls(page);
      await page.locator("#monster-study").selectOption({label:"Miso"});
      await page.getByRole("combobox", {name:/^Expression\b/}).selectOption("wink");
      assert.equal(await page.locator("#monster-study option:checked").innerText(),"Custom");
      assert.deepEqual(await draft(page),previous);
      await build(page,"Dumpling Bear Wink");
      const variant=await draft(page);
      assert.equal(variant.monster_shape,"dumpling-bear-wink");
      assert.equal(variant.id,undefined);
      assert.equal(variant.surface_masks.regions.some(r=>r.name==="Freckles"),false);
      await page.locator("#design-undo").click();
      await page.waitForFunction(()=>document.querySelector("#design-title")?.textContent==="Miso");
      assert.deepEqual(await draft(page),previous);
      const stored=await(await page.request.get(url+"/api/v1/design/documents/"+saved.id)).json();
      assert.deepEqual(stored,saved);
    }
    assert.equal((await(await page.request.get(url+"/api/v1/assistance/status")).json()).account_exists,false);
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    lines?.close();
    if(host && host.exitCode===null && host.signalCode===null){
      const closed=once(host,"exit");host.kill("SIGINT");await closed;
    }
  }
});
