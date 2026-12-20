(function initializeVideoHooks() {
  "use strict";

  // Register before Facebook defines these modules, using Quiet Feed's runtime.
  const suffix = ".react|quiet-feed-video";
  const targets = {
    VideoPlayerRelay: (props) => idOf(props?.video) || props?.videoId,
    FBReelsMediaHeaderOwnerInfo: (props) =>
      idOf(find(props?.storyData, "^video")) ||
      idOf(find(props?.storyData, "^short_form_video_context.^playback_video")) ||
      find(props?.storyData?.__id, "^video.id"),
    CometVideoUnificationUFIReactActionRenderer: (props) =>
      idOf(find(props?.renderer, "^video")) ||
      idOf(find(props?.renderer, "^short_form_video_context{$1}.^video", {
        $1: { location: "fb_shorts_video_deep_dive" },
      })) || idOf(find(props?.renderer, "^short_form_video_context.^playback_video")) ||
      idOf(find(props?.renderer, "^story.^video")),
  };

  function idOf(record) {
    return record && typeof record === "object" ? record.__id || record.id : record;
  }

  function find(id, path, args) {
    try { return id ? window.___sf(id, path, args) : undefined; } catch { return undefined; }
  }

  for (const [name, getId] of Object.entries(targets)) {
    if (!window.___pt || !window.___km) break;
    window.___pt(name + suffix);
    window.___km(name + suffix, (payload) => {
      try {
        if (!payload.lastCmp) return payload.lastCmp;
        const id = getId(payload.payload);
        if (!id || find(id, "is_live_streaming") || find(id, "is_live") === true) return payload.lastCmp;
        const react = payload.react || window.require("react");
        const marker = { "data-qf-video-id": String(id), hidden: true,
          "data-qf-video-role": name === "VideoPlayerRelay" ? "player" : "metadata",
        };
        if (react.createElement) {
          return react.createElement(react.Fragment, null, react.createElement("span", marker), payload.lastCmp);
        }
        return react.jsx(react.Fragment, { children: [react.jsx("span", marker, "qf-video"), payload.lastCmp] });
      } catch { return payload.lastCmp; }
    });
  }

  window.addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.source !== "quiet-feed-video-ui" ||
        message.type !== "QFV_SOURCES" || typeof message.requestId !== "string" ||
        typeof message.id !== "string" || message.id.length > 200) return;
    const result = QuietFeedVideo.readSources(message.id, find);
    window.postMessage({ source: "quiet-feed-video-page", requestId: message.requestId, result }, location.origin);
  });
})();
