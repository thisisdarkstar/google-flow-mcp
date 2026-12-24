import type { Page, Response } from "playwright-core";
import type { RpcTelemetryResult } from "../types.js";

/**
 * Known Google Flow batchexecute RPC catalog.
 * Used strictly for PASSIVE telemetry observation of the browser's own network traffic —
 * private RPCs are never invoked directly.
 */
export const FLOW_RPC_CATALOG = Object.freeze({
  GEN_IMAGE: "ogiZ0b",
  GEN_VIDEO_I2V: "eb1hJf",
  GEN_VIDEO_T2V: "YhhmEf",
  GEN_VIDEO_FIRST_LAST: "nprQif",
  GEN_VIDEO_REFS: "MZZa6b",
  OPERATION_POLL: "jwpduf",
  CREATE_PROJECT: "jHPbke",
  PROJECT_MEDIA: "Zzl0ze",
  MEDIA_DETAILS: "as29s",
  UPLOAD_IMAGE: "maseQ",
  UPSCALE_IMAGE: "SPrCad",
});

export const VIDEO_GENERATION_RPCS: ReadonlySet<string> = new Set([
  FLOW_RPC_CATALOG.GEN_VIDEO_I2V,
  FLOW_RPC_CATALOG.GEN_VIDEO_T2V,
  FLOW_RPC_CATALOG.GEN_VIDEO_FIRST_LAST,
  FLOW_RPC_CATALOG.GEN_VIDEO_REFS,
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Parse a Google `batchexecute` response body (with XSSI `)]}'` prefix) to extract
 * RPC IDs, operation IDs, media IDs, content URLs, and error frames.
 */
export function extractBatchTelemetry(
  body: string,
  options: { videoScope?: { rpcId: string; projectId: string } } = {},
): RpcTelemetryResult {
  const result: RpcTelemetryResult = {
    rpcIds: [],
    operationIds: [],
    mediaIds: [],
    urls: [],
    hasErrorFrame: false,
  };
  if (typeof body !== "string" || !body.trim()) return result;

  const { videoScope } = options;
  const rpcSet = new Set<string>();
  const opSet = new Set<string>();
  const mediaSet = new Set<string>();
  const urlSet = new Set<string>();
  let scopedFrameCount = 0;
  let observedScopedProject = false;
  let observedOtherProject = false;

  const inVideoScope = (row: unknown[]): boolean => {
    if (!videoScope) return true;
    if (row[1] === videoScope.projectId) {
      observedScopedProject = true;
      return true;
    }
    if (typeof row[1] === "string" && row[1]) observedOtherProject = true;
    return false;
  };

  if (/\["er",/.test(body)) {
    result.hasErrorFrame = true;
  }

  const walkNode = (node: unknown, depth = 0): void => {
    if (depth > 10 || node == null) return;
    if (typeof node === "string") {
      if (videoScope) return;
      if (
        node.startsWith("https://flow-content.google/image/") ||
        node.startsWith("https://flow-content.google/video/")
      ) {
        urlSet.add(node);
        const match = node.match(/flow-content\.google\/(?:image|video)\/([^/?]+)/i);
        if (match?.[1]) mediaSet.add(match[1]);
      } else {
        const trimmed = node.trim();
        if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
          try {
            walkNode(JSON.parse(trimmed), depth + 1);
          } catch {
            // ignore non-JSON strings
          }
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      if (node[0] === "wrb.fr" && typeof node[1] === "string") {
        if (videoScope && node[1] !== videoScope.rpcId) return;
        if (videoScope) scopedFrameCount++;
        rpcSet.add(node[1]);
        if (typeof node[2] === "string") {
          try {
            const inner = JSON.parse(node[2]) as unknown[];
            // Shape 1: operation record [null, 50, [[opId, projectId, sceneId, status, ...]]]
            const ops = Array.isArray(inner?.[2]) ? (inner[2] as unknown[]) : [];
            for (const row of videoScope ? ops : ops.slice(0, 1)) {
              if (!Array.isArray(row) || typeof row[0] !== "string" || !UUID_RE.test(row[0])) continue;
              if (!inVideoScope(row)) continue;
              opSet.add(row[0]);
            }
            // Shape 2: submit record [..., [[mediaId, projectId, workflowId, status]]]
            const items = Array.isArray(inner?.[3]) ? (inner[3] as unknown[]) : [];
            for (const row of items) {
              if (!Array.isArray(row) || typeof row[0] !== "string" || !UUID_RE.test(row[0])) continue;
              if (!inVideoScope(row)) continue;
              mediaSet.add(row[0]);
              if (typeof row[2] === "string" && UUID_RE.test(row[2])) opSet.add(row[2]);
            }
            if (!videoScope) walkNode(inner, depth + 1);
          } catch {
            // ignore malformed frame payload
          }
        }
        if (videoScope) return;
      } else if (node[0] === "er") {
        result.hasErrorFrame = true;
      }
      for (const item of node) {
        walkNode(item, depth + 1);
      }
    }
  };

  const cleaned = body.replace(/^\)\]\}'\s*\n?/, "");
  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("[")) continue;
    try {
      walkNode(JSON.parse(trimmed), 0);
    } catch {
      // ignore unparseable line
    }
  }

  if (!videoScope && opSet.size === 0 && mediaSet.size === 0) {
    const matches = body.match(UUID_GLOBAL_RE);
    if (matches) {
      for (const uuid of matches.slice(0, 6)) opSet.add(uuid);
    }
  }

  result.rpcIds = [...rpcSet];
  result.operationIds = [...opSet];
  result.mediaIds = [...mediaSet];
  result.urls = [...urlSet];

  if (videoScope && (scopedFrameCount > 1 || (observedOtherProject && !observedScopedProject))) {
    result.operationIds = [];
    result.mediaIds = [];
    result.scopeError = scopedFrameCount > 1 ? "ambiguous_rpc_frames" : "project_mismatch";
  }

  return result;
}

export interface RpcCaptureHandle {
  stop: () => void;
  events: Array<{ rpcId: string; status: number; telemetry: RpcTelemetryResult; rawSnippet: string }>;
}

/**
 * Attach a passive response listener to a Playwright Page to record batchexecute RPC telemetry
 * during a generation without modifying or replaying any network requests.
 */
export function attachPassiveRpcObserver(page: Page, filterRpcIds?: ReadonlySet<string>): RpcCaptureHandle {
  const events: RpcCaptureHandle["events"] = [];
  const handler = (response: Response) => {
    const url = response.url();
    if (!url.includes("batchexecute")) return;
    let rpcIdsParam = "";
    try {
      rpcIdsParam = new URL(url).searchParams.get("rpcids") ?? "";
    } catch {
      return;
    }
    const matchingRpc = rpcIdsParam
      .split(",")
      .map((s) => s.trim())
      .find((id) => !filterRpcIds || filterRpcIds.has(id));
    if (!matchingRpc) return;

    void response
      .text()
      .then((body) => {
        const telemetry = extractBatchTelemetry(body);
        events.push({
          rpcId: matchingRpc,
          status: response.status(),
          telemetry,
          rawSnippet: body.slice(0, 600),
        });
      })
      .catch(() => {
        // Ignore responses whose body is unavailable (e.g. aborted/redirected).
      });
  };

  page.on("response", handler);
  return {
    stop: () => page.off("response", handler),
    events,
  };
}
