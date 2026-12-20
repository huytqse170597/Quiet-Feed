(async function runPopupBrowserTests() {
  "use strict";

  const results = [];
  const wait = (milliseconds = 0) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const waitFor = async (predicate, message, timeout = 1500) => {
    const deadline = Date.now() + timeout;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error(message);
      await wait(20);
    }
  };
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
    results.push(message);
  };

  try {
    const feedFeatureCount = QuietFeed.FEATURES.filter((feature) => feature.group === "feed").length;
    await waitFor(() => document.querySelectorAll("#feature-list .feature-row").length === feedFeatureCount, "Feed tab did not render");
    check(document.querySelectorAll("#feature-list .feature-row").length === feedFeatureCount, "Feed tab shows all feed settings");
    const infoButton = document.querySelector(".feature-info");
    const tooltip = infoButton.querySelector(".feature-tooltip");
    check(getComputedStyle(tooltip).visibility === "hidden", "Descriptions stay hidden by default");
    infoButton.focus();
    await waitFor(() => getComputedStyle(tooltip).visibility === "visible", "Tooltip did not open on focus");
    check(getComputedStyle(tooltip).visibility === "visible", "Description tooltip opens on focus");
    const initialChecked = document.querySelector('#feature-list input').checked;
    infoButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wait(60);
    check(document.querySelector('#feature-list input').checked === initialChecked,
      "Using an info button does not toggle its feature");
    await waitFor(
      () => document.querySelector("#filter-health-label").textContent === "Advanced filters active",
      "Filter health did not render",
    );
    check(document.querySelector("#filter-health-label").textContent === "Advanced filters active", "Filter health renders");

    document.querySelector("#tab-distractions").click();
    await waitFor(() => document.querySelectorAll("#feature-list .feature-row").length === 5, "Distractions tab did not render");
    check(document.querySelectorAll("#feature-list .feature-row").length === 5, "Distractions tab shows all settings");
    check(window.__quietFeedTest.store.quietFeedPopupTab === "distractions", "Selected tab is remembered");

    document.querySelector("#tab-privacy").click();
    check(document.querySelectorAll("#feature-list .feature-row").length === 3, "Privacy tab shows all three controls");
    check([...document.querySelectorAll("#feature-list input")].every((input) => !input.checked), "Privacy controls default to disabled");
    check(!document.querySelector("#privacy-note").hidden, "Privacy limitations are visible");
    document.querySelector("#pause-filters").click();
    await waitFor(() => document.querySelector("#pause-filters").dataset.paused === "true", "Could not pause");
    check(document.querySelector("#pause-filters").textContent.includes("Resume"), "Pause offers immediate resume");
    document.querySelector("#pause-filters").click();
    await waitFor(() => window.__quietFeedTest.store.quietFeedPausedUntil === 0, "Could not resume");
    check(document.querySelector("#filter-panel").getAttribute("aria-labelledby") === "tab-privacy", "Privacy panel has the selected tab label");
    document.querySelector("#feature-hideReadReceipts").click();
    await waitFor(() => window.__quietFeedTest.settings.hideReadReceipts === true, "Privacy toggle did not save");
    await waitFor(() => !document.querySelector("#feature-hideReadReceipts").disabled, "Privacy save did not finish");
    check(window.__quietFeedTest.settings.removeReels, "Privacy toggle preserves feed settings");
    check(!document.querySelector("#reload-privacy").hidden, "The privacy reload stays available");
    document.querySelector('[data-category-action="defaults"]').click();
    await waitFor(() => document.querySelector("#suggested-confirm").open, "Reset needs confirmation");
    document.querySelector('#suggested-confirm [value="confirm"]').click();
    await waitFor(() => window.__quietFeedTest.settings.hideReadReceipts === false, "Privacy defaults did not reset");
    await waitFor(() => !document.querySelector("#feature-hideReadReceipts").disabled, "Privacy defaults save did not finish");
    check(window.__quietFeedTest.settings.removeReels, "Privacy defaults preserve feed settings");

    document.querySelector("#tab-feed").click();
    const suggested = document.querySelector("#feature-removeSuggested");
    suggested.click();
    await waitFor(() => document.querySelector("#suggested-confirm").open, "Confirmation dialog did not open");
    check(document.querySelector("#suggested-confirm").open, "Suggested-content dialog opens");
    document.querySelector('#suggested-confirm [value="cancel"]').click();
    await waitFor(() => !document.querySelector("#suggested-confirm").open, "Confirmation dialog did not close");
    await waitFor(() => !document.querySelector("#feature-removeSuggested").checked, "Canceled setting did not reset");
    check(!document.querySelector("#feature-removeSuggested").checked, "Cancel preserves disabled setting");

    document.querySelector("#feature-removeSuggested").click();
    await waitFor(() => document.querySelector("#suggested-confirm").open, "Confirmation dialog did not reopen");
    document.querySelector('#suggested-confirm [value="confirm"]').click();
    await waitFor(() => document.querySelector("#feature-removeSuggested").checked, "Confirmed setting did not save");
    await waitFor(() => window.__quietFeedTest.settings.removeSuggested, "Change did not persist");
    const disable = document.querySelector('[data-category-action="disable"]');
    await waitFor(() => !disable.disabled, "Category actions did not unlock");
    window.__quietFeedTest.rejectBatchUpdates = true;
    disable.click();
    await waitFor(() => document.querySelector("#toast").dataset.error === "true", "Failed save not shown");
    check(window.__quietFeedTest.settings.removeReels, "Failed batch does not partially update switches");
    window.__quietFeedTest.rejectBatchUpdates = false;
    disable.click();
    await waitFor(() => [...document.querySelectorAll("#feature-list input")].every((input) => !input.checked),
      "Batch disable did not finish");
    check(window.__quietFeedTest.messages.some((message) => message.type === "QF_SET_FEATURES"),
      "Category action uses batch update");
    check(window.__quietFeedTest.settings.showIndicator, "Feed bulk action leaves tools unchanged");
    document.querySelector("#tab-behavior").click();
    check(document.querySelectorAll("#feature-list .feature-row").length === 3, "Tools tab shows all controls");
    document.querySelector("#tab-feed").click();

    const firstRow = document.querySelector("#feature-list .feature-row");
    firstRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await waitFor(() => document.querySelector("#feature-list input").disabled, "Saving state did not disable toggle");
    check(document.querySelector("#feature-list input").disabled, "Toggle locks while saving");
    await waitFor(() => !document.querySelector("#feature-list input").disabled, "Saving state did not clear");

    document.documentElement.dataset.testStatus = "passed";
  } catch (error) {
    results.push(error?.stack || String(error));
    document.documentElement.dataset.testStatus = "failed";
  }

  const output = document.createElement("pre");
  output.id = "browser-test-results";
  output.textContent = `${document.documentElement.dataset.testStatus.toUpperCase()}\n${results.join("\n")}`;
  Object.assign(output.style, {
    position: "fixed",
    inset: "8px",
    zIndex: 10000,
    overflow: "auto",
    padding: "16px",
    border: "2px solid",
    borderColor: document.documentElement.dataset.testStatus === "passed" ? "#55c982" : "#ff5c5c",
    borderRadius: "12px",
    background: "#080808",
    color: "#fff",
    font: "13px/1.5 monospace",
  });
  document.body.append(output);
})();
