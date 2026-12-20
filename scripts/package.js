"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { zipSync, unzipSync } = require("fflate");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const manifest = require("../manifest.json");
assert.equal(manifest.version, require("../package.json").version);
const files = ["manifest.json", ...new Set(Object.values(manifest.icons)),
  manifest.background.service_worker,
  ...manifest.content_scripts.flatMap(({ js, css = [] }) => [...js, ...css]),
  "src/video-background.js", "src/shared/theme.css", "src/shared/ui-components.js",
  ...["popup", "options", "download"].flatMap((name) =>
    ["html", "css", "js"].map((ext) => "src/" + name + "/" + name + "." + ext)),
  "src/download/merge-worker.js", "vendor/mediabunny/mediabunny.min.mjs",
  "vendor/mediabunny/NOTICE.txt", "vendor/mediabunny/LICENSE",
];
const input = Object.fromEntries([...new Set(files)].sort().map((file) => {
  const bytes = fs.readFileSync(path.join(root, file));
  // Keep binary assets and upstream copies byte-for-byte. Git's checkout
  // line endings should not change the checksum of the package.
  if (/\.(?:html|css|js|json|txt)$/.test(file)) return [file, Buffer.from(bytes.toString().replaceAll("\r\n", "\n"))];
  return [file, bytes];
}));
const notice = input["vendor/mediabunny/NOTICE.txt"].toString();
const moduleHash = createHash("sha256").update(input["vendor/mediabunny/mediabunny.min.mjs"]).digest("hex");
assert.ok(notice.includes(moduleHash), "Mediabunny bundle does not match its notice");
for (const [file, bytes] of Object.entries(input)) {
  if (!file.endsWith(".html")) continue;
  for (const [, ref] of bytes.toString().matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (ref.startsWith("#")) continue;
    assert.ok(input[path.posix.join(path.posix.dirname(file), ref)], "Missing package resource " + ref);
  }
}
const zip = zipSync(input, { level: 9, mtime: new Date(2020, 0, 1) });
const restored = unzipSync(zip);
const out = path.join(root, "dist");
const name = "quiet-feed-" + manifest.version;
for (const [file, bytes] of Object.entries(input)) {
  assert.ok(bytes.equals(restored[file]));
  const target = path.join(out, name, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, restored[file]);
}
fs.writeFileSync(path.join(out, name + ".zip"), zip);
const hash = createHash("sha256").update(zip).digest("hex");
fs.writeFileSync(path.join(out, name + ".zip.sha256"), hash + "  " + name + ".zip\n");
console.log(name, Object.keys(restored).length, "files,", zip.length, "bytes, SHA-256", hash);
