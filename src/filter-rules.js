(function initializeQuietFeedRules(global) {
  "use strict";

  const PHRASES = Object.freeze({
    sponsored: [
      "ad",
      "sponsored",
      "quảng cáo",
      "được tài trợ",
      "duoc tai tro",
      "patrocinado",
      "sponsorisé",
      "sponsorise",
      "gesponsert",
      "sponsorizzato",
      "sponsorowane",
      "bersponsor",
      "ได้รับการสนับสนุน",
    ],
    suggested: [
      "suggested for you",
      "suggested post",
      "recommended for you",
      "gợi ý cho bạn",
      "goi y cho ban",
      "đề xuất cho bạn",
      "de xuat cho ban",
      "recommandé pour vous",
      "recommande pour vous",
      "vorgeschlagen für dich",
      "vorgeschlagen fur dich",
      "sugerido para ti",
      "sugerido para você",
      "sugerido para voce",
    ],
    reels: ["reels", "reel", "thước phim", "thuoc phim"],
    stories: ["stories", "story", "tin"],
    groups: [
      "groups you may like",
      "groups you should join",
      "suggested groups",
      "nhóm bạn có thể thích",
      "nhom ban co the thich",
      "nhóm bạn nên tham gia",
      "nhom ban nen tham gia",
      "nhóm gợi ý",
    ],
    people: [
      "people you may know",
      "people you might know",
      "những người bạn có thể biết",
      "nhung nguoi ban co the biet",
    ],
    birthdays: [
      "birthdays",
      "birthday reminders",
      "sinh nhật",
      "sinh nhat",
    ],
  });

  function normalizeText(value) {
    return String(value || "")
      .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  // The header can spread a single label across several spans. Never search
  // for these short words (especially "Ad") inside arbitrary post text.
  const labelsByType = Object.fromEntries(Object.entries(PHRASES).map(([key, phrases]) => [
    key, new Set(phrases.map(labelKey)),
  ]));

  function labelKey(value) {
    return normalizeText(value).replace(/\s/g, "").replace(/đ/g, "d");
  }

  function isSponsoredLabel(value) {
    return labelsByType.sponsored.has(labelKey(value));
  }

  function includesPhrase(text, phrases) {
    const normalized = normalizeText(text);
    return phrases.some((phrase) => normalized.includes(normalizeText(phrase)));
  }

  function adSettingFor(pathname) {
    if (/^\/marketplace(?:\/|$)/i.test(pathname)) return "removeMarketplaceAds";
    if (/^\/search(?:\/|$)/i.test(pathname)) return "removeSearchAds";
    return "removeSponsored";
  }

  function classifyFeedUnit(context, settings) {
    // Supplying an empty list is meaningful. A message or comment containing
    // the word "Sponsored" is not evidence when we have inspected its header.
    const headers = Array.isArray(context.labels)
      ? context.labels
      : [String(context.text || "").slice(0, 300)];
    const keys = headers.flatMap((value) =>
      typeof value === "string" ? value.split(/[\n\r·•]/).map(labelKey) : []);
    const has = (type) => keys.some((key) => labelsByType[type].has(key));

    if (settings[adSettingFor(context.pathname)] && has("sponsored")) return "sponsored";
    if ((settings.removeSuggested && has("suggested")) ||
        (settings.removeGroupSuggestions && has("groups")) ||
        (settings.removePeopleSuggestions && has("people"))) return "suggested";

    if (settings.removeReels && !/^\/reels?(?:\/|$)/i.test(context.pathname)) {
      if (context.isReelShelf || context.reelLinkCount > 1) return "reels";
      if (context.hasReelLink && (!settings.allowFriendsReels || has("suggested"))) return "reels";
    }
    return null;
  }

  // Storage changes replace the rule list. Avoid recompiling every expression
  // and normalizing every keyword for each card as the feed scrolls.
  const compiledRules = new WeakMap();

  function compileRule(rule) {
    if (typeof rule?.pattern !== "string" || !rule.pattern.trim()) return null;
    if (rule.type === "regex") {
      try { return new RegExp(rule.pattern, "i"); } catch { return null; }
    }
    if (rule.type !== "keyword") return null;
    return normalizeText(rule.pattern).replace(/đ/g, "d");
  }

  function matchesCustomRules(text, rules) {
    if (!Array.isArray(rules) || rules.length === 0) return false;
    if (!compiledRules.has(rules)) compiledRules.set(rules, rules.map(compileRule).filter(Boolean));
    const message = String(text || "").slice(0, 2400);
    const normalized = normalizeText(message);
    if (!normalized) return false;
    const folded = normalized.replace(/đ/g, "d");
    return compiledRules.get(rules).some((rule) => typeof rule === "string"
      ? folded.includes(rule)
      : rule.test(normalized) || (message !== normalized && rule.test(message)));
  }

  const api = Object.freeze({
    PHRASES,
    normalizeText,
    isSponsoredLabel,
    adSettingFor,
    includesPhrase,
    classifyFeedUnit,
    matchesCustomRules,
  });

  global.QuietFeedRules = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(globalThis);
