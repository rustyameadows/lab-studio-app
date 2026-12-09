const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const { createInterface } = require("node:readline");
const test = require("node:test");
const { chromium } = require("playwright");

test("orthographic dimensions follow the projected object bounds", async () => {
  const { dimensionLines } = await import("../../labstudio/static/design-views.js");
  const view = { width: 500, height: 400, scale: 5, right: [1, 0, 0], up: [0, 0, 1] };
  const bounds = { lo: [-5, -8, -15], hi: [5, 8, 15] };
  const front = dimensionLines(bounds, view);
  assert.deepEqual(
    front.map((g) => [g.axis, g.length]),
    [
      ["X", 10],
      ["Z", 30],
    ],
  );
  assert.ok(front[0].mid[1] > 275);
  assert.ok(front[1].mid[0] > 275);
  const top = dimensionLines(bounds, { ...view, up: [0, 1, 0] });
  assert.deepEqual(
    top.map((g) => [g.axis, g.length]),
    [
      ["X", 10],
      ["Y", 16],
    ],
  );
});

test("multiple pinned views orbit independently, share live edits and dispose on removal", async () => {
  const host = spawn(
    "python3",
    [
      "-u",
      "-c",
      "from labstudio.demo import serve_demo\ntry: serve_demo(0)\nexcept KeyboardInterrupt: pass",
    ],
    {
      cwd: path.resolve(__dirname, "../.."),
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const stdout = createInterface({ input: host.stdout });
  let browser;
  try {
    const [msg] = await Promise.race([
      once(stdout, "line"),
      once(host, "exit").then(() => {
        throw Error("Host exited");
      }),
    ]);
    const url = msg.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
      args: ["--enable-unsafe-swiftshader"],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    // The ephemeral host and browser need only local project data.
    await page.route("**/*", (route) =>
      route
        .request()
        .url()
        .startsWith(url + "/") || route.request().url().startsWith("data:")
        ? route.continue()
        : route.abort(),
    );
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const spools = await (await page.request.get(url + "/api/v1/filaments")).json();
    const [blue, yellow] = spools;
    const doc = await (
      await page.request.post(url + "/api/v1/design/documents", {
        data: {
          form: "knight",
          name: "View study",
          width: 34,
          height: 60,
          cuts: [],
          sectors: 1,
          regions: [{ filament: blue.id }],
        },
      })
    ).json();
    assert.ok(doc.id, JSON.stringify(doc));
    await page.addInitScript(
      (doc) => sessionStorage.setItem("lab-object-design-v1", JSON.stringify(doc)),
      doc,
    );
    await page.goto(url + "/#design");
    const stage = page.locator("#design-model");
    const camera = page.getByLabel("Camera view", { exact: true });
    await page.waitForFunction(
      () =>
        document.querySelector("#design-model canvas") &&
        document.querySelector("#design-status")?.textContent === "",
    );
    await camera.selectOption("Front");
    const nextFrame = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    await nextFrame();
    async function pin(onModel) {
      const r = await stage.boundingBox();
      await page.mouse.click(
        r.x + r.width * (onModel ? 0.5 : 0.8),
        r.y + r.height * (onModel ? 0.55 : 0.24),
        { button: "right" },
      );
      await page.getByRole("button", { name: "Pin view", exact: true }).click();
      await nextFrame();
    }
    await pin(false);
    const pins = page.locator(".pinned-viewport"),
      first = pins.first();
    const digest = async (locator) =>
      createHash("sha256")
        .update(await locator.screenshot())
        .digest("hex");
    const image = (p) => digest(p.locator("canvas"));
    const initialPin = await image(first);
    await camera.selectOption("Left");
    await nextFrame();
    assert.deepEqual(await image(first), initialPin, "changing main camera rotated the pin");
    await pin(true);
    assert.equal(await pins.count(), 2);
    const fixedSecond = await image(pins.nth(1));
    // A locator screenshot includes floating thumbnails above the canvas.
    // Sample the main model itself, outside the pinned-view rail.
    const mainImage = async () => {
      const r = await stage.boundingBox();
      const clip = {
        x: r.x + r.width * 0.36,
        y: r.y + r.height * 0.23,
        width: r.width * 0.32,
        height: r.height * 0.54,
      };
      return createHash("sha256")
        .update(await page.screenshot({ clip }))
        .digest("hex");
    };
    const beforeMain = await mainImage();
    const rect = await first.boundingBox();
    await page.mouse.move(rect.x + rect.width * 0.3, rect.y + rect.height * 0.38);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * 0.8, rect.y + rect.height * 0.7, { steps: 8 });
    await page.mouse.up();
    await nextFrame();
    assert.notDeepEqual(await image(first), initialPin, "drag did not rotate the first pin");
    assert.deepEqual(await image(pins.nth(1)), fixedSecond, "drag moved the other pin");
    assert.deepEqual(await mainImage(), beforeMain, "drag rotated the main camera");
    assert.equal(await camera.inputValue(), "Left");

    const restore = page.locator("#design-show-all");
    if (await restore.isVisible()) await restore.click();
    const beforeTint = await image(first);
    await page.locator("#region-filament").selectOption(String(yellow.id));
    await nextFrame();
    assert.notDeepEqual(await image(first), beforeTint, "pin did not follow a native filament change");

    await page.getByRole("button", { name: "Measure", exact: true }).click();
    const dims = stage.locator(".design-dimensions");
    await dims.getByText("Z 60 mm", { exact: true }).waitFor();
    const vertical = await dims.locator('[data-axis="Z"] path').getAttribute("d");
    await camera.selectOption("Isometric");
    await nextFrame();
    assert.equal(await dims.locator("g").count(), 3);
    assert.notEqual(await dims.locator('[data-axis="Z"] path').getAttribute("d"), vertical);
    if (process.env.LAB_DESIGN_VIEWS_IMAGE)
      await page.screenshot({ path: process.env.LAB_DESIGN_VIEWS_IMAGE });
    await page.getByRole("button", { name: "Remove pinned view 1" }).click();
    assert.equal(await pins.count(), 1);
    await page.getByRole("button", { name: "Remove pinned view 2" }).click();
    assert.equal(await pins.count(), 0);
    await page.getByRole("button", { name: "Measure", exact: true }).click();
    assert.equal(await dims.isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    stdout.close();
    if (host.exitCode === null && host.signalCode === null) {
      const end = once(host, "exit");
      host.kill("SIGINT");
      await end;
    }
  }
});

test("a shared chess base updates both saved members and keeps local scale edits", async () => {
  const host = spawn(
    "python3",
    [
      "-u",
      "-c",
      "from labstudio.demo import serve_demo\ntry: serve_demo(0)\nexcept KeyboardInterrupt: pass",
    ],
    { cwd: path.resolve(__dirname, "../.."), stdio: ["ignore", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: host.stdout });
  let browser;
  try {
    const [line] = await Promise.race([
      once(lines, "line"),
      once(host, "exit").then(() => {
        throw Error("Demo exited");
      }),
    ]);
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
    const page = await browser.newPage({ viewport: { width: 1500, height: 1008 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(url + "/#design");
    const collections = page.locator(".design-collections");
    const openGallery = async () => {
      await page.click("#design-collection");
      await collections.locator(".collection-variable").first().waitFor();
    };
    await openGallery();
    await collections.getByRole("button", { name: "Open Collection pawn", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector("#design-title")?.textContent === "Collection pawn",
    );
    await page.waitForFunction(() => document.querySelector("#band-to")?.disabled);
    await page.fill("#form-height", "55");
    await page.press("#form-height", "Enter");
    assert.equal(await page.locator("#band-to").inputValue(), "8.4");
    await openGallery();
    const vars = collections.locator(".collection-variable");
    async function edit(name, value, pick = false) {
      await vars.filter({ hasText: name }).click();
      const form = collections.locator("#collection-variable-form"),
        field = form.locator("[name=value]");
      if (pick) await field.selectOption(value);
      else await field.fill(value);
      await form.getByRole("button", { name: "Save variable" }).click();
      await form.waitFor({ state: "detached", timeout: 6000 });
    }
    await edit("Base height", "30");
    const filaments = await (await page.request.get(url + "/api/v1/filaments")).json();
    const ink = filaments.find((f) => f.name === "Lemon Yellow");
    await edit("Base filament", String(ink.id), true);
    await edit("Base finish", "", true);
    const {
      collections: [set],
    } = await (await page.request.get(url + "/api/v1/design/collections")).json();
    for (const id of set.members) {
      const rec = await (await page.request.get(url + "/api/v1/design/documents/" + id)).json();
      assert.deepEqual(rec.cuts, [30]);
      assert.equal(rec.regions[0].filament, ink.id);
      assert.equal(rec.regions[0].surface, "");
    }
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".collection-members .saved-design-stage small[hidden]").length === 2,
    );
    if (process.env.LAB_COLLECTION_IMAGE)
      await page.screenshot({ path: process.env.LAB_COLLECTION_IMAGE });
    await collections.getByRole("button", { name: "Back to design" }).click();
    assert.equal(await page.locator("#form-height").inputValue(), "55");
    assert.equal(await page.locator("#band-to").inputValue(), "30");
    const field = page.locator('[data-link-target="cut"][data-link-index="0"]');
    await field.selectOption("");
    await page.waitForFunction(() => document.querySelector("#band-to")?.disabled === false);
    await page.fill("#band-to", "20");
    await page.press("#band-to", "Enter");
    await openGallery();
    await collections.getByRole("button", { name: "Open Collection rook", exact: true }).click();
    await page.click("#collection-save-open");
    await page.waitForFunction(
      () => document.querySelector("#design-title")?.textContent === "Collection rook",
    );
    assert.equal(await page.locator("#band-to").inputValue(), "30");
    await openGallery();
    await collections.getByRole("button", { name: "Open Collection pawn", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector("#design-title")?.textContent === "Collection pawn",
    );
    assert.equal(await page.locator("#band-to").inputValue(), "20");
    await openGallery();
    await collections.locator("#collection-new").click();
    await collections.locator("#collection-create input").fill("Desk pieces");
    await collections.getByRole("button", { name: "Create collection", exact: true }).click();
    await collections.getByRole("button", { name: "Add current design" }).click();
    await collections.getByRole("button", { name: "Open Collection pawn", exact: true }).waitFor();
    await collections.locator("#collection-new-variable").click();
    await collections.locator("#collection-variable-form input[name=name]").fill("Foot height");
    await collections.locator("#collection-variable-form input[name=value]").fill("12");
    await collections.getByRole("button", { name: "Create variable" }).click();
    await vars.filter({ hasText: "Foot height" }).waitFor();
    await collections.getByRole("button", { name: "Back to design" }).click();
    await field.selectOption({ label: "Foot height · 12 mm" });
    await page.waitForFunction(
      () =>
        document.querySelector("#band-to")?.value === "12" &&
        document.querySelector("#band-to").disabled,
    );
    await page.reload();
    assert.equal(await page.locator("#band-to").inputValue(), "12");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    lines.close();
    if (host.exitCode === null && host.signalCode === null) {
      const end = once(host, "exit");
      host.kill("SIGINT");
      await end;
    }
  }
});
