"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { classifyFeedUnit, matchesCustomRules, isSponsoredLabel } = require("../src/filter-rules.js");

const settings = {
  removeSponsored: true,
  removeReels: true,
  removeGroupSuggestions: true,
  removeSuggested: true,
  removePeopleSuggestions: true,
  allowFriendsReels: true,
};
const classify = (context, changes) => classifyFeedUnit({ pathname: "/", ...context }, { ...settings, ...changes });

for (const label of ["Ad", "S p o n s o r e d", "Đ ư ợ c tài\u200b tr ợ", "Quảng cáo"]) {
  assert.ok(isSponsoredLabel(label), label);
  assert.equal(classify({ labels: ["Company", label] }), "sponsored");
}
assert.equal(classify({ labels: ["Our sponsored event"], text: "Sponsored" }), null);
assert.equal(classify({ labels: [], text: "Gợi ý cho bạn\nSponsored" }), null);
assert.equal(classify({ text: "We sponsored this event. See my suggested post." }), null);
assert.equal(classify({ labels: ["Đề xuất cho bạn"] }), "suggested");
assert.equal(classify({ labels: ["Nhóm bạn có thể thích"] }), "suggested");
assert.equal(classify({ labels: ["Reel"], hasReelLink: true, reelLinkCount: 1 }), null);
assert.equal(classify({ hasReelLink: true, reelLinkCount: 2 }), "reels");
assert.equal(classify({ isReelShelf: true }), "reels");
assert.equal(classify({ pathname: "/reel/123/", isReelShelf: true }), null);
for (const [pathname, key] of [["/marketplace/search/", "removeMarketplaceAds"], ["/search/posts", "removeSearchAds"]]) {
  const context = { labels: ["Ad"], pathname };
  assert.equal(classify(context, { [key]: false }), null);
  assert.equal(classify(context, { removeSponsored: false, [key]: true }), "sponsored");
}

assert.equal(matchesCustomRules("Đặt hàng", [{ type: "keyword", pattern: "dat hang" }]), true);
assert.equal(matchesCustomRules("Đặt hàng", [{ type: "regex", pattern: "^Đặt" }]), true);
assert.equal(matchesCustomRules("Normal", [null, {}, { type: "other", pattern: "normal" },
  { type: "keyword", pattern: "\u200b" }, { type: "regex", pattern: "[" }]), false);

// Load the actual module adapter, Relay reader and hook together. Keep the VM
// independent of private Facebook code and React downloads in the node suite.
const read = (file) => fs.readFileSync(path.join(__dirname, "../src", file + ".js"), "utf8");
const messages = [];
const timers = [];
const factories = new Map();
let nested = false;
const react = {
  Fragment: "fragment",
  createContext: () => ({ Provider: "provider" }),
  useContext: () => nested,
  useRef: (current) => ({ current }),
  useState: (init) => [typeof init === "function" ? init() : init, () => {}],
  useEffect: (effect) => effect(),
  createElement: (type, props, ...children) => ({
    type, props: { ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) },
  }),
};
const context = vm.createContext({
  console,
  document: { querySelectorAll: () => [] },
  location: { origin: "https://www.facebook.com", pathname: "/" },
  setTimeout: (callback) => timers.push(callback),
  postMessage: (message) => messages.push(message),
  addEventListener: (name, listener) => { if (name === "message") context.listener = listener; },
  require: () => react,
});
context.window = context;
vm.runInContext(read("legacy/facebook-react-hook-runtime"), context);
context.__d = null;
context.__d = (name, deps, factory) => factories.set(name, factory);
context.__d("CometFeedUnitErrorBoundary.react", [], null);
assert.equal(factories.get("CometFeedUnitErrorBoundary.react"), null);
for (const file of ["relay-reader", "filter-rules", "page-hook"]) vm.runInContext(read(file), context);

function define(name) {
  const moduleName = name + ".react";
  const exports = {};
  context.__d(moduleName, [], (a, b, c, d, e, f, target) => {
    target.default = () => "original";
    return 42;
  });
  const result = factories.get(moduleName)(context, null, () => "boundary", () => react,
    { exports }, { dependencies: [null] }, exports);
  assert.equal(result, 42);
  return (props) => {
    const boundary = exports.default(props).props.children;
    assert.equal(boundary.props.fallback(), "original");
    return render(boundary.props.children);
  };
}

function render(element) {
  return typeof element?.type === "function" ? element.type(element.props) : element;
}

function configure(changes = {}, pausedUntil = 0, origin = context.location.origin) {
  context.update = { source: "quiet-feed-extension", type: "QFP_SETTINGS", settings: { ...settings, ...changes }, pausedUntil };
  context.origin = origin;
  vm.runInContext("listener({ source: window, origin, data: update })", context);
}

const feed = define("CometFeedUnitErrorBoundary");
const reel = define("CometFeedStoryFBReelsAttachmentStyle");
const tray = define("FBReelsTopOfFeedTrayTile");
const ad = (id) => feed({ feedUnit: { __id: id, th_dat_spo: { __ref: "ad" } } });
function shown(unit) {
  const tree = render(render(unit));
  if (tree.type !== "fragment") return tree.props.className === "CometFeedUnit";
  const [placeholder, wrapper] = tree.props.children;
  return !placeholder && !wrapper.props.hidden && !wrapper.props["data-qf-removed"];
}
configure();
const first = ad("post1");
const firstRemoved = render(first);
const [placeholder, hidden] = render(firstRemoved).props.children;
assert.equal(hidden.props.hidden, true);
assert.equal(hidden.props.style.display, "none");
assert.equal(placeholder.props.children[1].props.children, "Show post");
placeholder.props.children[1].props.onClick();
assert.equal(render(render(first)).props.children[1].props["data-qf-allowed"], "true");
const secondRemoved = render(ad("post2"));
assert.notEqual(firstRemoved.props.key, secondRemoved.props.key);
assert.equal(render(secondRemoved).props.children[1].props.hidden, true);
nested = true;
assert.ok(shown(ad("nested")));
nested = false;
configure({ cleanMode: true });
assert.equal(render(render(first)).props.children[1].props.hidden, false);
assert.equal(render(secondRemoved).props.children[0], null);
assert.equal(render(secondRemoved).props.children[1].props.hidden, true);
assert.equal(timers.length, 1, "Counter batching must not be postponed by a stream of new posts");
timers.shift()();
assert.equal(messages.at(-1).delta.sponsored, 2, "Nested and recycled ads count once");
configure({}, Date.now() + 30000);
assert.ok(shown(first));
configure({}, 0, "https://unrelated.invalid");
assert.ok(shown(first));
configure();
assert.equal(render(first).props.category, "sponsored");
assert.ok(shown(feed({ feedUnit: { sponsored_data: null, actors: [{ subscribe_status: "CAN_SUBSCRIBE" }],
  to: { viewer_forum_join_state: "CAN_JOIN" }, story_header: { title: { text: "A friend shared a post" } } } })));
assert.equal(render(feed({ feedUnit: { sponsored_data: { ad_id: 123 } } })).props.category, "sponsored");
assert.equal(render(feed({ feedUnit: { comet_sections: { context_layout: { story: { comet_sections: {
  metadata: [{ __typename: "CometStorySponsoredLabelStrategy" }],
} } } } } })).props.category, "sponsored");
assert.equal(render(feed({ feedUnit: { story_header: { title: { text: "Suggested for you" } } } })).props.category, "suggested");
const actor = { subscribe_status: "CAN_SUBSCRIBE" };
const followable = { actors: [actor] };
assert.equal(render(feed({ feedUnit: followable })).props.category, "suggested");
assert.ok(shown(feed({ feedUnit: { actors: [{ ...actor, friendship_status: "ARE_FRIENDS" }] } })));
assert.ok(shown(feed({ feedUnit: { ...followable, attached_story: {} } })));
assert.ok(shown(feed({ feedUnit: { ...followable, to: { viewer_forum_join_state: "MEMBER" } } })));
configure({ removeSuggested: false });
assert.ok(shown(feed({ feedUnit: followable })));
configure();
assert.ok(shown(reel({})));
assert.equal(render(tray({})).props.category, "reels");
configure({ allowFriendsReels: false });
assert.equal(render(reel({})).props.category, "reels");
context.location.pathname = "/reel/123/";
assert.equal(reel({}), "original");
assert.equal(ad("post1"), "original");
context.location.pathname = "/marketplace/";
assert.ok(shown(ad("market-item")));
configure({ removeSponsored: false, removeMarketplaceAds: true });
assert.equal(render(ad("market-item")).props.category, "sponsored");
console.log("Feed metadata, localized labels, React gates, undo, pause, navigation and counter tests passed.");
