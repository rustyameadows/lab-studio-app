const assert = require("node:assert/strict");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const path = require("node:path");
const {createInterface} = require("node:readline");
const test = require("node:test");
const {chromium} = require("playwright");

test("two local sessions share one assisted result and one debit", {timeout:120000}, async () => {
  const host = spawn("python3", ["-u", "-c",
    "from labstudio.demo import serve_demo\ntry: serve_demo(0)\nexcept KeyboardInterrupt: pass"],
    {cwd:path.resolve(__dirname,"../.."), stdio:["ignore","pipe","inherit"]});
  const lines = createInterface({input:host.stdout});
  let browser;
  try {
    const [message] = await Promise.race([once(lines,"line"), once(host,"exit").then(() => {throw Error("Demo exited early");})]);
    const origin = message.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    browser = await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE_PATH});
    const errors = [];

    async function client() {
      const context = await browser.newContext({viewport:{width:1280,height:960}});
      await context.route("**/*", route => {
        const url = route.request().url();
        return url.startsWith(origin+"/") || url.startsWith("data:") ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(origin);
      await page.getByRole("link",{name:"Account & usage"}).click();
      return page;
    }

    const first = await client();
    await first.getByRole("button",{name:"Enable test account"}).click();
    await first.getByRole("button",{name:"Add 100 test credits"}).click();
    await first.locator(".account-totals dd").filter({hasText:/^100$/}).waitFor();
    await first.getByRole("button",{name:"Get connection code"}).click();
    const code = await first.locator(".account-code").textContent();
    const second = await client();
    await second.getByLabel("Session name").fill("Second Studio");
    await second.getByLabel("Connection code").fill(code);
    await second.getByRole("button",{name:"Connect session"}).click();
    await second.getByText("This session",{exact:true}).waitFor();

    await first.getByRole("link",{name:"Design",exact:true}).click();
    await first.locator("#design-explore").click();
    await first.locator(".explore-assist summary").click();
    await first.locator("[name=tier]").selectOption("economy");
    await first.locator("[name=count]").fill("1");
    await first.locator("[name=count]").blur();
    await first.locator("#explore-quote").filter({hasText:"2 test credits"}).waitFor();
    await first.locator("#explore-run").click();
    await first.locator("#explore-result-title").filter({hasText:"1 variation"}).waitFor();
    await first.locator('.explore-card[data-card="1"] .saved-design-stage small[hidden]').waitFor({state:"attached",timeout:45000});
    const title = await first.locator('.explore-card[data-card="1"] b').innerText();
    await first.locator("#explore-account").click();
    await first.getByText("settled",{exact:true}).waitFor();
    const receipt = await first.locator(".usage-receipt").innerText();
    assert.match(receipt,/Simulated input tokens\n[1-9]/);
    assert.match(receipt,/Simulated output tokens\n[1-9]/);

    await second.getByRole("button",{name:"Refresh usage"}).click();
    await second.getByRole("button",{name:"Resume result"}).waitFor();
    assert.deepEqual(await second.locator(".account-totals dd").allTextContents(),["99","0","1"]);
    await second.getByRole("button",{name:"Refresh session"}).click();
    await second.getByRole("button",{name:"Resume result"}).click();
    await second.locator("#explore-result-title").filter({hasText:"1 variation"}).waitFor();
    await second.locator('.explore-card[data-card="1"] .saved-design-stage small[hidden]').waitFor({state:"attached",timeout:45000});
    assert.equal(await second.locator('.explore-card[data-card="1"] b').innerText(), title);
    assert.equal(await second.locator(".explore-card").count(),1);
    await second.locator("#explore-account").click();
    await second.locator(".usage-receipt").waitFor();
    assert.equal(await second.locator(".usage-receipt").count(),1);
    await second.locator(".account-sessions li").filter({hasText:"Linux Studio"}).getByRole("button",{name:"Revoke"}).click();
    await second.getByText("Revoked",{exact:true}).waitFor();
    await first.getByRole("button",{name:"Refresh usage"}).click();
    await first.getByText("Local simulator · Disconnected").waitFor();
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    lines.close();
    if (host.exitCode === null && host.signalCode === null) {
      const closed = once(host,"exit");
      host.kill("SIGINT");
      await closed;
    }
  }
});
