# Quiet Feed 2.2.0 verification

## Desktop Facebook

Checked a signed-in Vietnamese Facebook feed in Edge on Windows. The desktop layout included positioned feed rows without an article or feed landmark. Author names used an h4 heading. Both timestamps and sponsored labels could resolve through a chain of 12 local SVG references.

Two sponsored feed posts were hidden by component filtering. A sponsored right-column section was hidden by the DOM filter. Ordinary posts remained visible. The final preview controls on three visible Reels tiles sat 8 CSS pixels from the left edge with about 106 pixels of clearance from Facebook’s menu. Clicking a control kept the feed open and showed SD, HD, 360p, 720p and audio choices. Escape closed the menu.

No personal media was saved and no messages were sent. The live Reels setting was left off. The enabled filter was tested on local copies of the layout built with synthetic content. Login state, feed content and media URLs are absent from the test fixtures. Facebook rolls out different layouts, so this check covers a single observed variant.

## Automated coverage

Local environment used Windows x64, Node 24.22.3, Playwright 1.66.1 and Chromium 161.0.8219.4. Browser fixtures use isolated profiles. GitHub Actions is configured separately.

The checks below passed locally, including a second run from a clean checkout with `npm ci`. The resulting 36-file ZIP was identical across LF and Windows checkouts. The 299,599-byte archive has SHA-256 digest `1293e45cabca75a290a1d5c067df8602846a6b249f594e2a676705f331983715`.

| Check | Coverage |
| --- | --- |
| `npm run lint` and `npm test` | Scripts, rule classification, Relay data, settings, storage errors, privacy hooks, themes, download jobs and message validation |
| `npm run build` | Version consistency, local HTML dependencies, vendored module digest, ZIP round trip and unpacked output |
| `npm run test:extension` | Packaged Manifest V3 in Chromium, real extension storage, session reveal, navigation, pause expiry, keyboard controls, backup import and export, Reels link hit testing |
| React and DOM fixtures in the same suite | React 19.3.1, draft preservation, delayed and circular SVG references, lazy grids, reused posts, hidden video playback |
| `npm run test:styles` | Real 380 × 488 popup, all four tabs, light and dark modes, contrast and overflow checks, narrow layouts down to 320 px, delayed video metadata, keyboard dismissal |
| `npm run test:video-media` | Save a synthetic MP4 through the packaged worker. Verify H.264, AAC, 60 frames and two seconds using ffprobe. Exercise HTTP 503, missing audio, cancellation, retry and HTTP 403 |

Private messaging behavior was checked with local fixtures only. The tests cannot establish whether a particular Messenger rollout will suppress every receipt. The minimum Chromium version declared in the manifest was not independently tested.

## Local benchmark

Run `npm run benchmark` with revision `b8017ec` available locally to compare against 2.1.0. In a shallow clone the script measures only the current code. The fixture uses 84 posts in seven batches of 12 at 1280 × 900. Half are ads and ordinary posts intentionally mention “Sponsored”. It exercises both text and SVG labels. No React hooks or live network requests participate.

| Metric | 2.1.0 | 2.2.0 |
| --- | ---: | ---: |
| Ads hidden | 21 / 42 | 42 / 42 |
| Ordinary posts hidden | 21 / 42 | 0 / 42 |
| First batch | 4,017.80 ms | 75.00 ms |
| Median of six scroll batches | 230.40 ms | 76.65 ms |
| Script time across seven batches | 6.91 ms | 7.53 ms |
| Script time for 5,000 unrelated text changes | 1.80 ms | 1.12 ms |

These timings are from one local run. Wall time includes scheduling. Starting DOM filtering immediately avoids the previous four-second wait for hooks. The script-time measurement includes the fixture and grew slightly during batch processing. These results do not predict page load time on Facebook.

## Implementation references

- [Meta’s Feed update](https://about.fb.com/news/2025/12/making-it-easier-to-create-discover-and-share-content-on-facebook/) gives product context. Actual Edge observations determined the selectors. [uAssets](https://github.com/uBlockOrigin/uAssetsCDN/blob/main/filters/quick-fixes.txt) and [community Facebook filters](https://github.com/SysAdminDoc/facebook-ublock-filters) informed the review of labels and layout changes.
- [Relay store utilities](https://github.com/meta/relay/blob/main/packages/relay-runtime/store/RelayStoreUtils.js) informed record and link handling. [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) and [session storage](https://developer.chrome.com/docs/extensions/reference/api/storage#storage_areas) informed the boundary between page integration, private rules and temporary download jobs. The extension exposes only reveal keys to the content script through a validated message.
- The [yt-dlp Facebook extractor](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/facebook.py) served as a reference for progressive and DASH formats. No extractor or filter list was imported.
- [Mediabunny conversion](https://mediabunny.dev/guide/converting-media-files) provides local MP4 track copying without re-encoding. The bundled upstream module is 767,157 bytes. The previous JavaScript and WebAssembly pair totaled 2,860,701 bytes. The [notice](../vendor/mediabunny/NOTICE.txt) and [license](../vendor/mediabunny/LICENSE) ship with the package.
- [Playwright extension testing](https://playwright.dev/docs/chrome-extensions) informed the persistent Chromium profile used to test the actual unpacked build.
