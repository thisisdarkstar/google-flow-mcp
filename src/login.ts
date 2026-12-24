#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { ChromeManager } from "./chrome.js";

const config = loadConfig();
const chrome = new ChromeManager(config);

console.log(`Profile directory: ${config.profileDir}`);
console.log(`CDP endpoint:      ${config.cdpUrl}`);
console.log("Opening dedicated Chrome window for Google Flow...");

await chrome.launchChrome().catch(async (err) => {
  if (await chrome.isCdpUp()) return;
  throw err;
});

console.log(
  [
    "",
    "Done! In the Chrome window that opened:",
    "  1. Sign in to your Google account.",
    "  2. Open or create a Google Flow project (https://flow.google.com/).",
    "  3. Leave the Chrome window open while using the MCP server.",
    "",
  ].join("\n"),
);
