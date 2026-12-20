(function initializeDownloadPage() {
  "use strict";
  QuietFeedUI.loadAndApplyTheme();
  document.getElementById("theme-toggle-mount").append(QuietFeedUI.createThemeToggle());
  const status = document.getElementById("status");
  const progress = document.getElementById("progress");
  const cancel = document.getElementById("cancel");
  const retry = document.getElementById("retry");
  const save = document.getElementById("save");
  let worker;
  let objectUrl;
  let job;
  let downloadId;
  let timeout;
  let attempt = 0;

  function stop() {
    clearTimeout(timeout);
    worker?.terminate();
    worker = null;
  }

  function release() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    save.removeAttribute("href");
  }

  function finish(state, heading, text) {
    stop();
    downloadId = undefined;
    document.body.dataset.state = state;
    document.querySelector("h1").textContent = heading;
    status.textContent = text;
    progress.hidden = true;
    cancel.hidden = true;
    retry.hidden = !job || !!objectUrl;
    save.hidden = !objectUrl;
  }

  window.addEventListener("pagehide", () => { stop(); release(); });
  cancel.addEventListener("click", () => {
    attempt++;
    if (downloadId !== undefined) chrome.downloads.cancel(downloadId).catch(() => {});
    release();
    finish("cancelled", "Download cancelled", "Try again or close this tab.");
  });
  retry.addEventListener("click", run);

  function checkState(id, state) {
    if (id !== downloadId || id === undefined) return;
    if (state === "complete") {
      finish("complete", "Video saved", "Your download is complete. You can close this tab.");
    } else if (state === "interrupted") {
      finish("error", "Download interrupted", "Use Save video again to retry without downloading the tracks again.");
    }
  }

  chrome.downloads.onChanged.addListener((delta) => checkState(delta.id, delta.state?.current));

  chrome.runtime.sendMessage({ type: "QFV_TAKE_JOB", token: location.hash.slice(1) }).then((response) => {
    if (!response?.ok || !response.job) throw new Error(response?.error || "Missing download session.");
    job = response.job;
    document.getElementById("filename").textContent = job.filename;
    history.replaceState(null, "", location.pathname);
    run();
  }).catch(fail);

  function fail(error) {
    const message = error.message || "Download failed.";
    const hint = objectUrl ? "Use Save video again to save the prepared file." :
      job ? "If the link expired, play the video again on Facebook." : "Start a new download from Facebook.";
    finish("error", "Couldn’t save video", `${message} ${hint}`);
  }

  async function saveMerged(buffer) {
    const current = attempt;
    try {
      objectUrl = URL.createObjectURL(new Blob([buffer], { type: "video/mp4" }));
      save.href = objectUrl;
      save.download = job.filename;
      status.textContent = "Saving video…";
      const response = await chrome.runtime.sendMessage({ type: "QFV_SAVE_MERGED", url: objectUrl, filename: job.filename });
      if (!response?.ok || !Number.isInteger(response.downloadId)) throw new Error(response?.error || "Download failed.");
      if (current !== attempt) {
        await chrome.downloads.cancel(response.downloadId);
        return;
      }
      downloadId = response.downloadId;
      // A small blob can finish before the background worker replies.
      const [item] = await chrome.downloads.search({ id: downloadId });
      if (current === attempt && item) checkState(item.id, item.state);
    } catch (error) {
      if (current === attempt && !cancel.hidden) fail(error);
    }
  }

  function run() {
    attempt++;
    document.body.dataset.state = "working";
    document.querySelector("h1").textContent = "Preparing your video";
    cancel.hidden = false;
    retry.hidden = true;
    save.hidden = true;
    progress.hidden = false;
    progress.removeAttribute("value");
    status.textContent = "Fetching video and audio…";
    try {
      const active = new Worker("merge-worker.js", { type: "module" });
      worker = active;
      timeout = setTimeout(() => fail(new Error("Video processing timed out.")), 300000);
      active.onerror = () => {
        if (worker === active) fail(new Error("Could not start the local video processor."));
      };
      active.onmessage = ({ data }) => {
        if (worker !== active) return;
        if (data.error) { fail(new Error(data.error)); return; }
        if (data.received) {
          const mib = (bytes) => (bytes / (1024 * 1024)).toFixed(1);
          const total = data.total ? ` of ${mib(data.total)}` : "";
          status.textContent = `Downloaded ${mib(data.received)}${total} MiB`;
          if (data.total) {
            progress.max = data.total;
            progress.value = data.received;
          }
        }
        if (data.status) {
          progress.removeAttribute("value");
          status.textContent = data.status;
        }
        if (data.buffer) {
          stop();
          saveMerged(data.buffer);
        }
      };
      active.postMessage(job);
    } catch (error) { fail(error); }
  }
})();
