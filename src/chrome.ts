import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { FLOW_HOST_RE, FLOW_URL, type RuntimeConfig } from "./config.js";
import { findChromeExecutable } from "./platform.js";

/**
 * Flow's controls are located by their English accessible names ("Start generation", "Download", etc.),
 * so adding `hl=en` keeps automation reliable regardless of the user's Google account language.
 */
export function inEnglish(url: string): string {
  const u = new URL(url);
  u.searchParams.set("hl", "en");
  return u.toString();
}

export class ChromeManager {
  private browser: Browser | null = null;

  constructor(private readonly config: RuntimeConfig) {}

  async isCdpUp(): Promise<boolean> {
    try {
      const res = await fetch(`${this.config.cdpUrl}/json/version`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async launchChrome(): Promise<void> {
    const chromePath = findChromeExecutable(this.config.chromeExecutable);
    mkdirSync(this.config.profileDir, { recursive: true });
    const child = spawn(
      chromePath,
      [
        `--user-data-dir=${this.config.profileDir}`,
        `--remote-debugging-port=${this.config.cdpPort}`,
        "--no-first-run",
        "--no-default-browser-check",
        inEnglish(FLOW_URL),
      ],
      { detached: true, stdio: "ignore", windowsHide: false },
    );
    child.unref();
    for (let i = 0; i < 40; i++) {
      if (await this.isCdpUp()) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(
      `Chrome started but CDP endpoint ${this.config.cdpUrl} did not respond within 20 seconds.`,
    );
  }

  async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;
    if (!(await this.isCdpUp())) {
      await this.launchChrome();
    }
    try {
      this.browser = await chromium.connectOverCDP(this.config.cdpUrl);
    } catch (err) {
      // On macOS, Chrome can keep running with zero windows after the last tab closes.
      if (!/context management is not supported/i.test(String(err))) throw err;
      await fetch(`${this.config.cdpUrl}/json/new?${inEnglish(FLOW_URL)}`, { method: "PUT" }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 2500));
      this.browser = await chromium.connectOverCDP(this.config.cdpUrl);
    }
    return this.browser;
  }

  async getFlowPage(): Promise<Page> {
    const b = await this.getBrowser();
    const context = b.contexts()[0];
    if (!context) {
      throw new Error("Chrome has no open browser context. Restart the Flow Chrome window or run `npm run login`.");
    }
    const filter = this.config.tabFilter;
    const existing = context
      .pages()
      .find((p) => FLOW_HOST_RE.test(p.url()) && (!filter || p.url().includes(filter)));

    if (filter && !existing) {
      throw new Error(`No Flow tab whose URL contains "${filter}" (FLOW_MCP_TAB).`);
    }
    if (existing) {
      await this.ensureEnglish(existing);
      return existing;
    }
    const page = await context.newPage();
    await page.goto(inEnglish(FLOW_URL), { waitUntil: "domcontentloaded" });
    await this.ensureEnglish(page);
    return page;
  }

  async ensureEnglish(page: Page): Promise<void> {
    if (!/^https:\/\/flow\.google\.com\//.test(page.url())) return;
    const readLang = () => page.evaluate(() => document.documentElement.lang).catch(() => "");
    const current = await readLang();
    if (!current || /^en\b/i.test(current)) return;

    await page.goto(inEnglish(page.url()), { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.documentElement.lang, null, { timeout: 15_000 }).catch(() => {});
    const after = await readLang();
    if (after && !/^en\b/i.test(after)) {
      throw new Error(
        `Flow is displaying in "${after}" and did not switch to English. Add ?hl=en to the Flow URL or set your Google account language to English.`,
      );
    }
  }

  async close(): Promise<void> {
    if (this.browser) {
      // Disconnect Playwright CDP handle without killing the user's Chrome window.
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }
}
