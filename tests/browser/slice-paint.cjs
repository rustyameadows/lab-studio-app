const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const path = require("node:path");
const { chromium } = require("playwright");

test("layer lines invert rotated placement, omit auxiliary paths and clip painted dabs", async () => {
  const { layerRoads, addPaint, mergeRange, eraseDab } =
    await import("../../labstudio/static/slice-paint-lines.js");
  const meta = {
    placement: [0, 1, 0, -1, 0, 0, 0, 0, 1, 100, 120, 0],
    layers: [{ z: 0.2, end: 2, unpaintable: [[1, 2]] }],
  };
  const roads = layerRoads(
    {
      meta,
      paths: new Float32Array([
        100, 115, 0.2, 100, 125, 0.2, 0.42, 0.2, 1, 95, 115, 0.2, 95, 125, 0.2, 0.42, 0.2, 2,
      ]),
    },
    0,
  );
  assert.deepEqual(roads.list[0].line, [-5, 0, 5, 0]);
  assert.equal(roads.hit(0, 5, 2, 0.1), undefined);
  assert.equal(roads.hit(0, 0, 0, 0.1), undefined);
  const hit = roads.hit(0, 0, 1, 0.1);
  const intervals = mergeRange([[0.3, 0.4]], 0.35, 0.7);
  const paint = addPaint([], new Map([[0, { road: hit.road, ranges: intervals }]]), 4);
  assert.deepEqual(paint, [{ filament: 4, z: 0.2, height: 0.2, width: 0.42, lines: [[-2, 0, 2, 0]] }]);
  assert.deepEqual(eraseDab(paint, 0.2, 0, 0, 0.5)[0].lines, [
    [-2, 0, -0.5, 0],
    [0.5, 0, 2, 0],
  ]);
  assert.equal(eraseDab(paint, 0.4, 0, 0, 1), paint);
});

test(
  "paint only part of a real P2S road, save and verify the resliced filament",
  { timeout: 240000 },
  async () => {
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
      const [msg] = await Promise.race([
        once(lines, "line"),
        once(host, "exit").then(() => {
          throw Error("Studio exited early");
        }),
      ]);
      const url = msg.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
      browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
        args: ["--enable-unsafe-swiftshader"],
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (r) =>
        r
          .request()
          .url()
          .startsWith(url + "/") || r.request().url().startsWith("data:")
          ? r.continue()
          : r.abort(),
      );
      const spools = await (await page.request.get(url + "/api/v1/filaments")).json();
      const [first, second] = spools.filter((f) => f.material === "PLA");
      const saved = await (
        await page.request.post(url + "/api/v1/design/documents", {
          data: {
            name: "Line paint test",
            form: "cube",
            width: 24,
            height: 5,
            layer: 0.2,
            regions: [{ filament: first.id }],
          },
        })
      ).json();
      assert.ok(saved.id, JSON.stringify(saved));
      await page.goto(url + "/#design");
      await page.locator("#saved-designs").click();
      await page.locator('[data-document="' + saved.id + '"]').click();
      const slices = () =>
        page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/design/slice", {
          timeout: 140000,
        });
      async function read(response) {
        if (!response.ok()) throw Error(await response.text());
        const bytes = await response.body(),
          n = bytes.readUInt32LE(0);
        const meta = JSON.parse(bytes.subarray(4, n + 4));
        const raw = Uint8Array.from(bytes.subarray(n + 4));
        return { meta, paths: new Float32Array(raw.buffer) };
      }
      const baseline = slices();
      await page.locator("#design-slice").click();
      const original = await read(await baseline);
      await page.locator("[data-slice-ready]").waitFor();
      await page.locator("#slice-layer").fill("3");
      await page.locator("#slice-layer").press("Enter");
      await page.locator("#slice-paint").click();
      const ctl = page.locator("#slice-paint-controls");
      await ctl.getByLabel("Paint filament").selectOption(String(second.id));
      await ctl.locator("[data-tool]").selectOption("brush");
      await ctl.locator("[data-size]").fill("4");
      const { layerRoads } = await import("../../labstudio/static/slice-paint-lines.js");
      const roads = layerRoads(original, 2);
      const length = (l) => Math.hypot(l[2] - l[0], l[3] - l[1]);
      const road = roads.list
        .filter((r) => r.valid && Math.max(...r.line.map(Math.abs)) < 11.7)
        .sort((a, b) => length(b.line) - length(a.line))[0];
      assert.ok(
        road,
        JSON.stringify({
          bounds: roads.bounds,
          placement: original.meta.placement,
          layer: original.meta.layers[2],
          roads: roads.list.slice(0, 2),
          machine: original.meta.machine,
          design: saved,
        }),
      );
      assert.ok(length(road.line) > 6);
      const extent = Math.max(24, ...roads.bounds.map(Math.abs).map((v) => 2 * v));
      const canvas = page.locator(".slice-paint-deck canvas").last(),
        box = await canvas.boundingBox();
      const scale = (0.82 * Math.min(box.width, box.height)) / extent;
      const at = (t) => [
        box.x + box.width / 2 + scale * (road.line[0] + t * (road.line[2] - road.line[0])),
        box.y + box.height / 2 - scale * (road.line[1] + t * (road.line[3] - road.line[1])),
      ];
      // Drag across real deposited lines, then discard the draft without changing the design.
      await ctl.locator("[data-tool]").selectOption("line");
      await page.mouse.move(...at(0.35));
      await page.mouse.down();
      await page.mouse.move(...at(0.65), { steps: 7 });
      await page.mouse.up();
      await ctl.locator("[data-apply]:enabled").waitFor();
      await ctl.getByRole("button", { name: "Cancel", exact: true }).click();
      const draft = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("lab-object-design-v1")));
      assert.ok(!(await draft()).slice_paint?.length);
      await page.locator("#slice-paint").click();
      await ctl.locator("[data-tool]").selectOption("brush");
      await ctl.locator("[data-size]").fill("4");
      await page.mouse.click(...at(0.5));
      await ctl.locator("[data-apply]:enabled").waitFor();
      await ctl.getByRole("button", { name: "Undo paint", exact: true }).click();
      await ctl.locator("[data-apply]:disabled").waitFor();
      await ctl.getByRole("button", { name: "Redo paint" }).click();
      await ctl.locator("[data-tool]").selectOption("erase");
      await ctl.locator("[data-size]").fill(".6");
      await page.mouse.click(...at(0.5));
      assert.equal(await ctl.locator("[data-count]").textContent(), "2 painted segments");
      await ctl.getByRole("button", { name: "Undo paint", exact: true }).click();
      assert.equal(await ctl.locator("[data-count]").textContent(), "1 painted segment");
      await ctl.locator("[data-tool]").selectOption("brush");
      await ctl.locator("[data-size]").fill("4");
      if (process.env.LAB_SLICE_PAINT_IMAGE)
        await page.screenshot({ path: process.env.LAB_SLICE_PAINT_IMAGE });
      const resliced = slices();
      await ctl.getByRole("button", { name: "Apply & reslice" }).click();
      const result = await read(await resliced);
      await page.locator("[data-slice-ready]").waitFor();
      assert.equal(await page.locator("#slice-layer").inputValue(), "3");
      if (process.env.LAB_SLICE_PAINT_RESULT) {
        await page.locator(".design-camera select").selectOption("Top");
        await page.screenshot({ path: process.env.LAB_SLICE_PAINT_RESULT });
      }
      const channel = result.meta.channels.find((c) => c.name === second.name);
      assert.ok(channel, JSON.stringify(result.meta.channels));
      const painted = [];
      for (let i = 0; i < result.meta.layers.length; i++) {
        for (const r of layerRoads(result, i).list)
          if (r.tool === channel.id && r.valid) {
            assert.equal(i, 2, "paint leaked to another layer");
            painted.push(r);
          }
      }
      assert.ok(painted.length, "reslice omitted the chosen material");
      // The document undo stack restores both sides of the applied slice edit.
      await page.locator("#design-slice").click();
      await page.locator("#design-undo").click();
      assert.ok(!(await draft()).slice_paint?.length);
      await page.locator("#design-redo").click();
      assert.equal((await draft()).slice_paint.length, 1);
      await page.locator("#design-slice").click();
      await page.locator("[data-slice-ready]").waitFor();
      let saveResponse = page.waitForResponse(
        (r) => r.request().method() === "PUT" && r.url().endsWith("/design/documents/" + saved.id),
      );
      await page.locator("#design-save").click();
      await page.locator("#object-save-form .primary").click();
      const doc = await (await saveResponse).json(),
        mark = doc.slice_paint[0];
      assert.equal(mark.filament, second.id);
      const line = mark.lines[0];
      assert.ok(Math.abs(length(line) - 4) < 0.01);
      const dist = (x, y, l) => {
        const [a, b, c, d] = l,
          dx = c - a,
          dy = d - b,
          t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(x - a - t * dx, y - b - t * dy);
      };
      assert.ok(dist(line[0], line[1], road.line) < 0.04);
      for (const r of painted)
        assert.ok(dist((r.line[0] + r.line[2]) / 2, (r.line[1] + r.line[3]) / 2, line) < mark.width);
      assert.deepEqual(
        (await (await page.request.get(url + "/api/v1/design/documents/" + saved.id)).json()).slice_paint,
        doc.slice_paint,
      );
      console.log(
        "Resliced",
        painted.length,
        "new-filament segments on layer 3, measured brush length",
        length(line).toFixed(3),
        "mm",
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      lines.close();
      if (host.exitCode === null && host.signalCode === null) {
        const done = once(host, "exit");
        host.kill("SIGINT");
        await done;
      }
    }
  },
);
