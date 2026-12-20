(function initializeQuietFeedVideo(global) {
  "use strict";

  function isMediaUrl(value) {
    if (typeof value !== "string" || value.length > 16384 || /[\u0000-\u0020\u007f\\]/.test(value)) return false;
    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      return url.protocol === "https:" && !url.username && !url.password &&
        (!url.port || url.port === "443") &&
        (host === "fbcdn.net" || host.endsWith(".fbcdn.net") ||
          host === "facebook.com" || host.endsWith(".facebook.com"));
    } catch {
      return false;
    }
  }

  function sanitizeDownload(value) {
    if (!value || typeof value !== "object" || !isMediaUrl(value.url)) {
      throw new Error("Invalid Facebook media URL");
    }
    let filename = typeof value.filename === "string" ? value.filename : "facebook-video.mp4";
    filename = filename.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/g, "_")
      .replace(/\.{2,}/g, "_").replace(/^[. ]+|[. ]+$/g, "");
    const extension = /\.m4a$/i.test(filename) ? ".m4a" : ".mp4";
    let stem = filename.replace(/\.(mp4|m4a)$/i, "").replace(/[. ]+$/g, "");
    if (!stem) stem = "facebook-video";
    if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(stem)) stem = `_${stem}`;
    stem = stem.slice(0, 170).replace(/[\ud800-\udbff]$/, "").replace(/[. ]+$/g, "");
    return { url: new URL(value.url).href, filename: `${stem}${extension}` };
  }

  function readSources(videoId, finder) {
    const id = typeof videoId === "string" || typeof videoId === "number" ? String(videoId) : "";
    const result = { id, title: "Facebook video", sources: [], manifest: "" };
    if (!id || typeof finder !== "function") return result;
    const read = (recordId, field, variables) => {
      try { return finder(recordId, field, variables); } catch { return undefined; }
    };
    if (read(id, "is_live_streaming") === true || read(id, "is_live") === true) return result;
    for (const field of ["^owner.name", "^creation_story.^^actors[0].name"]) {
      const author = read(id, field);
      if (typeof author === "string" && author.trim()) {
        result.author = author.trim().slice(0, 150);
        break;
      }
    }
    for (const field of ["^title.text", "name", "^savable_description.text", "^creation_story.^message.text"]) {
      const title = read(id, field);
      if (typeof title === "string" && title.trim()) {
        result.title = title.trim().slice(0, 300);
        break;
      }
    }
    const seen = new Set();
    const add = (url, label) => {
      if (!isMediaUrl(url) || seen.has(url) || /\.(mpd|m3u8)(?:[?#]|$)/i.test(url)) return false;
      seen.add(url);
      result.sources.push({ url, label, kind: "video", withSound: true });
      return true;
    };
    // Some Relay responses retain their GraphQL fragment aliases. A generic
    // playable_url may also be returned for HD even though it is the SD URL.
    const legacy = (field, args) => read(id, field, args) ?? read(id, "^videoDeliveryLegacyFields." + field, args);
    if (!add(legacy("playable_url"), "SD")) add(legacy("browser_native_sd_url"), "SD");
    if (!add(legacy("playable_url{$1}", { $1: { quality: "HD" } }), "HD") &&
        !add(legacy("playable_url_quality_hd"), "HD")) add(legacy("browser_native_hd_url"), "HD");
    // These Relay fields mirror the player's requested MPEG-DASH and progressive delivery records.
    const deliveryVariables = { $1: { video_delivery_request: {
      dash_manifest_requests: [{}], dash_manifest_url_requests: [{}],
      hls_playlist_url_requests: [{}], progressive_url_requests: [{ quality: "SD" }, { quality: "HD" }],
    } } };
    const delivery = (field) => read(id, "^video_delivery_response{$1}." + field, deliveryVariables) ??
      read(id, "^videoDeliveryResponseFragment.^videoDeliveryResponseResult." + field);
    const playlist = legacy("playlist{$1}", { $1: { scrubbing_preference: "MPEG_DASH" } });
    for (let xml of [playlist, delivery("^^dash_manifests[0].manifest_xml"), legacy("dash_manifest"), legacy("dash_manifest_xml_string")]) {
      if (typeof xml !== "string" || xml.length > 2000000) continue;
      if (/^\s*%3c/i.test(xml)) {
        try { xml = decodeURIComponent(xml.replace(/\+/g, " ")); } catch { continue; }
      }
      if (/^\s*</.test(xml)) { result.manifest = xml; break; }
    }
    const progressive = delivery("^^progressive_urls.*");
    if (Array.isArray(progressive)) {
      progressive.slice(0, 50).forEach((entry) => {
        let recordId;
        try { recordId = typeof entry?.getDataID === "function" ? entry.getDataID() : entry?.__id; } catch { return; }
        const quality = (recordId && read(recordId, "^metadata.quality")) || entry?.metadata?.quality;
        const url = (recordId && read(recordId, "progressive_url")) || entry?.progressive_url;
        if (typeof quality === "string" && /^(SD|HD|\d{3,4}p)$/i.test(quality)) {
          add(url, /^\d/.test(quality) ? quality.toLowerCase() : quality.toUpperCase());
        }
      });
    }
    return result;
  }

  const api = Object.freeze({ isMediaUrl, sanitizeDownload, readSources });
  global.QuietFeedVideo = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
