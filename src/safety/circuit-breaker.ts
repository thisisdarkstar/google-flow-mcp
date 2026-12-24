import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FlowError } from "../types.js";

export const UNUSUAL_ACTIVITY_COOLDOWN_SEC = 1800; // 30 minutes
export const CAPTCHA_GATE_COOLDOWN_SEC = 900;      // 15 minutes
export const RATE_LIMIT_COOLDOWN_SEC = 300;        // 5 minutes

export type SafetySignalReason = "unusual_activity" | "captcha_gate" | "rate_limit";

export interface CooldownEntry {
  heldAt: number;
  heldUntil: number;
  reason: SafetySignalReason;
  rpc?: string;
  details?: string;
}

interface CooldownStore {
  version: 1;
  accounts: Record<string, CooldownEntry>;
}

export interface CooldownStatus {
  active: boolean;
  accountKey: string;
  remainingSec: number;
  heldUntil: number | null;
  heldAt: number | null;
  reason: SafetySignalReason | null;
  rpc: string | null;
  details: string | null;
}

export function normalizeAccountKey(accountKey: string | undefined | null): string {
  if (typeof accountKey !== "string") return "";
  return accountKey.trim().toLowerCase();
}

export function getCooldownStorePath(homeDir: string): string {
  return join(homeDir, "security", "account-cooldowns.json");
}

function readStore(homeDir: string): CooldownStore {
  const file = getCooldownStorePath(homeDir);
  if (!existsSync(file)) return { version: 1, accounts: {} };
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<CooldownStore>;
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !raw.accounts || typeof raw.accounts !== "object") {
    return { version: 1, accounts: {} };
  }
  return raw as CooldownStore;
}

function writeStoreAtomic(homeDir: string, store: CooldownStore): void {
  const file = getCooldownStorePath(homeDir);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
  renameSync(tmp, file);
}

/**
 * Detect Google Flow anti-abuse / CAPTCHA / rate-limit signals in response bodies or visible UI text.
 */
export function detectSafetySignal(text: string): SafetySignalReason | null {
  if (!text) return null;
  if (/unusual activity|PUBLIC_ERROR_UNUSUAL_ACTIVITY|suspicious traffic|automated queries/i.test(text)) {
    return "unusual_activity";
  }
  if (/verify you are human|captcha|recaptcha challenge|g-recaptcha-response/i.test(text)) {
    return "captcha_gate";
  }
  if (/RESOURCE_EXHAUSTED|too many requests|rate limit|quota exceeded|try again later/i.test(text)) {
    return "rate_limit";
  }
  return null;
}

export function cooldownDurationForReason(reason: SafetySignalReason): number {
  switch (reason) {
    case "unusual_activity":
      return UNUSUAL_ACTIVITY_COOLDOWN_SEC;
    case "captcha_gate":
      return CAPTCHA_GATE_COOLDOWN_SEC;
    case "rate_limit":
      return RATE_LIMIT_COOLDOWN_SEC;
  }
}

export function getAccountCooldown(
  homeDir: string,
  accountKey: string,
  now = Date.now(),
): CooldownStatus {
  const key = normalizeAccountKey(accountKey);
  if (!key) {
    return {
      active: false,
      accountKey: "",
      remainingSec: 0,
      heldUntil: null,
      heldAt: null,
      reason: null,
      rpc: null,
      details: null,
    };
  }
  const store = readStore(homeDir);
  const entry = store.accounts[key];
  if (!entry || typeof entry.heldUntil !== "number") {
    return {
      active: false,
      accountKey: key,
      remainingSec: 0,
      heldUntil: null,
      heldAt: null,
      reason: null,
      rpc: null,
      details: null,
    };
  }
  const active = entry.heldUntil > now;
  const remainingSec = active ? Math.max(1, Math.ceil((entry.heldUntil - now) / 1000)) : 0;
  return {
    active,
    accountKey: key,
    remainingSec,
    heldUntil: entry.heldUntil,
    heldAt: entry.heldAt ?? null,
    reason: entry.reason ?? null,
    rpc: entry.rpc ?? null,
    details: entry.details ?? null,
  };
}

export function tripAccountCooldown(
  homeDir: string,
  accountKey: string,
  reason: SafetySignalReason,
  options: { rpc?: string; details?: string; durationSec?: number; now?: number } = {},
): CooldownStatus {
  const key = normalizeAccountKey(accountKey) || "default";
  const now = options.now ?? Date.now();
  const durationSec = options.durationSec ?? cooldownDurationForReason(reason);
  const store = readStore(homeDir);
  const nextHeldUntil = now + durationSec * 1000;
  const existing = store.accounts[key];
  // Never shorten an already-active longer cooldown.
  if (existing && existing.heldUntil > nextHeldUntil) {
    return getAccountCooldown(homeDir, key, now);
  }
  store.accounts[key] = {
    heldAt: now,
    heldUntil: nextHeldUntil,
    reason,
    rpc: options.rpc,
    details: options.details?.slice(0, 500),
  };
  writeStoreAtomic(homeDir, store);
  return getAccountCooldown(homeDir, key, now);
}

export function clearAccountCooldown(homeDir: string, accountKey: string): void {
  const key = normalizeAccountKey(accountKey);
  if (!key) return;
  const store = readStore(homeDir);
  if (key in store.accounts) {
    delete store.accounts[key];
    writeStoreAtomic(homeDir, store);
  }
}

export function assertAccountActive(homeDir: string, accountKey: string, now = Date.now()): void {
  const key = normalizeAccountKey(accountKey) || "default";
  const status = getAccountCooldown(homeDir, key, now);
  if (status.active) {
    const mins = Math.ceil(status.remainingSec / 60);
    throw new FlowError(
      `Account safety cooldown active (${status.reason}) for another ${status.remainingSec}s (~${mins}m). Submission blocked to protect your Google account.`,
      {
        code: "ACCOUNT_COOLDOWN_ACTIVE",
        charged: "no",
        next_action: `Wait ${mins} minute(s) before generating again. Read-only tools (flow_status, flow_assets) remain available.`,
        context: {
          account: key,
          reason: status.reason,
          remaining_sec: status.remainingSec,
          held_until: status.heldUntil ? new Date(status.heldUntil).toISOString() : null,
        },
      },
    );
  }
}
