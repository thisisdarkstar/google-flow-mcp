import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Locate the user's installed Google Chrome executable across Windows, macOS, and Linux.
 */
export function findChromeExecutable(override?: string): string {
  const candidates = [
    override,
    process.env.FLOW_MCP_CHROME,
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    // Linux
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/opt/google/chrome/chrome",
    // Windows
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe") : undefined,
  ].filter((p): p is string => Boolean(p));

  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      "Google Chrome not found. Install Google Chrome or set FLOW_MCP_CHROME to your Chrome executable path.",
    );
  }
  return found;
}

/**
 * Check whether ffmpeg is available on PATH (optional — used for frame extraction, video assembly, and contact sheets).
 */
export function findFfmpeg(): string | null {
  const cmd = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(cmd, ["ffmpeg"], { encoding: "utf8", windowsHide: true });
  if (res.status === 0 && res.stdout) {
    const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && existsSync(first)) return first;
  }
  return null;
}

/**
 * Extract a ZIP archive using the platform's built-in tools (PowerShell Expand-Archive on Windows, unzip on Unix).
 */
export function extractZipArchive(zipPath: string, destDir: string): void {
  if (process.platform === "win32") {
    const res = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`],
      { encoding: "utf8", windowsHide: true },
    );
    if (res.status !== 0) {
      throw new Error(`Failed to extract zip archive: ${res.stderr || res.stdout}`);
    }
    return;
  }
  const res = spawnSync("unzip", ["-o", zipPath, "-d", destDir], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`Failed to extract zip archive: ${res.stderr || res.stdout}`);
  }
}

/**
 * Sanitize a string into a safe filename segment.
 */
export function sanitizeFileStem(input: string, fallback = "item"): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}
