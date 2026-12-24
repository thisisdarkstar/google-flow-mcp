import { homedir } from "node:os";
import { join } from "node:path";

export interface RuntimeConfig {
  homeDir: string;
  profileDir: string;
  outputDir: string;
  securityDir: string;
  cdpPort: number;
  cdpUrl: string;
  chromeExecutable?: string;
  pauseMinMs: number;
  pauseMaxMs: number;
  patienceMs: number;
  waitMs: number;
  defaultMaxCredits: number;
  defaultProjectBudget: number;
  noSpend: boolean;
  debug: boolean;
  tabFilter?: string;
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

function parseNumber(value: string | undefined, fallback: number, min = 0): number {
  if (!value) return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function loadConfig(argv: string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const homeDir = env.FLOW_MCP_HOME?.trim() || join(homedir(), ".google-flow-mcp");
  const profileDir = env.FLOW_MCP_PROFILE_DIR?.trim() || join(homeDir, "chrome-profile");
  const outputDir = env.FLOW_MCP_OUTPUT?.trim() || join(homedir(), "google-flow-mcp-out");
  const securityDir = join(homeDir, "security");
  const cdpPort = parseNumber(env.FLOW_MCP_CDP_PORT, 9333, 1);
  const cdpUrl = env.FLOW_MCP_CDP_URL?.trim() || `http://127.0.0.1:${cdpPort}`;
  const pauseMinSec = parseNumber(env.FLOW_MCP_PAUSE_MIN_S, 25, 0);
  const pauseMaxSec = Math.max(pauseMinSec, parseNumber(env.FLOW_MCP_PAUSE_MAX_S, 70, 0));
  const patienceMs = parseNumber(env.FLOW_MCP_PATIENCE_MS, 45_000, 1000);
  const waitMs = Math.max(5_000, patienceMs - 5_000);
  const defaultMaxCredits = parseNumber(env.FLOW_MCP_MAX_CREDITS, 25, 0);
  const defaultProjectBudget = parseNumber(env.FLOW_MCP_PROJECT_BUDGET, 50, 0);
  const noSpend = argv.includes("--no-spend") || parseBool(env.FLOW_MCP_NO_SPEND);
  const debug = argv.includes("--debug") || parseBool(env.FLOW_MCP_DEBUG);
  const tabFilter = env.FLOW_MCP_TAB?.trim() || undefined;
  const chromeExecutable = env.FLOW_MCP_CHROME?.trim() || undefined;

  return {
    homeDir,
    profileDir,
    outputDir,
    securityDir,
    cdpPort,
    cdpUrl,
    chromeExecutable,
    pauseMinMs: pauseMinSec * 1000,
    pauseMaxMs: pauseMaxSec * 1000,
    patienceMs,
    waitMs,
    defaultMaxCredits,
    defaultProjectBudget,
    noSpend,
    debug,
    tabFilter,
  };
}

export const FLOW_URL = "https://flow.google.com/";
export const FLOW_HOST_RE = /^https:\/\/(flow\.google\.com|labs\.google\/fx)/;
export const FLOW_PROJECT_RE = /\/project\/([a-zA-Z0-9_-]+)/;
