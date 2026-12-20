import globals from "globals";
import { readFileSync } from "node:fs";

const { rules } = JSON.parse(readFileSync(new URL(".eslintrc.json", import.meta.url)));
const extension = {
  ...globals.browser, ...globals.webextensions, module: "readonly",
  QuietFeed: "readonly", QuietFeedRules: "readonly", QuietFeedUI: "readonly",
  QuietFeedVideo: "readonly", QuietFeedDownloads: "readonly",
};

export default [
  { rules },
  { files: ["src/**/*.js"], languageOptions: { globals: extension } },
  { files: ["src/*background.js"], languageOptions: { globals: globals.serviceworker } },
  { files: ["tests/**/*.js", "scripts/**/*.js"], languageOptions: { globals: { ...extension, ...globals.node } } },
];
