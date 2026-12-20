"use strict";
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";
module.exports = process.env.QF_CHROME_PATH || require("playwright").chromium.executablePath();
