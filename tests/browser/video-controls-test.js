"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const executablePath = require("./chromium-path");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "../..");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "quiet-feed-video-controls-"));
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const tab = await browser.newPage({ viewport: { width: 420, height: 720 } });
    const scriptErrors = [];
    tab.on("pageerror", (error) => scriptErrors.push(error.message));
    // Serve the fixture in-process, including all of its scripts. Wait for
    // the test document to load before querying the first video control.
    const fixture = "https://fixture.test/tests/browser/video-test.html";
    await tab.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== "https://fixture.test" || !/^\/(src|tests\/browser)\//.test(url.pathname)) return route.abort();
      const file = path.resolve(root, "." + url.pathname);
      if (!file.endsWith(".html")) return route.fulfill({ path: file });
      let body = fs.readFileSync(file, "utf8");
      if (url.searchParams.has("noBridge")) body = body.replace('<script src="../../src/video-page.js"></script>', "");
      if (url.searchParams.has("noVideoHelper")) body = body.replace('<script src="../../src/shared/video.js"></script>', "");
      return route.fulfill({ contentType: "text/html", body });
    });
    const page = await tab.context().newCDPSession(tab);
    const evaluate = async (expression) => {
      const result = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    async function until(expression, timeout = 5000) {
      const deadline = Date.now() + timeout;
      while (!(await evaluate(expression))) {
        if (scriptErrors.length) throw new Error(scriptErrors.join("\n"));
        if (Date.now() > deadline) throw new Error(`Timed out on ${tab.url()}: ${expression}`);
        await wait(50);
      }
    }
    const trigger = `document.querySelector('[data-qf-video-control="button"]').shadowRoot.querySelector('button')`;
    const menu = `document.querySelector('[data-qf-video-control="menu"]').shadowRoot`;
    async function click(expression) {
      // A recycled player has a new shadow host before the first ResizeObserver
      // pass positions it. Wait for a real hit target, not just DOM presence.
      if (expression === trigger) await until(`(()=>{
        const host=document.querySelector('[data-qf-video-control="button"]');
        if(!host || getComputedStyle(host).visibility!=="visible") return false;
        const box=host.getBoundingClientRect();
        return document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===host;
      })()`);
      const box = await evaluate(`(()=>{const r=(${expression}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await page.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...box });
      await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...box });
    }
    await tab.goto(fixture + "?noBridge=1");
    await until(`!!document.querySelector('[data-qf-video-control="button"]')`);
    assert.equal(await evaluate(`Object.entries(fixtureVideoLayout).every(([id, before]) => {
      const after = document.getElementById(id).getBoundingClientRect();
      return after.top === before.top && after.height === before.height;
    })`), true, "Attaching download controls must not move or resize the player or caption");
    assert.equal(await evaluate(`document.querySelector('[data-qf-video-id]').getBoundingClientRect().height`), 0,
      "The video marker must not reserve a black row");
    async function checkRoundPosition(player = "document.querySelector('#fixture-player')") {
      await until(`(()=>{
        const a=(${trigger}).getBoundingClientRect(),b=(${player}).getBoundingClientRect();
        return Math.abs(b.right-a.right-8)<1.5&&Math.abs(a.top-b.top-8)<1.5;
      })()`);
      assert.equal(await evaluate(`(${trigger}).textContent`),'');
      assert.equal(await evaluate(`(${trigger}).getAttribute('aria-label')`),'Download video');
      assert.equal(await evaluate(`(()=>{const r=(${trigger}).getBoundingClientRect();return Math.abs(r.width-r.height)<1})()`),true);
      assert.equal(await evaluate(`getComputedStyle(${trigger}).borderRadius`),'50%');
    }
    await checkRoundPosition();
    console.log("Download overlay preserves player/caption geometry and reserves zero layout height.");
    await click(trigger);
    await until(`${menu}.querySelector('.retry') !== null`);
    assert.equal(await evaluate(`${menu}.activeElement?.className`), "dismiss", "Keyboard focus enters the download menu");
    assert.match(await evaluate(`${menu}.querySelector('.status').textContent`), /didn’t respond/);
    assert.equal(await evaluate(`${menu}.querySelector('.menu').getAttribute('aria-busy')`), "false");
    console.log("Missing page bridge leaves loading within three seconds and offers retry.");
    const emptyShot = await page.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(profile, "unavailable.png"), Buffer.from(emptyShot.data, "base64"));
    // Restore the actual MAIN-world handler, then retry without closing the menu.
    await evaluate(fs.readFileSync(path.join(root, "src/video-page.js"), "utf8"));
    await click(`${menu}.querySelector('.retry')`);
    await until(`${menu}.querySelectorAll('.choice').length === 4`);
    assert.equal(await evaluate(`${menu}.querySelector('.retry') === null`), true);
    await click(`${menu}.querySelector('.choice')`);
    await until(`${menu}.querySelector('.status').textContent.includes('Download started')`);
    assert.match(await evaluate(`document.querySelector('#result').textContent`),
      /Trang thử nghiệm - Fixture video - 123 - SD\.mp4/);
    const screenshot = await page.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(profile, "ready.png"), Buffer.from(screenshot.data, "base64"));
    await click(`${menu}.querySelector('.dismiss')`);
    assert.equal(await evaluate(`${trigger}.getAttribute('aria-expanded')`), "false");
    assert.equal(await evaluate(`document.querySelector('[data-qf-video-control="menu"]') === null`), true);
    console.log("Retry recovers SD/HD/DASH/audio choices; trusted download and close clicks pass.");
    for (const layout of ["flex", "grid"]) {
      await tab.goto(fixture + "?layout=" + layout);
      await until(`!!document.querySelector('[data-qf-video-control="button"]')`);
      assert.equal(await evaluate(`Object.entries(fixtureVideoLayout).every(([id,before])=>{
        const after=document.getElementById(id).getBoundingClientRect();return after.top===before.top&&after.height===before.height;
      })`), true, `${layout} gap layout remains unchanged by the download anchor`);
    }
    for(const width of [320,420,768]) {
      await page.send("Emulation.setDeviceMetricsOverride", {width,height:600,deviceScaleFactor:1,mobile:false});
      for(const theme of ['light','dark']) {
        await evaluate(`chrome.storage.local.set({quietFeedTheme:'${theme}'})`);
        await checkRoundPosition();
        await click(trigger);
        await until(`${menu}.querySelectorAll('.choice').length===4`);
        const box=await evaluate(`(()=>{const r=${menu}.querySelector('.menu').getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight}})()`);
        assert.ok(box.left>=0&&box.right<=box.width&&box.top>=0&&box.bottom<=box.height,
          `Video menu remains in ${width}px viewport, ${theme}`);
        assert.equal(await evaluate(`getComputedStyle(${menu}.querySelector('.menu')).backgroundColor`),
          theme==='dark'?'rgb(36, 37, 38)':'rgb(255, 255, 255)');
        if(width===320) {
          const shot=await page.send('Page.captureScreenshot',{format:'png'});
          fs.writeFileSync(path.join(profile,`menu-${theme}-320.png`),Buffer.from(shot.data,'base64'));
        }
        await click(`${menu}.querySelector('.dismiss')`);
      }
    }
    await evaluate(`(()=>{
      const shell=document.querySelector('#fixture-player-shell');shell.style.display='block';
      const video=document.createElement('video');video.preload='none';video.src='https://video.fbcdn.net/fixture.mp4';
      video.style.cssText='display:block;width:100%;height:180px';shell.replaceChildren(video);
      const rect=video.getBoundingClientRect();window.directVideoBaseline={top:rect.top,height:rect.height};
    })()`);
    await until(`!!document.querySelector('[data-qf-video-control="anchor"] [data-qf-video-control="button"]')`);
    await checkRoundPosition("document.querySelector('video')");
    assert.equal(await evaluate(`(()=>{const r=document.querySelector('video').getBoundingClientRect();return r.top===directVideoBaseline.top&&r.height===directVideoBaseline.height})()`),true,
      'Direct video fallback also leaves player geometry unchanged');
    await click(trigger);
    await until(`${menu}.querySelectorAll('.choice').length===1`);
    assert.match(await evaluate(`${menu}.querySelector('.choice').textContent`),/Current file/);
    await evaluate(`(()=>{
      const shell=document.querySelector('#fixture-player-shell');shell.setAttribute('role','article');
      const heading=document.createElement('h3'), author=document.createElement('a');
      author.textContent='Nguyễn An';heading.append(author);shell.append(heading);
      const caption=document.createElement('div');caption.dataset.adPreview='message';
      caption.textContent='Chuyến đi Đà Lạt';shell.append(caption);
    })()`);
    await click(`${menu}.querySelector('.choice')`);
    await until(`${menu}.querySelector('.status').textContent.includes('Download started')`);
    assert.match(await evaluate(`document.querySelector('#result').textContent`),
      /Nguyễn An - Chuyến đi Đà Lạt\.mp4/);
    await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    assert.equal(await evaluate(`document.querySelector('[data-qf-video-control="menu"]')===null`),true);
    console.log('Flex/grid spacing, direct player layout, light/dark menus at 320/420/768px, and Escape passed.');
    // Reels can render multiple Relay hooks after the direct player appears.
    // Only the actual player marker may own the button. Reusing a player must
    // close a stale menu before a user can download the previous clip.
    await evaluate(`(()=>{
      const shell=document.querySelector('#fixture-player-shell');
      const video=shell.querySelector("video"), wrapper=document.createElement("div");
      const marker=document.createElement("span"), owner=document.createElement("span");
      marker.id="player-marker";marker.dataset.qfVideoId="321";marker.hidden=true;
      owner.id="owner-marker";owner.dataset.qfVideoId="999";owner.dataset.qfVideoRole="metadata";owner.hidden=true;
      window.previousButton=document.querySelector('[data-qf-video-control="button"]');
      wrapper.style.pointerEvents="none";
      wrapper.append(video);shell.prepend(marker,wrapper);shell.append(owner);
    })()`);
    await until(`!previousButton.isConnected && document.querySelectorAll('[data-qf-video-control="button"]').length===1`);
    await checkRoundPosition("document.querySelector('video')");
    await click(trigger);
    await until(`${menu}.querySelectorAll('.choice').length===4`);
    await click(`${menu}.querySelectorAll('.choice')[2]`);
    await until(`document.querySelector('#result').textContent.includes('321 - 1080p.mp4')`);
    assert.match(await evaluate(`document.querySelector('#result').textContent`), /audio=https:\/\/video.fbcdn.net\/audio.m4a/);
    await evaluate(`document.querySelector('#player-marker').dataset.qfVideoId="432"`);
    await until(`!document.querySelector('[data-qf-video-control="menu"]')`);
    await evaluate(`fixtureRecords["playlist{$1}"]='<MPD><Period><AdaptationSet mimeType="video/mp4"><ContentProtection/><Representation><BaseURL>https://video.fbcdn.net/drm.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>'`);
    await click(trigger);
    await until(`${menu}.querySelectorAll('.choice').length===2`);
    await evaluate(`chrome.storage.local.set({ quietFeedSettings:{downloadVideos:false} })`);
    await until(`!document.querySelector('[data-qf-video-control]')`);
    await evaluate(`document.querySelector('#player-marker').remove();document.querySelector('#owner-marker').remove();
      chrome.storage.local.set({ quietFeedSettings:{downloadVideos:true} })`);
    await until(`document.querySelectorAll('[data-qf-video-control="button"]').length===1`);
    await click(trigger);
    await until(`${menu}.querySelectorAll('.choice').length===1`);
    await evaluate(`document.querySelector('video').src = 'https://video.fbcdn.net/stream.m3u8'`);
    await until(`!document.querySelector('[data-qf-video-control]')`);
    console.log('Late Relay hooks, duplicate reel markers, recycling, protected tracks, and live toggling passed.');
    await evaluate(`(()=>{
      const shell=document.querySelector('#fixture-player-shell');
      shell.removeAttribute("role");
      shell.innerHTML='<div aria-posinset="7"><div class="CometFeedUnit">'+
        '<div aria-hidden="true"><h4><a>Hidden name</a></h4></div>'+
        '<div role="article" style="position:absolute"><h4><a>Comment author</a></h4>'+
        '<span data-ad-rendering-role="story_message">Comment text</span></div>'+
        '<div data-ad-rendering-role="profile_name"><h4 style="margin:0"><a>Yến Vy</a></h4></div>'+
        '<div data-ad-rendering-role="story_message">Nắng sớm</div>'+
        '<div class="CometFeedUnit"><video preload="none" src="https://video.fbcdn.net/real-layout.mp4" style="display:block;width:100%;height:160px"></video></div>'+
        '</div></div><div aria-posinset="8"><h4><a>Next author</a></h4></div>';
    })()`);
    await until(`!!document.querySelector('[data-qf-video-control="button"]')`);
    await checkRoundPosition("document.querySelector('video')");
    await click(trigger);
    await until(`${menu}.querySelectorAll('.choice').length===1`);
    await click(`${menu}.querySelector('.choice')`);
    await until(`${menu}.querySelector('.status').textContent.includes('Download started')`);
    assert.match(await evaluate(`document.querySelector('#result').textContent`), /Yến Vy - Nắng sớm\.mp4/);
    console.log('Feed row captions and h4 authors stay scoped to the correct post.');
    await tab.goto(fixture + "?noBridge=1&noVideoHelper=1");
    await until("document.readyState==='complete' && !!document.querySelector('#fixture-player-shell')");
    assert.equal(await evaluate('typeof globalThis.QuietFeedVideo'),'undefined');
    await evaluate(`(()=>{
      const video=document.createElement('video');video.preload='none';video.src='https://video.fbcdn.net/helper-missing.mp4';
      video.style.cssText='display:block;width:100%;height:180px';
      document.querySelector('#fixture-player-shell').replaceChildren(video);
    })()`);
    await until(`!!document.querySelector('[data-qf-video-control="anchor"] [data-qf-video-control="button"]')`);
    await checkRoundPosition("document.querySelector('video')");
    await click(trigger);
    await until(`${menu}.querySelectorAll('.choice').length===1`);
    assert.match(await evaluate(`${menu}.querySelector('.choice').textContent`),/Current file/);
    assert.deepEqual(scriptErrors,[], 'No uncaught exception with the video helper absent at startup');
    console.log('Startup without QuietFeedVideo still supports the direct video control and download menu.');
    console.log("Screenshots:", profile);
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
