"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const executablePath = require("./chromium-path");
const { chromium } = require("playwright");
const { buildSync } = require("esbuild");

// Real React exercises component reuse, hooks and mount order. The Facebook
// loader and page are local fixtures. No authenticated browser is involved.
async function main() {
  const script = buildSync({
    stdin: {
      resolveDir: __dirname,
      contents: `
        window.React = require("react");
        window.createRoot = require("react-dom/client").createRoot;
      `,
    },
    bundle: true, write: false, define: { "process.env.NODE_ENV": '"production"' },
  }).outputFiles[0].text;

  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 250, height: 600 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.route("**/*", (route) => route.fulfill({
      contentType: "text/html", body: '<!doctype html><div id="mount_0_0"></div>',
    }));
    await page.goto("https://www.facebook.com/");
    const source = (name) => path.resolve(__dirname, "../../src", name);
    await page.addScriptTag({ content: script });
    await page.addStyleTag({ path: source("shared/feed-theme.css") });
    await page.evaluate(() => {
      window.require = (name) => name === "react" ? window.React : null;
      const Boundary = (props) => props.children;
      window.components = {};
      window.__d = (name, deps, factory) => {
        const exports = {};
        factory(window, null, () => Boundary, window.require, { exports }, exports, exports);
        window.components[name] = exports.default;
      };
      window.messages = [];
      window.addEventListener("message", (event) => window.messages.push(event.data));
    });
    for (const file of ["legacy/facebook-react-hook-runtime.js", "relay-reader.js", "filter-rules.js"]) {
      await page.addScriptTag({ path: source(file) });
    }
    await page.evaluate(() => {
      window.__d("CometFeedUnitErrorBoundary.react", [], (a, b, c, d, e, f, g) => {
        g.default = (props) => props.children;
      });
      const FeedUnit = window.components["CometFeedUnitErrorBoundary.react"];
      const root = window.createRoot(document.querySelector("#mount_0_0"));
      const element = window.React.createElement;
      window.renderCard = (id, signal = { th_dat_spo: { __ref: "ad" } }) => {
        const props = { feedUnit: { __id: id, ...signal } };
        root.render(element(FeedUnit, props, element(FeedUnit, props,
          element("a", { href: "#ok" }, "Post " + id),
          element("input", { "aria-label": "Draft" }))));
      };
      window.configure = (settings = { removeSponsored: true }, pausedUntil = 0) =>
        window.postMessage({ source: "quiet-feed-extension", type: "QFP_SETTINGS", settings, pausedUntil }, location.origin);
      window.renderCard("one");
    });

    const show = page.getByRole("button", { name: "Show post" });
    const hide = page.getByRole("button", { name: "Hide again" });
    const link = (id) => page.getByRole("link", { name: "Post " + id });
    await link("one").waitFor();
    // Attach after the first render, as on a fast Facebook load.
    await page.addScriptTag({ path: source("page-hook.js") });
    await page.evaluate(() => window.configure());
    await show.click();
    await link("one").waitFor();
    await page.evaluate(() => window.renderCard("two"));
    await show.waitFor();
    assert.equal(await page.locator("a").isVisible(), false);
    assert.equal(await page.locator("button").count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

    await page.evaluate(() => window.configure({ removeSponsored: true }, Date.now() + 30000));
    await link("two").waitFor();
    await page.getByLabel("Draft").fill("Keep this text");
    await page.evaluate(() => window.configure());
    await show.click();
    await link("two").waitFor();
    assert.equal(await page.getByLabel("Draft").inputValue(), "Keep this text");
    await hide.click();

    await page.evaluate(() => window.renderCard("one"));
    await link("one").waitFor();
    await hide.click();
    await page.evaluate(() => window.configure({ removeSponsored: true, cleanMode: true }));
    await page.locator("button").waitFor({ state: "hidden" });
    assert.equal(await page.locator("a").isVisible(), false);
    await page.evaluate(() => window.renderCard("three", { sponsored_data: null, to: { viewer_forum_join_state: "CAN_JOIN" } }));
    await link("three").waitFor();
    await page.waitForFunction(() => window.messages.reduce((total, m) => total + (m.delta?.sponsored || 0), 0) >= 2);
    assert.equal(await page.evaluate(() => window.messages.reduce((total, m) => total + (m.delta?.sponsored || 0), 0)), 2);
    assert.deepEqual(errors, []);
    console.log("React", await page.evaluate(() => window.React.version), "Chromium", browser.version(),
      "nested feed, recycled ads, draft preservation, reveal, pause and clean mode passed.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
