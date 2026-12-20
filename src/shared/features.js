(function initializeQuietFeedShared(global) {
  "use strict";

  const STORAGE_KEYS = Object.freeze({
    settings: "quietFeedSettings",
    stats: "quietFeedStats",
    schema: "quietFeedSchemaVersion",
    popupTab: "quietFeedPopupTab",
  });

  const SCHEMA_VERSION = 2;
  const MAX_CUSTOM_RULES = 100;
  const MAX_RULE_LENGTH = 256;
  const MAX_LOG_ENTRIES = 100;

  const FEATURES = Object.freeze([
    {
      key: "hideReadReceipts",
      label: "Hide read receipts",
      description: "Try to stop Facebook and Messenger from sending Seen receipts. Encrypted chats and new message formats may not be covered.",
      group: "privacy",
      defaultValue: false,
    },
    {
      key: "hideTypingIndicator",
      label: "Hide typing indicator",
      description: "Try to stop Facebook and Messenger from sharing when you type. Encrypted chats and new message formats may not be covered.",
      group: "privacy",
      defaultValue: false,
    },
    {
      key: "hideStoryViews",
      label: "Hide story views",
      description: "Try to stop Facebook from recording story views. Applies to recognized view requests; it cannot undo views already sent.",
      group: "privacy",
      defaultValue: false,
    },
    {
      key: "downloadVideos",
      label: "Video download buttons",
      description: "Choose SD, HD, or available higher qualities on Facebook videos and reels. Merge video and audio locally.",
      group: "behavior",
      defaultValue: true,
    },
    {
      key: "cleanMode",
      label: "Clean mode",
      description: "Hide filtered cards completely instead of leaving placeholders.",
      group: "behavior",
      defaultValue: false,
    },
    {
      key: "showIndicator",
      label: "Show status indicator",
      description: "Show a small badge on Facebook confirming Quiet Feed is active.",
      group: "behavior",
      defaultValue: true,
    },
    {
      key: "removeReels",
      label: "Remove reels",
      description: "Hide reel shelves and reel posts from the feed.",
      group: "feed",
      defaultValue: true,
    },
    {
      key: "allowFriendsReels",
      label: "Keep individual reels",
      description: "Keep individual reel posts while still hiding reel recommendation shelves.",
      group: "feed",
      defaultValue: false,
      dependsOn: "removeReels",
    },
    {
      key: "removeSponsored",
      label: "Remove sponsored posts",
      description: "Hide sponsored feed cards and advertisements.",
      group: "feed",
      defaultValue: true,
    },
    {
      key: "removeSuggested",
      label: "Remove suggested content",
      description: "Hide Suggested for you and similar recommendation cards.",
      confirmation:
        "Remove suggested content can hide a large amount of content from your News Feed.\n\nDo you want to continue?",
      group: "feed",
      defaultValue: false,
    },
    {
      key: "removeMarketplaceAds",
      label: "Remove Marketplace ads",
      description: "Hide sponsored listings while browsing Marketplace.",
      group: "feed",
      defaultValue: true,
    },
    {
      key: "removeSearchAds",
      label: "Remove search ads",
      description: "Hide sponsored cards in Facebook search results.",
      group: "feed",
      defaultValue: true,
    },
    {
      key: "removeStories",
      label: "Remove stories",
      description: "Hide the stories tray at the top of the feed.",
      group: "distractions",
      defaultValue: false,
    },
    {
      key: "removeGroupSuggestions",
      label: "Remove group suggestions",
      description: "Hide groups Facebook recommends joining.",
      group: "distractions",
      defaultValue: false,
    },
    {
      key: "removePeopleSuggestions",
      label: "Remove people suggestions",
      description: "Hide People you may know cards.",
      group: "distractions",
      defaultValue: false,
    },
    {
      key: "removeBirthdays",
      label: "Remove birthday reminders",
      description: "Hide birthday reminders in the right rail.",
      group: "distractions",
      defaultValue: false,
    },
    {
      key: "removeNotifications",
      label: "Remove popup notifications",
      description: "Hide temporary notification toasts shown over the page.",
      group: "distractions",
      defaultValue: false,
    },
  ]);

  const DEFAULT_SETTINGS = Object.freeze(
    Object.fromEntries(FEATURES.map((feature) => [feature.key, feature.defaultValue])),
  );

  const DEFAULT_STATS = Object.freeze({
    reels: 0,
    suggested: 0,
    sponsored: 0,
    custom: 0,
  });

  function mergeSettings(value) {
    const input = value && typeof value === "object" ? value : {};
    return Object.fromEntries(
      FEATURES.map((feature) => [
        feature.key,
        typeof input[feature.key] === "boolean"
          ? input[feature.key]
          : feature.defaultValue,
      ]),
    );
  }

  function mergeStats(value) {
    const input = value && typeof value === "object" ? value : {};
    return Object.fromEntries(
      Object.keys(DEFAULT_STATS).map((key) => [
        key,
        Number.isSafeInteger(input[key]) && input[key] >= 0 ? input[key] : 0,
      ]),
    );
  }

  function sanitizeLogEntries(value) {
    if (!Array.isArray(value)) return [];
    const now = Date.now();
    return value
      .slice(-MAX_LOG_ENTRIES)
      .filter(
        (entry) =>
          entry &&
          typeof entry === "object" &&
          typeof entry.category === "string" &&
          Object.hasOwn(DEFAULT_STATS, entry.category) &&
          typeof entry.text === "string",
      )
      .map((entry) => ({
        ts: Number.isSafeInteger(entry.ts) && entry.ts > 0 && entry.ts <= now ? entry.ts : now,
        category: entry.category,
        text: entry.text.slice(0, 120),
        url: postLink(entry.url),
        author: typeof entry.author === "string" ? entry.author.slice(0, 80) : null,
      }));
  }

  // Store post permalinks only. Facebook appends tracking IDs and signed
  // parameters that should not survive a visit in the local history.
  function postLink(value) {
    if (!isFacebookUrl(value)) return null;
    const url = new URL(value);
    const query = new URLSearchParams(url.search);
    if (!/\/(posts|videos|reel|groups|permalink)\//.test(url.pathname) &&
        !/^\/(story\.php|permalink\.php|photo(?:\.php)?|watch)\/?$/.test(url.pathname)) return null;
    url.hash = "";
    url.search = "";
    for (const key of ["story_fbid", "id", "fbid", "v"]) {
      const id = query.get(key);
      if (id && /^[\w.-]{1,150}$/.test(id)) url.searchParams.set(key, id);
    }
    return url.href.length <= 512 ? url.href : null;
  }

  function validateCustomRule(rule) {
    if (!rule || !["keyword", "regex"].includes(rule.type) || typeof rule.pattern !== "string" ||
        !rule.pattern.trim() || rule.pattern.length > MAX_RULE_LENGTH) {
      throw new Error("Enter a keyword or pattern of 1–256 characters.");
    }
    const pattern = rule.type === "keyword" ? rule.pattern.trim() : rule.pattern;
    if (rule.type === "keyword") {
      if (!pattern.replace(/[\s\u00ad\u0300-\u036f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "")) {
        throw new Error("Enter a visible keyword.");
      }
    } else {
      let regex;
      try { regex = new RegExp(pattern, "i"); }
      catch { throw new Error("Invalid regular expression."); }

      // Matching happens on Facebook's UI thread. Limit backtracking before
      // testing any input, including rules restored from a backup.
      const operators = pattern.replace(/\[(?:\\.|[^\]\\])*\]|\\(?![1-9]|k<)./g, "_").replaceAll("(?:", "(");
      // A final "+" is equivalent to matching its atom once for a boolean
      // test. Keep patterns such as /order.*\d+/ without allowing /a+a+b/.
      const repeats = operators.replace(/([+*?]|\{\d+,?\d*\})\?/g, "$1")
        .replace(/\+$/, "").match(/[+*?]|\{\d+,\d*\}/g) || [];
      if (/\\(?:[1-9]|k<)|\(\?|\)[+*?{]/.test(operators) || repeats.length > 1 ||
          (operators.match(/\|/g) || []).length > 8 ||
          [...operators.matchAll(/\{(\d+)(?:,(\d*))?\}/g)].some(([, min, max]) => min > 256 || max > 256)) {
        throw new Error("Simplify this pattern. Avoid repeated groups, lookarounds and multiple variable repeats.");
      }
      if (regex.test("") || regex.exec("x")?.[0] === "") {
        throw new Error("This pattern matches empty text. Use a more specific pattern.");
      }
    }
    return { type: rule.type, pattern };
  }

  function sameRule(a, b) {
    return a?.type === b.type && typeof a.pattern === "string" &&
      (a.type === "regex" ? a.pattern === b.pattern : a.pattern.trim().toLowerCase() === b.pattern.toLowerCase());
  }

  function sanitizeCustomRules(value) {
    if (!Array.isArray(value)) return [];
    const rules = [];
    for (const entry of value.slice(0, MAX_CUSTOM_RULES)) {
      try {
        const rule = validateCustomRule(entry);
        if (!rules.some((existing) => sameRule(existing, rule))) rules.push(rule);
      } catch {
        // Invalid legacy rules must not stop the rest of the feed filtering.
      }
    }
    return rules;
  }

  function validateBackup(value) {
    const { version, settings, stats, customRules } = value || {};
    const fields = ["version", "settings", "stats"];
    if (version === 2) fields.push("customRules");
    // The earliest v1 exports predate privacy, video, indicator and custom counts.
    const required = FEATURES.filter(({ key, group }) =>
      version === 2 || group === "feed" || group === "distractions" || key === "cleanMode");
    if (![1, 2].includes(version) || Object.keys(value).some((key) => !fields.includes(key)) ||
        !sanitizeFeatureChanges(settings) || required.some(({ key }) => !Object.hasOwn(settings, key)) ||
        !stats || typeof stats !== "object" || Array.isArray(stats) ||
        Object.keys(DEFAULT_STATS).some((key) => !(version === 1 && key === "custom") && !Object.hasOwn(stats, key)) ||
        Object.entries(stats).some(([key, count]) =>
          !Object.hasOwn(DEFAULT_STATS, key) || !Number.isSafeInteger(count) || count < 0) ||
        Array.isArray(value)) {
      throw new Error("That file is not a valid Quiet Feed backup.");
    }
    const backup = { version, settings: mergeSettings(settings), stats: mergeStats(stats) };
    if (version === 2) {
      backup.customRules = sanitizeCustomRules(customRules);
      if (!Array.isArray(customRules) || backup.customRules.length !== customRules.length) {
        throw new Error("This backup contains invalid, duplicate or too many custom rules.");
      }
    }
    return backup;
  }

  function isFeatureKey(key) {
    return FEATURES.some((feature) => feature.key === key);
  }

  function sanitizeFeatureChanges(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const entries = Object.entries(value);
    if (
      entries.length === 0 ||
      entries.some(([key, enabled]) => !isFeatureKey(key) || typeof enabled !== "boolean")
    ) {
      return null;
    }
    return Object.fromEntries(entries);
  }

  function isFacebookUrl(value) {
    if (typeof value !== "string" || value.length > 16384) return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.port &&
        ["www.facebook.com", "web.facebook.com", "m.facebook.com"].includes(url.hostname);
    } catch {
      return false;
    }
  }

  function isPrivacyUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.port && (
        isFacebookUrl(value) ||
        url.hostname === "messenger.com" ||
        url.hostname === "www.messenger.com"
      );
    } catch {
      return false;
    }
  }

  // The isolated video UI only needs URL validation, not the MAIN-world video
  // extraction helper. Keep this in the mandatory shared settings bootstrap.
  function isMediaUrl(value) {
    if (typeof value !== "string" || value.length > 16384 || /[\u0000-\u0020\u007f\\]/.test(value)) return false;
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      return url.protocol === "https:" && !url.username && !url.password &&
        (!url.port || url.port === "443") &&
        (host === "fbcdn.net" || host.endsWith(".fbcdn.net") ||
          host === "facebook.com" || host.endsWith(".facebook.com"));
    } catch { return false; }
  }

  function videoFilename({ title, author, id, label, kind, date = new Date() } = {}) {
    const clean = (value, limit) => typeof value === "string" ? Array.from(value.normalize("NFC")
      .replace(/[\u0000-\u001f\u007f-\u009f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ").replace(/\.{2,}/g, " ").trim().replace(/^[. ]+|[. ]+$/g, ""))
      .reduce((text, character) => text.length + character.length <= limit ? text + character : text, "").trim() : "";
    const name = clean(title, 70);
    const owner = clean(author, 30);
    const meaningful = name && !/^(facebook video|video|reel|\d+)$/i.test(name) &&
      !/^[A-Za-z0-9_-]{60,}(?:\.mp4)?$/i.test(name);
    const parts = [];
    if (owner) parts.push(owner);
    if (meaningful && name.toLocaleLowerCase() !== owner.toLocaleLowerCase()) parts.push(name);
    if (!parts.length) parts.push(`quietfeed-${date.toISOString().replace("T", "_").replace(/[:.]/g, "-")}`);
    // Never include signed media URLs or Relay's internal record identifiers.
    if (typeof id === "string" && /^\d{1,30}$/.test(id)) parts.push(id);
    const quality = clean(label, 16);
    if (quality && !/^(current file|video|audio)$/i.test(quality)) parts.push(quality);
    let stem = parts.join(" - ").replace(/[. ]+$/g, "");
    if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(stem)) stem = `_${stem}`;
    return `${stem}.${kind === "audio" ? "m4a" : "mp4"}`;
  }

  function createSerialExecutor() {
    let tail = Promise.resolve();

    return function runSerially(operation) {
      const result = tail.then(operation);
      tail = result.catch(() => undefined);
      return result;
    };
  }

  function createLogger(namespace) {
    const prefix = `[QuietFeed${namespace ? `:${namespace}` : ""}]`;
    return {
      debug(...args) { console.debug(prefix, ...args); },
      info(...args) { console.info(prefix, ...args); },
      warn(...args) { console.warn(prefix, ...args); },
      error(...args) { console.error(prefix, ...args); },
    };
  }

  const api = Object.freeze({
    STORAGE_KEYS,
    SCHEMA_VERSION,
    MAX_CUSTOM_RULES,
    MAX_LOG_ENTRIES,
    FEATURES,
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    mergeSettings,
    mergeStats,
    isFeatureKey,
    sanitizeFeatureChanges,
    sanitizeLogEntries,
    validateCustomRule,
    sameRule,
    sanitizeCustomRules,
    validateBackup,
    isFacebookUrl,
    isPrivacyUrl,
    isMediaUrl,
    videoFilename,
    createSerialExecutor,
    createLogger,
  });

  global.QuietFeed = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(globalThis);
