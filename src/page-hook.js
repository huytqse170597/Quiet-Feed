(function initializeQuietFeedPageHooks() {
  "use strict";

  const HOOK_SUFFIX = ".react|quiet-feed";
  const COUNTER_FLUSH_DELAY = 800;
  const RUNTIME_RETRY_DELAY = 250;
  const RUNTIME_WAIT_TIMEOUT = 12000;
  const runtimeWaitDeadline = Date.now() + RUNTIME_WAIT_TIMEOUT;
  const activeTargets = new Set();
  const revealedItemKeys = new Set();
  const countedItems = new Set();
  const pendingCounts = { reels: 0, suggested: 0, sponsored: 0, custom: 0 };
  const pendingLogEntries = [];
  const settingsListeners = new Set();
  const labels = {
    sponsored: "Sponsored post hidden",
    suggested: "Suggested post hidden",
    reels: "Reel hidden",
  };

  let settings = {};
  let pausedUntil = 0;
  let settingsRevision = 0;
  let React;
  let InsideRemovedBoundary;
  let counterTimer = null;

  window.addEventListener("message", receiveExtensionMessage);
  waitForFacebookRuntime();

  function receiveExtensionMessage(event) {
    if (event.source !== window || event.origin !== location.origin ||
        event.data?.source !== "quiet-feed-extension" || event.data.type !== "QFP_SETTINGS") return;
    if (!event.data.settings || typeof event.data.settings !== "object") return;
    settings = event.data.settings;
    pausedUntil = Number(event.data.pausedUntil) || 0;
    settingsRevision++;
    settingsListeners.forEach((listener) => listener());
  }

  function waitForFacebookRuntime() {
    // Only the extension's registration API is needed at this point. Some
    // Facebook builds no longer publish __debug or a ReactDOM classic module.
    if (typeof window.___km !== "function") {
      if (Date.now() < runtimeWaitDeadline) setTimeout(waitForFacebookRuntime, RUNTIME_RETRY_DELAY);
      return;
    }
    installTarget("CometFeedUnitErrorBoundary", filterFeedUnit);
    installTarget("CometAdsSideFeedUnitItem", (payload) =>
      React.createElement(SettingsGate, {
        settingsKey: "removeSponsored",
        content: payload.lastCmp,
        whenHidden: () => React.createElement(HiddenSideAd),
      }),
    );
    installTarget("CometHomeRightSideBirthdayReminders", (payload) =>
      React.createElement(SettingsGate, { settingsKey: "removeBirthdays", content: payload.lastCmp }),
    );
    installTarget("StoriesTrayRectangularRoot", (payload) =>
      onFeed() ? React.createElement(SettingsGate, { settingsKey: "removeStories", content: payload.lastCmp })
        : payload.lastCmp,
    );

    for (const name of ["FBReelsRootWrapper", "FBReelsTopOfFeedTrayTile", "CometFeedStoryFBReelsAttachmentStyle"]) {
      installTarget(name, (payload) => {
        // A direct reel or video view is intentional. Filtering the player
        // itself would leave an empty page after opening a shared link.
        if (!onFeed()) return payload.lastCmp;
        return gate(payload, "removeReels", "reels", name !== "FBReelsTopOfFeedTrayTile");
      });
    }
    for (const name of ["FriendingCometPYMKGrid", "FriendingCometFeedPYMKHScroll", "FriendingCometPYMKPanel"]) {
      installTarget(name, (payload) => onFeed()
        ? gate(payload, "removePeopleSuggestions", "suggested")
        : payload.lastCmp);
    }
    installTarget("CometMarketplaceAdCard", (payload) => gate(payload, "removeMarketplaceAds", "sponsored"));
    installTarget("SearchCometResultsAd", (payload) => gate(payload, "removeSearchAds", "sponsored"));

    window.postMessage({ source: "quiet-feed-page", type: "QFP_HOOK_READY" }, location.origin);
  }

  function installTarget(moduleName, transform) {
    window.___km(`${moduleName}${HOOK_SUFFIX}`, (payload) => {
      try {
        if (!React) {
          const react = payload.react || window.require("react");
          InsideRemovedBoundary = react.createContext(false);
          React = react;
        }
        const result = transform(payload);
        if (!activeTargets.has(moduleName)) {
          activeTargets.add(moduleName);
          window.postMessage(
            { source: "quiet-feed-page", type: "QFP_HOOK_ACTIVE", moduleName },
            location.origin,
          );
        }
        return result;
      } catch {
        return payload.lastCmp;
      }
    });
  }

  function onFeed() {
    return /^\/(?:home\.php|feeds?\/?|groups\/?|groups\/feed\/?)?$/.test(location.pathname);
  }

  function itemKeyOf(record) {
    const key = record?.__id || record?.id;
    return typeof key === "string" || typeof key === "number" ? String(key) : null;
  }

  function gate(payload, settingsKey, category, singleReel = false) {
    const props = payload.payload;
    return React.createElement(FeedUnitGate, {
      candidates: [{ settingsKey, category, singleReel }],
      itemKey: itemKeyOf(props?.story) || itemKeyOf(props?.storyData) ||
        itemKeyOf(props?.video) || itemKeyOf(props?.feedUnit) || itemKeyOf(props),
      content: payload.lastCmp,
    });
  }

  function isSponsored(unit) {
    // Relay may alias sponsored_data and may receive the label before the ad
    // record. The linkage is enough; an ad_id isn't required to classify it.
    if (relayField(unit, "sponsored_data") || relayField(unit, "th_dat_spo")) return true;
    const metadata = relayField(unit, "^comet_sections.^context_layout.^story.^comet_sections.^^metadata");
    return Array.isArray(metadata) && metadata.some((entry) =>
      entry?.__typename === "CometStorySponsoredLabelStrategy");
  }

  function isUnlabeledSuggestion(unit) {
    // The home feed sometimes offers Follow instead of a suggestion title.
    // Don't infer a recommendation from a shared story or a group author.
    if (location.pathname.startsWith("/groups") || relayField(unit, "attached_story") ||
        relayField(unit, "^to.viewer_forum_join_state")) return false;
    const actor = relayField(unit, "^^actors[0]");
    return relayField(actor, "subscribe_status") === "CAN_SUBSCRIBE" &&
      relayField(actor, "friendship_status") !== "ARE_FRIENDS";
  }

  function filterFeedUnit(payload) {
    const { adSettingFor, classifyFeedUnit } = globalThis.QuietFeedRules;
    const adKey = adSettingFor(location.pathname);
    if (!onFeed() && adKey === "removeSponsored") return payload.lastCmp;

    const props = payload.payload;
    const fragment = props?.feedUnit || props?.children?.[0]?.props?.children?.props?.feedUnit;
    const itemKey = itemKeyOf(fragment);
    const unit = fragment?.__id ? fragment : window.QuietFeedRelay?.getRecord(itemKey) || fragment;
    const unitType = props?.unitTypename || relayField(unit, "__typename");
    const candidates = [];
    if (isSponsored(unit) ||
        (adKey === "removeMarketplaceAds" && unitType === "MarketplaceFeedAdStory") ||
        (adKey === "removeSearchAds" && relayField(unit, "role") === "SEARCH_ADS")) {
      candidates.push({ settingsKey: adKey, category: "sponsored" });
    }

    if (onFeed()) {
      if (unitType === "GroupsYouShouldJoinFeedUnit") {
        candidates.push({ settingsKey: "removeGroupSuggestions", category: "suggested" });
      }
      if (relayField(unit, "showcase_story_type") === "SHOWCASE_SHORT_VIDEO") {
        candidates.push({ settingsKey: "removeReels", category: "reels", singleReel: true });
      }
      const header = relayField(unit, "^story_header{$1}.^title.text", {
        $1: { location: location.pathname.startsWith("/groups") ? "groups_tab" : "homepage_stream" },
      });
      const suggested = header
        ? classifyFeedUnit({ labels: [header] }, { removeSuggested: true })
        : !candidates.length && isUnlabeledSuggestion(unit);
      if (suggested) {
        candidates.push({ settingsKey: "removeSuggested", category: "suggested" });
      }
    }

    // The isolated script filters rendered text without sending the user's
    // private keywords to page scripts. The marker also covers new layouts.
    const content = React.createElement("div", { className: "CometFeedUnit" }, payload.lastCmp);
    if (!candidates.length) return content;
    return React.createElement(FeedUnitGate, { candidates, content, itemKey });
  }

  function enabled(key) {
    if (pausedUntil > 0 && Date.now() < pausedUntil) return false;
    return settings[key] === true;
  }

  function useSettings() {
    const [, setRevision] = React.useState(settingsRevision);
    React.useEffect(() => {
      const recheck = () => setRevision(settingsRevision);
      settingsListeners.add(recheck);
      recheck(); // A storage change can land between render and effect.
      return () => settingsListeners.delete(recheck);
    }, []);
  }

  function SettingsGate({ settingsKey, content, whenHidden }) {
    useSettings();
    if (!enabled(settingsKey)) return content;
    return whenHidden ? whenHidden() : null;
  }

  function FeedUnitGate({ candidates, content, itemKey }) {
    useSettings();
    const match = candidates.find(({ settingsKey, singleReel }) =>
      enabled(settingsKey) && !(singleReel && enabled("allowFriendsReels")));
    // Keep the tree mounted when a filter changes or pauses. An open comment
    // editor should retain its draft. Recycled list positions get a new key.
    return React.createElement(RemovedContent, {
      key: itemKey, originalContent: content, category: match?.category, itemKey,
    });
  }

  function remember(set, key) {
    if (!key) return;
    set.add(key);
    if (set.size > 500) set.delete(set.values().next().value);
  }

  function RemovedContent({ originalContent, category, itemKey }) {
    const nested = React.useContext(InsideRemovedBoundary);
    const [revealed, setRevealed] = React.useState(() => Boolean(itemKey && revealedItemKeys.has(itemKey)));
    const counted = React.useRef(false);
    const label = labels[category];
    React.useEffect(() => {
      if (!category || nested || counted.current || (itemKey && countedItems.has(itemKey))) return;
      counted.current = true;
      remember(countedItems, itemKey);
      incrementCounter(category, label);
    }, [nested, itemKey, category, label]);

    // One feed card can include both a reel and a nested feed unit. The
    // outermost gate owns the placeholder, undo state and counter.
    const active = Boolean(category && !nested);
    const visible = !active || revealed;
    return React.createElement(
      React.Fragment,
      null,
      !active || (enabled("cleanMode") && !revealed)
        ? null
        : React.createElement(
            "div",
            { className: "qf-removed-placeholder", "data-qf-placeholder": "true" },
            React.createElement("span", null, visible ? "Shown by request" : label),
            React.createElement(
              "button",
              {
                type: "button",
                className: "qf-removed-btn",
                "aria-expanded": visible,
                onClick: () => {
                  if (visible) revealedItemKeys.delete(itemKey);
                  else remember(revealedItemKeys, itemKey);
                  setRevealed(!visible);
                },
              },
              visible ? "Hide again" : "Show post",
            ),
          ),
      React.createElement(
        "div",
        {
          className: active ? "qf-removed-content" : undefined,
          "data-qf-removed": active ? "true" : undefined,
          "data-qf-allowed": active && visible ? "true" : undefined,
          hidden: !visible,
          style: { display: visible ? "contents" : "none" },
        },
        React.createElement(InsideRemovedBoundary.Provider, { value: nested || active }, originalContent),
      ),
    );
  }

  function HiddenSideAd() {
    React.useEffect(() => {
      incrementCounter("sponsored", labels.sponsored);
    }, []);
    return React.createElement("div", { className: "qf-hidden-side-ad" });
  }

  function incrementCounter(category, label) {
    pendingCounts[category]++;
    pendingLogEntries.push({ ts: Date.now(), category, text: label });
    if (pendingLogEntries.length > 50) pendingLogEntries.shift();
    if (counterTimer === null) counterTimer = setTimeout(flushCounters, COUNTER_FLUSH_DELAY);
  }

  function flushCounters() {
    counterTimer = null;
    const delta = { ...pendingCounts };
    const entries = pendingLogEntries.splice(0);
    for (const key of Object.keys(pendingCounts)) pendingCounts[key] = 0;
    window.postMessage(
      { source: "quiet-feed-page", type: "QFP_COUNTS", delta, entries },
      location.origin,
    );
  }

  function relayField(id, path, variables) {
    try {
      const read = window.QuietFeedRelay?.read || window.___sf;
      return read(id, path, variables);
    } catch {
      return undefined;
    }
  }
})();
