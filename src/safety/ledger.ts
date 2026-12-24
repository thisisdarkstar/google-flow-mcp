import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FlowError } from "../types.js";

export interface CreditEntry {
  id: string;
  timestamp: string;
  project: string;
  kind: "image" | "video" | "edit" | "extend";
  credits: number;
  promptSnippet: string;
}

interface LedgerStore {
  version: 1;
  projects: Record<string, { spent: number; budget: number }>;
  entries: CreditEntry[];
}

export function getLedgerPath(homeDir: string): string {
  return join(homeDir, "security", "credit-ledger.json");
}

function readLedger(homeDir: string): LedgerStore {
  const file = getLedgerPath(homeDir);
  if (!existsSync(file)) return { version: 1, projects: {}, entries: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<LedgerStore>;
    if (!parsed || parsed.version !== 1 || !parsed.projects || !Array.isArray(parsed.entries)) {
      return { version: 1, projects: {}, entries: [] };
    }
    return parsed as LedgerStore;
  } catch {
    return { version: 1, projects: {}, entries: [] };
  }
}

function writeLedgerAtomic(homeDir: string, store: LedgerStore): void {
  const file = getLedgerPath(homeDir);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
  renameSync(tmp, file);
}

export function getProjectLedgerSummary(homeDir: string, projectKey: string, defaultBudget: number): {
  project: string;
  spent: number;
  budget: number;
  remaining: number;
} {
  const store = readLedger(homeDir);
  const rec = store.projects[projectKey] ?? { spent: 0, budget: defaultBudget };
  return {
    project: projectKey,
    spent: rec.spent,
    budget: rec.budget,
    remaining: Math.max(0, rec.budget - rec.spent),
  };
}

export function setProjectBudget(homeDir: string, projectKey: string, budget: number): void {
  const store = readLedger(homeDir);
  const existing = store.projects[projectKey] ?? { spent: 0, budget };
  store.projects[projectKey] = { spent: existing.spent, budget: Math.max(0, budget) };
  writeLedgerAtomic(homeDir, store);
}

export function assertWithinBudget(
  homeDir: string,
  projectKey: string,
  quotedCredits: number,
  maxPerScene: number,
  defaultBudget: number,
): void {
  if (quotedCredits <= 0) return;
  if (quotedCredits > maxPerScene) {
    throw new FlowError(
      `Flow quoted ${quotedCredits} credits, which exceeds max_credits (${maxPerScene}). Nothing was spent.`,
      {
        code: "OVER_MAX_CREDITS",
        charged: "no",
        next_action: `Lower resolution/duration, switch to a cheaper model (e.g. 360p or Veo 3.1 Lite), or raise max_credits to at least ${quotedCredits} with user approval.`,
        context: { quoted_credits: quotedCredits, max_credits: maxPerScene },
      },
    );
  }
  const summary = getProjectLedgerSummary(homeDir, projectKey, defaultBudget);
  if (summary.spent + quotedCredits > summary.budget) {
    throw new FlowError(
      `This generation (${quotedCredits} credits) would exceed the project budget (${summary.spent} spent + ${quotedCredits} > ${summary.budget} budget). Nothing was spent.`,
      {
        code: "PROJECT_BUDGET_EXCEEDED",
        charged: "no",
        next_action: `Ask the user to approve raising the budget via FLOW_MCP_PROJECT_BUDGET or flow_budget.`,
        context: { ...summary, quoted_credits: quotedCredits },
      },
    );
  }
}

export function recordCreditSpend(homeDir: string, entry: Omit<CreditEntry, "timestamp">, defaultBudget: number): void {
  if (entry.credits <= 0) return;
  const store = readLedger(homeDir);
  const rec = store.projects[entry.project] ?? { spent: 0, budget: defaultBudget };
  rec.spent += entry.credits;
  store.projects[entry.project] = rec;
  store.entries.push({ ...entry, timestamp: new Date().toISOString() });
  // Keep last 500 entries so the file stays compact.
  if (store.entries.length > 500) {
    store.entries = store.entries.slice(-500);
  }
  writeLedgerAtomic(homeDir, store);
}
