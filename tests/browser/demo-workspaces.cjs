// Run with node --test tests/browser/demo-workspaces.cjs and Playwright installed.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const { createInterface } = require("node:readline");
const test = require("node:test");
const { chromium } = require("playwright");

test("a demo visitor can compare shapes, keep a style draft and work through the queue", async () => {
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
  } finally {
    await browser?.close();
    lines.close();
    host.kill("SIGINT");
    if (host.exitCode === null && host.signalCode === null) await once(host, "exit");
  }
});
