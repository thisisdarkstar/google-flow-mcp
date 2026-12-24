import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { ChromeManager, inEnglish } from "./chrome.js";
import { FLOW_PROJECT_RE, type RuntimeConfig } from "./config.js";
import { extractLastFrame } from "./media.js";
import { extractZipArchive, sanitizeFileStem } from "./platform.js";
import {
  assertAccountActive,
  detectSafetySignal,
  getAccountCooldown,
  tripAccountCooldown,
} from "./safety/circuit-breaker.js";
import { assertWithinBudget, recordCreditSpend } from "./safety/ledger.js";
import { attachPassiveRpcObserver, FLOW_RPC_CATALOG, VIDEO_GENERATION_RPCS } from "./safety/rpc-telemetry.js";
import {
  FlowError,
  type FlowAsset,
  type FlowLayout,
  type FlowState,
  type Job,
} from "./types.js";

const IMAGE_TIMEOUT_MS = 3 * 60_000;
const VIDEO_TIMEOUT_MS = 12 * 60_000;
const FAILURE_TEXT_RE = /failed|couldn'?t|unable to generate|something went wrong/i;
const CREDIT_QUOTE_RE = /(\d+)\s*credits?\b/i;

const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

export function extractProjectId(url: string): string {
  const match = url.match(FLOW_PROJECT_RE);
  return match?.[1] ?? "default";
}

export class FlowDriver {
  private lastKnownAccount = "default";

  constructor(
    private readonly chrome: ChromeManager,
    private readonly config: RuntimeConfig,
  ) {}

  private log(...args: unknown[]): void {
    if (this.config.debug) {
      console.error("[google-flow-mcp]", ...args);
    }
  }

  private async detectLayout(page: Page): Promise<FlowLayout> {
    const agentToggle = page.getByRole("button", { name: /^(Flow )?Agent$/i });
    if (await agentToggle.isVisible().catch(() => false)) return "classic";
    if (await page.getByRole("button", { name: "Remove command" }).isVisible().catch(() => false)) {
      return "agent_first";
    }
    if (await page.getByRole("textbox", { name: /for direct prompting/i }).isVisible().catch(() => false)) {
      return "agent_first";
    }
    if (
      (await page.getByRole("button", { name: "Open session history" }).isVisible().catch(() => false)) ||
      (await page.getByRole("textbox", { name: /what do you want to create/i }).isVisible().catch(() => false))
    ) {
      return "agent_first";
    }
    return "unknown";
  }

  async getState(detailed = false): Promise<FlowState> {
    const page = await this.chrome.getFlowPage();
    const url = page.url();
    const signedIn = !/\/about|accounts\.google\.com/.test(url);
    const inProject = FLOW_PROJECT_RE.test(url);
    const layout = inProject ? await this.detectLayout(page) : undefined;
    const cooldown = getAccountCooldown(this.config.homeDir, this.lastKnownAccount);

    const state: FlowState = {
      url,
      signedIn,
      inProject,
      layout,
      no_spend_mode: this.config.noSpend,
      cooldown: {
        active: cooldown.active,
        remaining_sec: cooldown.remainingSec,
        reason: cooldown.reason,
        held_until: cooldown.heldUntil ? new Date(cooldown.heldUntil).toISOString() : null,
      },
    };

    if (!signedIn) {
      state.hint =
        "Not signed in to Google Flow. Run `npm run login` and sign in manually in the dedicated Flow Chrome window.";
      return state;
    }
    if (!inProject) {
      state.hint = "Signed in, but no Flow project is open. Open or create a project in the Flow Chrome window.";
      return state;
    }

    if (detailed) {
      await this.dismissOverlays(page).catch(() => {});
      const accountBtn = page.getByRole("button", { name: "Account details" });
      if (await accountBtn.isVisible().catch(() => false)) {
        const text = await accountBtn.innerText().catch(() => "");
        const lines = text.split("\n").map((s) => s.trim()).filter(Boolean);
        if (lines[0]) state.plan = lines[0];
        const emailLine = lines.find((l) => l.includes("@"));
        if (emailLine) {
          state.account = emailLine;
          this.lastKnownAccount = emailLine;
        }
        if (!state.account) {
          const innerLabel = await accountBtn
            .locator('button[aria-label*="Google Account"]')
            .first()
            .getAttribute("aria-label")
            .catch(() => null);
          const emailMatch = innerLabel?.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
          if (emailMatch?.[1]) {
            state.account = emailMatch[1];
            this.lastKnownAccount = emailMatch[1];
          }
        }
      }
      state.credits_remaining = await this.readRemainingCredits(page).catch(() => undefined);
      const trigger = this.settingsTrigger(page);
      if (await trigger.isVisible().catch(() => false)) {
        state.composer = (await trigger.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      }
    }

    return state;
  }

  private settingsTrigger(page: Page): Locator {
    return page.getByRole("button", { name: /settings trigger/i }).first();
  }

  private promptBox(page: Page): Locator {
    return page
      .getByRole("textbox", { name: /what do you want to create|for direct prompting|describe/i })
      .or(page.locator('[contenteditable="true"], textarea'))
      .first();
  }

  private async closeWhatsNew(page: Page): Promise<boolean> {
    const modal = page.locator("flow-change-log-modal");
    if (!(await modal.count().catch(() => 0))) return false;
    this.log("Closing Flow 'What's new' modal");
    const start = modal.getByRole("button", { name: "Get started" });
    const slides = modal.frameLocator("iframe");
    for (let i = 0; i < 15 && !(await start.isEnabled().catch(() => false)); i++) {
      const next = slides.getByRole("button", { name: "Next" }).locator("visible=true").first();
      if (await next.count().catch(() => 0)) {
        await next.click({ timeout: 3000 }).catch(() => {});
        await pause(page, 600);
      } else {
        await pause(page, 500);
      }
    }
    if (await start.isEnabled().catch(() => false)) {
      await start.click({ timeout: 5000 }).catch(() => {});
    } else {
      const back = page.url();
      const all = modal.getByRole("button", { name: "View all changelogs" });
      if (await all.count().catch(() => 0)) {
        await all.click({ timeout: 5000 }).catch(() => {});
        await page.waitForURL(/\/changelogs/, { timeout: 10_000 }).catch(() => {});
        await page.goto(inEnglish(back), { waitUntil: "domcontentloaded" });
        await pause(page, 2000);
      }
    }
    await modal.waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
    return true;
  }

  private async dismissOverlays(page: Page): Promise<void> {
    await this.closeWhatsNew(page).catch(() => {});
    await page.keyboard.press("Escape").catch(() => {});
    const closePanel = page.getByRole("button", { name: "Close account panel" });
    if (await closePanel.isVisible().catch(() => false)) {
      await closePanel.click({ timeout: 4000 }).catch(() => {});
    }
    const backdrops = page.locator(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing");
    for (let i = 0; i < 4 && (await backdrops.count().catch(() => 0)); i++) {
      await backdrops.last().click({ force: true, timeout: 3000 }).catch(() => {});
      await pause(page, 400);
    }
  }

  private async readRemainingCredits(page: Page): Promise<number | undefined> {
    const accountBtn = page.getByRole("button", { name: "Account details" });
    if (!(await accountBtn.isVisible().catch(() => false))) return undefined;
    await accountBtn.click({ timeout: 5000 });
    await pause(page, 700);
    const bodyText = await page.locator(".cdk-overlay-pane, [role='dialog']").last().innerText().catch(() => "");
    const match = bodyText.replace(/,/g, "").match(/(\d+)\s*(?:AI\s*)?credits?/i);
    await this.dismissOverlays(page);
    return match ? Number(match[1]) : undefined;
  }

  private async selectAgentFirstCommand(page: Page, command: "image" | "video" | "animate"): Promise<void> {
    const remove = page.getByRole("button", { name: "Remove command" });
    if (await remove.isVisible().catch(() => false)) {
      await remove.click({ timeout: 5000 });
      await pause(page, 500);
    }
    const box = this.promptBox(page);
    await box.click({ timeout: 5000 });
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("/");
    const opt = page
      .getByRole("listbox", { name: "Commands" })
      .getByRole("option", { name: new RegExp(`^/${command}\\b`, "i") });
    await opt.waitFor({ state: "visible", timeout: 5000 });
    await opt.click();
    await remove.waitFor({ state: "visible", timeout: 5000 });
    await pause(page, 500);
  }

  private async configureSettings(
    page: Page,
    job: Job,
    layout: FlowLayout,
  ): Promise<number | undefined> {
    const { type, model, aspect_ratio, duration, resolution, variants } = job.params;

    if (layout === "agent_first") {
      const directPrompting = await page
        .getByRole("textbox", { name: /for direct prompting/i })
        .isVisible()
        .catch(() => false);
      if (directPrompting) {
        const cmd = job.params.first_frame && job.params.last_frame ? "animate" : type;
        await this.selectAgentFirstCommand(page, cmd);
      } else {
        // Docked Flow Agent panel is open without slash commands. Try closing it if we want classic controls.
        const closeAgent = page.getByRole("button", { name: "Close", exact: true }).first();
        if (await closeAgent.isVisible().catch(() => false)) {
          await closeAgent.click({ timeout: 3000 }).catch(() => {});
          await pause(page, 600);
        }
      }
    }

    const trigger = this.settingsTrigger(page);
    if (await trigger.isVisible().catch(() => false)) {
      await trigger.click({ timeout: 5000 });
      await pause(page, 500);
      const pane = page.locator(".cdk-overlay-pane").last();

      if (layout === "classic") {
        const modeLabel = type === "image" ? /^Image$/i : /^Video$/i;
        const modeBtn = pane.getByRole("radio", { name: modeLabel }).or(pane.getByRole("button", { name: modeLabel }));
        if (await modeBtn.first().isVisible().catch(() => false)) {
          await modeBtn.first().click({ timeout: 3000 }).catch(() => {});
          await pause(page, 300);
        }
      }

      if (aspect_ratio) {
        const ar = pane.getByRole("radio", { name: aspect_ratio }).or(pane.getByText(aspect_ratio, { exact: true }));
        if (await ar.first().isVisible().catch(() => false)) {
          await ar.first().click({ timeout: 3000 }).catch(() => {});
          await pause(page, 250);
        }
      }

      if (resolution && type === "video") {
        const resBtn = pane.getByRole("radio", { name: resolution }).or(pane.getByText(resolution, { exact: true }));
        if (await resBtn.first().isVisible().catch(() => false)) {
          await resBtn.first().click({ timeout: 3000 }).catch(() => {});
          await pause(page, 250);
        }
      }

      if (duration && type === "video") {
        const durRe = new RegExp(`^${duration}\\s*s\\b`, "i");
        const durBtn = pane.getByRole("radio", { name: durRe }).or(pane.getByRole("button", { name: durRe }));
        if (await durBtn.first().isVisible().catch(() => false)) {
          await durBtn.first().click({ timeout: 3000 }).catch(() => {});
          await pause(page, 250);
        }
      }

      if (variants && variants >= 1 && variants <= 4) {
        const vBtn = pane.getByRole("radio", { name: String(variants) }).or(pane.getByText(`x${variants}`, { exact: true }));
        if (await vBtn.first().isVisible().catch(() => false)) {
          await vBtn.first().click({ timeout: 3000 }).catch(() => {});
          await pause(page, 250);
        }
      }

      if (model) {
        const modelBtn = pane.getByRole("radio", { name: new RegExp(model, "i") }).or(pane.getByText(model, { exact: false }));
        if (await modelBtn.first().isVisible().catch(() => false)) {
          await modelBtn.first().click({ timeout: 3000 }).catch(() => {});
          await pause(page, 250);
        }
      }

      const paneText = await pane.innerText().catch(() => "");
      const quoteMatch = paneText.match(CREDIT_QUOTE_RE);
      await this.dismissOverlays(page);
      if (quoteMatch) return Number(quoteMatch[1]);
    }

    // Fallback: check quote text near the Generate button.
    const footerText = await page.locator("footer, form, [class*='composer']").last().innerText().catch(() => "");
    const match = footerText.match(CREDIT_QUOTE_RE);
    if (match) return Number(match[1]);
    return type === "image" ? 0 : undefined;
  }

  private async attachFilesIfNeeded(page: Page, paths: string[]): Promise<void> {
    const localFiles = paths.filter((p) => p && !p.startsWith("asset:"));
    if (localFiles.length === 0) return;

    for (const file of localFiles) {
      if (!existsSync(file)) {
        throw new FlowError(`Input reference/frame file not found: ${file}`, {
          code: "FILE_NOT_FOUND",
          charged: "no",
          next_action: "Verify the file path exists and retry.",
        });
      }
    }

    const fileInput = page.locator('input[type="file"]').first();
    if (await fileInput.count().catch(() => 0)) {
      await fileInput.setInputFiles(localFiles);
      await pause(page, 1800);
    }
  }

  private async fillPrompt(page: Page, prompt: string): Promise<void> {
    const box = this.promptBox(page);
    await box.waitFor({ state: "visible", timeout: 10_000 });
    await box.click({ timeout: 5000 });
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(prompt);
    await pause(page, 400);
  }

  private async snapshotMediaTiles(page: Page, type: "image" | "video"): Promise<Set<string>> {
    const selector = type === "image" ? "flow-image-tile img[data-media-id], img[src*='flow-content']" : "video, flow-video-tile";
    const ids = await page.evaluate((sel) => {
      return [...document.querySelectorAll(sel)].map(
        (el) => el.getAttribute("data-media-id") || el.getAttribute("src") || el.getAttribute("aria-label") || el.textContent?.slice(0, 40) || "",
      ).filter(Boolean);
    }, selector).catch(() => [] as string[]);
    return new Set(ids);
  }

  private async checkForSafetySignals(page: Page, rawText: string, rpc?: string): Promise<void> {
    const signal = detectSafetySignal(rawText);
    if (signal) {
      const cd = tripAccountCooldown(this.config.homeDir, this.lastKnownAccount, signal, {
        rpc,
        details: rawText.slice(0, 300),
      });
      throw new FlowError(
        `Google Flow triggered safety signal "${signal}". Account cooldown activated for ${cd.remainingSec}s to protect your account.`,
        {
          code: "SAFETY_SIGNAL_DETECTED",
          charged: "no",
          next_action: "Stop automated calls and wait for the cooldown to expire. Check the Flow Chrome window manually if a CAPTCHA appeared.",
          context: { signal, remaining_sec: cd.remainingSec, rpc },
        },
      );
    }
    const visibleText = await page.locator("body").innerText().catch(() => "");
    const uiSignal = detectSafetySignal(visibleText);
    if (uiSignal === "captcha_gate" || uiSignal === "unusual_activity") {
      const cd = tripAccountCooldown(this.config.homeDir, this.lastKnownAccount, uiSignal, {
        details: "Detected in visible page text",
      });
      throw new FlowError(
        `Google Flow page shows "${uiSignal}". Account cooldown activated for ${cd.remainingSec}s.`,
        {
          code: "SAFETY_SIGNAL_DETECTED",
          charged: "no",
          next_action: "Open the Flow Chrome window and resolve any verification manually before continuing.",
          context: { signal: uiSignal, remaining_sec: cd.remainingSec },
        },
      );
    }
  }

  async runGeneration(job: Job): Promise<{
    files: string[];
    credits?: number;
    note?: string;
    operationIds?: string[];
    mediaIds?: string[];
  }> {
    const { type, prompt, max_credits, dry_run, output_dir, file_stem } = job.params;

    if (this.config.noSpend && type === "video") {
      throw new FlowError(
        "Paid video generation is disabled because the server is running in --no-spend mode.",
        {
          code: "NO_SPEND_MODE",
          charged: "no",
          next_action: "Restart without --no-spend / FLOW_MCP_NO_SPEND=1 to allow credit-spending generations.",
        },
      );
    }

    const page = await this.chrome.getFlowPage();
    const state = await this.getState(false);
    if (!state.signedIn || !state.inProject) {
      throw new FlowError(state.hint ?? "Google Flow is not ready.", {
        code: "FLOW_NOT_READY",
        charged: "no",
        next_action: state.hint ?? "Run `npm run login` and open a Flow project.",
      });
    }

    assertAccountActive(this.config.homeDir, this.lastKnownAccount);
    await this.dismissOverlays(page);

    const projectId = extractProjectId(page.url());
    const layout = await this.detectLayout(page);

    // Handle frame chaining if requested.
    const framesToAttach: string[] = [];
    if (job.params.chain_from && existsSync(job.params.chain_from)) {
      const framePath = join(output_dir, `${file_stem}-chain-start.png`);
      extractLastFrame(job.params.chain_from, framePath);
      framesToAttach.push(framePath);
    }
    if (job.params.first_frame) framesToAttach.push(job.params.first_frame);
    if (job.params.last_frame) framesToAttach.push(job.params.last_frame);
    if (job.params.reference_images?.length) framesToAttach.push(...job.params.reference_images);

    job.progress = "Configuring Flow composer settings";
    const quotedCredits = await this.configureSettings(page, job, layout);

    if (framesToAttach.length > 0) {
      job.progress = "Attaching reference/frame images";
      await this.attachFilesIfNeeded(page, framesToAttach);
    }

    job.progress = "Filling prompt";
    await this.fillPrompt(page, prompt);

    const effectiveQuote = quotedCredits ?? (type === "image" ? 0 : 0);
    if (type === "video" && quotedCredits !== undefined) {
      assertWithinBudget(
        this.config.homeDir,
        projectId,
        quotedCredits,
        max_credits,
        this.config.defaultProjectBudget,
      );
    }

    if (dry_run) {
      return {
        files: [],
        credits: quotedCredits,
        note: `Dry run complete: composer prepared (${layout} layout), prompt filled, live quote=${quotedCredits ?? "unknown"} credits. Generate was NOT clicked.`,
      };
    }

    const beforeTiles = await this.snapshotMediaTiles(page, type);
    const rpcFilter =
      type === "image"
        ? new Set([FLOW_RPC_CATALOG.GEN_IMAGE, FLOW_RPC_CATALOG.OPERATION_POLL])
        : new Set([...VIDEO_GENERATION_RPCS, FLOW_RPC_CATALOG.OPERATION_POLL]);
    const observer = attachPassiveRpcObserver(page, rpcFilter);

    try {
      job.progress = "Submitting generation";
      const submitBtn = page
        .getByRole("button", { name: /^(Start generation|Generate|Create|Send)$/i })
        .last();
      await submitBtn.waitFor({ state: "visible", timeout: 10_000 });
      await submitBtn.click({ timeout: 5000 });

      // Wait briefly to capture initial batchexecute RPC acknowledgment & safety checks.
      const timeoutMs = type === "image" ? IMAGE_TIMEOUT_MS : VIDEO_TIMEOUT_MS;
      const deadline = Date.now() + timeoutMs;
      let opIds: string[] = [];
      let mediaIds: string[] = [];

      job.progress = `Waiting for Google Flow to finish ${type}`;
      let completed = false;
      while (Date.now() < deadline) {
        await pause(page, 2500);

        for (const ev of observer.events) {
          if (ev.telemetry.operationIds.length) {
            opIds = [...new Set([...opIds, ...ev.telemetry.operationIds])];
          }
          if (ev.telemetry.mediaIds.length) {
            mediaIds = [...new Set([...mediaIds, ...ev.telemetry.mediaIds])];
          }
          if (ev.telemetry.hasErrorFrame || ev.status >= 400) {
            await this.checkForSafetySignals(page, ev.rawSnippet, ev.rpcId);
          }
        }

        const afterTiles = await this.snapshotMediaTiles(page, type);
        const hasNewTile = [...afterTiles].some((id) => !beforeTiles.has(id));
        if (hasNewTile) {
          completed = true;
          break;
        }

        const alertText = await page
          .locator('[role="alert"], .mat-mdc-snack-bar-label')
          .allInnerTexts()
          .then((list) => list.join(" "), () => "");
        if (alertText) {
          await this.checkForSafetySignals(page, alertText);
          if (FAILURE_TEXT_RE.test(alertText)) {
            throw new FlowError(`Google Flow reported an error: ${alertText}`, {
              code: "FLOW_GENERATION_FAILED",
              charged: type === "video" ? "unknown" : "no",
              next_action: "Check flow_assets in the Flow window to confirm whether credits were refunded.",
            });
          }
        }
      }

      if (!completed) {
        throw new FlowError(
          `Timed out waiting for ${type} generation after ${Math.round(timeoutMs / 1000)}s.`,
          {
            code: "GENERATION_TIMEOUT",
            charged: type === "video" ? "unknown" : "no",
            next_action: "Check flow_assets — Flow may still finish rendering in the background.",
            context: { operation_ids: opIds, media_ids: mediaIds },
          },
        );
      }

      if (type === "video" && effectiveQuote > 0) {
        recordCreditSpend(
          this.config.homeDir,
          {
            id: job.id,
            project: projectId,
            kind: job.params.extend_asset ? "extend" : job.params.edit_asset ? "edit" : "video",
            credits: effectiveQuote,
            promptSnippet: prompt.slice(0, 100),
          },
          this.config.defaultProjectBudget,
        );
      }

      // Download newest generated item into output_dir.
      mkdirSync(output_dir, { recursive: true });
      const downloaded = await this.downloadNewestTile(page, output_dir, file_stem, type).catch((err) => {
        this.log("Download after generate failed:", err);
        return [] as string[];
      });

      return {
        files: downloaded,
        credits: quotedCredits ?? (type === "image" ? 0 : undefined),
        operationIds: opIds.length ? opIds : undefined,
        mediaIds: mediaIds.length ? mediaIds : undefined,
        note: downloaded.length
          ? `Generated and saved to ${downloaded.join(", ")}.`
          : `Generation finished in Flow (${mediaIds.length ? `mediaIds: ${mediaIds.join(", ")}` : "check flow_assets"}). Use flow_download if auto-download did not capture the file.`,
      };
    } finally {
      observer.stop();
    }
  }

  private async downloadNewestTile(
    page: Page,
    outputDir: string,
    fileStem: string,
    type: "image" | "video",
  ): Promise<string[]> {
    const tile = page.locator(type === "image" ? "flow-image-tile" : "flow-video-tile").first();
    if (!(await tile.isVisible().catch(() => false))) return [];

    // 1. Primary path: hover tile and click Flow's real Download button.
    await tile.hover({ timeout: 4000 }).catch(() => {});
    await pause(page, 600);
    const dlBtn = tile.getByRole("button", { name: /^Download$/i }).first();

    if (await dlBtn.isVisible().catch(() => false)) {
      const downloadPromise = page.waitForEvent("download", { timeout: 15_000 }).catch(() => null);
      await dlBtn.click({ timeout: 5000 }).catch(() => {});
      await pause(page, 500);

      // If Flow opened a resolution/format menu, click the best available option.
      const menuItem = page
        .locator(".cdk-overlay-pane [role='menuitem'], .cdk-overlay-pane button")
        .filter({ hasText: /original|1k|2k|720p|1080p|download/i })
        .first();
      if (await menuItem.isVisible().catch(() => false)) {
        await menuItem.click({ timeout: 4000 }).catch(() => {});
      }

      const download = await downloadPromise;
      if (download) {
        const suggested = download.suggestedFilename() || `${fileStem}.${type === "image" ? "png" : "mp4"}`;
        const ext = extname(suggested) || (type === "image" ? ".png" : ".mp4");
        const target = join(outputDir, `${sanitizeFileStem(fileStem)}${ext}`);
        await download.saveAs(target);

        if (ext.toLowerCase() === ".zip") {
          const tmp = mkdtempSync(join(tmpdir(), "flow-zip-"));
          try {
            extractZipArchive(target, tmp);
            const extracted = readdirSync(tmp).map((name, i) => {
              const dest = join(outputDir, `${sanitizeFileStem(fileStem)}-${String(i + 1).padStart(2, "0")}${extname(name)}`);
              copyFileSync(join(tmp, name), dest);
              return dest;
            });
            return extracted.length ? extracted : [target];
          } finally {
            rmSync(tmp, { recursive: true, force: true });
          }
        }
        return [target];
      }
      await this.dismissOverlays(page).catch(() => {});
    }

    // 2. Fallback path: download directly from the authenticated tile media URL (full-res img/video src).
    const mediaInfo = await tile
      .evaluate((el, mediaType) => {
        const node = el.querySelector(mediaType === "image" ? "img" : "video") as HTMLImageElement | HTMLVideoElement | null;
        if (!node) return null;
        const src = (node as HTMLImageElement).currentSrc || node.getAttribute("src") || "";
        return src ? { src } : null;
      }, type)
      .catch(() => null);

    if (mediaInfo?.src) {
      const resp = await page.request.get(mediaInfo.src, { timeout: 30_000 }).catch(() => null);
      if (resp && resp.ok()) {
        const ct = resp.headers()["content-type"] || "";
        let ext = type === "image" ? ".png" : ".mp4";
        if (ct.includes("jpeg") || ct.includes("jpg")) ext = ".jpg";
        else if (ct.includes("webp")) ext = ".webp";
        else if (ct.includes("png")) ext = ".png";
        else if (ct.includes("mp4")) ext = ".mp4";

        const target = join(outputDir, `${sanitizeFileStem(fileStem)}${ext}`);
        const buf = await resp.body();
        writeFileSync(target, buf);
        return [target];
      }
    }

    return [];
  }

  async listAssets(): Promise<{ assets: FlowAsset[]; count: number }> {
    const page = await this.chrome.getFlowPage();
    await this.dismissOverlays(page);

    const assets = await page.evaluate(() => {
      const ACTION_NAMES = new Set([
        "favourite",
        "favorite",
        "reuse prompt",
        "download",
        "more options",
        "animate",
        "extend",
        "edit",
      ]);
      const out: { title: string; kind: "image" | "video" | "scene" | "character" | "unknown"; mediaId?: string; url?: string }[] = [];
      const seen = new Set<string>();
      for (const el of document.querySelectorAll("flow-image-tile, flow-video-tile, flow-character-card")) {
        const tag = el.tagName.toLowerCase();
        const mediaEl = el.querySelector("[data-media-id]");
        const mediaId =
          el.getAttribute("data-media-id") ||
          mediaEl?.getAttribute("data-media-id") ||
          undefined;

        let cleanTitle = "";
        for (const btn of el.querySelectorAll("button")) {
          const txt = (btn.getAttribute("aria-label") || btn.textContent || "").replace(/\s+/g, " ").trim();
          if (!txt || ACTION_NAMES.has(txt.toLowerCase())) continue;
          if (/^(favorite|redo|download|more_vert|motion_blur|play_arrow)/i.test(txt)) continue;
          cleanTitle = txt;
          break;
        }
        const title = cleanTitle || el.getAttribute("aria-label") || mediaId || "Untitled";
        const key = mediaId || `${tag}:${title}`;
        if (seen.has(key)) continue;
        seen.add(key);

        let kind: "image" | "video" | "scene" | "character" | "unknown" = "unknown";
        if (tag.includes("image")) kind = "image";
        else if (tag.includes("video")) kind = "video";
        else if (tag.includes("character")) kind = "character";

        out.push({ title, kind, mediaId });
      }
      return out;
    });

    return { assets, count: assets.length };
  }

  async downloadAsset(title: string, outputDir: string): Promise<{ files: string[] }> {
    const page = await this.chrome.getFlowPage();
    await this.dismissOverlays(page);
    mkdirSync(outputDir, { recursive: true });

    const tile = page.locator("flow-image-tile, flow-video-tile").filter({ hasText: title }).first();
    const targetNode = (await tile.isVisible().catch(() => false))
      ? tile
      : page.getByText(title, { exact: true }).first();

    if (!(await targetNode.isVisible().catch(() => false))) {
      throw new FlowError(`Asset "${title}" not found in the open Flow project.`, {
        code: "ASSET_NOT_FOUND",
        charged: "no",
        next_action: "Call flow_assets to list exact titles currently in the project.",
      });
    }

    await targetNode.hover({ timeout: 5000 });
    await pause(page, 600);
    const dlBtn = tile.getByRole("button", { name: /^Download$/i }).first();
    if (await dlBtn.isVisible().catch(() => false)) {
      const dlPromise = page.waitForEvent("download", { timeout: 15_000 }).catch(() => null);
      await dlBtn.click({ timeout: 5000 }).catch(() => {});
      const download = await dlPromise;
      if (download) {
        const ext = extname(download.suggestedFilename()) || ".png";
        const dest = join(outputDir, `${sanitizeFileStem(title)}${ext}`);
        await download.saveAs(dest);
        return { files: [dest] };
      }
      await this.dismissOverlays(page).catch(() => {});
    }

    // Fallback: fetch full-res media directly via authenticated browser context.
    const mediaInfo = await tile
      .evaluate((el) => {
        const img = el.querySelector("img") as HTMLImageElement | null;
        const vid = el.querySelector("video") as HTMLVideoElement | null;
        const isVideo = Boolean(vid);
        const src = isVideo ? (vid?.currentSrc || vid?.getAttribute("src") || "") : (img?.currentSrc || img?.getAttribute("src") || "");
        return src ? { src, isVideo } : null;
      })
      .catch(() => null);

    if (mediaInfo?.src) {
      const resp = await page.request.get(mediaInfo.src, { timeout: 30_000 }).catch(() => null);
      if (resp && resp.ok()) {
        const ct = resp.headers()["content-type"] || "";
        let ext = mediaInfo.isVideo ? ".mp4" : ".png";
        if (ct.includes("jpeg") || ct.includes("jpg")) ext = ".jpg";
        else if (ct.includes("webp")) ext = ".webp";
        else if (ct.includes("png")) ext = ".png";
        else if (ct.includes("mp4")) ext = ".mp4";
        const dest = join(outputDir, `${sanitizeFileStem(title)}${ext}`);
        writeFileSync(dest, await resp.body());
        return { files: [dest] };
      }
    }

    throw new FlowError(`Could not download asset "${title}".`, {
      code: "DOWNLOAD_FAILED",
      charged: "no",
      next_action: "Verify the asset is visible and retry flow_download.",
    });
  }

  async trashAsset(title: string): Promise<{ trashed: string }> {
    const page = await this.chrome.getFlowPage();
    await this.dismissOverlays(page);
    const matches = page.getByText(title, { exact: true });
    const count = await matches.count().catch(() => 0);
    if (count === 0) {
      throw new FlowError(`Asset "${title}" not found in the open Flow project.`, {
        code: "ASSET_NOT_FOUND",
        charged: "no",
        next_action: "Call flow_assets to verify the exact title.",
      });
    }
    if (count > 1) {
      throw new FlowError(`Refusing to trash "${title}" because ${count} items share that exact title.`, {
        code: "AMBIGUOUS_ASSET_TITLE",
        charged: "no",
        next_action: "Rename one item in Flow so the title is unique before trashing.",
      });
    }
    await matches.first().hover({ timeout: 5000 });
    await pause(page, 300);
    const more = page.getByRole("button", { name: /more|options/i }).first();
    if (await more.isVisible().catch(() => false)) {
      await more.click({ timeout: 4000 });
      await pause(page, 300);
    }
    const trash = page.getByRole("menuitem", { name: /trash|delete/i }).or(page.getByRole("button", { name: /move to trash|delete/i })).first();
    await trash.click({ timeout: 5000 });
    return { trashed: title };
  }

  async saveDebugSnapshot(label: string): Promise<string> {
    const page = await this.chrome.getFlowPage();
    const dir = join(this.config.homeDir, "debug");
    mkdirSync(dir, { recursive: true });
    const htmlPath = join(dir, `${sanitizeFileStem(label)}-${Date.now()}.json`);
    const snapshot = await page.ariaSnapshot().catch(() => "");
    writeFileSync(htmlPath, JSON.stringify({ url: page.url(), aria: snapshot }, null, 2), "utf8");
    return htmlPath;
  }

  getBasename(filePath: string): string {
    return basename(filePath);
  }
}
