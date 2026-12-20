(function initializePopup() {
  "use strict";
  const { FEATURES, STORAGE_KEYS } = QuietFeed;
  const { initSettings, loadAndApplyTheme, bindAction, request, showError } = QuietFeedUI;
  const tabs = [...document.querySelectorAll("[data-tab]")];
  const actions = document.querySelectorAll("[data-category-action]");
  let activeTab = "feed";
  let selected = false;
  loadAndApplyTheme();
  const controls = initSettings((render, settings, pendingKeys) => {
    render("#feature-list", activeTab, "compact");
    const features = FEATURES.filter((feature) => feature.group === activeTab);
    for (const button of actions) {
      const action = button.dataset.categoryAction;
      button.disabled = features.some(({ key }) => pendingKeys.has(key)) ||
        features.every(({ key, defaultValue }) => settings[key] === (action === "defaults" ? defaultValue : action === "enable"));
    }
  }, (stored) => {
    if (!selected) selectTab(stored[STORAGE_KEYS.popupTab] || "feed", false);
  });

  bindAction("#open-options", async () => {
    await request("QF_OPEN_OPTIONS");
    window.close();
  });

  for (const button of tabs) {
    button.addEventListener("click", () => selectTab(button.dataset.tab));
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const offset = event.key === "ArrowRight" ? 1 : -1;
      const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1)
        : tabs[(tabs.indexOf(button) + offset + tabs.length) % tabs.length];
      selectTab(next.dataset.tab);
      next.focus();
    });
  }

  function selectTab(tab, persist = true) {
    selected = true;
    activeTab = tabs.some((button) => button.dataset.tab === tab) ? tab : "feed";
    for (const button of tabs) {
      const current = button.dataset.tab === activeTab;
      button.setAttribute("aria-selected", String(current));
      button.tabIndex = current ? 0 : -1;
    }
    document.querySelector("#filter-panel").setAttribute("aria-labelledby", "tab-" + activeTab);
    document.querySelector("#privacy-note").hidden = activeTab !== "privacy";
    if (persist) {
      controls.render();
      chrome.storage.local.set({ [STORAGE_KEYS.popupTab]: activeTab }).catch(showError);
    }
  }

  for (const button of actions) {
    button.addEventListener("click", () => {
      const action = button.dataset.categoryAction;
      const changes = Object.fromEntries(FEATURES.filter((feature) => feature.group === activeTab)
        .map(({ key, defaultValue }) => [key, action === "defaults" ? defaultValue : action === "enable"]));
      controls.save(changes, action === "defaults" && document.querySelector('[aria-selected="true"]').textContent)
        .catch(showError);
    });
  }
})();
