// Run with Node's test runner and Playwright on the module path; see README.md.
// Adding a provider draws the vendor / relay / local presets a batch at a
// time, not all at once: the sheet opens with only Subscriptions and Another
// computer's magpie, one button folds the rest away, opening draws one
// batch (30) and "Load more" draws the next, so a shared host's request
// limit (429) can't be tipped by a page asking for every vendor's icon at
// once. Searching draws every match at once so the filter sees them all.
// English; no backend, the API is faked here.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");

const assets = path.resolve(__dirname, "../assets");
const preset = (id, name, kind) => ({ id, name, icon: "openai", kind, chat: `https://api.${id}.example.com/v1`, added: false });
const presets = [
  ...Array.from({ length: 50 }, (_, i) => preset("vendor-" + i, "Vendor " + i, "vendor")),
  ...Array.from({ length: 20 }, (_, i) => preset("relay-" + i, "Relay " + i, "relay")),
  ...Array.from({ length: 5 }, (_, i) => preset("local-" + i, "Local " + i, "local")),
];
const providers = [{ id: "openai", name: "OpenAI", icon: "openai", preset: "", models: [], agents: [], key: { set: true, masked: "sk-…ab12" } }];

function server(lang) {
  return async (route) => {
    const url = new URL(route.request().url());
    const json = (data) => route.fulfill({ json: data });
    if (url.pathname === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: `window.bootPrefs = {lang:"${lang}",theme:"light",web:false};` });
    if (url.pathname === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (url.pathname === "/api/state") return json({ agents: [], profiles: [], settings: { lang, theme: "light" } });
    if (url.pathname === "/api/providers") return json({ providers, presets, excluded: [], gateway: { running: true, window: true } });
    if (url.pathname === "/api/groups") return json({ groups: [], pools: [] });
    if (url.pathname === "/api/gateway/trace") return json({ routes: [] });
    if (url.pathname.startsWith("/api/")) return json({});
    const file = path.join(assets, url.pathname === "/" ? "index.html" : url.pathname);
    const contentType = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" }[path.extname(file)];
    try { await route.fulfill({ body: await fs.readFile(file), contentType }); } catch { await route.fulfill({ status: 404, body: "" }); }
  };
}

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  test(engine + ": the add sheet draws presets in batches", async (t) => {
    assert(["chromium", "webkit"].includes(engine), "BROWSER must be chromium or webkit");
    const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
    t.after(() => browser.close());
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 850 } })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", server("en"));
    await page.goto("http://magpie.test/?view=providers");
    await page.locator("#addProvider").click();
    const sheet = page.locator("#addSheet");
    await sheet.locator(".tiles > .add-more-btn").waitFor();
    const heavy = () => page.evaluate(() => document.querySelectorAll("#addSheet .add-more .tile").length);

    // folded: no vendor / relay / local tile is built, so no icon asked for
    assert.equal(await heavy(), 0, "nothing folded is drawn at once");
    assert.match(await sheet.locator(".tiles > .add-more-btn").textContent(), /Show more providers \(75\)/);

    // opening draws one batch, not all 75
    await sheet.locator(".tiles > .add-more-btn").click();
    await page.waitForTimeout(150);
    assert.equal(await heavy(), 30, "one batch at a time");
    assert.match(await sheet.locator(".tiles > .add-more-btn").textContent(), /Show fewer providers/);
    const loadMore = sheet.locator(".add-more .add-more-btn");
    assert.equal(await loadMore.count(), 1, "Load more offered");
    assert.match(await loadMore.textContent(), /Load more providers \(45\)/);

    // each click draws the next batch, until every one is in
    await loadMore.click();
    await page.waitForTimeout(120);
    assert.equal(await heavy(), 60, "second batch");
    assert.match(await sheet.locator(".add-more .add-more-btn").textContent(), /Load more providers \(15\)/);
    await sheet.locator(".add-more .add-more-btn").click();
    await page.waitForTimeout(120);
    assert.equal(await heavy(), 75, "all presets");
    assert.equal(await sheet.locator(".add-more .add-more-btn").count(), 0, "no Load more once all are in");

    // the headings stay with their own rows through the batches
    const kinds = await sheet.locator(".kind b").allTextContents();
    assert.deepEqual(kinds, ["Subscriptions", "Vendors", "Relays", "On this machine"]);

    // searching draws every match in one go (so none is missed by a filter)
    await sheet.locator(".find").fill("relay");
    await page.waitForTimeout(120);
    assert.equal(await page.evaluate(() => document.querySelectorAll("#addSheet .tile").length), 20, "search sees every match");
    assert.equal(await sheet.locator(".add-more .add-more-btn").count(), 0, "no Load more while searching");
    await sheet.locator(".find").fill("");

    // folding back puts the batch count to the start
    await sheet.locator(".tiles > .add-more-btn").click();
    await page.waitForTimeout(120);
    assert.equal(await heavy(), 0, "folded again");
    await sheet.locator(".tiles > .add-more-btn").click();
    await page.waitForTimeout(120);
    assert.equal(await heavy(), 30, "reopens at one batch");

    assert.deepEqual(errors, []);
    await page.context().close();
  });
}
