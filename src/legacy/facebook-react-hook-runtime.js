// Register at document_start, before Facebook defines the modules. React
// transforms are attached later, when the page and settings are available.
(function initializeQuietFeedRuntime() {
  "use strict";

  const installed = Symbol.for("quiet-feed.module-runtime");
  if (window[installed]) return;
  window[installed] = true;

  const targets = new Map();
  const afterModule = new Map();
  const rewrites = new Map();
  const wrapped = new WeakSet();

  // Retain the registration API used by the page, video, privacy and theme
  // scripts. Only registered module names need any per-factory work.
  window.___pt = (id, options) => {
    const [name, owner] = id.split("|");
    if (!targets.has(name)) {
      targets.set(name, {
        render: options?.definerPath === "[6].default.render",
        transforms: new Map(),
        listeners: new Set(),
        revision: 0,
      });
    }
    const target = targets.get(name);
    if (!target.transforms.has(owner)) target.transforms.set(owner, null);
  };
  window.___km = (id, component) => {
    const [name, owner] = id.split("|");
    const target = targets.get(name);
    if (!target?.transforms.has(owner)) return;
    target.transforms.set(owner, component);
    target.revision++;
    for (const listener of target.listeners) listener(target.revision);
  };
  window.___gi = (name, callback) => {
    if (!afterModule.has(name)) afterModule.set(name, []);
    afterModule.get(name).push(callback);
  };
  window.___cr = (id, rewrite) => {
    rewrites.set(id.split("|")[0], rewrite);
  };

  for (const name of [
    "CometFeedUnitErrorBoundary",
    "CometAdsSideFeedUnitItem",
    "CometHomeRightSideBirthdayReminders",
    "FBReelsRootWrapper",
    "FBReelsTopOfFeedTrayTile",
    "CometFeedStoryFBReelsAttachmentStyle",
    "FriendingCometPYMKGrid",
    "FriendingCometFeedPYMKHScroll",
    "FriendingCometPYMKPanel",
    "StoriesTrayRectangularRoot",
    "CometMarketplaceAdCard",
    "SearchCometResultsAd",
  ]) window.___pt(`${name}.react|quiet-feed`);

  function wrapComponent(component, target, react, Boundary) {
    const jsx = react.jsx || react.createElement;
    return new Proxy(component, {
      apply(original, receiver, args) {
        const result = Reflect.apply(original, receiver, args);
        const revision = target.revision;
        const [, update] = react.useState(revision);
        react.useEffect(() => {
          target.listeners.add(update);
          if (revision !== target.revision) update(target.revision);
          return () => target.listeners.delete(update);
        }, []);

        let children = typeof result?.$1 === "function" ? jsx(result, result.props) : result;
        for (const transform of target.transforms.values()) {
          if (!transform) continue;
          const lastCmp = children;
          children = jsx(Boundary, {
            fallback: () => lastCmp,
            children: jsx(transform, { payload: args[0], lastCmp, react }),
          });
        }
        return jsx(react.Fragment, { children });
      },
    });
  }

  function attachReact(target, args) {
    const [, , requireModule, requireDependency] = args;
    const Boundary = requireModule?.("CometErrorBoundary.react");
    const react = requireDependency?.("react");
    if (!Boundary || !react?.useState || !react.useEffect || !(react.jsx || react.createElement)) return;
    for (const exports of new Set([args[6], args[4]?.exports])) {
      const owner = target.render ? exports?.default : exports;
      const key = target.render ? "render" : "default";
      const component = owner?.[key];
      if (typeof component !== "function" || wrapped.has(component)) continue;
      const proxy = wrapComponent(component, target, react, Boundary);
      owner[key] = proxy;
      wrapped.add(proxy);
    }
  }

  // Two privacy callbacks are local to their factories and have no exported
  // function to wrap. Keep the original when a signature changes, page CSP
  // rejects an inline script, or the document is not ready.
  function rewriteFactory(factory, rewrite) {
    const source = Function.prototype.toString.call(factory);
    const replacement = rewrite(source);
    if (typeof replacement !== "string" || replacement === source) return factory;
    const root = document.getElementsByTagName("head")[0] || document.documentElement;
    if (!root) return factory;
    const id = window.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
    const key = "__quietFeedFactory_" + id;
    const script = document.createElement("script");
    const nonce = document.querySelector("script[nonce]")?.nonce;
    if (nonce) script.nonce = nonce;
    script.appendChild(document.createTextNode(`window["${key}"] = (${replacement});`));
    try {
      root.appendChild(script);
      return typeof window[key] === "function" ? window[key] : factory;
    } finally {
      delete window[key];
      if (script.parentNode === root) root.removeChild(script);
    }
  }

  function intercept(name, factory) {
    if (typeof factory !== "function" || wrapped.has(factory)) return factory;
    const rewrite = rewrites.get(name);
    if (rewrite) factory = rewriteFactory(factory, rewrite);
    const callbacks = afterModule.get(name);
    const target = targets.get(name);
    if (!callbacks && !target) return factory;
    const proxy = new Proxy(factory, {
      apply(original, receiver, args) {
        // Preserve factory arguments, payloads, exceptions and return values.
        const result = Reflect.apply(original, receiver, args);
        try {
          if (callbacks) for (const callback of callbacks) callback(args);
          if (target) attachReact(target, args);
        } catch {
          // Mobile variants may lack the desktop boundary or freeze exports.
          console.debug("[QF] Unsupported module layout", name);
        }
        return result;
      },
    });
    wrapped.add(proxy);
    return proxy;
  }

  function wrapLoader(loader) {
    if (typeof loader !== "function" || wrapped.has(loader)) return loader;
    const proxy = new Proxy(loader, {
      apply(original, receiver, args) {
        try {
          if (args.length >= 3) args[2] = intercept(args[0], args[2]);
        } catch {
          console.debug("[QF] Original factory retained", args[0]);
        }
        return Reflect.apply(original, receiver, args);
      },
    });
    wrapped.add(proxy);
    return proxy;
  }

  // The bootstrap stub and real loader can be assigned in either order.
  // A locked loader belongs to the page. The DOM fallback can still work.
  const descriptor = Object.getOwnPropertyDescriptor(window, "__d");
  if (descriptor && (!descriptor.configurable || descriptor.get || descriptor.set)) return;
  let loader = wrapLoader(window.__d);
  Object.defineProperty(window, "__d", {
    configurable: true,
    enumerable: descriptor?.enumerable ?? true,
    get: () => loader,
    set: (next) => { loader = wrapLoader(next); },
  });
})();
