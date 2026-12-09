// Run with node --test tests/browser/demo-workspaces.cjs and Playwright installed.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const { createInterface } = require("node:readline");
const test = require("node:test");
const { chromium } = require("playwright");

async function withDemo(run) {
  const host = spawn("python3", ["-u", "-c", "from labstudio.demo import serve_demo\ntry: serve_demo(0)\nexcept KeyboardInterrupt: pass"], {
    cwd: path.resolve(__dirname, "../.."),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: host.stdout });
  let browser;
  try {
    const [message] = await Promise.race([
      once(lines, "line"),
      once(host, "exit").then(() => { throw new Error("Demo exited before startup"); }),
    ]);
    const url = message.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await run(page, url);
  } finally {
    await browser?.close();
    lines.close();
    host.kill("SIGINT");
    if (host.exitCode === null && host.signalCode === null) await once(host, "exit");
  }
}

test("a demo visitor can compare shapes, keep a style draft and work through the queue", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#bench");
    const style = page.getByRole("button", { name: "Swatch style", exact: true });
    const compare = page.getByRole("button", { name: "Print comparison", exact: true });
    await style.waitFor();
    assert.equal(await compare.count(), 0);
    await style.click();
    await page.getByRole("radio", { name: /Tile/ }).check();
    await page.getByLabel("Brand", { exact: true }).check();
    await page.getByLabel("Color name", { exact: true }).check();
    await page.getByLabel("Show stand").check();
    await compare.click();
    await page.getByLabel("Capsule", { exact: true }).uncheck();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await page.evaluate(() => document.activeElement.id), "style-compare");
    assert.ok(await page.getByRole("radio", { name: /Tile/ }).isChecked());
    for (const label of ["Brand", "Color name", "Show stand"]) {
      assert.ok(await page.getByLabel(label, { exact: true }).isChecked());
    }
    await page.getByRole("button", { name: "Save swatch style" }).click();
    await page.getByRole("heading", { name: "Tile", exact: true }).waitFor();
    await page.getByRole("button", { name: "Mark printed" }).click();
    await page.getByRole("heading", { name: /Printed 5/ }).waitFor();
    const rows = page.locator(".queue-row");
    assert.equal(await rows.count(), 12);
    assert.equal(await page.locator(".queue-rows").evaluate(el => el.scrollHeight > el.clientHeight), false);
    assert.equal((await (await page.request.get(url + "/api/v1/slicer")).json()).name, null);
  })
);

test("a raised-text filament follows the swatch style into the bench and comparison plate", () =>
  withDemo(async (page, url) => {
    const rows = await (await page.request.get(url + "/api/v1/filaments")).json();
    const black = rows.find(row => row.name === "Black");
    await page.goto(url + "/#bench");
    await page.getByRole("button", { name: "Swatch style" }).click();
    const choice = page.getByLabel("Text filament");
    assert.equal(await choice.inputValue(), "same");
    await page.getByLabel("Filament ID", { exact: true }).uncheck();
    assert.equal(await choice.isVisible(), false);
    await page.getByLabel("Color name", { exact: true }).check();
    await choice.selectOption(String(black.id));
    await page.getByLabel("Show stand").check();
    await page.getByRole("button", { name: "Print comparison" }).click();
    const request = page.waitForRequest(r => r.url().endsWith("/exports/comparison"));
    await page.getByRole("button", { name: "Download 3MF" }).click();
    const compared = (await request).postDataJSON();
    assert.equal(compared.text_filament, black.id);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await choice.inputValue(), String(black.id));
    await page.getByRole("button", { name: "Save swatch style" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.reload();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download 3MF", exact: true }).click(),
    ]);
    assert.ok(download.suggestedFilename().endsWith("-medallion" + (compared.standard_machine ? "-" + compared.standard_machine : "") + ".3mf"));
  })
);

test("library swatches and printer portraits rotate in their cards and still open on click", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width: 1084, height: 1095});
    for (const name of ["Fine Bump", "P1S", "P2S"]) {
      const device = name !== "Fine Bump";
      const hash = device ? "#devices" : "#surfaces";
      await page.goto(url + "/" + hash);
      const card = page.getByRole(device ? "button" : "link", {name: new RegExp(name)});
      const canvas = card.locator("canvas");
      await canvas.scrollIntoViewIfNeeded();
      await page.waitForFunction(el => el.width !== 300 || el.height !== 150, await canvas.elementHandle());
      const pixels = () => canvas.evaluate(async el => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return el.toDataURL();
      });
      const initial = await pixels();
      const box = await canvas.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 78, y + 24, {steps: 6});
      await page.mouse.up();
      assert.equal(new URL(page.url()).hash, hash);
      assert.equal(await page.getByRole("dialog").count(), 0);
      assert.ok(initial !== await pixels(), name + " rotated on drag");
      await card.press("Home");
      assert.ok(initial === await pixels(), name + " reset to its opening pose");
      await card.press("ArrowRight");
      assert.ok(initial !== await pixels(), name + " rotated with the keyboard");
      await canvas.click();
      if (device) {
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("heading", {name: "Specifications"}).waitFor();
        await dialog.getByRole("button", {name: "Close"}).click();
        await card.press("Enter");
        await dialog.getByRole("heading", {name: "Specifications"}).waitFor();
        await dialog.getByRole("button", {name: "Close"}).click();
      } else {
        await page.getByRole("heading", {name: "Print recipe"}).waitFor();
      }
    }
  })
);

test("touch visitors can scroll past a swatch, turn it horizontally and tap it open", () =>
  withDemo(async (desktop, url) => {
    const page = await desktop.context().browser().newPage({
      hasTouch: true, isMobile: true, viewport: {width: 390, height: 600},
    });
    const input = await page.context().newCDPSession(page);
    await page.goto(url + "/#surfaces");
    const swatch = page.getByRole("link", {name: /Fine Bump/}).locator("canvas");
    async function swipe(dx, dy) {
      await swatch.scrollIntoViewIfNeeded();
      const box = await swatch.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const send = (type, points) => input.send("Input.dispatchTouchEvent", {type, touchPoints: points});
      await send("touchStart", [{x, y}]);
      for (let i = 1; i <= 8; i++) {
        await send("touchMove", [{x: x + dx * i / 8, y: y + dy * i / 8}]);
      }
      await send("touchEnd", []);
    }
    const pose = () => swatch.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return (await import("/gallery.js")).paintedPose(el);
    });
    await swatch.scrollIntoViewIfNeeded();
    await page.waitForFunction(el => el.width !== 300 || el.height !== 150, await swatch.elementHandle());
    const original = await pose();
    assert.ok(original);
    const scroll = await page.evaluate(() => window.scrollY);
    const scrolled = page.evaluate(() => new Promise(resolve => addEventListener("scrollend", () => resolve(), {once:true})));
    await swipe(0, -70);
    await scrolled;
    await page.waitForFunction(start => window.scrollY > start, scroll);
    assert.deepEqual(await pose(), original);
    await swipe(62, 4);
    assert.notDeepEqual(await pose(), original);
    assert.equal(new URL(page.url()).hash, "#surfaces");
    await swatch.tap();
    await page.getByRole("heading", {name: "Fine Bump", exact: true, level: 1}).waitFor();
  })
);

test("printer overview keeps load editing separate and unloaded slots text-only", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#devices");
    for (const printer of ["P1S", "P2S"]) {
      await page.getByRole("button", { name: new RegExp(printer) }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Specifications" }).waitFor();
      assert.equal(await dialog.getByRole("combobox").count(), 0);
      const configure = dialog.getByRole("button", { name: "Set filaments" });
      await configure.click();
      const slots = await dialog.getByRole("combobox").all();
      assert.equal(slots.length, printer === "P2S" ? 5 : 1);
      for (const slot of slots) {
        const marker = slot.locator("..").locator("i");
        const original = await slot.inputValue();
        await slot.selectOption("");
        assert.equal(await marker.boundingBox(), null);
        await slot.selectOption(original);
        const { width, height } = await marker.boundingBox();
        assert.equal(width, 12);
        assert.equal(height, 12);
      }
      await slots[0].selectOption("");
      await dialog.getByRole("button", { name: "Save loads" }).click();
      await configure.click();
      assert.equal(await slots[0].inputValue(), "");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      assert.ok(await configure.isVisible());
      await dialog.getByRole("button", { name: "Close" }).click();
    }
  })
);

test("panel printer shortcuts open the selected overview on first and repeated visits", () =>
  withDemo(async (page, url) => {
    const printers = await (await page.request.get(url + "/api/v1/devices")).json();
    for (const printer of [printers[1], printers[0], printers[0]]) {
      await page.goto(url + "/#devices/" + printer.id);
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: printer.name, exact: true }).waitFor();
      assert.equal(new URL(page.url()).hash, "#devices");
      await dialog.getByRole("button", { name: "Close" }).click();
    }
    await page.goto(url + "/#devices/99999");
    await page.getByText("This printer is no longer in Devices.").waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
  })
);

test("a library filament can be loaded from any view or its overview", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(url + "/#library");
    const devices = async () => (await page.request.get(url + "/api/v1/devices")).json();
    const filament = (await (await page.request.get(url + "/api/v1/filaments")).json())[0];
    const rootCommand = page.getByRole("menuitem", { name: "Load filament", exact: true });
    for (const mode of ["spools", "swatches", "colors", "wheel", "shelf", "list"]) {
      const picker = page.locator("#view-picker");
      await picker.locator("summary").focus();
      await picker.locator("summary").press("ArrowDown");
      await picker.locator('button[data-view="' + mode + '"]').click();
      const target = page
        .locator('#spools [data-open="' + filament.id + '"], #spools .row-btn[data-id="' + filament.id + '"]')
        .first();
      await target.click({ button: "right" });
      await rootCommand.waitFor();
      assert.equal(await page.locator("dialog[open]").count(), 0);
      await rootCommand.press("Escape");
      await rootCommand.waitFor({ state: "hidden" });
    }
    const target = page.locator('#spools .row-btn[data-id="' + filament.id + '"]');
    await target.focus();
    await target.press("Shift+F10");
    await rootCommand.press("ArrowRight");
    const p2 = page.getByRole("menuitem", { name: /^P2S/ });
    await p2.focus();
    await p2.press("ArrowRight");
    const before = (await devices()).find((d) => d.model === "P2S");
    const slot = page.getByRole("menuitem", { name: /^AMS slot 4/ });
    await slot.waitFor();
    assert.match(await slot.innerText(), /Scarlet Red/);
    assert.ok(await slot.locator("i").isVisible());
    await slot.click();
    await page
      .getByRole("status")
      .filter({ hasText: /loaded on P2S/ })
      .waitFor();
    const after = (await devices()).find((d) => d.id === before.id);
    assert.deepEqual(after.loads, { ...before.loads, ams4: filament.id });
    assert.equal(after.last_used, before.last_used);
    await target.click();
    const detail = page.getByRole("dialog");
    await detail.getByText(/Loaded on .*AMS slot 4/).waitFor();
    const cta = detail.getByRole("button", { name: "Load filament" });
    await cta.click();
    await detail.getByRole("menuitem", { name: /^P2S/ }).click();
    assert.equal(
      await detail
        .getByRole("menuitem", { name: /AMS slot 4.*Already loaded/ })
        .getAttribute("aria-disabled"),
      "true",
    );
    await page.keyboard.press("Escape");
    assert.ok(await detail.isVisible());
    await page.setViewportSize({ width: 390, height: 844 });
    await cta.click();
    await detail.getByRole("menuitem", { name: /^P2S/ }).click();
    await detail.getByRole("menuitem", { name: /Back/ }).click();
    await detail.getByRole("menuitem", { name: /^P1S/ }).click();
    await detail.getByText(/loaded on P1S · Rear spool/).waitFor();
    assert.equal((await devices()).find((d) => d.model === "P1S").loads.rear, filament.id);
    await page.goto(url + "/#devices");
    await page.reload();
    await page.getByRole("button", { name: /P2S/ }).click();
    await detail.getByRole("button", { name: "Set filaments" }).click();
    assert.equal(await detail.locator('[name="ams4"]').inputValue(), String(filament.id));
  }));

test("single-printer menu skips printer selection and rejects stale slot choices", () =>
  withDemo(async (page, url) => {
    const endpoint = url + "/api/v1/devices",
      list = async () => (await page.request.get(endpoint)).json();
    const [solo, ams] = await list();
    await page.request.delete(endpoint + "/" + solo.id + "?version=" + solo.version);
    const save = async (row, changes) => {
      const result = await page.request.put(endpoint + "/" + row.id, { data: { ...row, ...changes } });
      assert.ok(result.ok());
      return result.json();
    };
    const initial = await save(ams, { loads: {} });
    await page.goto(url + "/#library");
    const target = page.locator("#spools [data-open]").first();
    const open = () => target.click({ button: "right" });
    await open();
    await page.getByRole("menuitem", { name: "Load filament", exact: true }).click();
    await page.getByRole("menuitem", { name: /Rear spool Empty/ }).waitFor();
    const draft = await save(initial, { notes: "A concurrent change" });
    await page.getByRole("menuitem", { name: /AMS slot 2 Empty/ }).click();
    await page
      .locator("#feedback")
      .filter({ hasText: /changed in another window/ })
      .waitFor();
    assert.deepEqual((await list())[0].loads, {});
    await save(draft, { accessory: "" });
    await open();
    const only = page.getByRole("menuitem", { name: /^Load filament/ });
    await only.waitFor();
    assert.equal(await only.getAttribute("aria-haspopup"), null);
    await only.click();
    await page
      .locator("#feedback")
      .filter({ hasText: /loaded on .*Rear spool/ })
      .waitFor();
    const saved = (await list())[0];
    assert.equal(saved.loads.rear, Number(await target.getAttribute("data-open")));
    const otherId = (await (await page.request.get(url + "/api/v1/filaments")).json()).find(
      (f) => f.id !== saved.loads.rear,
    ).id;
    await page
      .locator('#spools [data-open="' + otherId + '"]')
      .first()
      .click();
    const dialog = page.getByRole("dialog"),
      load = dialog.getByRole("button", { name: "Load filament" });
    await load.click();
    await dialog
      .getByRole("status")
      .filter({ hasText: /loaded on .*Rear spool/ })
      .waitFor();
    const changed = (await list())[0];
    assert.equal(changed.loads.rear, otherId);
    await load.click();
    await dialog
      .getByRole("status")
      .filter({ hasText: /already loaded/ })
      .waitFor();
    assert.equal((await list())[0].version, changed.version);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.request.delete(endpoint + "/" + changed.id + "?version=" + changed.version);
    await open();
    await page.getByRole("menuitem", { name: /Add printer/ }).click();
    await page.getByRole("dialog").getByRole("heading", { name: "Add printer" }).waitFor();
  }));

test("demo printer reports and controls stay in the simulator", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#devices");
    await page.getByRole("button", {name:/P2S/}).click();
    const section = page.locator(".printer-live");
    await section.getByText("Simulated status").waitFor();
    await section.getByRole("button",{name:"Pause print"}).click();
    await section.getByText("Paused",{exact:true}).waitFor();
    await section.getByRole("button",{name:"Resume print"}).click();
    await section.getByText("Printing",{exact:true}).waitFor();
    assert.equal(await section.getByRole("button",{name:"Connect printer"}).count(),0);
    // Isolate the personal pairing form from all networks and saved credentials.
    await page.route("**/api/v1/devices/*/connection", r => r.fulfill({json:{connection:"unpaired"}}));
    await page.getByRole("button",{name:"Close",exact:true}).click();
    await page.getByRole("button",{name:/P1S/}).click();
    await section.getByRole("button",{name:"Connect printer"}).click();
    await section.getByLabel("Printer IP address").waitFor();
    assert.equal(await section.getByLabel("LAN access code").getAttribute("type"),"password");
    assert.equal(await section.getByLabel("Allow pause and resume").isChecked(),false);
    await section.getByRole("button",{name:"Cancel"}).click();
    await section.getByRole("button",{name:"Connect printer"}).waitFor();
  })
);

test("imported STLs can be selected, compared, and downloaded after reopening the bench", () =>
  withDemo(async (page, url) => {
    const files = [];
    for (const [style, name] of [["tile", "Flat chip"], ["capsule", "Key tag"]]) {
      const response = await page.request.post(url + "/api/v1/exports/swatch", { data: {style, fields: []} });
      assert.ok(response.ok());
      files.push({name: name + ".stl", mimeType: "model/stl", buffer: await response.body()});
    }
    await page.goto(url + "/#bench");
    const settings = page.getByRole("button", {name: "Swatch style"});
    await settings.click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", {name: "Import STL…"}).click();
    files.push({name:"Flat chip.swatch.json", mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({version:1,mark_areas:{back:[4,6,32,25]}}))});
    await (await chooser).setFiles(files);
    await page.getByRole("radio", {name: /Key tag/}).waitFor();
    assert.ok(await page.getByRole("radio", {name: /Key tag/}).isChecked());
    await page.getByRole("radio", {name: /Flat chip/}).check();
    assert.equal(await page.getByLabel("Sticker recess", {exact: false}).isVisible(), false);
    await page.getByLabel("Face", {exact:true}).selectOption("back");
    await page.getByLabel("Relief", {exact:true}).selectOption("recessed");
    for (const name of ["Brand","Material line","Color name"]) await page.getByLabel(name,{exact:true}).check();
    await page.waitForFunction(() => document.querySelector(".marking-proof samp")?.textContent.includes("ELEGOO"));
    const textFilament = page.getByLabel("Text filament");
    assert.equal(await textFilament.inputValue(), "same");
    await textFilament.selectOption("slicer");
    await page.getByText("The second filament fills the letters flush with the surface.").waitFor();
    await page.getByRole("button", {name: "Print comparison"}).click();
    assert.ok(await page.getByRole("checkbox", {name: "Flat chip"}).isChecked());
    await page.getByRole("checkbox", {name: "Key tag"}).check();
    const plate = page.waitForEvent("download");
    await page.getByRole("button", {name: "Download 3MF"}).click();
    assert.match((await plate).suggestedFilename(), /comparison\.3mf$/);
    await page.getByRole("button", {name: "Back", exact: true}).click();
    await page.getByRole("button", {name: "Save swatch style"}).click();
    await page.getByRole("heading", {name: "Flat chip"}).waitFor();
    await page.reload();
    await page.getByRole("heading", {name: "Flat chip"}).waitFor();
    await page.getByRole("button", {name:"View back"}).click();
    assert.ok(await page.getByRole("button", {name:"View front"}).isVisible());
    const mesh = page.waitForEvent("download");
    await page.getByRole("button", {name: "Download 3MF"}).click();
    const machine = await page.locator('[name="project_profile"]').evaluateAll(menus => menus[0]?.value || "");
    assert.ok((await mesh).suggestedFilename().endsWith("-Flat-chip" + (machine ? "-" + machine : "") + ".3mf"));
    if (machine) {
      assert.equal(machine, "P2S");
      await page.getByLabel("Print profile").selectOption("");
      const portable = page.waitForEvent("download");
      await page.getByRole("button", {name: "Download 3MF"}).click();
      assert.match((await portable).suggestedFilename(), /-Flat-chip\.3mf$/);
    }
    await settings.click();
    assert.equal(await page.getByLabel("Text filament").inputValue(), "slicer");
    await page.getByLabel("Text filament").selectOption("same");
    await page.getByRole("button", {name: "Save swatch style"}).click();
    await page.getByRole("button", {name: "Download STL"}).waitFor();
  })
);

test("stand maker previews, exports and saves fitted stands on a narrow screen", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#bench");
    const open = page.getByRole("button", { name: "Stand maker" });
    await open.click();
    const layout = page.getByRole("combobox", { name: "Layout" });
    const fill = page.getByLabel("Preview fill", {exact:true});
    const capacity = page.getByLabel("Capacity", {exact:true});
    const measure = page.locator(".stand-measure");
    const sizes = [6, 12, 24, 48];
    for (const type of ["strip", "radial", "stacked"]) {
      await layout.selectOption(type);
      assert.deepEqual(await capacity.locator("option").allTextContents(), sizes.map(n => n + " swatches"));
      for (const n of sizes) {
        await capacity.selectOption(String(n));
        const noun = type === "stacked" ? "swatches" : "slots filled";
        for (const [mode, occupied] of [["half", n / 2], ["empty", 0], ["full", n]]) {
          await fill.selectOption(mode);
          await measure.filter({hasText: `${occupied} of ${n} ${noun}`}).waitFor();
        }
        if (type === "stacked") {
          assert.equal(await page.getByLabel("Stacks", {exact:true}).inputValue(), String(Math.max(1, n / 12)));
        }
      }
    }
    await capacity.selectOption("24");
    await page.getByLabel("Stacks", {exact:true}).selectOption("3");
    await measure.filter({hasText: "24 of 24 swatches · 3 stacks of 8"}).waitFor();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("dialog").getByRole("button", {name:"Download STL", exact:true}).click(),
    ]);
    assert.equal(file.suggestedFilename(), "stacked-3x8-stand.stl");
    assert.equal(await page.getByLabel("Slot spacing (mm)").isVisible(), false);
    assert.ok(await page.locator("#stand-maker").evaluate(f => f.scrollWidth <= f.clientWidth + 1));
    await page.getByRole("button", {name:"Save settings"}).click();
    await page.getByText("Stand settings saved.").waitFor();
    await page.reload();
    await open.click();
    assert.equal(await layout.inputValue(), "stacked");
    assert.equal(await capacity.inputValue(), "24");
    await measure.filter({hasText: "24 of 24 swatches · 3 stacks of 8"}).waitFor();
  })
);

test("palette recipes, saved print profiles and AMS matches work in an isolated studio", () =>
  withDemo(async (page, url) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.goto(url + "/#preferences");
    await page.getByRole("button", {name:"New print profile"}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Profile name").fill("Matte display");
    const preset = dialog.getByLabel(/Bambu Studio process/);
    const catalog = await (await page.request.get(url+"/api/v1/process-presets")).json();
    const installed = catalog.machines.P2S.includes("0.20mm Standard @BBL P2S");
    if (installed) {
      await preset.selectOption("0.20mm Standard @BBL P2S");
      await dialog.getByLabel(/Layer height/).fill("0.16");
      await dialog.getByLabel("Supports",{exact:true}).selectOption("tree");
      await dialog.getByRole("button",{name:"Save print profile"}).click();
      await page.getByRole("button",{name:/Matte display/}).click();
      await dialog.getByRole("button",{name:/Prepare model/}).click();
      await dialog.getByLabel("STL model").setInputFiles(path.resolve(__dirname,"../../examples/switchback/Switchback.stl"));
      const [project] = await Promise.all([page.waitForEvent("download"),dialog.getByRole("button",{name:"Download 3MF"}).click()]);
      assert.match(project.suggestedFilename(), /Switchback-P2S.3mf$/);
    }
    await dialog.getByRole("button",{name:"Close",exact:true}).click();
    await page.goto(url+"/#palettes");
    await page.getByRole("button",{name:/Poolside/}).click();
    await dialog.getByText("5/8",{exact:true}).waitFor();
    if (installed) await dialog.getByLabel("Print profile").selectOption({label:"Matte display · P2S"});
    await dialog.getByLabel("Swatch layout").selectOption("pieces");
    const [file] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button",{name:"Download 3MF"}).click()]);
    assert.match(file.suggestedFilename(), /palette-\d+-pieces.*\.3mf$/);
    await dialog.getByRole("button",{name:"Close",exact:true}).click();
    await page.goto(url+"/#devices");
    await page.getByRole("button",{name:/P2S/}).click();
    await dialog.getByRole("button",{name:"Match AMS slots"}).click();
    const first = dialog.locator('[data-slot="ams1"]');
    await first.getByRole("button",{name:"Confirm match"}).click();
    await dialog.getByRole("button",{name:"Match AMS slots"}).click();
    assert.equal(await first.getByRole("button",{name:"Confirm match"}).isDisabled(), true);
    await dialog.locator('[data-slot="ams2"]').getByRole("button",{name:"Clear assignment"}).click();
    await dialog.getByRole("button",{name:"Close",exact:true}).click();
    await page.goto(url+"/#palettes");
    await page.getByRole("button",{name:/Poolside/}).click();
    await dialog.getByText("P2S · AMS 1 (matched)",{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
  })
);

test("palette swatches render on cards, rotate, change layout and respond to draft edits", () =>
  withDemo(async (page, url) => {
    const downloads = [];
    page.on("download", d => downloads.push(d));
    await page.goto(url + "/#palettes");
    const card = page.getByRole("button", {name:/Poolside/});
    const dialog = page.getByRole("dialog");
    // Count opaque, colored pixels so the ground shadow cannot pass as a model.
    async function painted(locator) {
      const canvas = await locator.elementHandle();
      await page.waitForFunction(el => {
        const p = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
        let colored = 0;
        for (let i = 0; i < p.length; i += 16) {
          if (p[i+3] > 240 && Math.max(p[i],p[i+1],p[i+2])-Math.min(p[i],p[i+1],p[i+2]) > 20) colored++;
        }
        return colored > 200;
      }, canvas);
      return locator.evaluate(el => el.toDataURL());
    }
    await painted(card.locator("canvas"));
    await card.click();
    const canvas = dialog.locator("canvas");
    const original = await painted(canvas);
    await canvas.focus();
    await canvas.press("ArrowRight");
    await page.waitForFunction(image => document.querySelector("dialog canvas").toDataURL() !== image, original);
    const rotated = await painted(canvas);
    await dialog.getByLabel("Swatch layout").selectOption("pieces");
    assert.notEqual(await painted(canvas), rotated);
    await dialog.getByLabel("Swatch layout").selectOption("chip");
    assert.equal(await painted(canvas), rotated);
    await dialog.getByRole("button", {name:"Edit palette"}).click();
    const draft = await painted(canvas);
    await dialog.getByLabel("Parts").first().fill("2");
    assert.notEqual(await painted(canvas), draft);
    await dialog.getByLabel("Palette type").selectOption("Material");
    await dialog.getByLabel(/Separate palette swatch pieces/).waitFor();
    await painted(canvas);
    assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
    await dialog.getByRole("button", {name:"Close",exact:true}).click();
    await card.click();
    await dialog.getByText("5/8",{exact:true}).waitFor();
    assert.deepEqual(downloads, []);
  })
);

test("parts inventory groups kits, searches sizes and persists counted and uncounted stock", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#library");
    await page.getByRole("link", {name:"Parts library"}).click();
    const search = page.getByRole("searchbox", {name:"Search parts"});
    await page.getByRole("heading", {name:"Screws & bolts"}).waitFor();
    await page.getByRole("heading", {name:"Nuts",exact:true}).waitFor();
    assert.equal(await page.locator(".part-row").count(), 7);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await search.fill("M3x8");
    const existing = page.getByRole("button", {name:/Socket head cap screw.*24 on hand/});
    await page.waitForFunction(() => document.querySelectorAll(".part-row").length === 1);
    await existing.click();
    const dialog = page.getByRole("dialog");
    assert.equal(await dialog.getByLabel("Quantity on hand").inputValue(), "24");
    await dialog.getByLabel("Quantity on hand").fill("20");
    await dialog.getByRole("button", {name:"Save part"}).click();
    await page.getByRole("button", {name:/Socket head cap screw.*20 on hand/}).waitFor();
    await search.fill("no such kit");
    await page.getByText("No matching parts.").waitFor();
    await search.fill("");
    await page.getByRole("button", {name:"Add part"}).click();
    await dialog.getByLabel("Part name").fill("Knurled thumb nut");
    await dialog.getByLabel("Part type").fill("Nuts");
    await dialog.getByLabel("Size / specification").fill("M4");
    await dialog.getByLabel("Kit", {exact:true}).fill("Lid hardware");
    await dialog.getByRole("button", {name:"Save part"}).click();
    const nut = page.getByRole("button", {name:/Knurled thumb nut.*Uncounted/});
    await nut.waitFor();
    await page.reload();
    await nut.click();
    await dialog.getByLabel("Quantity on hand").fill("0");
    await dialog.getByRole("button", {name:"Save part"}).click();
    const empty = page.getByRole("button", {name:/Knurled thumb nut.*0 on hand/});
    await empty.click();
    await dialog.getByRole("button", {name:"Delete",exact:true}).click();
    await dialog.getByRole("button", {name:"Confirm delete"}).click();
    await empty.waitFor({state:"detached"});
    await page.getByRole("link", {name:"Filament library"}).click();
    await page.getByRole("heading", {name:/Filament library/}).waitFor();
  })
);

test("Surface library preserves deep links and edits live geometry before saving a revision", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width: 1240, height: 840});
    await page.goto(url + "/#bench/surfaces/5");
    const edit = page.getByRole("button",{name:"Edit profile"});
    await edit.waitFor();
    assert.equal(new URL(page.url()).hash, "#surfaces/5");
    const links = await page.locator("#navigation a").allTextContents();
    assert.deepEqual(links.slice(0,3), ["Filament library","Surface library","Parts library"]);
    assert.equal(await page.locator('#navigation [aria-current]').innerText(), "Surface library");

    await edit.click();
    const form=page.locator("#surface-editor");
    const viewport=form.locator(".cad-object");
    const canvas = await viewport.locator("canvas").elementHandle();
    await page.getByLabel("Camera view").selectOption("top");
    const before=await viewport.screenshot();
    const relief=page.getByRole("slider",{name:"Relief slider"});
    await relief.focus(); await relief.press("End");
    assert.equal(await form.locator('[name=height]').inputValue(), "1.8");
    await form.locator('[name=pitch]').fill("3.775");
    assert.equal(await page.getByLabel("Camera view").inputValue(),"top");
    assert.ok(await canvas.evaluate(c=>c===document.querySelector(".cad-object canvas")));
    assert.notDeepEqual(await viewport.screenshot(),before);
    const probe=page.getByRole("slider",{name:"Measure center section"});
    await probe.focus();await probe.press("ArrowRight");
    await page.waitForFunction(()=>document.querySelector(".cad-reading").textContent.includes("21.5 mm"));

    await page.getByLabel("Texture",{exact:true}).selectOption("smooth");
    assert.equal(await relief.isVisible(),false);
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    const read=async()=> (await page.request.get(url+"/api/v1/surfaces/profiles/5")).json();
    assert.equal((await read()).revision,1);

    await edit.click();
    const stipple=page.waitForResponse(r=>r.url().includes("stipple-noise"));
    await page.getByLabel("Texture",{exact:true}).selectOption("stipple");
    assert.equal((await stipple).status(),200);
    await form.locator('[name=height]').fill("1.127");
    await form.locator('[name=pitch]').fill("3.775");
    await page.getByRole("button",{name:"Save profile"}).click();
    await page.getByRole("dialog").waitFor({state:"hidden"});
    const saved=await read();
    assert.deepEqual([saved.revision,saved.kind,saved.height,saved.pitch],[2,"stipple",1.127,3.775]);
    await page.setViewportSize({width:390,height:844});
    await page.getByRole("link",{name:"Surface library",exact:true}).first().click();
    await page.getByRole("button",{name:"New profile"}).click();
    await page.getByLabel("Profile name").fill("Grip for a dial");
    await page.getByRole("button",{name:"Save profile"}).click();
    await page.getByRole("heading",{name:"Grip for a dial"}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  })
);

test("surface shapes follow the finish through the gallery, editor, comparison and print plate", () =>
  withDemo(async (page, url) => {
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(url + "/#surfaces");
    const shape = parent => parent.getByLabel("Swatch shape", {exact:true});
    await shape(page).selectOption("cylinder");
    const card = page.getByRole("link", {name:/Fine Bump/});
    const canvas = card.locator("canvas");
    await page.waitForFunction(el => el.width !== 300 || el.height !== 150, await canvas.elementHandle());
    await page.getByRole("button", {name:"Compare finishes"}).click();
    const dialog = page.getByRole("dialog");
    assert.equal(await shape(dialog).inputValue(), "cylinder");
    await shape(dialog).selectOption("sphere");
    await dialog.getByRole("button", {name:"Cancel"}).click();
    await card.click();
    await page.getByRole("button", {name:"Edit profile"}).click();
    assert.equal(await shape(dialog).inputValue(), "sphere");
    const scene = dialog.locator(".cad-object canvas");
    await page.waitForFunction(() => document.querySelector(".cad-reading")?.textContent.includes("50.3 mm"));
    await shape(dialog).selectOption("cube");
    await page.waitForFunction(() => document.querySelector(".cad-reading")?.textContent.includes("28 mm"));
    const before = await scene.screenshot();
    await dialog.getByLabel("Relief (mm)", {exact:true}).fill("1.4");
    assert.ok(!before.equals(await scene.screenshot()));
    await shape(dialog).selectOption("cylinder");
    await page.waitForFunction(() => document.querySelector(".cad-reading")?.textContent.includes("31.4 mm"));
    await dialog.getByRole("button", {name:"Cancel"}).click();
    await page.reload();
    assert.equal(await shape(page).inputValue(), "cylinder");
    assert.equal((await (await page.request.get(url+"/api/v1/surfaces/profiles/2")).json()).height, .32);
    const request = page.waitForRequest(r => r.url().endsWith("/surfaces/plate"));
    const download = page.waitForEvent("download");
    await page.getByRole("button", {name:"Download 3MF"}).click();
    assert.equal((await request).postDataJSON().shape, "cylinder");
    assert.match((await download).suggestedFilename(), /\.3mf$/);
    await page.getByText(/Cylinder · [0-9A-F]{10}/).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  })
);

async function assignSurfaceColor(form, role, name) {
  const colors = form.getByRole("region", {name:"Color editor"});
  if (!await colors.isVisible()) await form.getByRole("button",{name:"Edit colors"}).click();
  await colors.locator('[data-region="'+role+'"]').click();
  const spool = colors.locator(".sc-spool").filter({has:form.page().getByText(name,{exact:true})}).first();
  await spool.click();
  return spool.getAttribute("data-id");
}

test("relief profiles preview independent base, bump and top colors and inherit plate overrides", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1240,height:840});
    await page.goto(url + "/#surfaces");
    await page.getByRole("link",{name:/Porcelain dots/}).click();
    await page.getByRole("button",{name:"Edit profile"}).click();
    const editor=page.locator("#surface-editor");
    await editor.getByRole("button",{name:"Edit colors"}).click();
    const base=await editor.locator(".sc-spool[aria-pressed=true]").getAttribute("data-id");
    const preview=editor.locator(".cad-object");
    const before=await preview.screenshot();
    await editor.locator("[data-region=crest]").click();
    await editor.locator('.sc-spool[data-id="'+base+'"]').click();
    const boundary=editor.getByRole("slider",{name:"Bumps start",exact:true});
    await boundary.press("ArrowRight");
    await editor.getByRole("button",{name:"Undo color edit"}).click();
    assert.equal(await boundary.inputValue(),"18");
    await editor.getByRole("button",{name:"Redo color edit"}).click();
    assert.equal(await boundary.inputValue(),"19");
    await editor.getByLabel("Camera view").selectOption("top");
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const box=await preview.boundingBox(), scale=Math.min(box.width/74,box.height/56);
    await preview.click({position:{x:box.width/2,y:box.height/2+18*scale}});
    assert.equal(await editor.locator("[data-region=ground]").getAttribute("aria-pressed"),"true");
    assert.notDeepEqual(before,await preview.screenshot());
    await editor.getByRole("button",{name:"Save as copy"}).click();
    await page.getByRole("heading",{name:"Porcelain dots copy",exact:true}).waitFor();
    const controls=page.locator(".surface-controls");
    assert.equal(await controls.locator("[name=crest_id]").inputValue(),base);
    const planned=page.waitForResponse(r=>r.url().endsWith("/surfaces/plan") && r.request().postDataJSON().crest_id===0);
    await controls.locator("[name=crest_id]").selectOption("0");
    const [tile]=await (await planned).json();
    assert.deepEqual(tile.profile.color_stops,[19,62]);
    assert.equal(tile.accents.crest.id,tile.accents.relief.id);
    assert.notEqual(tile.filament.id,tile.accents.relief.id);
  })
);

test("basket weave colors follow owned filaments from the editor to the plate", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1280,height:880});
    await page.goto(url+"/#surfaces");
    await page.getByRole("link",{name:/Basket Weave/}).click();
    await page.getByRole("button",{name:"Edit profile"}).click();
    const form=page.locator("#surface-editor");
    const canvas=form.locator(".cad-object canvas");
    await form.getByLabel("Swatch shape",{exact:true}).selectOption("cylinder");
    await page.waitForFunction(()=>document.querySelector(".cad-reading")?.textContent.includes("31.4"));
    const before=await canvas.screenshot();
    const pick=(role,name)=>assignSurfaceColor(form,role,name);
    const ground=await pick("ground","Jade White"), warp=await pick("warp","Pumpkin Orange"), weft=await pick("weft","Ice Blue");
    assert.ok(!before.equals(await canvas.screenshot()));
    await form.locator("[data-color-done]").click();
    await form.getByLabel("Ribbon width (%)",{exact:true}).fill("67");
    await form.getByRole("button",{name:"Save profile"}).click();
    const controls=page.locator(".surface-controls");
    await page.waitForFunction(()=>!document.querySelector("#dialog").open);
    await page.waitForFunction(ground=>document.querySelector(".surface-controls [name=first]")?.value===ground,ground);
    assert.equal(await controls.locator("[name=warp_id]").inputValue(),warp);
    assert.equal(await controls.locator("[name=weft_id]").inputValue(),weft);
    await page.locator("#main").getByLabel("Swatch shape",{exact:true}).selectOption("tile");
    const picker=controls.locator("[name=weft_id]");
    const plan=page.waitForResponse(r=>r.url().endsWith("/surfaces/plan") && r.request().postDataJSON().weft_id===Number(ground));
    await picker.selectOption(ground);
    const [sample]=await (await plan).json();
    assert.deepEqual([sample.profile.band_width,sample.yarns.warp.name,sample.yarns.weft.name],[67,"Pumpkin Orange","Jade White"]);
    const file=page.waitForEvent("download");
    await page.getByRole("button",{name:"Download 3MF"}).click();
    assert.match((await file).suggestedFilename(),/\.3mf$/);
  })
);

test("Layered Check edits the continuous borders and exports a flush multicolor coupon", () =>
  withDemo(async (page, url) => {
    await page.goto(url+"/#surfaces");
    await page.getByRole("link",{name:/Layered Check/}).click();
    await page.getByRole("button",{name:"Edit profile"}).click();
    const form=page.locator("#surface-editor");
    const proof=form.locator(".check-proof");
    await proof.waitFor({state:"visible"});
    assert.equal(await form.locator("[name=edge_layers]").inputValue(),"4");
    assert.equal(await form.locator("[name=height]").isVisible(),false);
    assert.match(await proof.innerText(), /4 layers per edge \(0\.80 mm\)/);
    const swatch=await proof.locator("canvas").evaluate(canvas=>{
      const ctx=canvas.getContext("2d");
      const color=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data).join(",");
      return Array.from({length:canvas.height/2},(_,y)=>color(1,y)===color(0,y)?"B":"C").join("");
    });
    assert.equal(swatch,"BBBB"+"CB".repeat(15)+"C"+"BBBB");
    const before=await proof.screenshot();
    await form.locator("[name=edge_layers]").fill("5");
    assert.ok(!before.equals(await proof.screenshot()));
    assert.equal(await form.locator("[name=crossing_layers]").inputValue(),"31");
    await form.locator("[name=crossing_layers]").fill("7");
    assert.equal(await form.locator("[name=edge_layers]").inputValue(),"5");
    await form.locator("[name=check_layer]").selectOption("0.16");
    await form.getByRole("button",{name:"Save profile"}).click();
    const controls=page.locator(".surface-controls");
    await page.waitForFunction(()=>!document.querySelector("#dialog").open);
    await controls.locator('[name="warp_id"]').waitFor();
    assert.equal(await controls.getByRole("combobox", {name:/^Column/}).getAttribute("name"), "warp_id");
    await page.getByText("0.16 mm first and subsequent layers",{exact:false}).waitFor();
    assert.equal(await controls.locator('option[value=relief]').count(),0);
    const dl=page.waitForEvent("download");
    await page.getByRole("button",{name:"Download 3MF"}).click();
    assert.match((await dl).suggestedFilename(),/\.3mf$/);
  })
);

test("painted lines survive filament changes, undo, resize and saving a copy", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1280,height:850});
    await page.goto(url+"/#surfaces");
    await page.getByRole("link",{name:/Layered Check/}).click();
    await page.getByRole("button",{name:"Edit profile"}).click();
    const form=page.locator("#surface-editor"), paint=form.locator(".line-painter");
    const select=(key,name)=>assignSurfaceColor(form,key,name);
    await select("ground","Jade White");
    await select("warp","Pumpkin Orange");
    await select("weft","Ice Blue");
    await form.locator("[data-color-done]").click();
    await form.locator("[name=crossing_layers]").fill("25");
    await form.locator("[name=edge_layers]").fill("5");
    await form.locator("[name=pitch]").fill("6");
    await form.locator("[name=check_layer]").selectOption("0.16");
    await form.getByRole("button",{name:"Paint lines"}).click();
    const board=paint.locator(".paint-board");
    await paint.getByRole("button",{name:"Jade White"}).click();
    await board.press("ArrowUp"); await board.press("ArrowUp"); await board.press("Space");
    await paint.getByRole("button",{name:"Undo",exact:true}).click();
    assert.match(await paint.locator("output").innerText(),/Line 3 .*Right · Pumpkin Orange/);
    await paint.getByRole("button",{name:"Redo",exact:true}).click();
    assert.match(await paint.locator("output").innerText(),/Right · Jade White/);
    await paint.locator("[data-zone]").selectOption("upper");
    await paint.getByRole("button",{name:"Pumpkin Orange"}).click();
    const b=await board.boundingBox();
    await page.mouse.move(b.x+b.width*.75,b.y+b.height*.9);
    await page.mouse.down();await page.mouse.move(b.x+b.width*.75,b.y+b.height*.7,{steps:5});await page.mouse.up();
    await paint.getByRole("button",{name:"Done",exact:true}).click();
    await select("ground","Pumpkin Orange"); await select("warp","Jade White");
    const target=page.waitForResponse(r=>r.url().endsWith("/surfaces/profiles")&&r.request().method()==="POST");
    await form.getByRole("button",{name:"Save as copy"}).click();
    const p=await (await target).json();
    assert.equal(p.kind,"layered_check");
    assert.deepEqual(p.line_paint,{"crossing:3":["weft","ground"],"upper:1":["warp","warp"],"upper:2":["warp","warp"]});
    assert.equal(p.pitch,6);
    assert.equal((await (await page.request.get(url+"/api/v1/surfaces/profiles/8")).json()).line_paint,undefined);
    await page.getByRole("button",{name:"Edit profile"}).click();
    await form.getByRole("button",{name:"Paint lines"}).click();
    await board.press("ArrowUp");await board.press("ArrowUp");
    assert.match(await paint.locator("output").innerText(),/Right · Pumpkin Orange/);
    await paint.getByRole("button",{name:"Done",exact:true}).click();
    await form.getByRole("button",{name:"Cancel",exact:true}).click();
    await page.locator('[name="project_profile"]').selectOption("P2S");
    const dl=page.waitForEvent("download");await page.getByRole("button",{name:"Download 3MF"}).click();
    const result=await dl; assert.equal(await result.failure(),null);
    // Portable and Bambu project downloads must contain real multipart geometry.
    const fs = require("node:fs/promises");
    assert.ok((await fs.stat(await result.path())).size > 10000);
  })
);

test("a solid draft can be painted, scaled, saved and reopened independently of its starter", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#surfaces/patterns");
    await page.getByRole("link", {name: /Build from one filament/}).click();
    await page.getByLabel("Pattern name").fill("Ink stripe");
    await page.getByRole("button", {name: "Add filament"}).click();
    await page.locator("[name=brush-tool]").selectOption("band");
    await page.locator(".pattern-draft").press("Space");
    await page.getByRole("button", {name: "Undo", exact: true}).click();
    await page.getByRole("button", {name: "Redo", exact: true}).click();
    await page.getByLabel("Sample form").selectOption("sphere");
    await page.locator("[name=stretch]").fill("3");
    await page.getByRole("button", {name: "Save pattern", exact: true}).click();
    await page.waitForURL(/patterns\/\d+$/);
    const savedURL=page.url();
    const fetchDesign = async href => (await page.request.get(url+"/api/v1/surfaces/patterns/"+href.split("/").pop())).json();
    const saved=await fetchDesign(savedURL);
    assert.deepEqual(saved.rows[0],[1,1,1,1]);
    assert.deepEqual(saved.rows[1],[0,0,0,0]);
    assert.equal(saved.stretch,3);
    assert.equal(saved.shape,"sphere");
    await page.reload();
    await page.getByRole("button",{name:"Save a copy"}).click();
    await page.waitForURL(href=>href.toString()!==savedURL);
    assert.equal((await fetchDesign(page.url())).name,"Ink stripe copy");
    assert.equal((await fetchDesign(savedURL)).name,"Ink stripe");
  })
);

test("a collection draft opens, binds to library spools and saves as an independent pattern", () =>
  withDemo(async (page, url) => {
    const endpoint = url + "/api/v1/surfaces/patterns";
    const builtIn = async () => (await page.request.get(endpoint + "/collection/madras")).json();
    const source = await builtIn();
    await page.goto(url + "/#surfaces/patterns");
    await page.getByRole("link", { name: "Madras", exact: true }).click();
    const select = page.getByLabel("Brush filament");
    const initial = await select.inputValue();
    const alternative = await select.locator("option").evaluateAll((options, current) =>
      options.find(option => option.value && option.value !== current).value, initial);
    await select.selectOption(alternative);
    await page.getByLabel("Pattern name").fill("Studio madras");
    await page.getByRole("button", { name: "Save pattern", exact: true }).click();
    await page.waitForURL(/patterns\/\d+$/);
    const saved = await (await page.request.get(endpoint + "/" + page.url().split("/").pop())).json();
    assert.equal(saved.name, "Studio madras");
    assert.equal(saved.palette[0], Number(alternative));
    assert.equal(new Set(saved.palette).size, source.inks.length);
    assert.deepEqual(saved.rows, source.rows);
    assert.deepEqual(await builtIn(), source);
    await page.goto(url + "/#surfaces/patterns/collection/madras");
    assert.equal(await page.getByLabel("Pattern name").inputValue(), "Madras");
  })
);

test("a small library can preview every ink and combine missing colors before exporting", () =>
  withDemo(async (page, url) => {
    const spools = await (await page.request.get(url + "/api/v1/filaments")).json();
    await page.route("**/api/v1/filaments", route => route.fulfill({ json: spools.slice(0, 1) }));
    await page.goto(url + "/#surfaces/patterns/collection/tulip-field");
    const palette = page.locator(".pattern-chips button");
    await palette.first().waitFor();
    assert.equal(await palette.count(), 3);
    assert.ok(await page.getByRole("button", { name: "Export 3MF" }).isDisabled());
    while (await palette.count() > 1) {
      const count = await palette.count();
      for (let i = 0; i < count; i++) {
        await palette.nth(i).click();
        const binding = page.getByLabel("Brush filament");
        if (await binding.inputValue() === "") {
          await binding.selectOption(String(spools[0].id));
          break;
        }
      }
      assert.equal(await palette.count(), count - 1);
    }
    assert.ok(await page.getByRole("button", { name: "Export 3MF" }).isEnabled());
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    assert.equal(await palette.count(), 2);
    assert.ok(await page.getByRole("button", { name: "Export 3MF" }).isDisabled());
  })
);

test("an empty library can see and edit the collection in its original colors", () =>
  withDemo(async (page, url) => {
    await page.route("**/api/v1/filaments", route => route.fulfill({ json: [] }));
    await page.goto(url + "/#surfaces/patterns");
    const card = page.getByRole("link", { name: "Houndstooth", exact: true });
    await card.scrollIntoViewIfNeeded();
    await card.locator("canvas[data-drawn]").waitFor();
    await card.click();
    await page.getByRole("button", { name: "Chalk · Unassigned" }).click();
    await page.locator(".pattern-draft").press("Space");
    assert.ok(await page.getByRole("button", { name: "Undo", exact: true }).isEnabled());
    assert.ok(await page.getByRole("button", { name: "Save pattern" }).isDisabled());
  })
);

test("channel lettering can be previewed and saved in one or two filaments", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#bench");
    const style = page.getByRole("button", { name: "Swatch style" });
    await style.click();
    await page.getByLabel("Filament ID", { exact: true }).check();
    await page.getByRole("radio", { name: /Tile/ }).check();
    await page.getByLabel("Face", { exact: true }).selectOption("back");
    const relief = page.getByLabel("Relief", { exact: true });
    const text = page.getByLabel("Text filament");
    const preview = page.waitForResponse(r => r.url().endsWith("/previews/swatch")
      && r.request().postDataJSON()?.mark_relief === "channel" && r.ok());
    await relief.selectOption({ label: "Recessed channel" });
    await preview;
    assert.equal(await text.locator("option:checked").textContent(), "Same as swatch");
    await text.selectOption("slicer");
    await page.getByRole("button", { name: "Save swatch style" }).click();
    await page.getByRole("heading", { name: "Tile", exact: true }).waitFor();
    assert.match(await page.locator(".bench-preview-head").innerText(), /2\.4 mm thick/);
    await page.getByRole("button", { name: "View back" }).click();
    await page.reload();
    await style.click();
    assert.equal(await relief.inputValue(), "channel");
    assert.equal(await text.inputValue(), "slicer");
    assert.equal(await page.getByLabel("Face", { exact: true }).inputValue(), "back");
  })
);

test("a queued demo plate starts with a cleared bed and leaves an auditable history", () =>
  withDemo(async (page, url) => {
    await page.goto(url+"/#devices");
    await page.locator(".device-card").filter({hasText:"P1S"}).click();
    const button=name=>page.getByRole("button",{name,exact:true});
    await button("Print queue").click();
    const foot=page.locator(".job-row").filter({hasText:"Press-fit foot"});
    await foot.waitFor();
    assert.match(page.url(), /#queue\/\d+$/);
    assert.equal(await page.locator("#navigation [aria-current]").innerText(),"Print queue");
    await button("Start next print").click();
    assert.equal(await page.locator('[name="ch1"]').inputValue(),"rear");
    await button("Bed is clear · Start print").click();
    await button("Finish demo print").click();
    const history=page.locator(".job-list section").filter({has:page.getByRole("heading",{name:"History",exact:true})});
    const finished=history.locator(".job-row").filter({hasText:"Press-fit foot"});
    await finished.locator("summary").click();
    assert.ok(await finished.getByText(/8.4 g full-plate estimate/).isVisible());
    assert.ok(await finished.getByText(/Rear spool · Blue/).isVisible());
    await page.getByRole("link",{name:"Print queue",exact:true}).click();
    await page.locator(".waiting-job").filter({hasText:"Drawer pull"}).waitFor();
    const stand=page.locator(".current-job").filter({hasText:"Swatch stand"});
    await stand.waitFor();
    assert.ok(await stand.getByText("P2S",{exact:true}).isVisible());
    const pic=stand.locator("img");
    await pic.evaluate(img=>img.decode());
    assert.ok(await pic.evaluate(img=>img.naturalWidth>0 && img.offsetWidth<=img.parentElement.clientWidth+1));
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  })
);

test("Reference forms and live saved designs are separate; orbiting a card keeps the draft open", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width: 1240, height: 840});
    await page.goto(url + "/#design");
    const forms = page.getByRole("button", {name:"Reference forms", exact:true});
    const saved = page.getByRole("button", {name:"Saved designs", exact:true});
    await forms.click();
    const dialog = page.getByRole("dialog");
    assert.ok(await dialog.getByRole("button", {name:/^Pawn /}).isVisible());
    assert.equal(await dialog.locator("[data-document]").count(), 0);
    await dialog.getByRole("button", {name:"Close"}).click();
    await page.locator("#form-width").fill("29");
    await page.locator("#form-width").press("Enter");
    await saved.click();
    const knight = dialog.getByRole("button", {name:"Herringbone knight", exact:true});
    await knight.locator("small[hidden]").waitFor({state:"attached",timeout:45000});
    const canvas = knight.locator("canvas");
    const pixels = () => canvas.evaluate(c => c.toDataURL());
    const before = await pixels();
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 75, box.y + 33, {steps:5});
    await page.mouse.up();
    await page.waitForFunction(({img, id}) => document.querySelector(`[data-document="${id}"] canvas`).toDataURL() !== img,
      {img: before, id: await knight.getAttribute("data-document")});
    assert.ok(await dialog.getByRole("heading", {name:"Saved designs"}).isVisible());
    const readbacks = [];
    page.on("request", r => {
      if (r.url().endsWith("/design/preview")) readbacks.push(r.postDataJSON()?.name);
    });
    await knight.focus();
    await knight.press("ArrowRight");
    await knight.press("Enter");
    await dialog.getByRole("button", {name:"Keep editing"}).click();
    assert.equal(await page.locator("#form-width").inputValue(), "29");
    await saved.click();
    await knight.locator("small[hidden]").waitFor({state:"attached"});
    await knight.click();
    await dialog.getByRole("button", {name:"Discard and switch"}).click();
    assert.equal(await page.locator("#design-title").textContent(), "Herringbone knight");
    assert.ok(!readbacks.includes("Herringbone knight"));
  })
);

test("Design keeps layer-snapped bands, sector assignments and a pattern on a saved chess form", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1240,height:840});
    await page.goto(url+"/#design");
    await page.getByRole("button",{name:"Saved designs", exact:true}).click();
    await page.getByRole("button",{name:"Fluted pawn",exact:true}).click();
    const ready=()=>page.waitForFunction(()=>document.querySelector("#design-status")?.textContent==="");
    await ready();
    const handle=page.getByRole("button",{name:/Adjust boundary 1/});
    await handle.press("ArrowUp");await ready();
    assert.equal(await page.locator("#band-to").inputValue(),"11.4");
    await page.locator("#form-sectors").fill("6");
    await page.locator("#form-sectors").press("Enter");await ready();
    assert.match(await page.locator("#design-measures").innerText(), /18 regions/);
    assert.equal(await page.locator(".region-chip").count(),6);
    await page.locator('[data-region="1"]').click();
    await page.locator("#region-pattern").selectOption({label:"Herringbone"});await ready();
    assert.equal(await page.locator("[data-ink]").count(),2);
    await page.getByRole("button",{name:"Save design",exact:true}).click();
    await page.getByLabel("Name",{exact:true}).fill("Patterned pawn");
    await page.getByRole("button",{name:"Save a copy"}).click();
    await page.getByRole("dialog").waitFor({state:"hidden"});
    const catalog=await (await page.request.get(url+"/api/v1/design")).json();
    const saved=catalog.designs.find(d=>d.name==="Patterned pawn");
    const doc=await (await page.request.get(url+"/api/v1/design/documents/"+saved.id)).json();
    assert.equal(doc.regions.length,18);assert.equal(doc.cuts[0],11.4);
    assert.equal(doc.regions[1].pattern,"study-herringbone");
    assert.ok(doc.pattern_specs["study-herringbone"].palette.length===2);
  })
);

test("a Design boundary tracks the surface during a drag and commits a single layer-snapped edit", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({ width: 1240, height: 840 });
    await page.goto(url + "/#design");
    const ready = () => page.waitForFunction(() =>
      document.querySelector("#design-model canvas")?.width > 100 &&
      document.querySelector("#design-status").textContent === "");
    await ready();
    const handle = page.getByRole("button", { name: /Adjust boundary 1/ });
    const height = page.locator("#band-to");
    const guide = page.locator(".design-cut-reference");
    const storedHeight = () => page.evaluate(() =>
      JSON.parse(sessionStorage.getItem("lab-object-design-v1")).cuts[0]);
    const original = await storedHeight();
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const drag = async () => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 42, { steps: 6 });
      await guide.waitFor();
      await page.waitForFunction(start => Number(document.querySelector("#band-to").value) > start, original);
      return Number(await height.inputValue());
    };

    const target = await drag();
    assert.equal(await storedHeight(), original);
    assert.equal(await handle.getAttribute("data-label"), target + " mm");
    assert.ok(Math.abs(target / 0.2 - Math.round(target / 0.2)) < 0.00001);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    assert.equal(Number(await height.inputValue()), original);
    assert.ok(await page.getByRole("button", { name: "Undo" }).isDisabled());

    assert.equal(await drag(), target);
    await page.mouse.up();
    await ready();
    assert.equal(await storedHeight(), target);
    await page.getByRole("button", { name: "Undo" }).click();
    await ready();
    assert.equal(await storedHeight(), original);
    assert.ok(await page.getByRole("button", { name: "Undo" }).isDisabled());

    await page.locator("#design-band").selectOption("1");
    await page.locator("#region-surface").selectOption({ label: "Ribbed Grip" });
    await ready();
    const exactPreview = page.waitForResponse(response =>
      response.url().endsWith("/design/preview") && response.ok() &&
      response.request().postDataJSON().cuts[0] !== original);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 30);
    await exactPreview;
    assert.equal(await storedHeight(), original);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await handle.focus();
    await handle.press("ArrowUp");
    await ready();
    assert.equal(await storedHeight(), +(original + 0.2).toFixed(2));
    assert.ok(await handle.evaluate(button => button === document.activeElement));
  })
);

test("Design fills the viewport, preserves edits across inspector layouts and returns to the originating workspace", () =>
  withDemo(async (page, url) => {
    const ready = () => page.waitForFunction(() =>
      document.querySelector("#design-model canvas")?.width > 100 &&
      document.querySelector("#design-status").textContent === "");
    const back = page.getByRole("link", { name: "Back", exact: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url + "/#parts");
    await page.getByRole("link", { name: "Design", exact: true }).click();
    await ready();
    assert.ok(await page.locator(".rail").isHidden());
    assert.equal(await back.getAttribute("href"), "#parts");
    const model = page.locator("#design-model");
    assert.ok(await page.getByRole("heading", {name: "Inspector"}).isVisible());
    assert.ok(await page.locator(".design-panel-head #design-undo").isDisabled());
    await page.locator("#form-width").fill("29");
    await page.locator("#form-width").press("Enter");
    await ready();

    const touch = await page.context().newCDPSession(page);
    await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    await page.setViewportSize({ width: 375, height: 812 });
    for (const cut of await page.locator(".design-cut").all()) {
      const hit = await cut.boundingBox();
      assert.ok(hit.width >= 44 && hit.x + hit.width <= 375);
    }
    assert.equal(await page.locator("#form-width").inputValue(), "29");
    const sheet = await page.locator(".design-panel").boundingBox();
    const drawing = await model.boundingBox();
    assert.ok(drawing.height >= 180 && drawing.y + drawing.height <= sheet.y + 1);
    const save = page.getByRole("button", { name: "Save design", exact: true });
    const footer = await save.boundingBox();
    assert.ok(footer.y + footer.height <= 812);
    assert.ok(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth + 1 && document.documentElement.scrollHeight <= innerHeight + 1));
    await save.click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await save.evaluate(b => b === document.activeElement));

    await page.reload();
    await ready();
    assert.equal(await back.getAttribute("href"), "#parts");
    await back.click();
    await page.getByRole("heading", { name: "Parts library", exact: true }).waitFor();
    assert.ok(await page.locator(".rail").isVisible());
    await page.getByRole("link", { name: "Design", exact: true }).click();
    await ready();
    assert.equal(await page.locator("#form-width").inputValue(), "29");
  })
);

test("the rook keeps independent sector counts and editable repeats when a band is resized", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width: 1280, height: 860});
    await page.goto(url + "/#design");
    const ready = () => page.waitForFunction(() =>
      document.querySelector("#design-model canvas")?.width > 100 && document.querySelector("#design-status").textContent === "");
    const recipe = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    async function number(selector, value) {
      const field = page.locator(selector);
      await field.fill(String(value));
      await field.press("Enter");
      await ready();
    }
    await ready();
    await page.getByRole("button", {name:"Saved designs",exact:true}).click();
    await page.getByRole("button", {name:"Eighteen-sector rook",exact:true}).click();
    await page.waitForFunction(() => document.querySelector("#design-title").textContent === "Eighteen-sector rook");
    await ready();
    await number("#form-bands", 5);
    await page.selectOption("#design-band", "0");
    await number("#band-sectors", 4);
    await page.selectOption("#design-band", "4");
    await number("#band-sectors", 6);
    const before = await recipe();
    assert.deepEqual(before.band_sectors, [4,18,18,18,6]);
    const sequence = before.band_repeats[4].slice();
    await page.click("#design-repeat");
    await page.click("#rotate-repeat");
    await page.keyboard.press("Escape");
    assert.deepEqual((await recipe()).band_repeats, before.band_repeats);
    await page.click("#design-repeat");
    await page.click("#rotate-repeat");
    sequence.push(sequence.shift());
    await page.selectOption("#repeat-add", String(sequence[0]));
    sequence.push(sequence[0]);
    await page.click("#apply-repeat");
    let doc = await recipe();
    assert.deepEqual(doc.band_repeats[4], sequence);
    assert.deepEqual(doc.regions.slice(0,-6), before.regions.slice(0,-6));
    await number("#band-sectors", 7);
    doc = await recipe();
    assert.deepEqual(doc.regions.slice(-7).map(r => r.filament), Array.from({length:7}, (_,i) => sequence[i%4]));
    await page.click("#design-undo");
    await ready();
    assert.deepEqual((await recipe()).band_sectors,before.band_sectors);
    await page.reload();await ready();
    await page.selectOption("#design-band","4");
    await page.click("#design-repeat");
    assert.equal(await page.locator("[data-step]").count(),4);
    await page.selectOption("#repeat-scope","-1");await page.click("#apply-repeat");
    assert.deepEqual((await recipe()).band_repeats, Array.from({length:5},()=>sequence));
  })
);

test("surface adjustments stay on the selected design region and survive a library revision", () =>
  withDemo(async (page, url) => {
    const api = url + "/api/v1/";
    const get = async path => (await page.request.get(api + path)).json();
    const [base, accent] = await get("filaments");
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const source = (await get("surfaces/profiles")).find(p => p.name === "Coarse Bump");
    const created = await (await page.request.post(api + "surfaces/profiles", {
      data: {...source, name:"Pebble study", pitch:3, bindings:{ground:base.id}},
    })).json();
    const recipe = {name:"Two finishes", form:"cylinder", width:12, height:10, cuts:[], sectors:2,
      regions:[0,1].map(() => ({filament:base.id, surface:created.id+"@1", surface_inks:true}))};
    const design = await (await page.request.post(api + "design/documents", {data:recipe})).json();
    const revision = await (await page.request.put(api+"surfaces/profiles/"+created.id, {
      data:{...created, pitch:6},
    })).json();
    assert.equal(revision.revision, 2);
    await page.setViewportSize({width:1280,height:900});
    await page.goto(url + "/#design"); await page.getByRole("button", {name:"Saved designs",exact:true}).click();
    await page.getByRole("button",{name:"Two finishes",exact:true}).click();
    const ready = () => page.waitForFunction(() => document.querySelector("#design-status")?.textContent === "");
    const region = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")).regions);
    await page.click("#adjust-region-surface"); await ready();
    assert.equal(await page.locator("#design-surf-pitch").inputValue(), "3");
    await page.locator("#design-surf-pitch-range").press("ArrowRight");
    await ready();
    assert.equal((await region())[0].surface_settings.pitch, 3.05);
    assert.equal((await region())[1].surface_settings, undefined);
    await page.locator("#design-surf-height").fill("1.15");
    await page.locator("#design-surf-height").press("Tab"); await ready();
    let requests = 0;
    page.on("request", req => { if (req.url().endsWith("/design/preview")) requests++; });
    await page.locator("#design-ink-relief").selectOption(String(accent.id));
    await ready();
    await page.waitForTimeout(150); // Past the geometry rebuild debounce.
    assert.equal(requests, 0);
    assert.equal((await region())[0].surface_settings.height, 1.15);
    assert.deepEqual((await region())[0].surface_settings.bindings, {relief:accent.id});
    await page.locator("#design-surf-stop0").fill("34"); await page.locator("#design-surf-stop0").press("Tab");
    await ready();
    assert.deepEqual((await region())[0].surface_settings.color_stops, [34,62]);
    await page.click("#design-reset-surface"); await ready();
    assert.equal((await region())[0].surface_settings, undefined);
    await page.click("#design-undo"); await ready();
    assert.equal((await region())[0].surface_settings.height, 1.15);
    await page.click("#design-surface-back"); await page.click("#band-finish"); await ready();
    const applied = (await region())[0].surface_settings;
    assert.deepEqual((await region())[1].surface_settings, applied);
    await page.click("#design-save"); await page.locator("#object-save-form .primary").click();
    await page.waitForFunction(() => !document.querySelector("dialog").open);
    const reopened = await get("design/documents/"+design.id);
    assert.deepEqual(reopened.regions.map(r => r.surface_settings), [applied,applied]);
    assert.equal((await get("surfaces/profiles/"+created.id)).pitch,6);
    assert.equal((await get("surfaces/profiles/"+created.id+"?revision=1")).pitch,3);
    assert.deepEqual(errors, []);
  })
);

test("starter vessels open from the object library and the chip retains its playable thickness and edge repeat", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width: 1240, height: 840});
    await page.goto(url + "/#design");
    const ready = () => page.waitForFunction(() =>
      document.querySelector("#design-model canvas")?.width > 100 &&
      document.querySelector("#design-status").textContent === "");
    for (const key of ["vase", "espresso-cup", "pencil-cup", "poker-chip"]) {
      await page.click("#object-library");
      const card = page.locator('[data-object="' + key + '"]');
      await card.locator("img").evaluate(img => img.decode());
      await card.click();
      await ready();
      assert.equal(await page.locator("#design-title").innerText(), key[0].toUpperCase() + key.slice(1).replace("-", " "));
    }
    assert.equal(await page.locator("#form-height").inputValue(), "3.2");
    assert.equal(await page.locator("#form-height").evaluate(el => el.validity.valid), true);
    await page.selectOption("#design-band", "1");
    assert.equal(await page.locator(".region-chip").count(), 24);
    await page.click("#design-save");
    await page.click("#object-save-form .primary");
    await page.getByRole("dialog").waitFor({state:"hidden"});
    const {designs} = await (await page.request.get(url + "/api/v1/design")).json();
    const chip = designs.find(d => d.form === "poker-chip");
    const saved = await (await page.request.get(url + "/api/v1/design/documents/" + chip.id)).json();
    const [accent, base] = saved.band_repeats[1];
    assert.ok(accent && base && accent !== base);
    for (const side of ["front", "back"]) {
      assert.equal(saved.face_inlays[side].filament, accent);
      assert.equal(saved.face_inlays[side].layers, 3);
      assert.equal(saved.face_inlays[side].diameter_ratio * saved.width, 27.2);
    }
    assert.deepEqual(saved.regions.map(r => r.filament),
      [base, ...Array.from({length:24}, (_, i) => i % 3 === 0 ? accent : base), base]);
  })
);

test("the chip center can be picked, filled on either face, saved and inherited again", () =>
  withDemo(async (page, url) => {
    const filaments = await (await page.request.get(url + "/api/v1/filaments")).json();
    const color = String(filaments[0].id);
    await page.setViewportSize({width:1360,height:860});
    await page.goto(url + "/#design");
    await page.click("#object-library");
    await page.click("[data-object='poker-chip']");
    const ready = () => page.waitForFunction(() => document.querySelector("#design-status")?.textContent === "");
    await ready();
    const stage = page.locator("#design-model");
    await stage.click();
    await page.selectOption("#face-filament", color);
    await ready();
    assert.equal(await page.inputValue("#face-diameter"), "27.2");
    await page.fill("#face-layers","2");
    await page.locator("#face-layers").press("Tab");
    await page.click("#face-copy"); await ready();
    await page.click("#face-switch");
    assert.equal(await page.inputValue("#face-filament"), color);
    await page.fill("#face-diameter", "22"); await page.locator("#face-diameter").press("Tab");
    await page.click("#design-save");
    await page.locator("#object-save-form .primary").click();
    await page.waitForFunction(() => !document.querySelector("dialog").open);
    const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    assert.equal(saved.face_inlays.front.layers,2);
    assert.equal(saved.face_inlays.back.diameter_ratio * saved.width, 22);
    const remote = await (await page.request.get(url+"/api/v1/design/documents/"+saved.id)).json();
    assert.deepEqual(saved.face_inlays, remote.face_inlays);
    await page.selectOption("#face-filament",""); await ready();
    assert.equal(await page.locator("#face-layers").count(),0);
    await page.click("#design-undo"); await ready();
    assert.equal(await page.inputValue("#face-diameter"),"22");
    await page.click("#face-back");
    await page.click("#design-face");
    assert.equal(await page.inputValue("#face-diameter"),"27.2");
  })
);

test("Design centers the title in the canvas toolbar and lets keyboard and touch users choose a filament swatch", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1545, height:1001});
    await page.goto(url + "/#design");
    await page.click("#saved-designs");
    await page.getByRole("button", {name:"Herringbone knight",exact:true}).click();
    await page.waitForFunction(() => document.querySelector("#design-title")?.textContent === "Herringbone knight" &&
      !document.querySelector("dialog[open]") && document.querySelector("#design-status")?.textContent === "");
    const ink = page.getByRole("combobox", {name:"Ink 1", exact:true});
    const title = await page.locator(".design-stage-head #design-title").boundingBox();
    const stage = await page.locator(".design-stage").boundingBox();
    assert.ok(Math.abs(title.x + title.width/2 - stage.x - stage.width/2) < 1);
    const original = await ink.inputValue();
    await ink.focus();
    await ink.press("Space");
    const list = page.getByRole("listbox");
    await list.waitFor();
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    assert.notEqual(await ink.inputValue(), original);
    assert.ok(await ink.evaluate(el => el === document.activeElement));
    await page.click("#design-undo");
    assert.equal(await ink.inputValue(), original);

    const touch = await page.context().newCDPSession(page);
    await touch.send("Emulation.setTouchEmulationEnabled", {enabled:true,maxTouchPoints:1});
    await page.setViewportSize({width:390, height:844});
    await ink.scrollIntoViewIfNeeded();
    const tap = async el => {
      const box = await el.boundingBox();
      await touch.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[{x:box.x+box.width/2, y:box.y+box.height/2}]});
      await touch.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
    };
    await tap(ink);
    const choice = list.getByRole("option", {name:"Mint Green", exact:true});
    await choice.scrollIntoViewIfNeeded();
    const chip = await choice.locator("i").evaluate(i => getComputedStyle(i).backgroundColor);
    await tap(choice);
    assert.equal(await ink.locator("option:checked").textContent(), "Mint Green");
    assert.equal(await ink.locator("..").locator(".choice-chip").evaluate(i => getComputedStyle(i).backgroundColor), chip);
    assert.ok(await list.isHidden());
  })
);

test("Design can flip past the poles and reset its canvas without changing the object", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width: 1440, height: 900});
    await page.goto(url + "/#design");
    const model = page.locator("#design-model");
    await page.waitForFunction(() => document.querySelector("#design-status")?.textContent === "" &&
      document.querySelectorAll(".design-cut").length === 2);
    const waitForBands = upright => page.waitForFunction(expected => {
      const [lower, upper] = document.querySelectorAll(".design-cut");
      if (!lower || !upper) return false;
      const offset = lower.getBoundingClientRect().y - upper.getBoundingClientRect().y;
      return expected ? offset > 0 : offset < 0;
    }, upright);
    const recipe = () => page.evaluate(() => sessionStorage.getItem("lab-object-design-v1"));
    const before = await recipe();
    await waitForBands(true);
    await page.click("#design-regions");
    assert.equal(await page.getAttribute("#design-regions", "aria-pressed"), "true");
    await model.focus();
    for (let i = 0; i < 26; i++) await model.press("ArrowUp");
    await waitForBands(false);
    await page.click("#design-canvas-settings");
    await page.selectOption("#canvas-pattern", "grid");
    await page.locator("#canvas-color").fill("#263238");
    await page.click("#design-fit");
    await waitForBands(true);
    assert.equal(await recipe(), before);
    assert.ok(await page.locator("#design-undo").isDisabled());
    await page.reload();
    await page.waitForSelector('.design-workspace[data-pattern="grid"][data-dark]');
    assert.equal(await page.getAttribute("#design-regions", "aria-pressed"), "true");
  })
);

test("Design camera snaps to six faces and isometric, and shares free orbit with the model", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1500, height:1008});
    await page.goto(url + "/#design");
    const picker = page.getByRole("combobox", {name:"Camera view", exact:true});
    const model = page.locator("#design-model");
    await page.waitForFunction(() => document.querySelector(".design-camera select")?.disabled === false);
    const recipe = await page.evaluate(() => sessionStorage.getItem("lab-object-design-v1"));
    for (const name of ["Front", "Rear", "Left", "Right", "Top", "Bottom", "Isometric"]) {
      await picker.selectOption(name);
      await page.waitForFunction(name => {
        const faces = [...document.querySelectorAll(".camera-cube [data-face]:not([hidden])")];
        if (name === "Isometric") return faces.map(f => f.dataset.face).sort().join() === "Front,Right,Top";
        if (faces.length !== 1 || faces[0].dataset.face !== name) return false;
        const m = new DOMMatrix(getComputedStyle(faces[0]).transform);
        return [m.a - 1, m.b, m.c, m.d - 1, m.e, m.f].every(v => Math.abs(v) < 1e-6);
      }, name);
      assert.equal(await page.locator(".design-guides").isHidden(), ["Top","Bottom"].includes(name));
    }
    const face = page.locator('.camera-cube [data-face="Right"]');
    await face.click();
    await page.waitForFunction(() => document.querySelector(".design-camera select").value === "Right");
    const cube = await page.locator(".camera-orbit").boundingBox();
    await page.mouse.move(cube.x + cube.width/2, cube.y + cube.height/2);
    await page.mouse.down();
    await page.mouse.move(cube.x + cube.width/2 - 30, cube.y + cube.height/2 + 10, {steps:5});
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector(".design-camera select").value === "");
    await picker.selectOption("Top");
    await page.waitForFunction(() => document.querySelector(".design-guides").hidden);
    await model.press("ArrowDown");
    await page.waitForFunction(() => document.querySelector(".design-camera select").value === "");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("lab-object-design-v1")), recipe);
    assert.ok(await page.locator("#design-undo").isDisabled());
    await page.setViewportSize({width:390,height:844});
    const layout = await page.evaluate(() => {
      const rect = s => document.querySelector(s).getBoundingClientRect();
      return [rect(".design-camera").bottom, rect(".design-panel").top,
        rect(".design-camera select").right, rect(".camera-orbit").left, document.documentElement.scrollWidth];
    });
    assert.ok(layout[0] <= layout[1] && layout[2] <= layout[3] && layout[4] === 390);
  })
);

test("Assisted and free orbit apply to both the canvas and cube and survive a reload", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1500,height:1008});
    await page.goto(url + "/#design");
    const picker = page.getByRole("combobox", {name:"Camera view", exact:true});
    const stage = page.locator("#design-model");
    const cube = page.locator(".camera-orbit");
    const control = page.locator(".design-camera");
    const faces = () => page.locator(".camera-cube").evaluate(async el => {
      await new Promise(requestAnimationFrame);
      return Object.fromEntries([...el.querySelectorAll("[data-face]:not([hidden])")].map(side => {
        const {a,b,c,d} = new DOMMatrix(getComputedStyle(side).transform);
        return [side.dataset.face, [a,b,c,d]];
      }));
    });
    async function drag(target, path, axis) {
      const box = await target.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (const [dx,dy] of path) await page.mouse.move(x+dx, y+dy);
      assert.equal(await control.getAttribute("data-orbit-axis"), axis);
      await page.mouse.up();
      assert.equal(await control.getAttribute("data-orbit-axis"), null);
      return faces();
    }
    const horizontal = [[2,-3], [6,4], [14,6], [52,-16], [32,21], [68,-18]];
    const vertical = horizontal.map(([x,y]) => [y,-x]);
    const assistedOption = page.getByRole("radio", {name:"Assisted", exact:true});
    const freeOption = page.getByRole("radio", {name:"Free", exact:true});
    await page.click("#design-canvas-settings");
    assert.ok(await assistedOption.isChecked());
    await page.keyboard.press("Escape");

    for (const target of [stage, cube]) {
      for (const [view, path, axis] of [
        ["Front", horizontal, "horizontal"], ["Isometric", horizontal, "horizontal"],
        ["Top", horizontal, "horizontal"], ["Front", vertical, "vertical"],
      ]) {
        await picker.selectOption(view);
        const before = await faces();
        const straight = await drag(target, path.map(([x,y]) => axis === "horizontal" ? [x,0] : [0,y]), axis);
        await picker.selectOption(view);
        const wobbly = await drag(target, path, axis);
        assert.deepEqual(wobbly, straight);
        assert.notDeepEqual(wobbly, before);
        if (view === "Isometric") {
          // The screen area of the top face measures the elevation above the plate.
          const area = ([a,b,c,d]) => Math.abs(a*d - b*c);
          assert.ok(Math.abs(area(before.Top) - area(wobbly.Top)) < .00001);
        }
      }
      await picker.selectOption("Front");
      const diagonal = await drag(target, [[6,-5],[13,-12],[26,-24]], null);
      assert.ok(diagonal.Top || diagonal.Bottom);
      assert.ok(diagonal.Left || diagonal.Right);
    }
    const pose = await faces();
    await page.click("#design-canvas-settings");
    await freeOption.check();
    await page.keyboard.press("Escape");
    assert.deepEqual(await faces(), pose);
    for (const target of [stage, cube]) {
      await picker.selectOption("Front");
      const free = await drag(target, horizontal, null);
      assert.ok(free.Top || free.Bottom);
      assert.ok(free.Left || free.Right);
    }
    await page.reload();
    await page.click("#design-canvas-settings");
    assert.ok(await freeOption.isChecked());
    await page.keyboard.press("Escape");
    await picker.selectOption("Front");
    await drag(stage, vertical, null);
    await page.click("#design-canvas-settings");
    await assistedOption.check();
    await page.keyboard.press("Escape");
    await drag(stage, horizontal, "horizontal");
    assert.ok(await page.locator("#design-undo").isDisabled());
  })
);

test("region actions isolate the picked volume and split its band on the clicked print layer", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1280, height:860});
    await page.goto(url + "/#design");
    const recipe = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    const ready = () => page.waitForFunction(() => document.querySelector(".design-camera select")?.disabled === false &&
      document.querySelector("#design-status").textContent === "");
    await ready();
    const before = await recipe();
    // Aim at a layer center so rounding the pointer to a screen pixel cannot
    // move the hit across the halfway point into an adjacent print layer.
    const cut = +(Math.round(0.4 * before.height / before.layer) * before.layer).toFixed(4);
    const band = before.cuts.findIndex(end => end > cut);
    assert.ok(band > 0);
    await page.getByRole("combobox", {name:"Camera view"}).selectOption("Front");
    await page.waitForFunction(() =>
      document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length === 1 &&
      !document.querySelector('.camera-cube [data-face="Front"]').hidden);
    const model = page.locator("#design-model");
    const box = await model.boundingBox();
    const scale = Math.min(box.width * .68 / before.width, box.height * .83 / Math.max(before.height, before.width * .85));
    const position = {x:box.width / 2, y:box.height / 2 - (cut - before.height / 2) * scale};
    const menu = page.locator("#design-region-menu");
    let builds = 0;
    page.on("request", req => { if (req.url().endsWith("/design/preview")) builds++; });
    await model.click({position});
    assert.ok(await page.locator("#design-show-all").isVisible());
    await model.click({position, button:"right"});
    await menu.getByRole("button", {name:"Isolate band " + (band + 1)}).click();
    await page.locator(".design-guides").waitFor({state:"hidden"});
    assert.deepEqual(await recipe(), before);
    assert.equal(builds, 0);
    // The cap and exterior remain selectable when the rest of the object is hidden.
    await model.click({position, button:"right"});
    await menu.getByRole("button", {name:"Add height band at " + cut + " mm"}).click();
    await ready();
    const after = await recipe();
    assert.deepEqual(after.cuts, [...before.cuts.slice(0,band), cut, ...before.cuts.slice(band)]);
    assert.deepEqual(after.regions, [...before.regions.slice(0,band), before.regions[band], ...before.regions.slice(band)]);
    await page.click("#design-undo");
    await ready();
    assert.deepEqual(await recipe(), before);
    await model.click({position, button:"right"});
    await menu.getByRole("button", {name:"Change filament…"}).click();
    const list = page.getByRole("listbox", {name:"Color options"});
    const row = list.locator('[role=option][aria-selected=false]').last();
    await row.click();
    const edited = await recipe();
    assert.notEqual(edited.regions[band].filament, before.regions[band].filament);
    assert.deepEqual(edited.regions.filter((_,i) => i !== band), before.regions.filter((_,i) => i !== band));
    await page.locator("#design-show-all").click();
    assert.ok(await page.locator("#design-show-all").isHidden());
  })
);

test("resizing height bands retains irregular cuts, repeats and independent nested finish assignments", async () => {
  const {planBands, resizeBands} = await import("../../labstudio/static/design-bands.js");
  const doc = {height:40, layer:.2, cuts:[2,30], sectors:1, band_sectors:[1,2,1], band_repeats:[[],[2,3],[]],
    regions:[{filament:1},{filament:2,surface:"7@1",surface_settings:{bindings:{relief:4}}},
      {filament:3,pattern:"study-local-stripe"},{filament:5}]};
  const layout = planBands(doc, 4);
  assert.deepEqual(layout.map(s => s.to), [2,16,30,40]);
  assert.deepEqual(layout.map(s => s.source.index), [0,1,1,2]);
  resizeBands(doc, layout.slice(0,-1).map(s => s.to), layout.map(s => s.source), layout.map(s => s.source.count), 3);
  assert.deepEqual(doc.band_sectors,[1,2,2,1]);
  assert.deepEqual(doc.band_repeats,[[],[2,3],[2,3],[]]);
  assert.deepEqual(doc.regions.slice(1,3),doc.regions.slice(3,5));
  doc.regions[1].surface_settings.bindings.relief = 11;
  assert.equal(doc.regions[3].surface_settings.bindings.relief,4);
  assert.equal(planBands(doc,5,{index:1,z:2}),null);
  assert.equal(planBands({...doc,cuts:[20],band_sectors:[48,48]},3),null);
  const merged = planBands(doc,3);
  assert.deepEqual(merged.map(s => s.to),[16,30,40]);
  assert.equal(merged[0].source.index,1);
});

test("a sliced Design layer uses real path data, follows its printer profile, and restores the editable model", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1280,height:860});
    // Keep the browser regression independent of a host slicer installation.
    // The parser test and the local CLI smoke test cover the actual slicer's output.
    await page.route("**/api/v1/process-presets", route => route.fulfill({json:{
      project_export:true, machines:{P1S:["Standard"],P2S:["Standard"]}, plates:["Textured PEI Plate"]}}));
    const requests=[];
    await page.route("**/api/v1/design/slice", route => {
      requests.push(route.request().postDataJSON());
      const meta={purge_matrix:[0,600,200,0],nozzle_mm:.6,layers:[{z:.2,height:.2,end:1,tools:[1]},{z:.36,height:.16,end:4,tools:[1,2]}],bounds:[0,0,15,15],
        placement:[0,1,0,-1,0,0,0,0,1,15,15,0],
        channels:[{id:1,name:"Mint",color:"#88dd88",grams:1.25},{id:2,name:"Blue",color:"#4455ff",grams:2.5}],seconds:85,
        breakdown:{changes:1,use:{model:{volume:2060,grams:2.6},purge:{volume:750,grams:.94},tower:{volume:170,grams:.21}},feature_seconds:{Flush:18,Travel:6}}};
      const raw=Buffer.from(JSON.stringify(meta)), size=4*Math.ceil(raw.length/4);
      const head=Buffer.alloc(size+4,32);head.writeUInt32LE(size);raw.copy(head,4);
      const data=new Float32Array([0,0,.2,15,0,.2,.4,.2,1, 0,1,.4,15,15,.4,.4,.2,2, 15,15,.4,1,15,.4,.4,.2,1, 1,15,.4,14,2,.4,.4,.2,2]);
      return route.fulfill({contentType:"application/octet-stream",body:Buffer.concat([head,Buffer.from(data.buffer)])});
    });
    await page.goto(url+"/#design");
    await page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false);
    const draft=()=>page.evaluate(()=>sessionStorage.getItem("lab-object-design-v1"));
    const before=await draft();
    const model = page.locator("#design-model");
    const editBounds = await model.boundingBox();
    await page.click("#design-slice");await page.locator(".show-roads").waitFor();
    assert.deepEqual(await model.boundingBox(),editBounds);
    assert.equal(await page.locator("#slice-layer").inputValue(),"2");
    await page.getByLabel("Single layer",{exact:true}).check();
    const path = page.getByRole("slider", {name:"Toolpath",exact:true});
    const current = page.locator(".slice-filaments li:has(.slice-current:visible)");
    assert.ok(await page.getByRole("region",{name:"Object viewport"}).getByRole("slider",{name:"Preview layer"}).isVisible());
    assert.equal(await page.locator("#slice-weight").textContent(),"3.75 g");
    assert.equal(await page.locator("#slice-time").textContent(),"2 min");
    assert.match(await page.locator(".slice-material").innerText(), /Color-change purge\s+750\s+0.94 g/);
    await page.selectOption("#slice-scope","layer");
    assert.equal(await page.inputValue("#slice-speed"),"4");
    assert.equal(await page.locator("#slice-thickness").textContent(),"0.16 mm thick");
    assert.equal(await page.locator("#slice-nozzle").textContent(),"0.6 mm nozzle");
    const printProfile = page.locator(".slice-profile select");
    const profileWidth = (await printProfile.boundingBox()).width;
    await page.locator(".slice-timing summary").click();
    assert.equal(await page.locator(".slice-donut strong").innerText(),"75%");
    assert.equal(await page.locator(".slice-timing dl div").count(),2);
    assert.equal((await printProfile.boundingBox()).width,profileWidth);
    const player = await page.locator(".design-stage-foot .slice-transport").boundingBox();
    const stageBounds = await page.locator(".design-stage").boundingBox();
    assert.ok(Math.abs(player.x + player.width/2 - stageBounds.x - stageBounds.width/2) < 1);
    await page.getByRole("button",{name:"Play preview"}).click();
    await page.waitForFunction(()=>+document.querySelector("#slice-path").value > 0);
    assert.equal(await page.locator("#slice-layer").inputValue(),"2");
    await page.getByRole("button",{name:"Pause preview"}).click();
    const paused=await path.inputValue();
    await page.waitForTimeout(100);
    assert.equal(await path.inputValue(),paused);
    await page.getByRole("button",{name:"Play preview"}).click();
    await page.getByRole("button",{name:"Play preview"}).waitFor();
    assert.equal(await path.inputValue(),"3");
    await path.press("Home");
    assert.equal(await path.inputValue(),"0");
    assert.equal(await current.count(),0);
    await path.press("ArrowRight");
    assert.match(await current.textContent(),/Blue/);
    await page.locator(".slice-path-tip").waitFor();
    // The path tip is a fixed 3D landmark in both modes. Its screen position
    // detects changes to zoom and framing as well as the camera's orientation.
    const tip = page.locator(".slice-path-tip");
    const projectedTip = () => tip.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return [el.style.left, el.style.top];
    });
    const camera = page.getByRole("combobox",{name:"Camera view"});
    // The second road ends at the translated design origin (15,15) on
    // the plate. Top view puts that landmark at the exact viewport center.
    await camera.selectOption("Top");
    const topTip = (await projectedTip()).map(parseFloat);
    const viewport = await model.evaluate(el => [el.clientWidth, el.clientHeight]);
    assert.deepEqual(topTip,viewport.map(size => size / 2));
    await camera.selectOption("Left");
    await path.press("ArrowRight");
    const sideTip = (await projectedTip()).map(parseFloat);
    // The next road ends at plate (1,15), model (0,14) after its quarter turn.
    // Left view looks along -X and puts positive model Y left of center.
    assert.ok(sideTip[0] < topTip[0] - 20);
    await path.press("ArrowLeft");
    await camera.selectOption("Isometric");
    const singleTip = await projectedTip();
    await page.getByLabel("Build up",{exact:true}).check();
    assert.deepEqual(await projectedTip(),singleTip);
    assert.equal(await camera.inputValue(),"Isometric");
    await model.press("ArrowLeft");
    const orbitedTip = await projectedTip();
    assert.notDeepEqual(orbitedTip,singleTip);
    await model.dispatchEvent("wheel",{deltaY:-210});
    const zoomedTip = await projectedTip();
    assert.notDeepEqual(zoomedTip,orbitedTip);
    await page.getByLabel("Single layer",{exact:true}).check();
    assert.deepEqual(await projectedTip(),zoomedTip);
    assert.equal(await camera.inputValue(),"");
    await page.click("#design-slice");
    assert.deepEqual(await model.boundingBox(),editBounds);
    await page.click("#design-slice");
    await tip.waitFor();
    assert.deepEqual(await projectedTip(),zoomedTip);
    await path.press("ArrowRight");
    assert.match(await current.textContent(),/Mint/);
    await path.press("End");
    assert.match(await current.textContent(),/Blue/);
    await page.locator(".slice-path-tip").waitFor({state:"hidden"});
    await page.locator("#slice-range").press("Home");
    assert.equal(await page.locator("#slice-height").textContent(),"0.2 mm");
    assert.match(await page.locator(".slice-filaments li:not(.inactive)").textContent(),/Mint/);
    assert.equal(requests.length,1);
    const other=requests[0].standard_machine==="P1S"?"P2S":"P1S";
    await page.selectOption(".slice-profile select",other);
    await page.locator(".show-roads").waitFor();
    assert.equal(requests[1].standard_machine,other);
    assert.equal(await page.locator("#slice-height").textContent(),"0.2 mm");
    await page.click("#design-slice");await page.click("#design-slice");
    await page.locator(".show-roads").waitFor();assert.equal(requests.length,2);
    await page.getByText("Purge Studio",{exact:true}).click();
    await page.getByLabel("Add recovery bead").check();
    await page.getByText("Directional overrides",{exact:true}).click();
    await page.getByRole("spinbutton",{name:"Mint to Blue flush percent"}).fill("25");
    await page.getByRole("button",{name:"Slice study"}).click();
    await page.getByText("Slice comparison",{exact:true}).waitFor();
    assert.equal(requests[2].purge_plan.pairs["1>2"],25);
    assert.ok(requests[2].purge_plan.bead_height > 0);
    assert.match(await page.locator(".purge-compare table").innerText(),/Bead · purge paths/);
    await page.getByRole("button",{name:"Restore stock"}).click();
    await page.locator(".show-roads").waitFor();
    assert.ok(!("purge_plan" in requests[3]));
    await page.click("#design-slice");assert.ok(await page.locator("#design-inspector").isVisible());
    assert.equal(await draft(),before);
    await page.setViewportSize({width:375,height:812});
    const portraitBounds = await model.boundingBox();
    await page.click("#design-slice");
    await page.locator(".show-roads").waitFor();
    assert.deepEqual(await model.boundingBox(),portraitBounds);
  })
);

test("Explore previews real meshes, keeps the base pinned and saves distinct editable designs", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({width:1440, height:930});
    await page.goto(url + "/#design");
    await page.click("#object-library");
    await page.click('[data-object="pencil-cup"]');
    await page.click("#design-explore");
    await page.selectOption("[name=mode]", "color");
    await page.check("[name=pinBase]");
    await page.click("#explore-run");
    await page.waitForFunction(() => document.querySelector("#explore-result-title")?.textContent === "20 variations"
      && !document.querySelector("#explore-run").disabled);
    const cards = page.locator(".explore-card");
    await cards.nth(0).locator("[data-compare]").check();
    await cards.nth(1).locator("[data-compare]").check();
    await page.click('[data-view="compare"]');
    assert.equal(await cards.count(), 2);
    await page.waitForFunction(() => [...document.querySelectorAll(".explore-model canvas")]
      .every(c => c.getBoundingClientRect().height > 50 && c.parentElement.querySelector("small").hidden));
    await cards.nth(0).locator("[data-design-preview]").click();
    await page.click("#explore-keep");
    await page.waitForFunction(() => document.querySelector(".explore-status")?.textContent.startsWith("Saved "));
    await cards.nth(1).locator("[data-design-preview]").click();
    await page.click("#explore-accept");
    await page.waitForSelector(".explore-workspace", {state:"detached"});
    const designs = await (await page.request.get(url + "/api/v1/design")).json();
    const saved = designs.designs.filter(d => d.name.startsWith("Pencil cup · "));
    assert.equal(saved.length, 2);
    const recipes = await Promise.all(saved.map(async d =>
      (await page.request.get(url + "/api/v1/design/documents/" + d.id)).json()));
    assert.equal(recipes[0].regions[0].filament, recipes[1].regions[0].filament);
    assert.ok(recipes[0].regions[0].filament);
    assert.equal(await page.inputValue("#form-height"), "92");
  })
);


test("Explore reopens a host shortlist and refines its native variation as a separate session", () =>
  withDemo(async (page,url) => {
    await page.setViewportSize({width:1280,height:860});
    await page.goto(url+"/#design");await page.click("#object-library");await page.click('[data-object="pencil-cup"]');await page.click("#design-explore");
    await page.selectOption("[name=mode]","color");await page.fill("[name=count]","3");await page.click("#explore-run");
    await page.waitForFunction(()=>document.querySelector("#explore-result-title")?.textContent==="3 variations" && !document.querySelector("#explore-run").disabled);
    const parent=await page.locator("[name=history]").inputValue();
    const mark=page.waitForResponse(r=>r.url().endsWith("/shortlist"));await page.check('[data-compare="2"]');await mark;
    const fresh=await page.context().browser().newPage({viewport:{width:1280,height:860}});
    await fresh.goto(url+"/#design");await fresh.click("#design-explore");await fresh.locator(`[name=history] option[value="${parent}"]`).waitFor({state:"attached"});
    await fresh.selectOption("[name=history]",parent);await fresh.waitForFunction(()=>document.querySelector('[data-compare="2"]')?.checked);
    await fresh.click('[data-view="compare"]');assert.equal(await fresh.locator(".explore-card").count(),1);
    const candidate=await fresh.locator(".explore-card b").innerText();await fresh.click(".explore-model");await fresh.click("#explore-refine");
    assert.equal(await fresh.locator(".explore-controls h2").innerText(),candidate);assert.equal(await fresh.locator('[name=tier]').inputValue(),"");
    assert.equal(await fresh.locator(".explore-card").count(),1);
    await fresh.selectOption("[name=mode]","prompt");await fresh.fill("[name=prompt]","make the cup 79 mm tall");await fresh.click("#explore-run");
    await fresh.waitForFunction(()=>document.querySelector("#explore-result-title")?.textContent==="1 variation" && !document.querySelector("#explore-run").disabled);
    const child=await fresh.locator("[name=history]").inputValue();assert.notEqual(child,parent);
    const result=await (await fresh.request.get(url+"/api/v1/explore/sessions/"+child)).json();
    assert.equal(result.parent_candidate.session_id,parent);assert.equal(result.parent_candidate.candidate_id,"2");
    assert.equal(result.candidates[0].design.height,79);assert.equal(result.accepted_design,null);
    await fresh.click("#explore-parent");await fresh.waitForFunction(()=>document.querySelector('[data-compare="2"]')?.checked);
    assert.equal(await fresh.locator(".explore-detail h3").innerText(),candidate);
    await fresh.close();
  })
);

test("Design stamps follow the visible curved face, repeat, edit, undo, save and reopen", () =>
  withDemo(async (page,url)=>{
    await page.setViewportSize({width:1420,height:900});
    const errors=[];page.on("pageerror",e=>errors.push(e.message));
    const ready=()=>page.waitForFunction(()=>document.querySelector(".design-camera select")?.disabled===false && !document.querySelector("#design-status").textContent);
    const recipe=()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    const clickApply=async()=>{
      await page.click("#stamp-apply");
      await page.waitForFunction(()=>!document.querySelector("#stamp-form") || !!document.querySelector(".stamp-error")?.textContent,{},{timeout:90000});
      assert.equal(await page.locator(".stamp-error").allTextContents()+"","");
      await ready();
    };
    await page.goto(url+"/#design");
    await page.click("#object-library");
    await page.click("[data-object='espresso-cup']");
    await ready();
    await page.getByLabel("Camera view").selectOption("Front");
    await page.waitForFunction(()=>document.querySelectorAll(".camera-cube [data-face]:not([hidden])").length===1);
    await page.click("#stamp-add");
    assert.equal(await page.locator("#stamp-apply").isEnabled(),false);
    const stage=page.locator("#design-model"), box=await stage.boundingBox();
    const position={x:box.width*.57,y:box.height*.52};
    await stage.hover({position});
    await page.locator(".stamp-footprint").waitFor();
    await stage.click({position});
    await page.fill("#stamp-size","4.2");
    await page.fill("#stamp-depth","0.7");
    await page.fill("#stamp-rotation","20");
    await page.fill("#stamp-repeat","5");
    await page.fill("#stamp-name","Orbit");
    const color=await page.locator("#stamp-filament option").nth(1).getAttribute("value");
    await page.selectOption("#stamp-filament",color);
    if(process.env.STAMP_SHOTS) await page.screenshot({path:path.join(process.env.STAMP_SHOTS,"placement.png")});
    await clickApply();
    const mark=(await recipe()).stamps[0];
    assert.equal(mark.name,"Orbit"); assert.equal(mark.shape,"star"); assert.equal(mark.repeat,5);
    assert.equal(mark.filament,+color);assert.equal(mark.size,4.2);assert.equal(mark.rotation,20);
    assert.ok(mark.normal[0]>.1 && mark.normal[1]<-.5,JSON.stringify(mark));
    assert.ok(mark.anchor[0]>0 && mark.anchor[1]<0 && mark.anchor[2]>.3 && mark.anchor[2]<.6);
    if(process.env.STAMP_SHOTS) await page.screenshot({path:path.join(process.env.STAMP_SHOTS,"stamped-cup.png")});
    // Select the generated stamp on the canvas, then change its shape and operation.
    await stage.click({position});
    await page.waitForSelector("#stamp-form");
    await page.click('[data-stamp-shape="dot"]');await page.click('[data-stamp-shape="dome"]');
    await page.click('[data-stamp-shape="heart"]');
    await page.selectOption("#stamp-mode","recessed");
    await page.fill("#stamp-depth","0.35"); await clickApply();
    assert.equal((await recipe()).stamps[0].shape,"heart");
    assert.equal((await recipe()).stamps[0].filament,0);
    await page.click("#design-undo");await ready();assert.deepEqual((await recipe()).stamps[0],mark);
    await page.click("#design-redo");await ready();
    await page.click("#design-save");
    await page.locator("#object-save-form .primary").click();await page.getByRole("dialog").waitFor({state:"hidden"});
    const saved=await recipe();
    const stored=await (await page.request.get(url+"/api/v1/design/documents/"+saved.id)).json();
    assert.deepEqual(stored.stamps,saved.stamps);
    await page.reload();await ready();await page.click('[data-stamp-index="0"]');
    assert.equal(await page.inputValue("#stamp-mode"),"recessed");
    await page.click(".stamp-remove"); await page.waitForSelector("#stamp-add");assert.equal((await recipe()).stamps.length,0);
    await page.click("#design-save");await page.locator("#object-save-form .primary").click();await page.getByRole("dialog").waitFor({state:"hidden"});
    const cleared=await (await page.request.get(url+"/api/v1/design/documents/"+saved.id)).json();
    assert.deepEqual(cleared.stamps||[],[]);assert.deepEqual(errors,[]);
  })
);

test("Object library opens collections, saved designs and reference forms from the Studio navigation", {timeout:90000}, () =>
  withDemo(async (page,url) => {
    await page.setViewportSize({width:1360,height:900});
    await page.goto(url+"/#library");
    const nav = page.getByRole("navigation",{name:"Studio workspace"});
    const libraryLink = nav.getByRole("link",{name:"Object library",exact:true});
    await libraryLink.click();
    await page.waitForURL("**/#objects");
    const main = page.locator("#main");
    const openCard = name => main.getByText(name,{exact:true}).click();
    const draft = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
    async function opened(title) {
      await page.waitForFunction(name => document.querySelector("#design-title")?.textContent === name, title);
      return draft();
    }
    async function editorBack(expected) {
      await page.locator(".design-exit").click();
      await page.waitForURL(expected);
      assert.ok(await libraryLink.getAttribute("aria-current"));
    }

    await openCard("Chess studies");
    await main.getByText("Collection pawn",{exact:true}).waitFor();
    await main.getByText("Collection rook",{exact:true}).waitFor();
    const collectionURL = page.url();
    assert.notEqual(new URL(collectionURL).hash,"#objects");
    await page.reload();
    await openCard("Collection pawn");
    const member = await opened("Collection pawn");
    assert.ok(member.id);
    assert.equal(member.form,"pawn");
    await editorBack(collectionURL);
    await main.getByText("Collection rook",{exact:true}).waitFor();

    await libraryLink.click();
    await main.locator('a[href="#objects/designs"]').click();
    await page.waitForURL("**/#objects/designs");
    await openCard("Fluted pawn");
    const saved = await opened("Fluted pawn");
    assert.ok(saved.id);
    assert.notEqual(saved.id,member.id);
    await editorBack("**/#objects/designs");

    await main.locator('a[href="#objects/forms"]').click();
    await page.waitForURL("**/#objects/forms");
    await main.locator('[data-object="espresso-cup"]').click();
    const fresh = await opened("Espresso cup");
    assert.equal(fresh.form,"espresso-cup");
    assert.ok(!fresh.id, "opening a reference form starts a fresh design");
    await editorBack("**/#objects/forms");
    await main.locator('[data-object="espresso-cup"]').waitFor();
  })
);

test("home collection edits preserve a member's working draft and support a new collection", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#objects");
    await page.getByRole("link", {name:"Chess studies"}).click();
    await page.getByRole("button", {name:"Open Collection pawn"}).click();
    await page.locator("#form-height").fill("55");
    await page.locator("#form-height").press("Enter");
    await page.locator(".design-exit").click();
    await page.locator(".collection-variable").filter({hasText:"Base height"}).click();
    const form = page.locator("#collection-variable-form");
    await form.locator("[name=value]").fill("10");
    await form.getByRole("button", {name:"Save variable"}).click();
    await form.waitFor({state:"detached"});

    await page.getByRole("button", {name:"Open Collection rook"}).click();
    await page.getByRole("button", {name:"Keep editing"}).click();
    assert.equal(await page.locator("#design-title").textContent(), "Collection pawn");
    assert.equal(await page.locator("#form-height").inputValue(), "55");
    assert.equal(await page.locator("#band-to").inputValue(), "10");
    await page.locator(".design-exit").click();
    await page.getByRole("link", {name:"All collections", exact:false}).click();
    await page.getByRole("button", {name:"New collection"}).click();
    await page.getByLabel("Collection name").fill("Tabletop set");
    await page.getByRole("button", {name:"Create collection"}).click();
    await page.getByRole("heading", {name:"Tabletop set"}).waitFor();
    await page.getByRole("button", {name:"Add saved design"}).click();
    await page.getByLabel("Saved design", {exact:true}).selectOption({label:"Fluted pawn"});
    await page.getByRole("button", {name:"Add design", exact:true}).click();
    await page.getByRole("button", {name:"Open Fluted pawn"}).waitFor();
    await page.reload();
    await page.getByRole("button", {name:"Open Fluted pawn"}).waitFor();
  })
);
