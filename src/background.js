"use strict";

// Absolute (extension-root) path: resolves regardless of where this worker lives,
// so a path/base difference can never abort service worker registration.
importScripts("/src/shared/features.js");
importScripts("/src/shared/video.js", "/src/video-background.js");

const {
  STORAGE_KEYS,
  SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  DEFAULT_STATS,
  mergeSettings,
  mergeStats,
  isFeatureKey,
  sanitizeFeatureChanges,
  sanitizeLogEntries,
  sanitizeCustomRules,
  validateCustomRule,
  validateBackup,
  sameRule,
  MAX_CUSTOM_RULES,
  MAX_LOG_ENTRIES,
  isFacebookUrl,
  createSerialExecutor,
  createLogger,
} = QuietFeed;

const log = createLogger("bg");

const runStorageMutation = createSerialExecutor();

const STATUS_COLORS = {
  advanced: "#278647",
  fallback: "#2374e1",
  paused: "#835600",
  waiting: "#606770",
};
let temporaryReveals = [];

function ensureStorage() {
  return runStorageMutation(async () => {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.settings,
      STORAGE_KEYS.stats,
      STORAGE_KEYS.schema,
    ]);

    const settings = mergeSettings(stored[STORAGE_KEYS.settings]);
    const stats = mergeStats(stored[STORAGE_KEYS.stats]);

    if (!stored[STORAGE_KEYS.settings] || !stored[STORAGE_KEYS.stats] ||
        stored[STORAGE_KEYS.schema] !== SCHEMA_VERSION) {
      await chrome.storage.local.set({
        [STORAGE_KEYS.settings]: settings,
        [STORAGE_KEYS.stats]: stats,
        [STORAGE_KEYS.schema]: SCHEMA_VERSION,
      });
    }

    await chrome.action.setBadgeBackgroundColor({ color: STATUS_COLORS.waiting });
    await updateBadge(stats);
  });
}

async function getState() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.settings,
    STORAGE_KEYS.stats,
    "quietFeedCustomRules",
  ]);
  return {
    settings: mergeSettings(stored[STORAGE_KEYS.settings]),
    stats: mergeStats(stored[STORAGE_KEYS.stats]),
    customRules: sanitizeCustomRules(stored.quietFeedCustomRules),
  };
}

function setFeature(key, value) {
  if (!isFeatureKey(key) || typeof value !== "boolean") {
    return Promise.reject(new Error("Invalid feature update"));
  }
  return setFeatures({ [key]: value });
}

function updateSettings(apply) {
  return runStorageMutation(async () => {
    const stored = await chrome.storage.local.get(STORAGE_KEYS.settings);
    const settings = mergeSettings(stored[STORAGE_KEYS.settings]);
    apply(settings);
    await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
    return settings;
  });
}

function setFeatures(value) {
  const changes = sanitizeFeatureChanges(value);
  if (!changes) return Promise.reject(new Error("Invalid feature updates"));
  return updateSettings((settings) => Object.assign(settings, changes));
}

function incrementStats(delta, logEntries) {
  const entries = sanitizeLogEntries(logEntries);
  return runStorageMutation(async () => {
    const keys = [STORAGE_KEYS.stats];
    if (entries.length) keys.push("quietFeedLog");
    const stored = await chrome.storage.local.get(keys);
    const stats = mergeStats(stored[STORAGE_KEYS.stats]);
    let changed = false;
    for (const key of Object.keys(DEFAULT_STATS)) {
      const increment = delta?.[key];
      if (Number.isSafeInteger(increment) && increment > 0) {
        stats[key] = Math.min(Number.MAX_SAFE_INTEGER, stats[key] + Math.min(increment, 1000));
        changed = true;
      }
    }
    if (!changed) return stats;
    const writes = { [STORAGE_KEYS.stats]: stats };
    if (entries.length > 0) {
      const existing = Array.isArray(stored.quietFeedLog) ? stored.quietFeedLog : [];
      writes.quietFeedLog = existing.concat(entries).slice(-MAX_LOG_ENTRIES);
    }
    await chrome.storage.local.set(writes);
    return stats;
  });
}

function resetStats() {
  return runStorageMutation(async () => {
    const stats = { ...DEFAULT_STATS };
    await chrome.storage.local.set({ [STORAGE_KEYS.stats]: stats });
    return stats;
  });
}

function resetSettings() {
  return runStorageMutation(async () => {
    const settings = { ...DEFAULT_SETTINGS };
    await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
    return settings;
  });
}

function importState(value) {
  return runStorageMutation(async () => {
    const { settings, stats, customRules } = validateBackup(value);
    const writes = {
      [STORAGE_KEYS.settings]: settings,
      [STORAGE_KEYS.stats]: stats,
    };
    // Version 1 exports didn't contain rules. Keep the user's current list.
    if (customRules) writes.quietFeedCustomRules = customRules;
    await chrome.storage.local.set(writes);
    return { settings, stats };
  });
}

function changeRule(value, add) {
  return runStorageMutation(async () => {
    const rule = validateCustomRule(value);
    // Preserve unsupported legacy patterns when editing an unrelated rule.
    const { quietFeedCustomRules } = await chrome.storage.local.get("quietFeedCustomRules");
    let stored = Array.isArray(quietFeedCustomRules) ? quietFeedCustomRules : [];
    const exists = stored.some((entry) => sameRule(entry, rule));
    if (add) {
      if (exists) throw new Error("This rule already exists.");
      if (stored.length >= MAX_CUSTOM_RULES) throw new Error("Remove a rule before adding another (limit 100).");
      stored.push(rule);
    } else {
      if (!exists) return sanitizeCustomRules(stored);
      stored = stored.filter((entry) => !sameRule(entry, rule));
    }
    await chrome.storage.local.set({ quietFeedCustomRules: stored });
    return sanitizeCustomRules(stored);
  });
}

// Session storage also contains signed video jobs. Expose only the reveal
// list to content scripts and serialize edits made by multiple Facebook tabs.
function revealedKeys(change) {
  return runStorageMutation(async () => {
    const session = chrome.storage.session;
    const stored = session ? (await session.get("quietFeedRevealed")).quietFeedRevealed : temporaryReveals;
    const valid = (key) => typeof key === "string" && key.length > 0 && key.length <= 512;
    const keys = new Set(Array.isArray(stored) ? stored.slice(-500).filter(valid) : []);
    if (change) {
      if (!valid(change.key) || typeof change.revealed !== "boolean") throw new Error("Invalid reveal update.");
      keys.delete(change.key);
      if (change.revealed) keys.add(change.key);
      if (keys.size > 500) keys.delete(keys.values().next().value);
      if (session) await session.set({ quietFeedRevealed: [...keys] });
      else temporaryReveals = [...keys];
    }
    return [...keys];
  });
}

async function updateBadge(stats) {
  const total = Object.values(stats).reduce((sum, value) => sum + value, 0);
  await chrome.action.setBadgeText({ text: total > 0 ? compactNumber(total) : "" });
}

function compactNumber(value) {
  if (value >= 1_000_000_000) return "1b+";
  if (value >= 1_000_000) return `${Math.floor(value / 1_000_000)}m`;
  if (value >= 1_000) return `${Math.floor(value / 1_000)}k`;
  return String(value);
}

function getFacebookTabs() {
  return chrome.tabs.query({
    url: ["https://www.facebook.com/*", "https://web.facebook.com/*", "https://m.facebook.com/*"],
  });
}

async function reloadFacebookTabs() {
  return reloadTabs(await getFacebookTabs(), "Facebook");
}

async function reloadPrivacyTabs() {
  const tabs = await chrome.tabs.query({ url: [
    "https://www.facebook.com/*", "https://web.facebook.com/*", "https://m.facebook.com/*",
    "https://www.messenger.com/*", "https://messenger.com/*",
  ] });
  return reloadTabs(tabs, "Facebook or Messenger");
}

async function reloadTabs(tabs, site) {
  const ids = tabs.map((tab) => tab.id).filter(Number.isInteger);
  if (!ids.length) return { reloaded: false, reason: `Open ${site} in a tab first.` };
  const results = await Promise.allSettled(ids.map((id) => chrome.tabs.reload(id)));
  const count = results.filter((result) => result.status === "fulfilled").length;
  return { reloaded: count > 0, count, failed: ids.length - count };
}

async function getFilterHealth() {
  const [tabs, [active], stored] = await Promise.all([
    getFacebookTabs(),
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    chrome.storage.local.get("quietFeedPausedUntil"),
  ]);
  const tabCount = tabs.length;
  if (Number.isSafeInteger(stored.quietFeedPausedUntil) && stored.quietFeedPausedUntil > Date.now()) {
    return { status: "paused", label: "Feed filters paused", tabCount };
  }
  if (!tabCount) return { status: "inactive", label: "No Facebook tabs open", tabCount };

  // The popup reports the current tab. From the options page, check the
  // available tabs together without waiting forever on a suspended page.
  const current = tabs.find((tab) => tab.id === active?.id);
  const statuses = await Promise.all((current ? [current] : tabs).map(tabStatus));
  const connected = statuses.filter((status) => status === "advanced" || status === "fallback").length;
  if (!connected) {
    const starting = statuses.includes("waiting");
    return { status: "waiting", label: starting ? "Filters starting…" : "Reload Facebook to connect", tabCount };
  }
  const status = statuses.includes("fallback") ? "fallback" : "advanced";
  const label = status === "fallback" ? "Basic filters active" : "Advanced filters active";
  if (connected < statuses.length) {
    return { status: "waiting", label: `Filters active in ${connected} of ${tabCount} tabs`, tabCount };
  }
  return { status, label, tabCount };
}

async function tabStatus(tab) {
  if (!Number.isInteger(tab.id) || tab.discarded) return null;
  let timer;
  try {
    const report = await Promise.race([
      chrome.tabs.sendMessage(tab.id, { type: "QF_GET_FILTER_STATUS" }, { frameId: 0 }),
      new Promise((resolve) => { timer = setTimeout(resolve, 1200); }),
    ]);
    return report?.status;
  } catch {
    return tab.status === "loading" ? "waiting" : null;
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureStorage().catch(log.error);
});

chrome.runtime.onStartup.addListener(() => {
  ensureStorage().catch(log.error);
});

// chrome.commands only exists when the manifest declares a "commands" key, so
// guard it: a manifest/code mismatch must never abort service worker registration.
chrome.commands?.onCommand?.addListener((command) => {
  if (command === "toggle-clean-mode") {
    updateSettings((settings) => { settings.cleanMode = !settings.cleanMode; }).catch(log.error);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STORAGE_KEYS.stats]) return;
  updateBadge(mergeStats(changes[STORAGE_KEYS.stats].newValue)).catch(log.error);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse, (error) => {
    sendResponse({ ok: false, error: error?.message || "Quiet Feed could not complete this action." });
  });
  return true;
});

async function handleMessage(message, sender) {
  if (sender.id !== chrome.runtime.id) throw new Error("Unexpected message sender.");
  switch (message?.type) {
    case "QFV_DOWNLOAD":
      return await QuietFeedDownloads.download(message, sender);
    case "QFV_TAKE_JOB":
      return await QuietFeedDownloads.takeJob(message, sender);
    case "QFV_SAVE_MERGED":
      return await QuietFeedDownloads.saveMerged(message, sender);
  }

  if (sender.frameId === 0 && Number.isInteger(sender.tab?.id) && isFacebookUrl(sender.url)) {
    switch (message?.type) {
      case "QF_INCREMENT_STATS":
        return { ok: true, stats: await incrementStats(message.delta, message.entries) };
      case "QF_GET_REVEALED":
        return { ok: true, keys: await revealedKeys() };
      case "QF_SET_REVEALED":
        return { ok: true, keys: await revealedKeys(message) };
      case "QF_SET_FILTER_STATUS":
        if (typeof message.status !== "string" || !Object.hasOwn(STATUS_COLORS, message.status)) {
          throw new Error("Invalid filter status.");
        }
        await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: STATUS_COLORS[message.status] });
        return { ok: true };
    }
  }

  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) throw new Error("Unexpected message sender.");
  switch (message?.type) {
    case "QF_GET_STATE":
      return { ok: true, ...(await runStorageMutation(getState)) };
    case "QF_SET_FEATURE":
      return { ok: true, settings: await setFeature(message.key, message.value) };
    case "QF_SET_FEATURES":
      return { ok: true, settings: await setFeatures(message.value) };
    case "QF_ADD_RULE":
    case "QF_REMOVE_RULE":
      return { ok: true, customRules: await changeRule(message.rule, message.type === "QF_ADD_RULE") };
    case "QF_CLEAR_LOG":
      await runStorageMutation(() => chrome.storage.local.remove("quietFeedLog"));
      return { ok: true };
    case "QF_RESET_STATS":
      return { ok: true, stats: await resetStats() };
    case "QF_RESET_SETTINGS":
      return { ok: true, settings: await resetSettings() };
    case "QF_IMPORT_STATE":
      return { ok: true, ...(await importState(message.value)) };
    case "QF_GET_FILTER_HEALTH":
      return { ok: true, ...(await getFilterHealth()) };
    case "QF_RELOAD_FACEBOOK_TABS":
      return { ok: true, ...(await reloadFacebookTabs()) };
    case "QF_RELOAD_PRIVACY_TABS":
      return { ok: true, ...(await reloadPrivacyTabs()) };
    case "QF_OPEN_OPTIONS":
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    default:
      throw new Error("Unknown Quiet Feed message");
  }
}
