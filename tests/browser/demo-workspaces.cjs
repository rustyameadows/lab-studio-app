// Run with Playwright installed. Set LAB_STUDIO_BROWSER=webkit to test WebKit.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const { createInterface } = require("node:readline");
const test = require("node:test");
const { chromium, devices, webkit } = require("playwright");

const launchBrowser = () => process.env.LAB_STUDIO_BROWSER === "webkit"
  ? webkit.launch()
  : chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });

async function withDemo(run, pageOptions = { viewport: { width: 390, height: 844 } }) {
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
    browser = await launchBrowser();
    const page = await browser.newPage(pageOptions);
    await run(page, url);
  } finally {
    await browser?.close();
    lines.close();
    host.kill("SIGINT");
    if (host.exitCode === null && host.signalCode === null) await once(host, "exit");
  }
}

test("iPhone Home Screen metadata points to a standalone Lab Studio and its branded icons", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#library");
    const metadata = await page.evaluate(() => ({
      manifest: document.head.querySelector('link[rel="manifest"]').getAttribute("href"),
      icon: document.head.querySelector('link[rel="apple-touch-icon"]').getAttribute("href"),
      viewport: document.head.querySelector('meta[name="viewport"]').content,
    }));
    assert.match(metadata.viewport, /viewport-fit=cover/);
    assert.doesNotMatch(metadata.viewport, /user-scalable|maximum-scale/);

    const response = await page.request.get(url + metadata.manifest);
    assert.equal(response.ok(), true);
    assert.match(response.headers()["content-type"], /^application\/manifest\+json\b/);
    const manifest = await response.json();
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/#library");
    const icons = [...manifest.icons, { src: metadata.icon, sizes: "180x180" }];
    for (const icon of icons) {
      const file = await page.request.get(url + icon.src);
      assert.equal(file.ok(), true);
      assert.match(file.headers()["content-type"], /^image\/png\b/);
      const body = await file.body();
      assert.equal(body.subarray(1, 4).toString("ascii"), "PNG");
      assert.equal(body.readUInt32BE(16) + "x" + body.readUInt32BE(20), icon.sizes);
    }
  }, devices["iPhone 13"])
);

test("iPhone taps open the reel and editor while controls fit the usable screen", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#library");
    const library = page.getByRole("heading", { name: /Filament library/ });
    await library.waitFor();
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    const fontSize = (element) => element.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    const navigation = page.getByRole("navigation", { name: "Studio workspace" });
    assert.ok((await navigation.getByRole("link", { name: "Devices" }).boundingBox()).height >= 44);
    assert.ok(await fontSize(page.locator(".search input")) >= 16);
    assert.ok(await fontSize(page.locator(".filters select").first()) >= 16);

    const picker = page.locator("#view-picker summary");
    const dialog = page.getByRole("dialog");
    await picker.tap();
    await page.getByRole("button", { name: "Spool shelf", exact: true }).tap();
    const shelf = page.getByRole("group", { name: "Spool shelf", exact: true });
    await shelf.getByRole("button", { name: /Ice Blue/ }).tap();
    await dialog.getByRole("heading", { name: "Ice Blue", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).tap();
    await dialog.waitFor({ state: "hidden" });

    await picker.tap();
    await page.getByRole("button", { name: "Spool color wheel", exact: true }).tap();
    const wheel = page.getByRole("group", { name: "Spool color wheel", exact: true });
    await wheel.getByRole("button", { name: /Lemon Yellow/ }).tap();
    await dialog.getByRole("heading", { name: "Lemon Yellow", exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Close", exact: true }).tap();
    await dialog.waitFor({ state: "hidden" });

    await page.setViewportSize(devices["iPhone 13 landscape"].viewport);
    // Desktop WebKit does not provide notch geometry. Supply representative
    // insets to exercise the same constraints that an iPhone provides.
    await page.addStyleTag({
      content: ":root { --safe-top: 21px; --safe-right: 44px; --safe-bottom: 19px; --safe-left: 44px; }",
    });
    await page.getByRole("button", { name: "Add filament", exact: true }).tap();
    const name = dialog.getByRole("textbox", { name: "Color / spool name" });
    await name.tap();
    await name.fill("iPhone-only draft");
    assert.equal(await name.inputValue(), "iPhone-only draft");
    assert.ok(await fontSize(name) >= 16);
    const box = await dialog.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(box.x >= 44 && box.x + box.width <= viewport.width - 44);
    assert.ok(box.y >= 21 && box.y + box.height <= viewport.height - 19);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await dialog.getByLabel("Material", { exact: true }).fill("PLA");
    await dialog.getByRole("button", { name: "Save filament", exact: true }).tap();
    await dialog.waitFor({ state: "hidden" });
    const rows = await (await page.request.get(url + "/api/v1/filaments")).json();
    assert.ok(rows.some(row => row.name === "iPhone-only draft" && row.material === "PLA"));
  }, devices["iPhone 13"])
);

test("iPhone navigation fits all seven workspaces and exports a swatch", () =>
  withDemo(async (page, url) => {
    await page.goto(url + "/#library");
    const navigation = page.getByRole("navigation", { name: "Studio workspace" });
    for (const workspace of [
      "Filament library", "Surface library", "Parts library", "Palettes",
      "Devices", "Print preferences", "Swatch bench",
    ]) {
      await navigation.getByRole("link", { name: workspace, exact: true }).tap();
      await page.getByRole("heading", { level: 1 }).filter({ hasText: workspace }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, workspace);
    }
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: /^Download (STL|3MF)$/ }).tap();
    const download = await pending;
    assert.match(download.suggestedFilename(), /\.(stl|3mf)$/i);
    assert.equal(await download.failure(), null);
  }, devices["iPhone 13"])
);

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
    assert.equal((await request).postDataJSON().text_filament, black.id);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await choice.inputValue(), String(black.id));
    await page.getByRole("button", { name: "Save swatch style" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.reload();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download 3MF", exact: true }).click(),
    ]);
    assert.match(download.suggestedFilename(), /-medallion\.3mf$/);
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

test("the Spool color wheel keeps its chromatic ring and adapts the neutral positions", () =>
  withDemo(async (page, url) => {
    await page.setViewportSize({ width: 551, height: 900 });
    await page.addInitScript(() => localStorage.setItem("lab-studio.library-view", "wheel"));
    await page.goto(url + "/#library");
    const stage = page.getByRole("group", { name: "Spool color wheel", exact: true });
    const ring = stage.getByRole("group", { name: "Chromatic spools", exact: true });
    const neutrals = stage.getByRole("group", { name: "Neutral spools", exact: true });
    await ring.getByRole("button").first().waitFor();
    await neutrals.getByRole("button").first().waitFor();
    const layout = () => stage.evaluate(el => {
      const centers = selector => [...el.querySelectorAll(selector)].map(reel => {
        const { x, y, width, height } = reel.getBoundingClientRect();
        return { id: reel.dataset.open, x: x + width / 2, y: y + height / 2 };
      });
      return { chromatic: centers(".wheel-ring .shelf-reel"), neutral: centers(".wheel-neutrals .shelf-reel") };
    });
    await page.waitForFunction(() => {
      const reel = document.querySelector(".wheel-ring .shelf-reel");
      return reel?.style.left.endsWith("px");
    });
    const portrait = await layout();
    assert.ok(portrait.chromatic.length > 4 && portrait.neutral.length > 0);
    assert.ok(Math.min(...portrait.neutral.map(spool => spool.y)) > Math.max(...portrait.chromatic.map(spool => spool.y)));
    assert.ok(Math.abs(portrait.chromatic[0].y - Math.min(...portrait.chromatic.map(spool => spool.y))) < 1);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator(".wheel-stage.wheel-with-strips").waitFor();
    const landscape = await layout();
    assert.deepEqual(landscape.chromatic.map(spool => spool.id), portrait.chromatic.map(spool => spool.id));
    assert.deepEqual(landscape.neutral.map(spool => spool.id), portrait.neutral.map(spool => spool.id));
    assert.ok(Math.max(...landscape.neutral.map(spool => spool.x)) < Math.min(...landscape.chromatic.map(spool => spool.x)));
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
      const choice = picker.locator('button[data-view="' + mode + '"]');
      await choice.click();
      assert.equal(await choice.getAttribute("aria-pressed"), "true", mode + " view should be selected");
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
    assert.match((await mesh).suggestedFilename(), /-Flat-chip\.3mf$/);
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
    const rotatedPixels = await canvas.evaluateHandle(el => el.getContext("2d").getImageData(0, 0, el.width, el.height));
    await dialog.getByLabel("Swatch layout").selectOption("pieces");
    assert.notEqual(await painted(canvas), rotated);
    await dialog.getByLabel("Swatch layout").selectOption("chip");
    await painted(canvas);
    const difference = await canvas.evaluate((el, expected) => {
      const { width, height } = el;
      if (width !== expected.width || height !== expected.height)
        return { size: [width, height], expected: [expected.width, expected.height] };
      const actual = el.getContext("2d").getImageData(0, 0, width, height).data;
      let roundedPixels = 0;
      for (let i = 0; i < actual.length; i += 4) {
        const alpha = actual[i + 3], expectedAlpha = expected.data[i + 3];
        const translucent = alpha < 255 && expectedAlpha < 255;
        const tolerance = translucent ? 1 : 0;
        // Chrome rounded contact-shadow alpha by one level, including 17/18 and 0/1.
        if (Math.abs(alpha - expectedAlpha) > tolerance) return { pixel: i / 4, alpha, expectedAlpha };
        let rounded = alpha !== expectedAlpha;
        for (let channel = 0; channel < 3; channel++) {
          const got = translucent ? Math.round(actual[i + channel] * alpha / 255) : actual[i + channel];
          const want = translucent ? Math.round(expected.data[i + channel] * expectedAlpha / 255) : expected.data[i + channel];
          if (Math.abs(got - want) > tolerance) return { pixel: i / 4, channel, got, want };
          rounded ||= got !== want;
        }
        if (rounded) roundedPixels++;
      }
      return roundedPixels <= width * height * 0.005 ? null : { roundedPixels };
    }, rotatedPixels);
    await rotatedPixels.dispose();
    assert.equal(difference, null);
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

test("foreground sync preserves a loading record inspector and its draft", () =>
  withDemo(async (page, url) => {
    await page.addInitScript(() => {
      const schedule = window.setInterval;
      window.setInterval = (run, time, ...args) => {
        if (time === 5000) window.pollStudio = run;
        return schedule(run, time, ...args);
      };
    });
    await page.goto(url + "/#parts");
    const part = page.getByRole("button", { name: /Socket head cap screw.*24 on hand/ });
    await part.waitFor();
    const original = await part.elementHandle();
    let releaseLookup;
    let announceLookup;
    const held = new Promise(resolve => { releaseLookup = resolve; });
    const lookup = new Promise(resolve => { announceLookup = resolve; });
    await page.route(url + "/api/v1/parts", async route => {
      announceLookup();
      await held;
      await route.continue();
    }, { times: 1 });
    const incoming = page.getByRole("button", { name: /Concurrent brass nut/ });
    const dialog = page.getByRole("dialog");
    try {
      await part.click();
      await lookup;
      const write = await page.request.post(url + "/api/v1/parts", {
        data: { name: "Concurrent brass nut", category: "Nuts" },
      });
      assert.ok(write.ok());
      await page.evaluate(() => window.pollStudio());
      assert.ok(await original.evaluate(el => el.isConnected));
      assert.equal(await incoming.count(), 0);
    } finally {
      releaseLookup();
    }
    const field = dialog.getByLabel("Part name");
    await field.fill("Unsaved name");
    await page.evaluate(() => window.pollStudio());
    assert.equal(await field.inputValue(), "Unsaved name");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await incoming.waitFor();
    assert.ok(await part.evaluate(el => document.activeElement === el));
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
    await viewport.press("ArrowRight");
    assert.equal(await page.getByLabel("Camera view").inputValue(), "orbit");
    const bounds = await viewport.boundingBox();
    const centerX = bounds.x + bounds.width / 2, centerY = bounds.y + bounds.height / 2;
    await page.mouse.move(centerX, centerY);
    await page.mouse.down();
    assert.ok(await viewport.evaluate(el => el.classList.contains("dragging")));
    await page.mouse.move(bounds.x - 12, centerY, { steps: 3 });
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector(".cad-object.dragging"));
    await viewport.press("+");
    assert.equal(await form.getByRole("button", { name: "Fit to view" }).innerText(), "125%");
    await form.getByRole("button", { name: "Fit to view" }).click();

    // Exercise the two-finger zoom state with a third, untracked finger.
    const pinch = await viewport.evaluate(el => {
      const dispatch = (type, id, x) => el.dispatchEvent(new PointerEvent(type, {
        pointerId: id, pointerType: "touch", button: 0, clientX: x, clientY: 50,
      }));
      const capture = el.setPointerCapture;
      el.setPointerCapture = () => {};
      try {
        dispatch("pointerdown", 21, 40);
        dispatch("pointerdown", 22, 80);
        dispatch("pointerdown", 23, 100);
        dispatch("pointermove", 22, 100);
        for (const id of [21, 22, 23]) dispatch("pointercancel", id, 0);
        return el.parentElement.querySelector("[data-fit]").textContent;
      } finally {
        el.setPointerCapture = capture;
      }
    });
    assert.equal(pinch, "150%");
    assert.ok(await viewport.evaluate(el => !el.classList.contains("dragging")));
    await form.getByRole("button", { name: "Fit to view" }).click();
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
