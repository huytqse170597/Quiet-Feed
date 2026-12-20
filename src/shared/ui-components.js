(function initializeQuietFeedUI(global) {
  "use strict";

  /**
   * Creates a feature toggle row.
   * @param {object} feature - Feature definition from FEATURES array.
   * @param {object} options
   * @param {object} options.settings - Current settings object.
   * @param {Set} options.pendingKeys - Keys currently being saved.
   * @param {function} options.onChange - Called with (key, newValue) on toggle.
   * @param {"compact"|"full"} [options.variant] - "compact" shows tooltip, "full" shows description paragraph.
   * @returns {HTMLElement}
   */
  function createFeatureRow(feature, options) {
    const { settings, pendingKeys, onChange, variant = "compact" } = options;
    const dependencyDisabled = feature.dependsOn && !settings[feature.dependsOn];
    const pending = pendingKeys.has(feature.key);
    const disabled = dependencyDisabled || pending;

    const row = document.createElement("div");
    row.className = "feature-row";
    row.setAttribute("aria-disabled", String(Boolean(disabled)));
    row.setAttribute("aria-busy", String(pending));

    const copy = document.createElement("div");
    copy.className = "feature-copy";

    if (variant === "compact") {
      const heading = document.createElement("div");
      heading.className = "feature-heading";
      const label = document.createElement("label");
      label.className = "feature-label";
      label.htmlFor = `feature-${feature.key}`;
      label.textContent = feature.label;
      const info = document.createElement("button");
      info.type = "button";
      info.className = "feature-info";
      info.setAttribute("aria-label", `About ${feature.label}`);
      const tooltip = document.createElement("span");
      tooltip.className = "feature-tooltip";
      tooltip.id = `tooltip-${feature.key}`;
      tooltip.setAttribute("role", "tooltip");
      tooltip.textContent = feature.description;
      info.setAttribute("aria-describedby", tooltip.id);
      info.append(tooltip);
      // Keep short labels and edge-positioned info buttons from clipping their
      // descriptions against the popup's viewport.
      function positionTooltip() {
        if (!info.isConnected) return;
        const rect = info.getBoundingClientRect();
        const { width, height } = tooltip.getBoundingClientRect();
        info.removeAttribute("data-dismissed");
        tooltip.style.top = Math.max(6, Math.min(innerHeight - height - 6,
          rect.top > height + 12 ? rect.top - height - 6 : rect.bottom + 6)) + "px";
        const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2,
          document.documentElement.clientWidth - width - 12));
        tooltip.style.left = left + "px";
      }
      info.addEventListener("mouseenter", positionTooltip);
      info.addEventListener("focus", positionTooltip);
      info.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        info.dataset.dismissed = "true";
      });
      heading.append(label, info);
      copy.append(heading);
    } else {
      const label = document.createElement("label");
      label.className = "feature-label";
      label.htmlFor = `feature-${feature.key}`;
      label.textContent = feature.label;
      const description = document.createElement("p");
      description.className = "feature-description";
      description.id = "tooltip-" + feature.key;
      description.textContent = feature.description;
      copy.append(label, description);
    }

    const switchLabel = document.createElement("label");
    switchLabel.className = "switch";
    if (variant === "compact") switchLabel.title = feature.description;
    const input = document.createElement("input");
    input.id = `feature-${feature.key}`;
    input.type = "checkbox";
    input.checked = settings[feature.key];
    input.disabled = Boolean(disabled);
    input.setAttribute("aria-label", feature.label);
    input.addEventListener("change", () => onChange(feature.key, input.checked));
    const track = document.createElement("span");
    track.className = "switch__track";
    track.setAttribute("aria-hidden", "true");
    switchLabel.append(input, track);
    row.append(copy, switchLabel);
    row.addEventListener("click", (event) => {
      if (disabled || event.target.closest("label, input, button")) return;
      input.click();
    });
    input.setAttribute("role", "switch");
    input.setAttribute("aria-describedby", "tooltip-" + feature.key);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); input.click(); }
    });
    row.dataset.feature = feature.key;
    return row;
  }

  const THEME_KEY = "quietFeedTheme";
  const THEME_VALUES = ["system", "light", "dark"];

  function applyTheme(value) {
    const theme = THEME_VALUES.includes(value) ? value : "system";
    if (theme === "system") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", theme);
    }
  }

  function loadAndApplyTheme() {
    let changed = false;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[THEME_KEY]) return;
      changed = true;
      applyTheme(changes[THEME_KEY].newValue);
    });
    chrome.storage.local.get(THEME_KEY).then((stored) => {
      if (!changed) applyTheme(stored[THEME_KEY]);
    }).catch(showError);
  }

  /**
   * Creates a three-button theme toggle (light / system / dark).
   * Reads & writes `quietFeedTheme` in chrome.storage.local.
   * @returns {HTMLElement}
   */
  function createThemeToggle() {
    const current = document.documentElement.getAttribute("data-theme") || "system";

    const icons = {
      light: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`,
      system: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
      dark: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
    };
    const labels = { light: "Light", system: "System", dark: "Dark" };

    const wrapper = document.createElement("div");
    wrapper.className = "theme-toggle";
    wrapper.setAttribute("role", "group");
    wrapper.setAttribute("aria-label", "Theme");
    wrapper.title = "Theme for Quiet Feed and Facebook";

    const buttons = {};
    function syncPressed(value) {
      const active = THEME_VALUES.includes(value) ? value : "system";
      for (const [k, b] of Object.entries(buttons)) {
        b.setAttribute("aria-pressed", String(k === active));
      }
    }

    for (const key of ["light", "system", "dark"]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "theme-toggle__btn";
      btn.setAttribute("aria-label", labels[key]);
      btn.setAttribute("aria-pressed", String(current === key));
      btn.title = labels[key] + " theme for Quiet Feed and Facebook";
      btn.innerHTML = icons[key];
      btn.addEventListener("click", () => {
        chrome.storage.local.set({ [THEME_KEY]: key }).catch(showError);
      });
      buttons[key] = btn;
      wrapper.append(btn);
    }

    // The stored theme loads asynchronously, so reconcile the pressed state
    // once it resolves rather than trusting the synchronous data-theme read.
    let changed = false;
    chrome.storage.local.get(THEME_KEY).then((stored) => {
      if (!changed) syncPressed(stored[THEME_KEY]);
    }).catch(() => {});

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes[THEME_KEY]) return;
      changed = true;
      const next = changes[THEME_KEY].newValue || "system";
      syncPressed(next);
    });

    return wrapper;
  }

  function confirmAction(title, description, action) {
    const dialog = document.querySelector("#suggested-confirm");
    if (dialog.open) return Promise.resolve(false);
    dialog.querySelector("h2").textContent = title;
    dialog.querySelector("p").textContent = description;
    dialog.querySelector('[value="confirm"]').textContent = action;
    dialog.returnValue = "cancel";
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
    });
  }

  let toastTimer;
  function notify(message, error = false) {
    const toast = document.querySelector("#toast");
    if (!toast) return;
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.dataset.error = String(error);
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 6500 : 2700);
  }

  function showError(error) {
    notify(error?.message || "Could not save this change. Please try again.", true);
  }

  async function request(type, data = {}) {
    const response = await chrome.runtime.sendMessage({ type, ...data });
    if (!response?.ok) throw new Error(response?.error || "Quiet Feed didn't respond. Reopen settings to retry.");
    return response;
  }

  function bindAction(selector, action) {
    const button = document.querySelector(selector);
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await action(); }
      catch (error) { showError(error); }
      finally { button.disabled = false; }
    });
  }

  function renderStats(value) {
    const stats = QuietFeed.mergeStats(value);
    const total = Object.values(stats).reduce((sum, count) => sum + count, 0);
    const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
    for (const [key, count] of Object.entries({ ...stats, total })) {
      const counter = document.getElementById("stat-" + key);
      if (!counter) continue;
      counter.title = count.toLocaleString();
      counter.textContent = count >= 10000 ? compact.format(count) : counter.title;
      if (key !== "total") counter.parentElement.style.setProperty("--share", (total ? count * 100 / total : 0) + "%");
    }
  }

  // Both extension surfaces use the same pending state, confirmation and rollback.
  function initSettings(renderGroups, onData = () => {}) {
    const { FEATURES, STORAGE_KEYS, mergeSettings } = QuietFeed;
    const health = document.querySelector("#filter-health");
    const pause = document.querySelector("#pause-filters");
    const pendingKeys = new Set();
    let settings, pauseTimer, healthTimer, pausedUntil = 0, revision = 0;
    const initialChanges = {};
    const versionLabel = document.getElementById("version");
    if (versionLabel) versionLabel.textContent = "v" + chrome.runtime.getManifest().version;

    function render() {
      if (!settings) return;
      const focused = document.activeElement.id;
      renderGroups((selector, group, variant = "full") => {
        const container = document.querySelector(selector);
        const features = FEATURES.filter((feature) => feature.group === group);
        container.replaceChildren(...features.map((feature) => createFeatureRow(feature, {
          settings, pendingKeys, variant, onChange: (key, value) => save({ [key]: value }).catch(showError),
        })));
      }, settings, pendingKeys);
      if (focused?.startsWith("feature-")) document.getElementById(focused)?.focus({ preventScroll: true });
    }

    async function save(changes, resetGroup) {
      const keys = Object.keys(changes);
      if (!settings || keys.some((key) => pendingKeys.has(key)) || keys.every((key) => settings[key] === changes[key])) return;
      if (resetGroup && !await confirmAction("Restore " + resetGroup + " defaults?",
        "Only the switches in this tab will change.", "Restore defaults")) return;
      if (changes.removeSuggested && !settings.removeSuggested &&
          !await confirmAction("Remove suggested content?", "This may hide many posts in your feed. You can turn the filter off at any time.", "Enable filter")) {
        render();
        return;
      }
      const focused = document.activeElement.id;
      for (const key of keys) pendingKeys.add(key);
      render();
      try {
        const response = keys.length === 1
          ? await request("QF_SET_FEATURE", { key: keys[0], value: changes[keys[0]] })
          : await request("QF_SET_FEATURES", { value: changes });
        settings = mergeSettings(response.settings);
        if (FEATURES.some(({ key, group }) => keys.includes(key) && group === "privacy")) {
          notify("Saved. Reload open Facebook and Messenger tabs to apply privacy changes.");
        }
      } finally {
        for (const key of keys) pendingKeys.delete(key);
        render();
        if (focused && document.activeElement === document.body) document.getElementById(focused)?.focus({ preventScroll: true });
      }
    }

    async function refreshHealth() {
      clearTimeout(healthTimer);
      const version = ++revision;
      let result;
      try { result = await request("QF_GET_FILTER_HEALTH"); }
      catch { result = { status: "inactive", label: "Status unavailable" }; }
      if (version !== revision) return;
      health.dataset.status = result.status;
      document.querySelector("#filter-health-label").textContent = result.label;
      document.querySelector("#health-reload").hidden = !result.tabCount || result.status !== "waiting";
      if (result.status === "waiting" && result.label.includes("starting")) {
        healthTimer = setTimeout(refreshHealth, 4500);
      }
    }

    function syncPause(value) {
      clearTimeout(pauseTimer);
      pausedUntil = Number.isSafeInteger(value) ? value : 0;
      const seconds = Math.ceil((pausedUntil - Date.now()) / 1000);
      pause.dataset.paused = String(seconds > 0);
      pause.querySelector("span").textContent = seconds > 0
        ? "Resume · " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") : "Pause 5 min";
      if (seconds > 0) pauseTimer = setTimeout(() => syncPause(value), Math.min(1000, Math.max(1, pausedUntil - Date.now())));
      else if (pausedUntil) refreshHealth();
    }

    async function reload(privacy) {
      const sites = privacy ? "Facebook and Messenger" : "Facebook";
      if (!await confirmAction("Reload " + sites + "?", "Unsaved edits in open tabs may be lost.", "Reload tabs")) return;
      const result = await request(privacy ? "QF_RELOAD_PRIVACY_TABS" : "QF_RELOAD_FACEBOOK_TABS");
      if (!result.reloaded) throw new Error(result.reason || "No tabs could be reloaded.");
      notify(result.failed ? result.failed + " tabs could not reload. Try those tabs manually." :
        "Reloaded " + result.count + (result.count === 1 ? " tab." : " tabs."), Boolean(result.failed));
      healthTimer = setTimeout(refreshHealth, 1400);
    }

    bindAction("#health-reload", () => reload(false));
    bindAction("#reload-privacy", () => reload(true));
    bindAction("#pause-filters", () => chrome.storage.local.set({
      quietFeedPausedUntil: pausedUntil > Date.now() ? 0 : Date.now() + 300000,
    }));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      const data = Object.fromEntries(Object.entries(changes).map(([key, change]) => [key, change.newValue]));
      if (!settings) { Object.assign(initialChanges, data); return; }
      if (STORAGE_KEYS.stats in data) renderStats(data[STORAGE_KEYS.stats]);
      if (STORAGE_KEYS.settings in data) {
        settings = mergeSettings(data[STORAGE_KEYS.settings]);
        render();
      }
      if ("quietFeedPausedUntil" in data) { syncPause(data.quietFeedPausedUntil); refreshHealth(); }
      onData(data);
    });

    async function load() {
      const fields = [STORAGE_KEYS.popupTab, STORAGE_KEYS.settings, STORAGE_KEYS.stats, "quietFeedPausedUntil"];
      if (document.getElementById("filter-log")) fields.push("quietFeedCustomRules", "quietFeedLog");
      const stored = await chrome.storage.local.get(fields);
      Object.assign(stored, initialChanges);
      settings = mergeSettings(stored[STORAGE_KEYS.settings]);
      onData(stored);
      render();
      renderStats(stored[STORAGE_KEYS.stats]);
      syncPause(stored.quietFeedPausedUntil);
      pause.disabled = false;
      refreshHealth();
    }
    load().catch((error) => {
      document.querySelector("#filter-health-label").textContent = "Could not load settings";
      showError(error);
      const retry = document.createElement("button");
      retry.className = "button";
      retry.textContent = "Retry";
      retry.addEventListener("click", () => location.reload());
      health.append(retry);
    });
    return { render, save };
  }

  const api = Object.freeze({ createFeatureRow, createThemeToggle, loadAndApplyTheme,
    initSettings, confirmAction, bindAction, notify, showError, request });
  global.QuietFeedUI = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(globalThis);
