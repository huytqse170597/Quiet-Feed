"use strict";

// Exercise the unpacked release artifact with actual MV3 MAIN/isolated worlds,
// storage areas, messaging and UI. No credentials or live requests.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const executablePath = require("./chromium-path");
const { chromium } = require("playwright");
const version = require("../../manifest.json").version;
const extension = path.resolve(__dirname, "../../dist/quiet-feed-" + version);

function fixture() {
  const symbols = ["Được tài trợ", "11 giờ"].map((value, index) => {
    let nodes = '<text id="t' + index + '-0">' + value + '</text>';
    for (let i = 1; i < 12; i++) nodes += '<svg id="t' + index + '-' + i +
      '"><use xlink:href="#t' + index + '-' + (i - 1) + '"></use></svg>';
    return nodes;
  });
  const card = (id, text, stamp, extra = "") =>
    '<div id="' + id + '" class="CometFeedUnit"><div class="CometFeedUnit"><div aria-posinset="7">' +
    '<div data-ad-rendering-role="profile_name"><h4><a href="/author">Studio</a></h4></div>' +
    '<a href="/author/posts/' + id + '?tracking=redact">⁠<svg width="100" height="18"><use xlink:href="#t' +
    stamp + '-11" y="13"></use></svg></a><div data-ad-rendering-role="story_message">' +
    text + '</div>' + extra + '</div></div></div>';
  return '<!doctype html><html lang="vi"><meta charset="utf-8"><style>body{font:15px Segoe UI;background:#f0f2f5}' +
    'main{max-width:680px;margin:auto}h4{margin:0}main>div:not(.qf-placeholder){margin:8px;padding:12px;background:white}</style>' +
    '<svg width="0" height="0"><defs>' + symbols.join("") + '</defs></svg>' +
    '<nav><a href="/reel/123/">Thước phim</a></nav><main role="main"><div aria-label="Tin">Tin</div>' +
    card("offer", "A product offer", 0) + card("ordinary", "Sponsored · Được tài trợ", 1, '<article><a>Sponsored</a></article>') +
    card("clip", "Video", 1, '<a href="/reel/42/?s=1">Watch</a><a href="/reel/42/">Open</a>') +
    card("custom", "Đặt hàng hôm nay", 1) + '<article id="late"><header><a>Just now</a></header>New post</article>' +
    '<article id="already"><div data-qf-removed="true" hidden><header>Sponsored</header></div></article>' +
    '</main><div role="dialog"><article><header>Sponsored</header>Do not touch</article></div></html>';
}

async function main() {
  assert.ok(fs.existsSync(path.join(extension, "manifest.json")), "Run npm run build first");
  const context = await chromium.launchPersistentContext("", {
    executablePath, channel: "chromium", headless: true, viewport: { width: 1080, height: 900 },
    args: ["--disable-background-timer-throttling", "--disable-extensions-except=" + extension, "--load-extension=" + extension],
  });
  const errors = [];
  context.setDefaultTimeout(6000);
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const base = "chrome-extension://" + new URL(worker.url()).hostname + "/src/";
    await context.route(/^https?:/, (route) => {
      if (route.request().resourceType() !== "document") return route.abort();
      return route.fulfill({ contentType: "text/html", body: fixture() });
    });
    const feed = await context.newPage();
    await feed.addInitScript(() => {
      window.bridge = [];
      addEventListener("message", (event) => {
        if (event.data?.type === "QFP_SETTINGS") window.bridge.push(event.data);
      });
    });
    await feed.goto("https://www.facebook.com/");
    const match = (selector) => feed.waitForSelector(selector, { state: "attached" });
    await match('#offer[data-qf-filtered="sponsored"]');
    await match('#clip[data-qf-filtered="reels"]');
    assert.equal(await feed.locator(".qf-hidden").count(), 2);
    assert.equal(await feed.locator("[data-qf-placeholder]").count(), 2);
    assert.ok(await feed.locator("#ordinary").isVisible());
    assert.ok(await feed.locator("nav").isVisible());
    assert.ok(await feed.locator('[role="dialog"] article').isVisible());
    await feed.locator("#offer + .qf-placeholder button").click();
    await match("#offer[data-qf-allowed]");
    const options = await context.newPage();
    await options.goto(base + "options/options.html");
    await options.waitForSelector("#feed-features .feature-row");
    await options.waitForFunction(async () => (await chrome.storage.session.get("quietFeedRevealed")).quietFeedRevealed?.length === 1);
    await options.waitForFunction(() => document.querySelector("#stat-sponsored").textContent === "1");
    assert.equal(await options.locator("#stat-reels").textContent(), "1");
    assert.equal(await options.locator("#filter-log a[href*=tracking]").count(), 0);
    await feed.reload();
    await match("#offer[data-qf-allowed]");
    await feed.locator("#offer + .qf-placeholder button").click();
    await match("#offer.qf-hidden");
    await feed.evaluate(() => { document.querySelector("#late a").firstChild.data = "Sponsored"; });
    await match("#late.qf-hidden");
    await feed.locator("#late").evaluate((el) => el.remove());
    await feed.waitForFunction(() => document.querySelectorAll(".qf-placeholder").length === 2);
    await feed.evaluate(() => {
      window.postMessage({ source: "quiet-feed-page", type: "QFP_HOOK_ACTIVE" }, location.origin);
    });
    await match('#qf-indicator[data-status="advanced"]');
    const rule = options.locator("#new-rule-input");
    await rule.fill("/(a+)+$/");
    await rule.press("Enter");
    await options.waitForSelector("#rule-error:visible");
    assert.equal(await options.locator(".custom-rule-row").count(), 0);
    await rule.fill("dat hang");
    await rule.press("Enter");
    await match('#custom[data-qf-filtered="custom"]');
    assert.ok(await feed.evaluate(() => window.bridge.length > 0 && !JSON.stringify(window.bridge).includes("dat hang")));
    await options.locator("#pause-filters").click();
    await match('#qf-indicator[data-status="paused"]');
    assert.equal(await feed.locator(".qf-hidden").count(), 0);
    await options.locator("#pause-filters").click();
    await match("#custom.qf-hidden");
    await options.evaluate(() => chrome.storage.local.set({ quietFeedPausedUntil: Date.now() + 450 }));
    await match('#qf-indicator[data-status="paused"]');
    await match("#offer.qf-hidden");
    await match("#custom.qf-hidden");
    await options.locator('[data-feature="allowFriendsReels"] .switch').click();
    await match("#clip:not(.qf-hidden)");
    await options.locator('[data-feature="removeStories"] .switch').click();
    await match('[aria-label="Tin"].qf-hidden');
    await options.locator('[data-feature="removeMarketplaceAds"] .switch').click();
    await feed.evaluate(() => history.pushState({}, "", "/marketplace/"));
    await match("#offer:not(.qf-hidden)");
    await feed.evaluate(() => history.pushState({}, "", "/"));
    await match("#offer.qf-hidden");
    const popup = await context.newPage();
    await popup.goto(base + "popup/popup.html");
    await popup.waitForSelector("#feature-list .feature-row");
    await popup.locator("#feature-removeSponsored").focus();
    await popup.keyboard.press("Space");
    await match("#offer:not(.qf-hidden)");
    await popup.waitForFunction(() => document.activeElement.id === "feature-removeSponsored");
    assert.equal(await options.locator("#feature-removeSponsored").isChecked(), false);
    await popup.keyboard.press("Enter");
    await match("#offer.qf-hidden");
    await popup.locator("#tab-feed").press("End");
    await popup.locator('[data-feature="cleanMode"] .switch').click();
    await feed.waitForFunction(() => !document.querySelector(".qf-placeholder") && document.querySelector("#offer.qf-hidden"));
    await popup.reload();
    await popup.waitForSelector('#tab-behavior[aria-selected="true"]');
    await options.locator('[aria-label="Dark"]').click();
    await popup.waitForSelector('html[data-theme="dark"]');
    const downloading = options.waitForEvent("download");
    await options.locator("#export-settings").click();
    const download = await downloading;
    const buffer = fs.readFileSync(await download.path());
    const payload = JSON.parse(buffer.toString());
    assert.equal(payload.version, 2);
    assert.deepEqual(payload.customRules, [{ type: "keyword", pattern: "dat hang" }]);
    assert.equal(payload.settings.cleanMode, true);
    const dialog = options.locator("dialog[open]");
    const confirm = () => dialog.locator('[value="confirm"]').click();
    await options.locator(".custom-rule-remove").click();
    await dialog.locator('[value="cancel"]').click();
    assert.equal(await options.locator(".custom-rule-row").count(), 1);
    await options.locator(".custom-rule-remove").click();
    await confirm();
    await match("#custom:not(.qf-hidden)");
    const upload = (data) => options.locator("#import-settings").setInputFiles({
      name: "backup.json", mimeType: "application/json", buffer: data,
    });
    await upload(Buffer.from("{"));
    await options.waitForSelector('#toast[data-error="true"]:visible');
    await upload(buffer);
    await confirm();
    await match("#custom.qf-hidden");
    await options.locator("#clear-log").click();
    await confirm();
    await options.waitForFunction(() => document.querySelector("#filter-log .empty-state"));
    // A reel preview may be a clickable link with a native menu on top.
    await feed.bringToFront();
    await feed.evaluate(() => {
      const tile = document.createElement("div");
      tile.setAttribute("role", "gridcell");
      tile.style.cssText = "width:192px;height:343px;position:relative";
      tile.innerHTML = '<a role="link" href="/reel/123/"><video preload="none" ' +
        'style="width:192px;height:343px" src="https://video.fbcdn.net/fixture.mp4"></video></a>' +
        '<button aria-haspopup="dialog" style="position:absolute;top:10px;right:10px;width:32px;height:24px">...</button>';
      tile.querySelector("a").addEventListener("pointerdown", () => { tile.dataset.navigated = "true"; }, true);
      document.querySelector("main").prepend(tile);
    });
    const tile = feed.locator('[role="gridcell"]');
    const trigger = tile.getByRole("button", { name: "Download video" });
    await trigger.waitFor({ state: "visible" });
    const downloadRect = await trigger.boundingBox();
    const nativeRect = await tile.locator("[aria-haspopup]").boundingBox();
    assert.ok(downloadRect.x + downloadRect.width < nativeRect.x);
    assert.ok(Math.abs(downloadRect.x - (await tile.locator("video").boundingBox()).x - 8) < 1);
    await trigger.click();
    await feed.getByRole("region", { name: "Video downloads" }).waitFor();
    assert.equal(await tile.getAttribute("data-navigated"), null);
    assert.equal(feed.url(), "https://www.facebook.com/");
    await feed.keyboard.press("Escape");
    await feed.getByRole("region", { name: "Video downloads" }).waitFor({ state: "detached" });
    await tile.locator("[aria-haspopup]").click({ trial: true });
    assert.deepEqual(errors, []);
    console.log("Release artifact passed: isolated MV3 feed, session reveal, SPA, pause expiry, rules, keyboard, live settings and backup round trip.");
  } finally { await context.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
