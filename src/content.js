(function startQuietFeedContentScript() {
  "use strict";

  const { STORAGE_KEYS, mergeSettings, sanitizeLogEntries, sanitizeCustomRules, isFacebookUrl } = QuietFeed;
  const { PHRASES, normalizeText, includesPhrase, classifyFeedUnit, matchesCustomRules, isSponsoredLabel } = QuietFeedRules;
  const ARTICLE = 'article, [role="article"]';
  const UNIT = ARTICLE + ', .CometFeedUnit, [data-pagelet*="FeedUnit"], [aria-posinset]';
  const REEL_LINK = 'a:is([href*="/reel/"], [href*="/reels/"])';
  const GRID_REEL = '[role="grid"] [role="gridcell"] ' + REEL_LINK;
  const REEL_HEADINGS = new Set(PHRASES.reels.map(normalizeText));
  const HIDDEN = '.qf-hidden, [data-qf-filtered], [data-qf-removed][hidden]';
  const MESSAGE = '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]';
  const AUTHOR = '[data-ad-rendering-role="profile_name"]';
  const EXCLUDED = 'nav, [role="navigation"], [role="dialog"], [role="menu"], [role="listbox"], [role="comment"], [contenteditable="true"], [data-qf-removed], [data-qf-placeholder], [data-qf-video-control], #qf-indicator';
  const RAIL = '#right_rail_container, [data-pagelet*="RightRail"], [role="complementary"]';
  const STORIES = '[aria-label="Stories"], [aria-label="Tin"], [data-pagelet*="StoriesTray"]';
  const TOAST = '[data-pagelet*="Toast"] [role="status"], [data-pagelet*="Toast"][role="status"]';
  const POST_LINK = 'a[href*="/posts/"], a[href*="story_fbid="], a[href*="/permalink/"], a[href*="/videos/"], a[href*="/reel/"]';
  const LABELS = {
    sponsored: "Sponsored post hidden", suggested: "Suggested post hidden",
    reels: "Reel hidden", custom: "Hidden by a rule", other: "Hidden by Quiet Feed",
  };

  // Keep one record per Facebook node, including while the user has revealed it.
  const hiddenElements = new Map();
  const countedElements = new WeakMap();
  const retriedLabels = new WeakMap();
  const revealedItemKeys = new Set();
  const pendingScanRoots = new Set();
  const pendingCounts = { ...QuietFeed.DEFAULT_STATS };
  const pendingLogEntries = [];
  let settings;
  let customRules = [];
  let pausedUntil = 0;
  let pauseTimer, scanTimer, countTimer, indicatorEl;
  let hookActive = false;
  let fallbackActive = false;
  let pathname = location.pathname;
  let retries = 0;
  const observer = new MutationObserver(handleMutations);
  const intersectionObserver = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      intersectionObserver.unobserve(target);
      if (target.isConnected && !isPaused() && settings) processFeedUnit(target);
    }
  }, { rootMargin: "400px" });

  window.addEventListener("message", receivePageMessage);
  // Facebook can auto-play a hidden player again after it hydrates.
  document.addEventListener("play", ({ target }) => {
    if (target instanceof HTMLVideoElement && target.closest(HIDDEN)) target.pause();
  }, true);

  function pauseVideos(root) {
    for (const video of root.querySelectorAll("video")) {
      if (!video.paused) video.pause();
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "QF_GET_FILTER_STATUS") sendResponse({ status: getFilterStatus() });
    return false;
  });

  const initialChanges = {};
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (!settings) {
      for (const [key, change] of Object.entries(changes)) initialChanges[key] = change.newValue;
      return;
    }
    if (changes[STORAGE_KEYS.settings]) settings = mergeSettings(changes[STORAGE_KEYS.settings].newValue);
    if (changes.quietFeedCustomRules) customRules = sanitizeCustomRules(changes.quietFeedCustomRules.newValue);
    if (changes.quietFeedPausedUntil) pausedUntil = validPause(changes.quietFeedPausedUntil.newValue);
    if (changes[STORAGE_KEYS.settings] || changes.quietFeedCustomRules || changes.quietFeedPausedUntil) refresh();
  });

  async function initialize() {
    const [stored, session] = await Promise.all([
      chrome.storage.local.get([STORAGE_KEYS.settings, "quietFeedCustomRules", "quietFeedPausedUntil"]),
      chrome.runtime.sendMessage({ type: "QF_GET_REVEALED" }).catch(() => null),
    ]);
    Object.assign(stored, initialChanges);
    settings = mergeSettings(stored[STORAGE_KEYS.settings]);
    customRules = sanitizeCustomRules(stored.quietFeedCustomRules);
    pausedUntil = validPause(stored.quietFeedPausedUntil);
    if (Array.isArray(session?.keys)) session.keys.slice(-500).forEach((key) => revealedItemKeys.add(key));
    observe();
    refresh();
    setTimeout(() => {
      if (hookActive) return;
      fallbackActive = true;
      reportStatus();
    }, 4000);
  }
  initialize().catch((error) => console.warn("Quiet Feed could not load preferences. Reload this tab.", error));

  function observe() {
    observer.observe(document, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["role", "aria-label", "aria-labelledby", "aria-posinset", "data-pagelet",
        "data-ad-rendering-role", "aria-busy", "href", "data-qf-removed", "hidden"],
    });
  }

  function validPause(value) {
    return Number.isSafeInteger(value) && value > Date.now() ? value : 0;
  }
  function isPaused() { return Date.now() < pausedUntil; }

  function refresh() {
    clearTimeout(pauseTimer);
    if (isPaused()) {
      pauseTimer = setTimeout(refresh, Math.min(pausedUntil - Date.now(), 2147483647));
    } else {
      pausedUntil = 0;
    }
    postSettingsToPage();
    reportStatus();
    intersectionObserver.disconnect();
    for (const element of hiddenElements.keys()) restore(element);
    pendingScanRoots.clear();
    clearTimeout(scanTimer);
    scanTimer = null;
    if (!isPaused()) scheduleScan(document);
  }

  function checkNavigation() {
    if (!settings) return;
    if (pathname !== location.pathname || (pausedUntil && !isPaused())) {
      pathname = location.pathname;
      refresh();
    }
  }
  window.addEventListener("popstate", checkNavigation);
  window.navigation?.addEventListener("currententrychange", checkNavigation);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushCounts();
    else checkNavigation();
  });
  window.addEventListener("pagehide", () => {
    observer.disconnect();
    intersectionObserver.disconnect();
    clearTimeout(scanTimer);
    scanTimer = null;
    pendingScanRoots.clear();
    flushCounts();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && settings) { observe(); refresh(); }
  });

  function receivePageMessage(event) {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== "quiet-feed-page") return;
    if (event.data.type === "QFP_HOOK_READY") postSettingsToPage();
    if (event.data.type === "QFP_HOOK_ACTIVE" && !hookActive) {
      hookActive = true;
      reportStatus();
    }
    if (event.data.type === "QFP_COUNTS" && settings) {
      for (const key of ["reels", "suggested", "sponsored"]) {
        const count = event.data.delta?.[key];
        if (Number.isSafeInteger(count) && count > 0 && count <= 1000) pendingCounts[key] += count;
      }
      appendFilterLog(sanitizeLogEntries(event.data.entries));
      scheduleCountFlush();
    }
  }

  function postSettingsToPage() {
    if (!settings) return;
    const filters = Object.fromEntries(QuietFeed.FEATURES
      .filter(({ group, key }) => group === "feed" || group === "distractions" || key === "cleanMode")
      .map(({ key }) => [key, settings[key]]));
    window.postMessage({ source: "quiet-feed-extension", type: "QFP_SETTINGS", settings: filters, pausedUntil }, location.origin);
  }

  function getFilterStatus() {
    return isPaused() ? "paused" : hookActive ? "advanced" : fallbackActive ? "fallback" : "waiting";
  }
  function reportStatus() {
    updateIndicator();
    chrome.runtime.sendMessage({ type: "QF_SET_FILTER_STATUS", status: getFilterStatus() }).catch(() => {});
  }

  function updateIndicator() {
    if (!settings?.showIndicator || !document.body) {
      indicatorEl?.remove();
      indicatorEl = null;
      return;
    }
    if (!indicatorEl?.isConnected) {
      indicatorEl = document.createElement("div");
      indicatorEl.id = "qf-indicator";
      indicatorEl.className = "qf-indicator";
      indicatorEl.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "qf-indicator__label";
      indicatorEl.append(label);
      document.body.append(indicatorEl);
    }
    indicatorEl.dataset.status = getFilterStatus();
    indicatorEl.firstElementChild.textContent = isPaused() ? "Quiet Feed paused" : "Quiet Feed";
  }

  function handleMutations(records) {
    checkNavigation();
    if (settings?.showIndicator && !indicatorEl?.isConnected) updateIndicator();
    if (isPaused()) return;
    let lastText;
    for (const record of records) {
      if (record.type === "characterData") {
        if (record.target === lastText) continue;
        lastText = record.target;
      }
      const node = record.target instanceof Element ? record.target : record.target.parentElement;
      if (record.attributeName === "hidden" || record.attributeName === "data-qf-removed") {
        if (node.matches("[data-qf-removed][hidden]")) pauseVideos(node);
        if (record.attributeName === "hidden") continue;
      }
      if (!node || node.closest(EXCLUDED)) continue;
      const owner = node.closest(UNIT + ", [data-qf-filtered], [data-qf-allowed], " + RAIL);
      if (owner) scheduleScan(owner);
      else if (record.type === "attributes") scheduleScan(node);
      else for (const added of record.addedNodes) {
        if (added instanceof Element && !added.matches(EXCLUDED)) scheduleScan(added);
      }
      if (record.removedNodes.length && hiddenElements.size && !scanTimer) scheduleScan(null);
    }
  }

  function scheduleScan(node) {
    if (node) pendingScanRoots.add(node);
    if (!scanTimer) scanTimer = setTimeout(scanPendingNodes, 65);
  }

  function scanPendingNodes() {
    scanTimer = null;
    if (isPaused() || !document.body) return;
    for (const [element, record] of hiddenElements) {
      if (!element.isConnected) restore(element);
      else if (record.placeholder && record.placeholder.previousElementSibling !== element) {
        element.after(record.placeholder);
      }
    }
    const roots = new Set(pendingScanRoots);
    pendingScanRoots.clear();
    const units = new Set();
    for (const root of roots) {
      if (!root.isConnected) continue;
      let ancestor = root.parentNode;
      while (ancestor && !roots.has(ancestor)) ancestor = ancestor.parentNode;
      if (ancestor) continue;
      for (const candidate of selectWithin(root, UNIT)) {
        const unit = feedUnit(candidate);
        if (unit) units.add(unit);
        else if (hiddenElements.has(candidate)) restore(candidate);
      }
      if (root instanceof Element && hiddenElements.has(root) && !root.closest(RAIL) && !root.matches(UNIT + ", " + STORIES + ", " + TOAST)) restore(root);
      scanExtras(root);
    }
    for (const element of units) {
      // A display:contents feed wrapper has no box for IntersectionObserver.
      // Process the small set of reel grids directly, including lazy tiles.
      if (hiddenElements.has(element) || (settings.removeReels && element.querySelector(GRID_REEL))) {
        intersectionObserver.unobserve(element);
        processFeedUnit(element);
      } else intersectionObserver.observe(element);
    }
  }

  function selectWithin(root, selector) {
    const nodes = Array.from(root.querySelectorAll(selector));
    if (root instanceof Element && root.matches(selector)) nodes.unshift(root);
    return nodes;
  }

  function feedUnit(element) {
    if (element.closest(EXCLUDED + ", " + RAIL) ||
        element.matches('main, [role="main"], [role="feed"], [role="progressbar"], [aria-busy="true"]') ||
        element.querySelector('main, [role="main"], [role="feed"]')) return null;
    // Nested articles are generally comments. Prefer the outer post, including
    // duplicate Comet wrappers, but never promote a carousel or a whole feed.
    const parent = element.parentElement?.closest(UNIT);
    if (parent && !parent.matches('[role="feed"], [role="main"], main') && !parent.querySelector('[role="feed"]')) {
      return feedUnit(parent);
    }
    const unscoped = element.matches("[aria-posinset]") && !element.matches(ARTICLE) &&
      !element.closest('main, [role="main"], [role="feed"]');
    // Some layouts lack a main landmark or gate only one tile in React.
    // Require a real shelf with an unhandled tile before taking ownership.
    if ((unscoped || element.querySelector("[data-qf-removed]")) && !isReelGrid(element)) return null;
    return element;
  }

  function scanExtras(root) {
    if (settings.removeStories && !/^\/stories(?:\/|$)/.test(location.pathname)) {
      for (const tray of selectWithin(root, STORIES)) {
        if (!tray.closest(EXCLUDED + ", " + UNIT + ", " + RAIL) && !tray.querySelector('[role="feed"]')) {
          hideElement(tray, "other");
        }
      }
    }
    if (settings.removeNotifications) {
      for (const toast of selectWithin(root, TOAST)) {
        if (!toast.closest(EXCLUDED) && !toast.querySelector('[role="alert"], [role="progressbar"], button, a')) {
          hideElement(toast, "other");
        }
      }
    }
    if (!settings.removeBirthdays && !settings.removeSponsored) return;
    const rail = root instanceof Element ? root.closest(RAIL) : null;
    for (const column of rail ? [rail] : selectWithin(root, RAIL)) {
      for (const section of column.querySelectorAll('section, article, [role="article"], [data-pagelet*="Birthday"]')) {
        if (section.closest(EXCLUDED) || section.querySelector('section, article, [role="article"], .qf-hidden-side-ad')) continue;
        const header = section.querySelector('h2, h3, h4, [role="heading"]');
        const title = header?.textContent || section.getAttribute("aria-label") || "";
        if (settings.removeSponsored && isSponsoredLabel(title)) hideElement(section, "sponsored");
        else if (settings.removeBirthdays && includesPhrase(title, PHRASES.birthdays)) hideElement(section, "other");
        else restore(section);
      }
    }
  }

  // Facebook renders both timestamps and sponsor labels with chains of SVG
  // <use> nodes. Read only local fragments and stop on cycles or broken refs.
  function svgLabel(use, element) {
    let node = use;
    const seen = new Set();
    while (node && seen.size < 32) {
      const ref = node.getAttribute("href") || node.getAttribute("xlink:href");
      if (!ref?.startsWith("#") || seen.has(ref)) break;
      seen.add(ref);
      const target = document.getElementById(ref.slice(1));
      // The referenced definitions can arrive later, outside the post.
      // Retry this reference once, without re-scanning unrelated cards.
      if (!target && retriedLabels.get(use) !== ref) {
        retriedLabels.set(use, ref);
        setTimeout(() => {
          if (use.isConnected && element.isConnected && !isPaused()) scheduleScan(element);
        }, 350);
      }
      if (!(target instanceof SVGElement)) break;
      if (target.localName === "text") return target.textContent;
      node = target.localName === "use" ? target : target.querySelector("use");
      if (!node) return target.querySelector("text")?.textContent;
    }
    return "";
  }

  // A position wrapper may own a post directly, or its first article may
  // hold the post. Articles following the post header/message are comments.
  function postBody(element) {
    if (element.matches(ARTICLE)) return element;
    const first = element.querySelector(ARTICLE + ", header, " + AUTHOR + ", " + MESSAGE + ", " + POST_LINK);
    return first?.matches(ARTICLE) ? first : element;
  }

  function inReply(node, body) {
    const article = node.closest(ARTICLE);
    return article && article !== body;
  }

  function reelId(link, body) {
    if (inReply(link, body) || link.closest(MESSAGE + ", " + EXCLUDED) || !isFacebookUrl(link.href)) return null;
    return link.pathname.match(/^\/reels?\/([a-z0-9_-]+)\/?$/i)?.[1];
  }

  function isReelGrid(element) {
    if (!settings.removeReels || /^\/reels?(?:\/|$)/i.test(location.pathname) ||
        !element.querySelector(GRID_REEL) || element.querySelector("[data-qf-removed][data-qf-allowed]")) return false;
    const body = postBody(element);
    const title = body.querySelector('h2, h3, h4, [role="heading"]');
    return title && !inReply(title, body) && !title.closest(MESSAGE + ", " + AUTHOR + ", " + EXCLUDED) &&
      REEL_HEADINGS.has(normalizeText(title.textContent)) &&
      Array.from(body.querySelectorAll(GRID_REEL)).some((link) => reelId(link, body));
  }

  function readHeaders(element) {
    const labels = [element.getAttribute("aria-label")];
    // Some layouts put a plain label above the author, outside any header.
    if (settings.removeSuggested) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT);
      for (let i = 0; i < 60 && walker.nextNode(); i++) {
        const node = walker.currentNode;
        if (node.matches(AUTHOR + ", " + MESSAGE + ", " + ARTICLE)) break;
        if (node.localName !== "span" || node.closest(EXCLUDED + ', [role="button"], [role="toolbar"]')) continue;
        const text = node.textContent;
        if (text.length <= 64 && classifyFeedUnit({ labels: [text] }, { removeSuggested: true })) {
          labels.push(text);
          break;
        }
      }
    }
    const selector = 'header, h2, h3, h4, [role="heading"], a, [role="link"], [aria-label], [aria-labelledby], svg use';
    const ignored = MESSAGE + ", " + AUTHOR + ', [role="toolbar"], [role="button"], [role="comment"], [contenteditable="true"]';
    for (const node of element.querySelectorAll(selector)) {
      if (node.closest(ignored) || inReply(node, element)) continue;
      if (node.localName === "use") {
        if (!node.closest("defs") && node.closest('a, [role="link"], header')) labels.push(svgLabel(node, element));
        continue;
      }
      if (node.hasAttribute("aria-label")) labels.push(node.getAttribute("aria-label"));
      for (const id of node.getAttribute("aria-labelledby")?.split(/\s+/).slice(0, 4) || []) {
        labels.push(document.getElementById(id)?.textContent?.slice(0, 100));
      }
      if (!node.matches('header, h2, h3, h4, [role="heading"], a, [role="link"]')) continue;
      if (node.textContent.length <= 100) labels.push(node.textContent);
      if (node.matches("header")) for (const text of node.querySelectorAll("span")) {
        if (text.textContent.length <= 64) labels.push(text.textContent);
      }
    }
    return labels;
  }

  function processFeedUnit(element) {
    if (feedUnit(element) !== element || element.closest(EXCLUDED)) {
      restore(element);
      return;
    }
    const body = postBody(element);
    const links = new Set();
    if (settings.removeReels) {
      for (const link of body.querySelectorAll(REEL_LINK)) {
        const id = reelId(link, body);
        if (id) links.add(id);
      }
    }
    const labels = readHeaders(body);
    if (body !== element) labels.push(element.getAttribute("aria-label"));
    let category = classifyFeedUnit({
      labels, pathname: location.pathname, hasReelLink: links.size > 0, reelLinkCount: links.size,
      isReelShelf: Boolean(element.matches('[data-pagelet*="ReelsTray"]') ||
        element.querySelector('[data-pagelet*="ReelsTray"]') ||
        (links.size === 1 && settings.allowFriendsReels && isReelGrid(element))),
    }, settings);
    if (!category && customRules.length && matchesCustomRules(postText(body), customRules)) category = "custom";
    if (category) hideElement(element, category, body);
    else restore(element);
  }

  function postText(element) {
    const message = element.querySelector(MESSAGE);
    if (message && !inReply(message, element)) return message.textContent.trim();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = "";
    while (walker.nextNode() && text.length < 2400) {
      const parent = walker.currentNode.parentElement;
      if (parent.closest('script, style, svg, header, [role="toolbar"], [role="button"], [aria-hidden="true"], [data-qf-video-control], [role="comment"], [contenteditable="true"]')) continue;
      if (inReply(parent, element)) continue;
      text += " " + walker.currentNode.data;
    }
    return text.trim().replace(/\s+/g, " ");
  }

  function postUrl(element) {
    for (const link of element.querySelectorAll(POST_LINK)) {
      if (inReply(link, element) || !isFacebookUrl(link.href) || link.closest(MESSAGE + ', [role="comment"]')) continue;
      const url = new URL(link.href);
      const id = url.searchParams.get("story_fbid");
      if (id || /\/(?:posts|reel|videos|permalink)\/[\w.-]+/.test(url.pathname)) return url;
    }
    return null;
  }

  function hideElement(element, category, body = element) {
    if (!(element instanceof HTMLElement) ||
        element.matches('html, body, main, [role="main"], [role="feed"], [role="complementary"], [aria-busy="true"]') ||
        element.querySelector('main, [role="main"], [role="feed"]')) return;
    const url = category !== "other" && postUrl(body);
    let itemKey = url ? url.searchParams.get("story_fbid")
      ? "story:" + url.searchParams.get("story_fbid") : url.hostname + url.pathname : null;
    // A manually revealed individual reel may also be the first tile.
    if (itemKey && category === "reels" && body.querySelector(GRID_REEL)) itemKey = "shelf:" + itemKey;
    const previous = hiddenElements.get(element);
    // Virtualized anonymous ads can reuse the same node. Compare only the
    // message on that node, never persist it as a session reveal key.
    const identity = itemKey || category + ":" + (body.querySelector(MESSAGE)?.textContent.slice(0, 120) || "");
    if (previous?.category === category && previous.identity === identity) return;
    restore(element);
    const revealed = Boolean(itemKey && revealedItemKeys.has(itemKey));
    const record = { category, identity, placeholder: null };
    hiddenElements.set(element, record);
    if (!settings.cleanMode || revealed) {
      const box = document.createElement("div");
      box.className = "qf-placeholder";
      box.dataset.qfPlaceholder = "true";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "qf-show-button";
      box.append(document.createElement("span"), button);
      button.addEventListener("click", async () => {
        if (hiddenElements.get(element) !== record || !element.isConnected) return;
        const show = element.dataset.qfAllowed !== "true";
        displayItem(element, record, show);
        if (itemKey) {
          if (show) revealedItemKeys.add(itemKey);
          else revealedItemKeys.delete(itemKey);
          if (revealedItemKeys.size > 500) revealedItemKeys.delete(revealedItemKeys.values().next().value);
          try {
            const response = await chrome.runtime.sendMessage({ type: "QF_SET_REVEALED", key: itemKey, revealed: show });
            if (!response?.ok) throw new Error("Reveal unavailable");
          } catch {
            console.warn("Quiet Feed could only remember this choice in this tab.");
          }
        }
      });
      element.after(box);
      record.placeholder = box;
    }
    displayItem(element, record, revealed);
    if (revealed || category === "other" || countedElements.get(element) === identity) return;
    countedElements.set(element, identity);
    pendingCounts[category]++;
    const author = element.querySelector(AUTHOR + ", h2 a, h3 a, h4 a")?.textContent.trim().slice(0, 80);
    appendFilterLog([{ ts: Date.now(), category, text: postText(body).slice(0, 120), url: url?.href, author }]);
    scheduleCountFlush();
  }

  function displayItem(element, { category, placeholder }, show) {
    element.classList.toggle("qf-hidden", !show);
    if (show) {
      element.dataset.qfAllowed = "true";
      delete element.dataset.qfFiltered;
    } else {
      element.dataset.qfFiltered = category;
      delete element.dataset.qfAllowed;
      pauseVideos(element);
    }
    if (placeholder) {
      placeholder.firstElementChild.textContent = show ? "Shown by request" : LABELS[category];
      placeholder.lastElementChild.textContent = show ? "Hide again" : "Show post";
    }
  }

  function restore(element) {
    const record = hiddenElements.get(element);
    if (!record) return;
    hiddenElements.delete(element);
    record.placeholder?.remove();
    element.classList.remove("qf-hidden");
    delete element.dataset.qfFiltered;
    delete element.dataset.qfAllowed;
  }

  function appendFilterLog(entries) {
    pendingLogEntries.push(...entries);
    if (pendingLogEntries.length > 100) pendingLogEntries.splice(0, pendingLogEntries.length - 100);
  }
  function scheduleCountFlush() {
    if (!countTimer) countTimer = setTimeout(flushCounts, 500 * 2 ** retries);
  }
  async function flushCounts() {
    clearTimeout(countTimer);
    countTimer = null;
    const delta = { ...pendingCounts };
    const entries = pendingLogEntries.splice(0);
    if (!Object.values(delta).some(Boolean) && !entries.length) return;
    Object.assign(pendingCounts, QuietFeed.DEFAULT_STATS);
    try {
      const response = await chrome.runtime.sendMessage({ type: "QF_INCREMENT_STATS", delta, entries });
      if (!response?.ok) throw new Error("Storage unavailable");
      retries = 0;
    } catch {
      for (const key of Object.keys(delta)) pendingCounts[key] += delta[key];
      pendingLogEntries.unshift(...entries);
      appendFilterLog([]);
      if (retries < 3 && chrome.runtime?.id) {
        retries++;
        scheduleCountFlush();
      } else console.warn("Quiet Feed could not save counts. Reload the tab to reconnect.");
    }
  }
})();
