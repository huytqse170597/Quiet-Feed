"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const executablePath = require("./chromium-path");
const { chromium } = require("playwright");

// Exercise hydration and player behavior with real DOM, SVG and media events.
// This local fixture uses no Facebook session, camera, codecs or network.
const markup = `<!doctype html><meta charset="utf-8">
<svg width="0" height="0"><defs>
  <text id="adLabel">Được tài trợ</text>
  <use id="adStamp" href="#adLabel"/>
  <use id="loopA" href="#loopB"/><use id="loopB" href="#loopA"/>
</defs></svg>
<main>
  <div class="CometFeedUnit" aria-posinset="1" id="anonymous">
    <div data-ad-rendering-role="profile_name"><a href="/brand">Brand</a></div>
    <a role="link">Sponsored</a>
    <div data-ad-preview="message">First offer</div>
    <video muted></video>
  </div>
  <div aria-posinset="2" id="chained">
    <div role="article">
      <a href="/shop/posts/101"><svg width="120" height="18"><use href="#adStamp"/></svg></a>
    </div>
  </div>
  <div aria-posinset="3" id="late">
    <a href="/shop/posts/102"><svg width="120" height="18"><use href="#later"/></svg></a>
  </div>
  <div aria-posinset="4" id="regular">
    <div data-ad-rendering-role="profile_name"><a href="/lee">Lee</a></div>
    <a href="/lee/posts/103"><svg width="120" height="18"><use href="#loopA"/></svg></a>
    <div data-ad-rendering-role="story_message">The <a href="/topic">Sponsored</a> label changed.</div>
    <video muted></video>
    <div role="article" aria-label="Comment by Kim"><a href="/reel/12345/">Sponsored</a></div>
  </div>
  <div class="CometFeedUnit" aria-posinset="5"><div id="react"><video muted></video></div></div>
</main>`;

async function main() {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1120, height: 950 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: markup }));
    await page.goto("https://www.facebook.com/");
    const source = (file) => path.join(__dirname, "../../src", file);
    await page.addStyleTag({ path: source("shared/feed-theme.css") });
    await page.evaluate(async () => {
      window.chrome = {
        runtime: {
          id: "test", onMessage: { addListener() {} },
          async sendMessage() { return { ok: true, keys: ["www.facebook.com/reel/100/"] }; },
        },
        storage: { local: { async get() { return {}; } }, onChanged: { addListener(listener) {
          window.configure = (removeReels, removeSuggested = false) => listener({ quietFeedSettings: {
            newValue: { cleanMode: true, removeReels, removeSuggested, allowFriendsReels: true },
          } }, "local");
        } } },
      };
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 48;
      const context = canvas.getContext("2d");
      setInterval(() => context.fillRect(0, 0, 48, 48), 32);
      const stream = canvas.captureStream(30);
      await Promise.all(Array.from(document.querySelectorAll("video"), (video) => {
        video.muted = true;
        video.srcObject = stream;
        return video.play();
      }));
    });
    const paused = () => page.locator("video").evaluateAll((videos) => videos.map((video) => video.paused));
    assert.deepEqual(await paused(), [false, false, false]);
    for (const file of ["shared/features.js", "filter-rules.js", "content.js"]) {
      await page.addScriptTag({ path: source(file) });
    }
    const toggle = page.locator("#anonymous + [data-qf-placeholder] button");
    await toggle.waitFor();
    await page.evaluate(() => {
      // The missing definition is outside the observed post subtree.
      document.querySelector("defs").insertAdjacentHTML("beforeend", '<text id="later">Sponsored</text>');
      document.querySelector("#chained").className = "hydrated";
    });
    await page.locator("#late[data-qf-filtered]").waitFor({ state: "attached" });
    assert.equal(await page.locator("#chained").isVisible(), false);
    assert.equal(await page.locator("#regular").isVisible(), true);
    assert.deepEqual(await paused(), [true, false, false]);

    await toggle.click();
    await page.locator("#anonymous video").evaluate((video) => video.play());
    assert.deepEqual(await paused(), [false, false, false]);
    await page.evaluate(() => {
      document.querySelector("#anonymous [data-ad-preview]").textContent = "Second offer";
      const wrapper = document.querySelector("#react");
      wrapper.dataset.qfRemoved = "true";
      wrapper.hidden = true;
    });
    await page.locator("#anonymous").waitFor({ state: "hidden" });
    assert.deepEqual(await paused(), [true, false, true]);
    await page.locator("video").evaluateAll((videos) => Promise.all(videos.map((video) => video.play().catch(() => {}))));
    await page.waitForFunction(() => document.querySelector("#anonymous video").paused &&
      document.querySelector("#react video").paused);
    assert.deepEqual(await paused(), [true, false, true]);
    await page.evaluate(() => {
      window.configure(false);
      window.postMessage({ source: "quiet-feed-page", type: "QFP_HOOK_ACTIVE" }, location.origin);
      const shelf = (id, count = 6, before = "") => {
        const tiles = Array.from({ length: count }, (_, i) =>
          `<div role="gridcell"><a role="link" href="/reel/${100 + i}/"><video muted></video></a></div>`);
        return `<div aria-posinset="6" id="${id}"><div class="CometFeedUnit"><div class="CometFeedUnit">
          <h4>Reels</h4><div role="grid"><div role="row">${before}${tiles.join("")}</div></div>
          </div></div></div>`;
      };
      const hiddenTile = '<div role="gridcell"><div data-qf-removed="true" hidden>Filtered tile</div></div>';
      document.querySelector("main").insertAdjacentHTML("beforeend",
        shelf("shelf") + shelf("contents") + shelf("hydrating", 1) + shelf("partial", 5, hiddenTile) +
        shelf("owned", 0, hiddenTile) + '<article id="individual"><a href="/reel/888/">Reel</a></article>');
      document.querySelector("#contents").style.display = "contents";
      document.body.insertAdjacentHTML("beforeend", shelf("unscoped"));
    });
    await page.locator('#qf-indicator[data-status="advanced"]').waitFor();
    await page.locator("#shelf h4").waitFor();
    await page.evaluate(() => window.configure(true));
    for (const id of ["shelf", "contents", "hydrating", "partial", "unscoped"]) {
      await page.locator(`#${id}[data-qf-filtered="reels"]`).waitFor({ state: "attached" });
    }
    assert.equal(await page.locator('[data-qf-filtered="reels"]').count(), 5);
    assert.equal(await page.locator("#owned h4").isVisible(), true);
    assert.equal(await page.locator("#individual").isVisible(), true);
    assert.equal(await page.locator("[data-qf-placeholder]").count(), 0);
    await page.evaluate(() => window.configure(false));
    await page.locator("#shelf h4").waitFor();
    assert.equal(await page.locator('[data-qf-filtered="reels"]').count(), 0);
    await page.evaluate(() => {
      document.querySelector("main").insertAdjacentHTML("afterbegin", `
        <article id="suggestion"><div><span>Gợi ý cho bạn</span></div>
          <div data-ad-rendering-role="profile_name">Page</div></article>
        <article id="friend"><div data-ad-rendering-role="profile_name">Lee</div>
          <div data-ad-preview="message"><span>Suggested for you</span></div>
          <div role="article"><span>Gợi ý cho bạn</span></div></article>`);
      window.configure(false, true);
    });
    await page.locator('#suggestion[data-qf-filtered="suggested"]').waitFor({ state: "attached" });
    assert.equal(await page.locator("#friend").isVisible(), true);
    await page.evaluate(() => window.configure(false));
    await page.locator("#suggestion").waitFor();
    assert.deepEqual(errors, []);
    console.log("Feed hydration, reel grids, comments, recycled posts and hidden video playback passed.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
