"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const executablePath = require("./chromium-path");
const { chromium } = require("playwright");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "quiet-feed-style-audit-"));
  const server = spawn(process.execPath, [path.join(__dirname, "popup-test-server.js"), "4197"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const serverReady = new Promise((resolve, reject) => {
    server.stdout.once("data", resolve); server.once("error", reject);
    server.once("exit", (code) => { if (code) reject(new Error(`Preview server exited: ${code}`)); });
  });
  let browser;
  const findings = [];
  try {
    await serverReady;
    browser = await chromium.launch({ executablePath, headless: true });
    const preview = await browser.newPage({ baseURL: "http://127.0.0.1:4197" });
    preview.setDefaultTimeout(15000);
    preview.on("pageerror", (error) => findings.push({ name: preview.url(), issues: [error.message] }));
    const page = await preview.context().newCDPSession(preview);
    const evaluate = (expression) => preview.evaluate(expression);
    async function inspect(name, screenshot = false) {
      const issues = await evaluate(`(()=>{
        const issues=[];
        const tokens=getComputedStyle(document.documentElement);
        const rgb=(hex)=>hex.trim().replace('#','').match(/../g).map(v=>parseInt(v,16)/255);
        const luminance=(color)=>rgb(color).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
        const token=(name)=>tokens.getPropertyValue(name).trim();
        if(!matchMedia('(forced-colors: active)').matches) {
          for(const [label,fg,bg] of [
            ['Muted text',token('--muted'),token('--canvas')],
            ['Secondary text',token('--text-secondary'),token('--surface-1')],
            ['Primary button','#ffffff',token('--accent')],
            ['Links',token('--link'),token('--surface-1')]
          ]) {
            const a=luminance(fg),b=luminance(bg),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            if(ratio<4.5)issues.push(label+' contrast '+ratio.toFixed(2));
          }
          for(const badge of document.querySelectorAll('.filter-log-badge')) {
            const parse=color=>color.match(/[\\d.]+/g).map(Number);
            const bg=parse(getComputedStyle(badge).backgroundColor);
            const base=rgb(token('--surface-1')).map(v=>v*255);
            const effective=bg.slice(0,3).map((v,i)=>v*(bg[3]??1)+base[i]*(1-(bg[3]??1)));
            const lumRgb=values=>values.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
            const a=lumRgb(parse(getComputedStyle(badge).color)),b=lumRgb(effective);
            const ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            if(ratio<4.5)issues.push(badge.textContent+' badge contrast '+ratio.toFixed(2));
          }
        }
        if(document.documentElement.scrollWidth>innerWidth+1) issues.push('Document overflows horizontally');
        for(const element of document.querySelectorAll('button,input:not([type=checkbox]),.section,.download-card,.stats>div,.stats strong,.custom-rules__form')){
          const r=element.getBoundingClientRect(),s=getComputedStyle(element);
          if(!r.width||!r.height||s.visibility==='hidden'||element.closest('[hidden]'))continue;
          if(r.left < -1 || r.right > innerWidth+1) issues.push(element.id||element.className||element.tagName);
        }
        return issues;
      })()`);
      if (issues.length) findings.push({ name, issues });
      if (screenshot) {
        const { cssContentSize } = await page.send("Page.getLayoutMetrics");
        const shot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: cssContentSize.width, height: Math.min(cssContentSize.height, 3200), scale: 1 } });
        fs.writeFileSync(path.join(output, `${name}.png`), Buffer.from(shot.data, "base64"));
      }
    }
    for (const surface of ["options", "download"]) {
      for (const width of [320, 380, 768, 1440]) {
        for (const theme of ["light", "dark"]) {
          await page.send("Emulation.setDeviceMetricsOverride", { width, height: 850, deviceScaleFactor: 1, mobile: false });
          // A hash-only navigation would reuse the previous cancelled job.
          await preview.goto(`/preview/${surface}.html?case=${width}-${theme}${surface === "download" ? "#12345678-1234-4234-8234-123456789abc" : ""}`);
          await preview.waitForSelector(surface === "options" ? "#feed-features .feature-row" : "body[data-state=working] #filename");
          await evaluate(`document.documentElement.dataset.theme='${theme}'`);
          if (surface === "options") {
            await evaluate(`document.querySelector('#stat-reels').textContent='123456789012345'; document.querySelector('#new-rule-input').value='a'.repeat(200)`);
            await evaluate(`chrome.storage.local.set({quietFeedLog:['sponsored','reels','custom','suggested'].map(category=>({ts:Date.now(),category,text:'Long post title '.repeat(30),author:'Long author '.repeat(5)}))})`);
          } else {
            await evaluate(`document.querySelector('#filename').textContent='Long-video-title-'.repeat(20)+'.mp4';document.querySelector('#status').textContent='Combining video and audio locally…'`);
          }
          await inspect(`${surface}-${width}-${theme}`, width === 320 || (width === 1440 && theme === "light"));
          if(surface === "download") {
            for(const state of ['complete','error','cancelled']) {
              await evaluate(`document.body.dataset.state='${state}';document.querySelectorAll('.actions>*').forEach(e=>e.hidden=false)`);
              await inspect(`${surface}-${width}-${theme}-${state}`);
            }
          } else {
            await evaluate(`document.querySelector("#reset-stats").click()`);
            await inspect(`${surface}-${width}-${theme}-dialog`);
          }
        }
      }
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 580, deviceScaleFactor: 1, mobile: false });
    await preview.goto("/preview/popup.html");
    await preview.waitForSelector("#feature-list .feature-row");
    for (const theme of ["light", "dark"]) {
      await evaluate(`document.documentElement.dataset.theme='${theme}'`);
      for (const tab of ["feed", "distractions", "privacy", "behavior"]) {
        await evaluate(`document.querySelector('#tab-${tab}').click();window.scrollTo(0,0)`);
        await wait(140);
        await inspect(`popup-${tab}-${theme}`, true);
        const count = await evaluate("document.querySelectorAll('.feature-info').length");
        for(let index=0;index<count;index++) {
          await evaluate(`document.querySelectorAll('.feature-info')[${index}].focus()`);
          await wait(140);
          const tooltipIssue = await evaluate(`(()=>{const info=document.querySelectorAll('.feature-info')[${index}];const r=info.querySelector('.feature-tooltip').getBoundingClientRect();return r.left < 0||r.right > innerWidth||r.top<0||r.bottom>innerHeight})()`);
          if (tooltipIssue) findings.push({ name: `popup-${tab}-${theme}`, issues: [`Tooltip ${index} outside viewport`] });
        }
      }
    }
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
    await inspect("popup-forced-colors", true);
    await page.send("Emulation.setEmulatedMedia", { features: [] });
    await preview.goto("/src/popup/popup-test.html");
    await preview.waitForFunction(() => ["passed", "failed"].includes(document.documentElement.dataset.testStatus));
    console.log("Popup interactions:", await evaluate("document.documentElement.dataset.testStatus"));
    if(await evaluate("document.documentElement.dataset.testStatus") !== 'passed') findings.push({name:'Popup interactions',issues:[await evaluate("document.querySelector('#browser-test-results')?.textContent")]});
    await page.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 740, deviceScaleFactor: 1, mobile: false });
    await preview.goto("/tests/browser/responsive-test.html");
    await preview.waitForFunction(() => ["passed", "failed"].includes(document.documentElement.dataset.responsiveStatus));
    if(await evaluate("document.documentElement.dataset.responsiveStatus") !== 'passed') findings.push({name:'Facebook responsive controls',issues:[await evaluate("document.querySelector('#results').textContent")]});
    await evaluate(`(()=>{
      const gallery=document.createElement('section');gallery.id='style-gallery';
      gallery.innerHTML='<div class="qf-placeholder"><span>Filtered sponsored post with a long description that should wrap inside the feed.</span><button class="qf-show-button">Show post</button></div><div class="qf-removed-placeholder"><span>Removed suggested content</span><button class="qf-removed-btn">Show post</button></div>';
      document.body.prepend(gallery);
    })()`);
    for(const theme of ['light','dark']) {
      await evaluate(`responsiveListeners.forEach(listener=>listener({quietFeedTheme:{newValue:'${theme}'}},'local'))`);
      const background = await evaluate("getComputedStyle(document.querySelector('#style-gallery .qf-placeholder')).backgroundColor");
      if(background !== (theme==='light'?'rgb(255, 255, 255)':'rgb(36, 37, 38)'))findings.push({name:'Facebook theme '+theme,issues:[background]});
      const screenshot=await page.send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(output,`facebook-${theme}.png`),Buffer.from(screenshot.data,'base64'));
    }
    console.log(JSON.stringify({ output, findings }, null, 2));
    fs.writeFileSync(path.join(output, "findings.json"), JSON.stringify(findings, null, 2));
    if (findings.length) process.exitCode = 1;
  } finally {
    await browser?.close();
    server.kill();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
