// Runs the Linux editor against the installed Bambu Studio CLI and a disposable host.
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const test = require("node:test");
const { chromium } = require("playwright");

test("edit a saved design, slice it, change receiver quantities and download the verified mixed plate", {timeout: 180000}, async () => {
  const host = spawn("python3", ["-u", "-c",
    "from labstudio.demo import serve_demo\ntry: serve_demo(0)\nexcept KeyboardInterrupt: pass"],
    {cwd: path.resolve(__dirname, "../.."), stdio: ["ignore", "pipe", "inherit"]});
  const lines = createInterface({input: host.stdout});
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "studio-ui-reclaim-"));
  let browser;
  try {
    const [line] = await Promise.race([once(lines, "line"), once(host, "exit").then(() => { throw Error("Studio exited"); })]);
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({executablePath: process.env.CHROMIUM_EXECUTABLE_PATH});
    const page = await browser.newPage({viewport:{width:1360, height:900}, acceptDownloads:true});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", r => {
      const address = new URL(r.request().url());
      return address.origin === url || ["data:", "blob:"].includes(address.protocol) ? r.continue() : r.abort();
    });
    const get = async route => (await page.request.get(url + "/api/v1/" + route)).json();
    const [a,b] = (await get("filaments")).filter(f => f.material === "PLA");
    async function seed(name, form, width, colors) {
      const response = await page.request.post(url + "/api/v1/design/documents", {data:{
        name, form, width, height:5, sectors:colors.length, regions:colors.map(f => ({filament:f.id})),
      }});
      assert.equal(response.status(),201);
      return response.json();
    }
    const original = await seed("Two-tone tile", "cube", 22, [a,b]);
    const disk = await seed("Round counter", "cylinder", 8, [a]);
    const cube = await seed("Square counter", "cube", 8, [b]);
    await page.goto(url + "/#objects/designs");
    await page.locator("#main").getByText(original.name,{exact:true}).click();
    await page.locator("#form-width").fill("24");
    await page.locator("#form-width").press("Enter");
    await page.locator("#design-save").click();
    await page.locator("#object-save-form .primary").click();
    await page.locator("#object-save-form").waitFor({state:"hidden"});
    const saved = await get("design/documents/" + original.id);
    assert.equal(saved.width,24);
    const endpoint = (step) => page.waitForResponse(r => r.url() === url + "/api/v1/design/" + step);
    const slice = endpoint("slice");
    await page.locator("#design-slice").click();
    const response = await slice;
    assert.ok(response.ok(), await response.statusText());
    assert.equal(response.request().postDataJSON().width,24);
    await page.locator(".show-roads").waitFor();
    await page.getByLabel("Single layer",{exact:true}).check();
    const matching = endpoint("clones/analyze");
    await page.locator(".clone-entry").click();
    assert.ok((await matching).ok());
    const dialog = page.locator("dialog.clone-studio");
    const next = dialog.locator(".cl-next");
    await dialog.locator("#cl-geometry").selectOption("custom");
    await dialog.locator("[data-object-key='0']").selectOption("design/" + disk.id);
    await dialog.locator("[data-add-object]").click();
    await dialog.locator("[data-object-key='1']").selectOption("design/" + cube.id);
    const qty = dialog.locator("[data-object-count='0']");
    await qty.fill("32");
    assert.equal(await next.isDisabled(),true);
    assert.match(await dialog.locator(".cl-status").innerText(), /32 receivers/);
    await qty.fill("2");
    const measured = endpoint("clones/analyze");
    await next.click();
    const plan = await (await measured).json();
    assert.equal(plan.receivers.length,3,JSON.stringify(plan));
    assert.ok(plan.available >= plan.totalCapacity && plan.slots.length === 3);
    await next.click();
    await dialog.getByRole("heading",{name:"Place the receivers"}).waitFor();
    await next.click();
    await dialog.locator("#cl-event").press("End");
    assert.equal(await dialog.locator("#cl-event").inputValue(),String(plan.events.length));
    await next.click();
    await dialog.getByRole("heading",{name:"Balance the material"}).waitFor();
    const verified = endpoint("clones/verify");
    await next.click();
    const result = await (await verified).json();
    assert.equal(result.completed,3,JSON.stringify(result));
    assert.equal(result.freshGrams,0);
    assert.ok(Math.abs(result.recovered + result.remaining - plan.available) < .05);
    const received = page.waitForEvent("download");
    await next.click();
    const download = await received;
    const dir = process.env.RECLAIM_UI_EVIDENCE || scratch;
    await fs.mkdir(dir,{recursive:true});
    const file = path.join(dir, "Two-tone-tile-with-counters.gcode.3mf");
    await download.saveAs(file);
    // Inspect the downloaded archive, not just the verification response.
    execFileSync("python3",["-c",[
      "from zipfile import ZipFile", "from hashlib import md5", "import sys,re",
      "z=ZipFile(sys.argv[1]); g=z.read('Metadata/plate_1.gcode')",
      "assert md5(g).hexdigest().upper().encode()==z.read('Metadata/plate_1.gcode.md5').strip().upper()",
      "assert set(re.findall(rb'^; LAB RECEIVER (\\d+)',g,re.M))=={b'1',b'2',b'3'}",
      "assert g.count(b'; LAB CLONE START')==g.count(b'; LAB CLONE END')>0",
    ].join("\n"),file]);
    await dialog.getByRole("button",{name:"Back to slice preview"}).click();
    await page.locator("#design-slice").click();
    await page.locator("#form-width").waitFor();
    assert.equal(await page.locator("#form-width").inputValue(),"24");
    assert.deepEqual(await get("design/documents/" + original.id),saved);
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    lines.close();
    if (host.exitCode === null && host.signalCode === null) {
      const exit = once(host,"exit");
      host.kill("SIGINT");
      await exit;
    }
    await fs.rm(scratch,{recursive:true,force:true});
  }
});
