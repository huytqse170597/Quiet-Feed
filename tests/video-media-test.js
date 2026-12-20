"use strict";

// Optional: exercise the unpacked extension with synthetic MP4 tracks in an
// isolated Chromium profile, then verify the saved bytes independently.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const executablePath = require("./browser/chromium-path");
const { chromium } = require("playwright");

(async () => {
  const root = path.resolve(__dirname, "../dist/quiet-feed-" + require("../manifest.json").version);
  assert.ok(fs.existsSync(path.join(root, "manifest.json")), "Run npm run build first");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "quiet-feed-media-"));
  const videoPath = path.join(directory, "video.mp4");
  const audioPath = path.join(directory, "audio.m4a");
  const outputPath = path.join(directory, "Combined.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30", "-t", "2",
    "-an", "-c:v", "libx264", "-movflags", "+frag_keyframe+empty_moov+dash+default_base_moof", videoPath]);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
    "-t", "2", "-vn", "-c:a", "aac", audioPath]);

  const profile = path.join(directory, "profile");
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({
    download: { default_directory: directory, prompt_for_download: false },
  }));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", executablePath, headless: true, downloadsPath: directory,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).hostname;
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    // CDP "allow" bypasses chrome.downloads.onDeterminingFilename entirely.
    await session.send("Browser.setDownloadBehavior", { behavior: "default" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let requests = 0;
    let mode = "success";
    await context.route("https://video.fixture.fbcdn.net/**", (route) => {
      requests++;
      if (requests === 1) return route.fulfill({ status: 503 });
      if (mode === "offline") return route.fulfill({ status: 503 });
      if (mode === "expired") return route.fulfill({ status: 403 });
      return route.fulfill({ path: route.request().url().endsWith("video") ? videoPath : audioPath });
    });

    async function openJob(audio = "audio") {
      await page.goto("about:blank");
      const token = await worker.evaluate(async (track) => {
        const key = crypto.randomUUID();
        const base = "https://video.fixture.fbcdn.net/";
        await chrome.storage.session.set({ ["quietFeedVideoJob:" + key]: {
          url: base + "video", audioUrl: base + track, filename: "Combined.mp4", createdAt: Date.now(),
        } });
        return key;
      }, audio);
      await page.goto(`chrome-extension://${id}/src/download/download.html#${token}`);
    }
    async function waitForResult() {
      await page.waitForSelector("body:is([data-state=complete], [data-state=error])", { timeout: 10000 });
      return page.locator("#status").innerText();
    }
    await openJob();
    assert.match(await waitForResult(), /download is complete/);
    assert.equal(requests, 3, "One transient error retries the affected request once");
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", outputPath], { encoding: "utf8" }));
    assert.deepEqual(probe.streams.map((stream) => stream.codec_name).sort(), ["aac", "h264"]);
    assert.equal(Number(probe.streams.find((stream) => stream.codec_type === "video").nb_frames), 60);
    for (const stream of probe.streams) assert.ok(Math.abs(Number(stream.duration) - 2) < 0.05);
    console.log("Unpacked browser worker saved an MP4 with H.264 video and AAC audio.", outputPath);
    await openJob("video");
    assert.match(await waitForResult(), /Could not combine/, "A missing audio track must not produce a silent file");
    mode = "offline";
    await openJob();
    await page.getByText(/Retrying once/).waitFor();
    await page.locator("#cancel").click();
    assert.equal(await page.locator("body").getAttribute("data-state"), "cancelled");
    mode = "expired";
    await page.locator("#retry").click();
    assert.match(await waitForResult(), /HTTP 403/);
    assert.equal(await page.locator("#save").isVisible(), false);
    assert.equal(await page.locator("#retry").isVisible(), true);
    console.log("Missing track, cancellation, retry and expired links handled.");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    if (path.dirname(profile) === directory && path.basename(profile) === "profile") {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
