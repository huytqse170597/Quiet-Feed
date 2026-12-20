import { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output } from "../../vendor/mediabunny/mediabunny.min.mjs";

// Bound the combined inputs even when the CDN omits Content-Length.
const MAX_BYTES = 256 * 1024 * 1024;
const TOO_LARGE = "This video exceeds the 256 MiB input limit. Choose a smaller file with sound.";
let received = 0;
let lastUpdate = 0;
const sizes = {};

async function requestTrack(url, label) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) {
      self.postMessage({ status: `${label} request failed. Retrying once…` });
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
    try {
      const response = await fetch(url, {
        credentials: "omit", redirect: "follow", signal: AbortSignal.timeout(180000),
      });
      if (response.ok) return response;
      await response.body?.cancel().catch(() => {});
      if (response.status < 500 || attempt) throw new Error(`${label} request failed (HTTP ${response.status}).`);
    } catch (error) {
      if (error.name === "TimeoutError") throw new Error(`${label} download timed out.`);
      if (error.name !== "TypeError") throw error;
      if (attempt) throw new Error(`Could not reach the ${label.toLowerCase()} server. Check your connection.`);
    }
  }
}

async function fetchTrack(url, label) {
  const response = await requestTrack(url, label);
  if (!response.body) throw new Error(`Empty ${label.toLowerCase()} response.`);
  const reader = response.body.getReader();
  const chunks = [];
  try {
    sizes[label] = Number(response.headers.get("content-length")) || 0;
    if ((sizes.Video || 0) + (sizes.Audio || 0) > MAX_BYTES) throw new Error(TOO_LARGE);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_BYTES) throw new Error(TOO_LARGE);
      chunks.push(value);
      if (Date.now() - lastUpdate >= 200) {
        lastUpdate = Date.now();
        const total = sizes.Video && sizes.Audio ? sizes.Video + sizes.Audio : 0;
        self.postMessage({ received, total });
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (!chunks.length) throw new Error(`Empty ${label.toLowerCase()} response.`);
  return new Blob(chunks);
}

async function combine(video, audio) {
  const target = new BufferTarget();
  const output = new Output({ target, format: new Mp4OutputFormat() });
  // Copy the selected tracks into one MP4 without re-encoding or changing quality.
  const prepare = (blob, discard) => Conversion.init({
    input: new Input({ source: new BlobSource(blob), formats: [MP4] }),
    output, tracks: "primary", composable: true, copy: { mode: "forced" },
    [discard]: { discard: true }, showWarnings: false,
  });
  const picture = await prepare(video, "audio");
  const sound = await prepare(audio, "video");
  // Composable conversions may be valid even when every track was discarded.
  if (output.tracks.length !== 2) throw new Error("Missing media track");
  await output.start();
  await Promise.all([picture.execute(), sound.execute()]);
  await output.finalize();
  return target.buffer;
}

self.onmessage = async ({ data }) => {
  try {
    const [video, audio] = await Promise.all([fetchTrack(data.url, "Video"), fetchTrack(data.audioUrl, "Audio")]);
    self.postMessage({ status: "Combining video and audio locally…" });
    const buffer = await combine(video, audio).catch(() => {
      throw new Error("Could not combine these tracks. Choose SD/HD with sound instead.");
    });
    self.postMessage({ buffer }, [buffer]);
  } catch (error) { self.postMessage({ error: error.message || "Could not download the video." }); }
};
