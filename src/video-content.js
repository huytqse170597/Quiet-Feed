(function initializeVideoControls() {
  "use strict";
  const { isMediaUrl } = QuietFeed;
  const pending = new Map();
  const controls = new Map();
  const candidates = new Set();
  const selector = "[data-qf-video-id], video";
  const postSelector = '[aria-posinset],[data-pagelet^="FeedUnit"],article,[role="article"]';
  const excludedContent = '[hidden],[inert],[aria-hidden="true"],[data-commentid],[data-ad-rendering-role="comment"]';
  let enabled;
  let scanTimer;
  let observer;
  let ready = false;
  let activeControl = null;
  let theme;

  chrome.storage.local.get([QuietFeed.STORAGE_KEYS.settings, "quietFeedTheme"]).then((stored) => {
    theme ??= stored.quietFeedTheme || "system";
    enabled ??= QuietFeed.mergeSettings(stored[QuietFeed.STORAGE_KEYS.settings]).downloadVideos;
    start();
  }).catch(console.error);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.quietFeedTheme) {
      theme = changes.quietFeedTheme.newValue || "system";
      for (const control of controls.values()) {
        applyTheme(control.host); applyTheme(control.overlay);
      }
      activeControl?.position();
    }
    if (!changes[QuietFeed.STORAGE_KEYS.settings]) return;
    const changed = QuietFeed.mergeSettings(changes[QuietFeed.STORAGE_KEYS.settings].newValue).downloadVideos;
    if (enabled === changed) return;
    enabled = changed;
    if (ready) updateObservation();
  });
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== "quiet-feed-video-page") return;
    const resolve = pending.get(event.data.requestId);
    if (!resolve) return;
    pending.delete(event.data.requestId);
    resolve(event.data.result);
  });

  function start() {
    if (!document.body) { document.addEventListener("DOMContentLoaded", start, { once: true }); return; }
    ready = true;
    observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          if (record.target.matches("video, source") || record.attributeName === "data-qf-video-id") {
            queueRoot(record.target);
            schedule();
          }
          continue;
        }
        for (const node of record.addedNodes) queueRoot(node);
        if (candidates.size && record.removedNodes.length && !scanTimer) {
          for (const node of record.removedNodes) {
            if (node instanceof Element && (candidates.has(node) || node.dataset.qfVideoControl ||
                node.querySelector(selector))) { schedule(); break; }
          }
        }
      }
    });
    document.addEventListener("loadedmetadata", (event) => queueRoot(event.target), true);
    document.addEventListener("pointerdown", (event) => {
      if (activeControl && !event.composedPath().includes(activeControl.host) &&
          !event.composedPath().includes(activeControl.overlay)) activeControl.close();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && activeControl) {
        event.preventDefault();
        event.stopPropagation();
        const button = activeControl.button;
        activeControl.close();
        button.focus({ preventScroll: true });
      }
    }, true);
    document.addEventListener("focusin", (event) => {
      if (activeControl && !event.composedPath().includes(activeControl.host) &&
          !event.composedPath().includes(activeControl.overlay)) activeControl.close();
    });
    const reposition = () => {
      for (const control of controls.values()) control.positionButton();
      activeControl?.position();
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", () => activeControl?.position(), true);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", () => activeControl?.position());
    updateObservation();
  }

  function updateObservation() {
    observer.disconnect();
    clearTimeout(scanTimer); scanTimer = null;
    candidates.clear();
    if (!enabled) {
      for (const control of controls.values()) control.dispose();
      controls.clear();
      for (const resolve of pending.values()) resolve(null);
      pending.clear();
      return;
    }
    // Observe the stable document root: mobile navigation can replace <body>.
    observer.observe(document.documentElement, { childList: true, subtree: true,
      attributes: true, attributeFilter: ["src", "data-qf-video-id"] });
    document.querySelectorAll(selector).forEach((node) => candidates.add(node));
    if (candidates.size) schedule();
  }

  function queueRoot(node) {
    if (!enabled || !(node instanceof Element) || node.dataset.qfVideoControl) return;
    if (node.matches("source") && node.parentElement?.matches("video")) node = node.parentElement;
    if (node.matches(selector)) { candidates.add(node); schedule(); }
    if (node.childElementCount) {
      node.querySelectorAll(selector).forEach((child) => { candidates.add(child); schedule(); });
    }
  }

  function schedule() {
    if (!scanTimer) scanTimer = setTimeout(() => { scanTimer = null; scan(); }, 150);
  }

  function scan() {
    // Relay's player, a reel header and a direct video can all point at one
    // player. Reconcile by physical player so late hooks or recycled cards
    // replace obsolete controls without affecting other clips in the feed.
    const players = new Map();
    for (const element of candidates) {
      if (!element.isConnected || !element.matches(selector)) { candidates.delete(element); continue; }
      const direct = element.tagName === "VIDEO";
      const id = identity(element);
      if (!id || (direct ? !isFile(id) : id.length > 200)) continue;
      const player = playerFor(element);
      if (!player) continue;
      const priority = direct ? 0 : element.dataset.qfVideoRole === "metadata" ? 1 : 2;
      if (!players.has(player) || players.get(player).priority < priority) {
        players.set(player, { element, priority, id });
      }
    }
    for (const [player, control] of controls) {
      const match = players.get(player);
      if (match?.element !== control.element || match.id !== control.identity ||
          !control.host.isConnected || control.host.parentElement?.parentElement !== anchorTarget(player).parentElement) {
        control.dispose();
        controls.delete(player);
      }
    }
    for (const [player, { element }] of players) {
      if (!controls.has(player)) attach(element, player);
    }
  }

  function identity(element) {
    if (element.tagName !== "VIDEO") return element.dataset.qfVideoId;
    if (element.hasAttribute("src")) return element.getAttribute("src").trim() && element.src;
    return element.currentSrc || element.querySelector("source[src]")?.src;
  }

  function isFile(url) {
    return isMediaUrl(url) && !/\.(mpd|m3u8)(?:[?#]|$)/i.test(url);
  }

  function postFor(element) {
    // Feed rows may have two nested CometFeedUnit wrappers. The row owns
    // the profile name and caption, while the inner wrapper only owns media.
    const row = element.closest(postSelector);
    if (row) return row;
    const unit = element.closest(".CometFeedUnit");
    const outer = unit?.parentElement?.closest(".CometFeedUnit");
    return outer?.querySelectorAll(".CometFeedUnit").length === 1 ? outer : unit;
  }

  function postMetadata(element) {
    const post = postFor(element);
    if (!post || element.closest(excludedContent)) return {};
    const belongs = (node) => postFor(node) === post && !node.closest(excludedContent);
    if (Array.from(post.querySelectorAll("video")).filter(belongs).length > 1) return {};
    const text = (selector) => Array.from(post.querySelectorAll(selector))
      .find((node) => belongs(node) && node.getClientRects().length && node.textContent.trim())?.textContent.trim();
    return {
      title: text('[data-ad-rendering-role="story_message"], [data-ad-preview="message"]'),
      author: text('[data-ad-rendering-role="profile_name"] :is(h2,h3,h4,[role="heading"]) a') ||
        text('[data-ad-rendering-role="profile_name"] a, h2 a, h3 a, h4 a, [role="heading"] a'),
    };
  }

  function playerFor(element) {
    if (element.tagName === "VIDEO") return element;
    const metadata = element.dataset.qfVideoRole === "metadata";
    let sibling = element.nextElementSibling;
    if (sibling?.dataset.qfVideoControl === "anchor") sibling = sibling.nextElementSibling;
    if (!metadata && sibling) {
      if (sibling.tagName === "VIDEO") return sibling;
      const videos = sibling.querySelectorAll("video");
      if (videos.length === 1) return videos[0];
      // A player may render its poster before mounting the actual video.
      if (!videos.length && !sibling.matches(selector) && !sibling.querySelector(selector)) return sibling;
    }
    const post = postFor(element);
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 6; depth++, parent = parent.parentElement) {
      if (parent.matches('body,main,[role="feed"],[role="main"]')) break;
      if (depth === 5 && post) parent = post;
      const videos = Array.from(parent.querySelectorAll("video")).filter((video) =>
        !video.closest(excludedContent) && postFor(video) === post);
      if (videos.length === 1) return videos[0];
      if (videos.length > 1 || parent === post) break;
    }
    return null;
  }

  // Parse the page-provided XML in the isolated content script. A malformed
  // manifest must not affect directly playable SD or HD files.
  function parseManifest(xml) {
    if (typeof xml !== "string" || !xml || xml.length > 2000000 || /<!DOCTYPE/i.test(xml)) return [];
    let doc;
    try { doc = new DOMParser().parseFromString(xml, "application/xml"); } catch { return []; }
    if (doc.documentElement.localName !== "MPD" || doc.querySelector('parsererror, MPD[type="dynamic"], ContentProtection')) return [];
    const sources = [];
    for (const set of doc.querySelectorAll("AdaptationSet")) {
      if (set.querySelector(":scope > SegmentTemplate, :scope > SegmentList") ||
          set.parentElement?.querySelector(":scope > SegmentTemplate, :scope > SegmentList")) continue;
      for (const rep of set.querySelectorAll("Representation")) {
        if (rep.querySelector("SegmentTemplate, SegmentList")) continue;
        const url = rep.querySelector("BaseURL")?.textContent?.trim();
        const type = rep.getAttribute("mimeType") || set.getAttribute("mimeType") || set.getAttribute("contentType");
        if (!isFile(url) || !/^(audio|video)(\/mp4)?$/i.test(type)) continue;
        const kind = type.split("/")[0].toLowerCase();
        const height = rep.getAttribute("height");
        sources.push({ url, kind, withSound: false,
          label: kind === "audio" ? "Audio" : rep.getAttribute("FBQualityLabel") || (height ? height + "p" : "Video"),
          codec: rep.getAttribute("codecs") || set.getAttribute("codecs") || "",
        });
        if (sources.length >= 80) return sources;
      }
    }
    return sources;
  }

  function requestSources(id) {
    return new Promise((resolve) => {
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => { pending.delete(requestId); resolve({ error: "timeout" }); }, 2500);
      pending.set(requestId, (result) => { clearTimeout(timer); resolve(result); });
      window.postMessage({ source: "quiet-feed-video-ui", type: "QFV_SOURCES", requestId, id }, location.origin);
    });
  }

  function anchorTarget(player) {
    // Facebook handles navigation on the link as early as pointer-down.
    // Keep interactive buttons outside links, including carousel previews.
    return player.closest('a[href*="/reel/"], a[href*="/videos/"], a[href*="/watch/"]') || player;
  }

  function attach(element, player) {
    const anchor = document.createElement("span");
    anchor.style.cssText = "display:block;position:absolute;width:0;height:0;min-height:0;padding:0;margin:0;border:0;overflow:visible;z-index:20";
    anchor.dataset.qfVideoControl = "anchor";
    anchorTarget(player).insertAdjacentElement("beforebegin", anchor);
    const host = document.createElement("span");
    host.dataset.qfVideoControl = "button";
    host.style.cssText = "display:block;position:absolute;left:0;top:0;width:max-content;z-index:20;visibility:hidden";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    // Shadow tokens mirror shared/theme.css without resetting Facebook styles.
    style.textContent = `
      :host {
        --qf-surface:var(--card-background,var(--qf-filter-surface,#242526));
        --qf-hover:var(--secondary-button-background,var(--qf-filter-button,#3a3b3c));
        --qf-ink:var(--primary-text,var(--qf-filter-ink,#e4e6eb));
        --qf-secondary:var(--secondary-text,var(--qf-filter-secondary,#b0b3b8));
        --qf-line:var(--qf-filter-line,rgba(255,255,255,.12));
        --qf-accent:var(--accent,#0866ff);
        color-scheme:light dark; color:var(--qf-ink);
        font:14px/1.34 "Segoe UI Historic","Segoe UI",Helvetica,Arial,sans-serif;
      }
      :host([data-theme="light"]) {
        --qf-surface:#fff; --qf-hover:#f0f2f5; --qf-ink:#050505;
        --qf-secondary:#65676b; --qf-line:rgba(0,0,0,.1); color-scheme:light;
      }
      :host([data-theme="dark"]) {
        --qf-surface:#242526; --qf-hover:#3a3b3c; --qf-ink:#e4e6eb;
        --qf-secondary:#b0b3b8; --qf-line:rgba(255,255,255,.12); color-scheme:dark;
      }
      *{box-sizing:border-box}
      button{font:inherit;cursor:pointer;border:0;min-height:36px;max-width:100%;overflow-wrap:anywhere;transition:background 100ms ease}
      button:focus-visible{outline:2px solid var(--qf-accent);outline-offset:2px}
      button:disabled{opacity:.6;cursor:wait}
      .trigger{display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;min-height:36px;padding:0;border:1px solid var(--qf-line);border-radius:50%;background:var(--qf-surface);color:var(--qf-ink);box-shadow:0 2px 8px rgba(0,0,0,.18);user-select:none;pointer-events:auto}
      .trigger:hover,.trigger[aria-expanded="true"]{background:var(--qf-hover);color:var(--qf-ink)}
      svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
      .menu{position:fixed;width:min(290px,calc(100vw - 16px));max-height:min(360px,calc(100dvh - 16px));overflow:auto;scrollbar-width:thin;scrollbar-color:var(--qf-hover) transparent;overscroll-behavior:contain;pointer-events:auto;background:var(--qf-surface);color:var(--qf-ink);border:1px solid var(--qf-line);border-radius:12px;padding:6px;box-shadow:0 8px 28px rgba(0,0,0,.24)}
      .menu-header{display:flex;align-items:center;justify-content:space-between;padding:4px 6px 8px 10px;gap:12px;border-bottom:1px solid var(--qf-line);margin-bottom:4px}
      .menu-heading{font-size:16px;font-weight:650}
      .dismiss{display:grid;place-items:center;min-height:32px;width:32px;flex-shrink:0;padding:0;border-radius:50%;background:var(--qf-hover);color:var(--qf-secondary);font-size:22px;line-height:1}
      .dismiss:hover{color:var(--qf-ink)}
      .status{display:block;white-space:normal;overflow-wrap:anywhere;padding:6px 10px 10px;color:var(--qf-secondary);font-size:13px;line-height:1.45}
      .status:empty{display:none}
      .retry{margin:0 10px 8px;padding:0 14px;min-height:34px;border-radius:8px;background:var(--qf-hover);color:var(--qf-ink);font-weight:600}
      .choice{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;text-align:start;padding:8px 10px;border-radius:8px;background:transparent;color:var(--qf-ink);font-weight:600}
      .choice:hover,.choice:focus-visible{background:var(--qf-hover)}
      .choice-copy{display:grid;gap:2px}
      .choice-detail{color:var(--qf-secondary);font-size:12px;font-weight:400}
      .choice svg{flex-shrink:0;color:var(--qf-secondary)}
      [hidden]{display:none!important}
      @media(pointer:coarse){button{min-height:44px}.trigger{width:44px;height:44px}}
      @media(prefers-reduced-motion:reduce){button{transition:none}}
      @media(forced-colors:active){.trigger,.menu{border:1px solid ButtonText}.choice:focus-visible{outline-color:Highlight}}
    `;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "trigger";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(icon.namespaceURI, "path");
    path.setAttribute("d", "M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4");
    icon.append(path);
    button.append(icon);
    button.setAttribute("aria-label", "Download video");
    button.title = "Download video";
    button.setAttribute("aria-expanded", "false");
    const menu = document.createElement("div");
    menu.className = "menu";
    menu.setAttribute("role", "region");
    menu.setAttribute("aria-label", "Video downloads");
    menu.hidden = true;
    const status = document.createElement("span");
    status.className = "status";
    status.setAttribute("role", "status");
    const header = document.createElement("div");
    header.className = "menu-header";
    const heading = document.createElement("span");
    heading.className = "menu-heading";
    heading.textContent = "Save video";
    const dismiss = document.createElement("button");
    dismiss.className = "dismiss";
    dismiss.type = "button";
    dismiss.setAttribute("aria-label", "Close downloads");
    dismiss.textContent = "×";
    dismiss.addEventListener("click", (event) => { event.stopPropagation(); close(); button.focus(); });
    header.append(heading, dismiss);
    const retry = document.createElement("button");
    retry.className = "retry";
    retry.type = "button";
    retry.textContent = "Try again";
    retry.addEventListener("click", (event) => { event.stopPropagation(); loadSources(); });
    const overlay = document.createElement("span");
    overlay.dataset.qfVideoControl = "menu";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none";
    overlay.attachShadow({ mode: "open" }).append(style.cloneNode(true), menu);
    applyTheme(host); applyTheme(overlay);
    let version = 0;
    const resizeObserver = new ResizeObserver(() => {
      positionButton();
      if (activeControl === control) position();
    });
    const control = { element, host, overlay, button, identity: identity(element), close, position, positionButton,
      dispose() { resizeObserver.disconnect(); close(); anchor.remove(); } };
    resizeObserver.observe(player);
    if (anchor.parentElement) resizeObserver.observe(anchor.parentElement);

    function positionButton() {
      const rect = player.getBoundingClientRect();
      if (!rect || rect.width < 60 || rect.height < 60) {
        host.style.visibility = "hidden";
        if (activeControl === control) close();
        return;
      }
      const origin = anchor.getBoundingClientRect();
      const container = anchor.offsetParent;
      const bounds = container?.getBoundingClientRect();
      const scaleX = container?.offsetWidth ? bounds.width / container.offsetWidth : 1;
      const scaleY = container?.offsetHeight ? bounds.height / container.offsetHeight : 1;
      if (!scaleX || !scaleY) return;
      // The native ellipsis occupies the top right of each Reels tile.
      const tile = player.closest('[role="gridcell"], a[href*="/reel/"]');
      const x = tile ? (rect.left - origin.left) / scaleX + 8 :
        (rect.right - origin.left) / scaleX - button.offsetWidth - 8;
      const y = (rect.top - origin.top) / scaleY + 8;
      host.style.transform = `translate(${x}px, ${y}px)`;
      host.style.visibility = "visible";
    }
    function close() {
      version++;
      menu.hidden = true;
      overlay.remove();
      button.setAttribute("aria-expanded", "false");
      if (activeControl === control) activeControl = null;
    }
    function position() {
      if (menu.hidden) return;
      positionButton();
      if (menu.hidden) return;
      const rect = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const width = viewport?.width || window.innerWidth;
      const height = viewport?.height || window.innerHeight;
      const left = viewport?.offsetLeft || 0;
      const top = viewport?.offsetTop || 0;
      if (!host.isConnected || !rect.width || !rect.height || rect.bottom < top ||
          rect.top > top + height || rect.right < left || rect.left > left + width) { close(); return; }
      const menuWidth = Math.max(0, Math.min(290, width - 16));
      const below = Math.max(0, top + height - rect.bottom - 16);
      const above = Math.max(0, rect.top - top - 16);
      const upwards = below < 200 && above > below;
      menu.style.width = `${menuWidth}px`;
      menu.style.maxHeight = `${Math.max(0, Math.min(360, upwards ? above : below))}px`;
      menu.style.left = `${Math.max(left + 8, Math.min(rect.right - menuWidth, left + width - menuWidth - 8))}px`;
      menu.style.top = `${upwards ? Math.max(top + 8, rect.top - menu.getBoundingClientRect().height - 8) : rect.bottom + 8}px`;
    }
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "keydown", "keyup"]) {
      button.addEventListener(type, (event) => event.stopPropagation());
    }
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      event.preventDefault(); event.stopPropagation();
      if (!menu.hidden) { close(); return; }
      activeControl?.close();
      activeControl = control;
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      (document.fullscreenElement || document.documentElement).append(overlay);
      loadSources();
    });
    async function loadSources() {
      const currentVersion = ++version;
      const currentIdentity = identity(element);
      menu.replaceChildren(header, status);
      menu.setAttribute("aria-busy", "true");
      status.textContent = "Checking available files…";
      position();
      dismiss.focus({ preventScroll: true });
      const direct = player === element;
      const result = direct ? null : await requestSources(currentIdentity).catch(() => null);
      if (!enabled || !host.isConnected || currentVersion !== version) return;
      if (currentIdentity !== identity(element)) { close(); return; }
      menu.setAttribute("aria-busy", "false");
      const sources = Array.isArray(result?.sources) ? result.sources.slice(0, 80).filter((s) =>
        s && isFile(s.url) && ["video", "audio"].includes(s.kind)) : [];
      sources.push(...parseManifest(result?.manifest));
      if (player.tagName === "VIDEO" && !sources.some((source) => source.kind === "video") && isFile(identity(player))) {
        sources.unshift({ url: identity(player), label: "Current file", kind: "video", withSound: null });
      }
      const audio = sources.find((s) => s.kind === "audio");
      status.textContent = sources.length ? "" : result?.error === "timeout"
        ? "Video details didn’t respond. Play the video, then try again."
        : "No downloadable file yet. Play the video, then try again. Live and protected videos aren’t supported.";
      if (!sources.length) menu.append(retry);
      const seen = new Set();
      for (const source of sources) {
        if (seen.has(source.url)) continue;
        seen.add(source.url);
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "choice";
        const merge = source.kind === "video" && source.withSound === false && audio;
        const label = typeof source.label === "string" ? source.label.slice(0, 40) : "Video";
        const copy = document.createElement("span");
        copy.className = "choice-copy";
        const quality = document.createElement("span");
        quality.textContent = label;
        const detail = document.createElement("span");
        detail.className = "choice-detail";
        const detailText = merge ? "Video + audio · combined locally" :
          source.kind === "audio" ? "Audio only" : source.withSound === false ? "Video only · no sound" :
          source.withSound === true ? "Video with sound" : "Original file · sound unverified";
        const codec = typeof source.codec === "string" ? source.codec.split(".")[0].toLowerCase() : "";
        const format = { avc1: "H.264", av01: "AV1", vp09: "VP9", hev1: "HEVC", hvc1: "HEVC", mp4a: "AAC" }[codec];
        detail.textContent = typeof format === "string" ? detailText + " · " + format : detailText;
        copy.append(quality, detail);
        choice.append(copy, icon.cloneNode(true));
        choice.addEventListener("click", async (click) => {
          if (!click.isTrusted) return;
          click.preventDefault(); click.stopPropagation();
          choice.disabled = true;
          status.textContent = "Starting download…";
          try {
            if (!element.isConnected || !player.isConnected || currentIdentity !== identity(element) ||
                playerFor(element) !== player || (source.label === "Current file" && source.url !== identity(player))) {
              close(); return;
            }
            const post = postMetadata(player);
            const title = typeof result?.title === "string" && !/^(Facebook video|video|reel)$/i.test(result.title.trim())
              ? result.title : post.title;
            const filename = QuietFeed.videoFilename({ title, author: result?.author || post.author,
              id: result?.id || currentIdentity, label, kind: source.kind });
            const response = await chrome.runtime.sendMessage({ type: "QFV_DOWNLOAD", url: source.url,
              filename, audioUrl: merge ? audio.url : undefined });
            if (currentVersion !== version) return;
            if (!response?.ok) throw new Error(response?.error || "Download failed");
            status.textContent = merge ? "Opened local video/audio merger. Keep that tab open until it finishes." : "Download started. Check your browser downloads.";
          } catch (error) {
            if (currentVersion === version) status.textContent = error.message || "Could not start the download.";
          }
          finally {
            choice.disabled = false;
            if (currentVersion === version) { menu.scrollTop = 0; position(); }
          }
        });
        menu.append(choice);
      }
      position();
    }
    shadow.append(style, button);
    anchor.append(host);
    controls.set(player, control);
    // ResizeObserver handles the first position after this batch of player
    // insertions has been laid out. Avoid forcing a layout per video.
  }

  function applyTheme(host) {
    if (theme === "light" || theme === "dark") host.dataset.theme = theme;
    else host.removeAttribute("data-theme");
  }
})();
