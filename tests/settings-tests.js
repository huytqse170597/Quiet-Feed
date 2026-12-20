"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const QuietFeed = require("../src/shared/features.js");
const source = fs.readFileSync(path.join(__dirname, "../src/background.js"), "utf8");
const ui = { id: "qf", url: "chrome-extension://qf/src/options/options.html" };
const facebook = { id: "qf", url: "https://www.facebook.com/", frameId: 0, tab: { id: 12 } };
const keyword = { type: "keyword", pattern: "flash sale" };
const regex = { type: "regex", pattern: String.raw`order.*\d+` };
const backup = {
  version: 2, settings: { ...QuietFeed.DEFAULT_SETTINGS, removeStories: true },
  stats: { ...QuietFeed.DEFAULT_STATS, reels: 20 }, customRules: [keyword, regex],
};

function worker() {
  const handlers = {};
  const listen = (name) => ({ addListener(callback) { handlers[name] = callback; } });
  const colors = [];
  const badges = [];
  const local = {};
  const session = {};
  function storage(store) {
    return {
      async get(keys) {
        return Object.fromEntries([].concat(keys).map((k) => [k, structuredClone(store[k])]));
      },
      async set(changes) {
        Object.assign(store, structuredClone(changes));
        if (store === local && changes.quietFeedStats) {
          handlers.changed({ quietFeedStats: { newValue: changes.quietFeedStats } }, "local");
        }
      },
      async remove(key) { delete store[key]; },
    };
  }
  const chrome = {
    runtime: {
      id: "qf", getURL: (suffix) => "chrome-extension://qf/" + suffix,
      onInstalled: listen("install"), onStartup: listen("startup"), onMessage: listen("message"),
    },
    action: {
      async setBadgeBackgroundColor(value) { colors.push({ ...value }); },
      async setBadgeText({ text }) { badges.push(text); },
    },
    storage: { local: storage(local), session: storage(session), onChanged: listen("changed") },
    tabs: {},
  };
  vm.runInNewContext(source, { chrome, QuietFeed, importScripts() {}, setTimeout, clearTimeout });
  function send(type, fields = {}, sender = ui) {
    return new Promise((resolve) => {
      const keepOpen = handlers.message({ type, ...fields }, sender, (value) => resolve(structuredClone(value)));
      assert.equal(keepOpen, true);
    });
  }
  handlers.install();
  return { chrome, local, session, colors, badges, send };
}

test("invalid backups are rejected before writes, v1 imports preserve custom rules", async () => {
  const { local, send } = worker();
  assert.equal((await send("QF_IMPORT_STATE", { value: backup })).ok, true);
  const original = structuredClone(local);
  for (const value of [
    null, {}, { ...backup, version: 3 }, { ...backup, token: true },
    { ...backup, settings: {} }, { ...backup, settings: { ...backup.settings, cleanMode: "false" } },
    { ...backup, stats: { ...backup.stats, sponsored: -1 } },
    { ...backup, stats: { ...backup.stats, reels: 1e99 } },
    { ...backup, customRules: [null] }, { ...backup, customRules: [keyword, keyword] },
  ]) {
    assert.equal((await send("QF_IMPORT_STATE", { value })).ok, false);
    assert.deepEqual(local, original);
  }
  const settings = { ...QuietFeed.DEFAULT_SETTINGS };
  for (const key of ["hideTypingIndicator", "hideStoryViews", "hideReadReceipts", "downloadVideos", "showIndicator"]) {
    delete settings[key];
  }
  const legacy = { version: 1, settings, stats: { reels: 5, sponsored: 3, suggested: 1 } };
  assert.equal((await send("QF_IMPORT_STATE", { value: legacy })).ok, true);
  const restored = await send("QF_GET_STATE");
  assert.deepEqual(restored.settings, QuietFeed.DEFAULT_SETTINGS);
  assert.deepEqual(restored.stats, { ...legacy.stats, custom: 0 });
  assert.deepEqual(restored.customRules, backup.customRules);
});

test("exporting skips unsupported and duplicate legacy filters without deleting them", async () => {
  const { local, send } = worker();
  const saved = [keyword, { ...keyword, pattern: "Flash Sale" }, { type: "regex", pattern: "(a+)+" }];
  local.quietFeedCustomRules = structuredClone(saved);
  assert.deepEqual((await send("QF_GET_STATE")).customRules, [keyword]);
  assert.deepEqual(local.quietFeedCustomRules, saved);
});

test("rules are validated and concurrent edits preserve other tabs' changes", async () => {
  const { local, send } = worker();
  for (const pattern of ["", "[", "^", ".*", "(a+)+$", "(a|aa)+", "a+a+b", "(.)\\1", "a{123456}"]) {
    const invalid = await send("QF_ADD_RULE", { rule: { type: "regex", pattern } });
    assert.equal(invalid.ok, false, pattern);
  }
  const badKeyword = { type: "keyword", pattern: " \u200b " };
  assert.deepEqual(QuietFeed.sanitizeCustomRules([badKeyword, {}, null, regex]), [regex]);
  assert.doesNotThrow(() => QuietFeed.validateCustomRule({ type: "regex", pattern: "order.*?number" }));
  local.quietFeedCustomRules = [badKeyword, null];
  const [first, second, duplicate] = await Promise.all([
    send("QF_ADD_RULE", { rule: keyword }), send("QF_ADD_RULE", { rule: regex }),
    send("QF_ADD_RULE", { rule: { ...keyword, pattern: "Flash Sale" } }),
  ]);
  assert.equal(first.ok, true);
  assert.deepEqual(second.customRules, [keyword, regex]);
  assert.match(duplicate.error, /already exists/);
  assert.deepEqual((await send("QF_REMOVE_RULE", { rule: keyword })).customRules, [regex]);
  assert.deepEqual(local.quietFeedCustomRules, [badKeyword, null, regex]);
});

test("storage errors are recoverable and bulk edits stay scoped", async () => {
  const { chrome, send } = worker();
  await send("QF_GET_STATE");
  const save = chrome.storage.local.set;
  chrome.storage.local.set = async () => { throw new Error("Storage full"); };
  assert.deepEqual(await send("QF_SET_FEATURE", { key: "removeStories", value: true }),
    { ok: false, error: "Storage full" });
  chrome.storage.local.set = save;
  await Promise.all([
    send("QF_SET_FEATURE", { key: "hideReadReceipts", value: true }),
    send("QF_SET_FEATURES", { value: { removeReels: false, removeSponsored: false } }),
  ]);
  const { settings } = await send("QF_GET_STATE");
  assert.deepEqual(settings, { ...QuietFeed.DEFAULT_SETTINGS, removeReels: false,
    removeSponsored: false, hideReadReceipts: true });
  assert.equal((await send("QF_RESET_SETTINGS", {}, facebook)).ok, false);
});

test("only top-level Facebook documents can count items and access the bounded reveal list", async () => {
  const { send, session, chrome } = worker();
  for (const changes of [
    { frameId: 1 }, { id: "other" }, { url: "http://www.facebook.com/" },
    { url: "https://www.facebook.com.example.org/" }, { url: "https://foo@www.facebook.com/" },
  ]) {
    const invalid = { ...facebook, ...changes };
    assert.equal((await send("QF_INCREMENT_STATS", { delta: { reels: 2 } }, invalid)).ok, false);
    assert.equal((await send("QF_GET_REVEALED", {}, invalid)).ok, false);
  }
  session.quietFeedRevealed = Array.from({ length: 500 }, (_, i) => String(i));
  const toggle = (key, revealed) => send("QF_SET_REVEALED", { key, revealed }, facebook);
  await Promise.all([toggle("a", true), toggle("b", true), toggle("a", false)]);
  const { keys } = await send("QF_GET_REVEALED", {}, facebook);
  assert.deepEqual(keys.slice(0, 2), ["2", "3"]);
  assert.equal(keys.length, 499);
  assert.equal(keys.at(-1), "b");
  delete chrome.storage.session;
  await toggle("c", true);
  assert.deepEqual((await send("QF_GET_REVEALED", {}, facebook)).keys, ["c"]);
});

test("log links, dates, counters and queued clears stay safe across tabs", async () => {
  const { send, local, badges } = worker();
  const entries = ["javascript:alert(1)", "https://example.com/reel/1", "https://m.facebook.com/story.php?story_fbid=123&id=456&tracking=7"]
    .map((url) => ({ text: "Sample", url, category: "reels", ts: 1e40 }));
  for (const entry of QuietFeed.sanitizeLogEntries(entries)) {
    assert.doesNotThrow(() => new Date(entry.ts).toISOString());
  }
  const increment = () => send("QF_INCREMENT_STATS", { delta: { reels: 1, suggested: -1, custom: "5" }, entries }, facebook);
  await Promise.all([increment(), increment()]);
  assert.deepEqual(local.quietFeedStats, { ...QuietFeed.DEFAULT_STATS, reels: 2 });
  assert.deepEqual(local.quietFeedLog.slice(-3).map((item) => item.url),
    [null, null, "https://m.facebook.com/story.php?story_fbid=123&id=456"]);
  await Promise.all(Array.from({ length: 34 }, increment));
  assert.equal(local.quietFeedLog.length, 100);
  assert.equal(badges.at(-1), "36");
  await Promise.all([increment(), send("QF_CLEAR_LOG"), send("QF_RESET_STATS")]);
  assert.equal(local.quietFeedLog, undefined);
  assert.equal(badges.at(-1), "");
});

test("health and badge color follow the active tab, pause expires, reload counts partial success", async () => {
  const { chrome, send, local, colors } = worker();
  let active = 12;
  const tabs = [{ id: 12 }, { id: 13 }];
  chrome.tabs.query = async (query) => query.active ? [{ id: active }] : tabs;
  chrome.tabs.sendMessage = async (id) => ({ status: id === 12 ? "advanced" : "fallback" });
  const health = () => send("QF_GET_FILTER_HEALTH");
  assert.equal((await health()).status, "advanced");
  active = 13;
  assert.equal((await health()).status, "fallback");
  local.quietFeedPausedUntil = Date.now() + 60000;
  assert.equal((await health()).status, "paused");
  local.quietFeedPausedUntil = Date.now() - 1;
  assert.equal((await health()).status, "fallback");
  await send("QF_SET_FILTER_STATUS", { status: "advanced" }, facebook);
  await send("QF_INCREMENT_STATS", { delta: { reels: 10 } }, facebook);
  assert.equal(colors.at(-1).tabId, 12);
  chrome.tabs.sendMessage = async () => { throw new Error("No receiver"); };
  assert.match((await health()).label, /Reload/);
  chrome.tabs.reload = async (id) => { if (id === 13) throw new Error("Closed tab"); };
  assert.deepEqual(await send("QF_RELOAD_FACEBOOK_TABS"), { ok: true, reloaded: true, count: 1, failed: 1 });
});
