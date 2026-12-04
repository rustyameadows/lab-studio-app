// With Playwright and Chromium installed, run: node --test tests/browser/filament-return.cjs
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const test = require("node:test");
const { chromium } = require("playwright");

test("a reel returns to its slot after a full or interrupted opening", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "filament-return-"));
  const host = spawn("python3", ["-u", "-c", [
    "import sys",
    "from labstudio.server import make_server",
    "host = make_server(sys.argv[1], 0)",
    "host.store.save('filaments', {'name': 'Blue', 'material': 'PLA', 'color': '#206ba5'})",
    "print(host.server_port)",
    "host.serve_forever()",
  ].join("\n"), path.join(directory, "studio.db")], {
    cwd: path.resolve(__dirname, "../.."),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const lines = createInterface({ input: host.stdout });
  let browser;
  try {
    const [port] = await Promise.race([
      once(lines, "line"),
      once(host, "exit").then(() => { throw new Error("Test host exited before startup"); }),
    ]);
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
    const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
    await page.addInitScript(() => localStorage.setItem("lab-studio.library-view", "shelf"));
    await page.goto("http://127.0.0.1:" + port + "/#library");
    const reel = page.locator(".shelf-reel");
    await reel.hover();
    await page.waitForFunction(() => {
      const c = document.querySelector(".shelf-reel canvas");
      return c && c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some(v => v > 0);
    });

    for (const interrupted of [false, true]) {
      await reel.click();
      const lift = page.locator("#dialog .filament-lift");
      if (!interrupted) await lift.waitFor({ state: "detached" });
      const geometry = await page.evaluate((interrupted) => {
        const dialog = document.querySelector("#dialog");
        const center = (el) => {
          const box = el.getBoundingClientRect();
          return [box.left + box.width / 2, box.top + box.height / 2];
        };
        const moving = dialog.querySelector(".filament-lift");
        if (interrupted) {
          const entering = moving.getAnimations()[0];
          entering.pause();
          entering.currentTime = 100;
        }
        const start = center(moving || dialog.querySelector("#filament-stage canvas"));
        dialog.querySelector("#close").click();
        const returning = dialog.querySelector(".filament-lift");
        const animation = returning.getAnimations()[0];
        animation.pause();
        animation.currentTime = 0;
        const first = center(returning);
        animation.currentTime = animation.effect.getTiming().duration;
        const last = center(returning);
        const slot = center(document.querySelector(".shelf-reel canvas"));
        animation.finish();
        return { start, first, last, slot, open: dialog.open };
      }, interrupted);
      assert.ok(geometry.open, "the dialog must stay open until the reel lands");
      for (const axis of [0, 1]) {
        assert.ok(Math.abs(geometry.first[axis] - geometry.start[axis]) < 1, "jump on dismissal");
        assert.ok(Math.abs(geometry.last[axis] - geometry.slot[axis]) < 1, "missed shelf slot");
      }
      await page.locator("#dialog").waitFor({ state: "hidden" });
      assert.ok(await reel.evaluate(el => el === document.activeElement));
      assert.equal(await page.locator(".filament-lift, .filament-origin").count(), 0);
    }
  } finally {
    await browser?.close();
    lines.close();
    if (host.exitCode === null && host.signalCode === null) {
      const stopped = once(host, "exit");
      host.kill();
      await stopped;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
