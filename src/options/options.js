(function initializeOptions() {
  "use strict";
  const { validateBackup, validateCustomRule, sanitizeCustomRules, sanitizeLogEntries } = QuietFeed;
  const { createThemeToggle, loadAndApplyTheme, initSettings, bindAction, request,
    confirmAction, showError, notify } = QuietFeedUI;
  const input = document.querySelector("#new-rule-input");
  const ruleError = document.querySelector("#rule-error");
  const ruleWarnings = document.querySelectorAll(".rule-warning");
  const links = [...document.querySelectorAll("nav a")];
  const sections = links.map((link) => document.querySelector(link.hash));
  function markSection() {
    const index = Math.max(0, sections.findLastIndex((section) => section.getBoundingClientRect().top <= 126));
    const active = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2 ? links.at(-1) : links[index];
    for (const link of links) {
      if (link === active) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    }
  }
  document.addEventListener("scroll", markSection, { passive: true });
  window.addEventListener("resize", markSection);
  loadAndApplyTheme();
  document.querySelector("#theme-toggle-mount").append(createThemeToggle());
  initSettings((render) => {
    render("#feed-features", "feed");
    render("#distraction-features", "distractions");
    render("#privacy-features", "privacy");
    render("#behavior-features", "behavior");
    markSection();
  }, (stored) => {
    if ("quietFeedCustomRules" in stored) renderCustomRules(stored.quietFeedCustomRules);
    if ("quietFeedLog" in stored) renderFilterLog(sanitizeLogEntries(stored.quietFeedLog));
  });
  renderCustomRules([]);
  renderFilterLog([]);

  bindAction("#reset-stats", async () => {
    if (!await confirmAction("Reset counters?", "All four counters will return to zero. Your activity log will stay intact.", "Reset counters")) return;
    await request("QF_RESET_STATS");
    notify("Counters reset.");
  });
  bindAction("#reset-settings", async () => {
    if (!await confirmAction("Restore default switches?", "This resets feed, tools and privacy switches. Your theme, rules and counters will stay intact.", "Restore defaults")) return;
    await request("QF_RESET_SETTINGS");
    notify("Default switches restored.");
  });
  bindAction("#clear-log", async () => {
    if (!await confirmAction("Clear activity?", "This removes all saved matches from this device. Counters will stay intact.", "Clear log")) return;
    await request("QF_CLEAR_LOG");
    notify("Activity cleared.");
  });
  bindAction("#export-settings", async () => {
    const { settings, stats, customRules } = await request("QF_GET_STATE");
    const payload = JSON.stringify({ version: 2, settings, stats, customRules }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "quiet-feed-settings.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  });
  document.querySelector("#import-settings").addEventListener("change", async (event) => {
    const [file] = event.target.files;
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 512 * 1024) throw new Error("Choose a Quiet Feed backup under 512 KB.");
      const raw = await file.text();
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch { throw new Error("That file is not a valid Quiet Feed backup."); }
      const value = validateBackup(parsed);
      const warning = value.settings.removeSuggested ? " Suggested content will be hidden." : "";
      const rules = value.version === 2
        ? "It also replaces all saved custom filters, including any skipped filters."
        : "Your saved custom filters will stay intact.";
      if (!await confirmAction("Import settings?", "This replaces your switches and counters. " + rules + warning, "Import")) return;
      await request("QF_IMPORT_STATE", { value });
      notify("Backup restored.");
    } catch (error) { showError(error); }
  });

  function emptyState(message) {
    const text = document.createElement("p");
    text.className = "empty-state";
    text.textContent = message;
    return text;
  }

  function renderCustomRules(stored) {
    const rules = sanitizeCustomRules(stored);
    const skipped = Array.isArray(stored) ? stored.length - rules.length : 0;
    for (const notice of ruleWarnings) {
      notice.hidden = !skipped;
      notice.textContent = skipped ? "Quiet Feed skipped " + skipped + (skipped === 1 ? " saved filter" : " saved filters") +
        " due to duplicates, unsupported patterns or rule limits. Skipped filters stay on this device and are excluded from exports." : "";
    }
    const list = document.querySelector("#custom-rules-list");
    if (!rules.length) return list.replaceChildren(emptyState(skipped ? "No active custom filters." : "No custom filters yet."));
    list.replaceChildren(...rules.map((rule) => {
      const row = document.createElement("div");
      row.className = "custom-rule-row";
      const label = document.createElement("span");
      label.className = "custom-rule-label";
      label.textContent = rule.type === "regex" ? "/" + rule.pattern + "/" : rule.pattern;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button button--text custom-rule-remove";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", "Remove " + label.textContent);
      remove.addEventListener("click", async () => {
        if (!await confirmAction("Remove this filter?", label.textContent, "Remove")) return;
        try {
          await request("QF_REMOVE_RULE", { rule });
          input.focus();
        } catch (error) { showError(error); }
      });
      row.append(label, remove);
      return row;
    }));
  }

  input.addEventListener("input", () => {
    ruleError.hidden = true;
    input.removeAttribute("aria-invalid");
  });
  document.querySelector("#add-rule-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const raw = input.value.trim();
    const submit = event.target.querySelector("button");
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const pattern = raw.match(/^\/(.*)\/$/);
      const rule = validateCustomRule(pattern ? { type: "regex", pattern: pattern[1] } : { type: "keyword", pattern: raw });
      await request("QF_ADD_RULE", { rule });
      if (input.value.trim() === raw) input.value = "";
      ruleError.hidden = true;
      input.removeAttribute("aria-invalid");
    } catch (error) {
      ruleError.textContent = error.message;
      ruleError.hidden = false;
      input.setAttribute("aria-invalid", "true");
    } finally {
      submit.disabled = false;
      input.focus();
    }
  });

  function renderFilterLog(entries) {
    const list = document.querySelector("#filter-log");
    if (!entries.length) return list.replaceChildren(emptyState("Hidden posts will appear here."));
    const fragment = document.createDocumentFragment();
    for (const entry of entries.reverse()) {
      const row = document.createElement("div");
      row.className = "filter-log-row";
      const time = document.createElement("time");
      const date = new Date(entry.ts);
      time.className = "filter-log-time";
      time.dateTime = date.toISOString();
      time.title = date.toLocaleString();
      time.textContent = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const badge = document.createElement("span");
      badge.className = "filter-log-badge filter-log-badge--" + entry.category;
      badge.textContent = entry.category;
      const text = document.createElement(entry.url ? "a" : "span");
      text.className = "filter-log-text";
      if (entry.url) {
        text.href = entry.url;
        text.target = "_blank";
        text.rel = "noopener noreferrer";
      }
      text.textContent = [entry.author, entry.text].filter(Boolean).join(" · ") || "Hidden post";
      text.title = text.textContent;
      row.append(time, badge, text);
      fragment.append(row);
    }
    list.replaceChildren(fragment);
  }
})();
