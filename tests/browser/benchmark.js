"use strict";

// Run with npm run benchmark. All HTML, scripts and URLs stay local. The only
// network request (the origin document) is fulfilled by Playwright below.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const executablePath = require("./chromium-path");
const { chromium } = require("playwright");

const baseline = "b8017ec"; // Last 2.1.0 checkout. Optional in shallow clones.
const viewport = { width: 1280, height: 900 };
const batchSize = 12;
const scrolls = 6;
const churn = 5000;
const round = (number) => Number(number.toFixed(2));

function sources(revision) {
  const read = (file) => revision
    ? execFileSync("git", ["show", revision + ":" + file], { cwd: root, encoding: "utf8", stdio: "pipe" })
    : fs.readFileSync(path.join(root, file), "utf8");
  return { css: read("src/shared/feed-theme.css"), features: read("src/shared/features.js"),
    rules: read("src/filter-rules.js"), content: read("src/content.js") };
}

function fixture() {
  const symbols = ["3m", "Sponsored", "Được tài trợ"].map((title, index) => {
    let definitions = '<text id="id' + index + '-0">' + title + '</text>';
    for (let n = 1; n < 12; n++) {
      definitions += '<g id="id' + index + '-' + n + '"><use href="#id' + index + '-' + (n - 1) + '"/></g>';
    }
    return definitions;
  });
  return '<!doctype html><meta charset="utf-8"><style>body{margin:0}main{width:680px;margin:auto}' +
    'main>*{height:68px;overflow:hidden}svg{vertical-align:bottom}</style>' +
    '<svg width="0" height="0"><defs>' + symbols.join("") + '</defs></svg>' +
    '<main></main><nav><span>0</span></nav>';
}

function prepare() {
  // Stub both session contracts to give the old version a working fallback.
  window.chrome = {
    runtime: {
      id: "benchmark", onMessage: { addListener() {} },
      async sendMessage() { return { ok: true, keys: [] }; },
    },
    storage: {
      local: { async get() { return { quietFeedSettings: { cleanMode: true, showIndicator: false } }; } },
      session: { async get() { return {}; } },
      onChanged: { addListener() {} },
    },
  };
  const main = document.querySelector("main");
  let id = 0;
  const bench = window.bench = {};
  bench.append = (count) => {
    const cards = [];
    for (let i = 0; i < count; i++) {
      const variant = id++ % 4;
      const svg = variant < 2;
      const ad = variant % 2 === 0;
      const label = ad ? (id % 8 < 4 ? 1 : 2) : 0;
      const stamp = svg ? '<svg width="120" height="18"><use href="#id' + label + '-11"/></svg>'
        : ad ? "Sponsored" : "3m";
      const tag = svg ? "div" : "article";
      cards.push('<' + tag + ' aria-posinset="' + id + '" data-ad="' + ad + '">' +
        '<header><a href="/author/posts/' + id + '">' + stamp + '</a></header>' +
        '<div data-ad-rendering-role="story_message">' +
        (ad ? "Product offer" : "Sponsored is a word in this ordinary post.") + '</div></' + tag + '>');
    }
    const started = performance.now();
    bench.filtered = new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("No cards filtered in this batch.")), 7000);
      let settle;
      const watcher = new MutationObserver(() => {
        const elapsed = performance.now() - started;
        // Capture the last update in the batch, excluding the settling delay.
        clearTimeout(settle);
        settle = setTimeout(() => {
          clearTimeout(deadline);
          watcher.disconnect();
          resolve(elapsed);
        }, 50);
      });
      watcher.observe(main, { subtree: true, attributes: true, attributeFilter: ["data-qf-filtered"] });
    });
    main.insertAdjacentHTML("beforeend", cards.join(""));
    window.scrollTo(0, document.body.scrollHeight);
  };
}

async function measure(browser, source) {
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => route.request().isNavigationRequest()
    ? route.fulfill({ body: fixture(), contentType: "text/html" }) : route.abort());
  await page.goto("https://www.facebook.com/");
  await page.addStyleTag({ content: source.css });
  await page.evaluate(prepare);
  for (const content of [source.features, source.rules]) await page.addScriptTag({ content });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  async function scriptTime() {
    const { metrics } = await cdp.send("Performance.getMetrics");
    return metrics.find((metric) => metric.name === "ScriptDuration").value * 1000;
  }

  const elapsed = [];
  const start = await scriptTime();
  for (let index = 0; index <= scrolls; index++) {
    await page.evaluate((count) => window.bench.append(count), batchSize);
    if (!index) await page.addScriptTag({ content: source.content });
    elapsed.push(await page.evaluate(() => window.bench.filtered));
  }
  const beforeChurn = await scriptTime();
  await page.evaluate(async (count) => {
    const node = document.querySelector("nav span").firstChild;
    for (let i = 0; i < count; i++) node.data = String(i);
    // Include the old 220 ms mutation debounce in both measurement windows.
    await new Promise((resolve) => setTimeout(resolve, 350));
  }, churn);
  const afterChurn = await scriptTime();
  const hits = await page.locator('main > [data-ad="true"]:not(:visible)').count();
  const mistakes = await page.locator('main > [data-ad="false"]:not(:visible)').count();
  await page.close();
  assert.deepEqual(errors, []);

  const initial = elapsed.shift();
  const median = elapsed.sort((a, b) => a - b);
  const mid = Math.floor(median.length / 2);
  return {
    hits, mistakes, initialMs: round(initial), medianScrollMs: round((median[mid - 1] + median[mid]) / 2),
    cardsPerSecond: round(batchSize * scrolls * 1000 / elapsed.reduce((a, b) => a + b, 0)),
    scriptMs: round(beforeChurn - start), churnScriptMs: round(afterChurn - beforeChurn),
  };
}

async function main() {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    console.log("Local DOM fixture, no React or network. Headless Chromium", browser.version(), process.platform, process.arch);
    console.log(viewport, { batchSize, scrolls, churn, expectedAds: batchSize * (1 + scrolls) / 2 });
    console.log("Wall time to filter visible batches, including debounce. Script times include page and test code.");
    let previous;
    try { previous = sources(baseline); }
    catch { console.log("No local " + baseline + " sources available. Measuring current code only."); }
    const results = {};
    if (previous) results[baseline] = await measure(browser, previous);
    results.current = await measure(browser, sources());
    console.table(results);
    assert.equal(results.current.hits, batchSize * (1 + scrolls) / 2);
    assert.equal(results.current.mistakes, 0);
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
