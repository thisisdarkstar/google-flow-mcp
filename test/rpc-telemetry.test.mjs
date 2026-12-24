import test from "node:test";
import assert from "node:assert/strict";
import { extractBatchTelemetry, FLOW_RPC_CATALOG } from "../dist/safety/rpc-telemetry.js";

test("extractBatchTelemetry parses batchexecute XSSI frames and extracts UUIDs", () => {
  const opId = "11111111-2222-3333-4444-555555555555";
  const mediaId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const inner = JSON.stringify([
    null,
    50,
    [[opId, "proj-1", "scene-1", "PENDING"]],
    [[mediaId, "proj-1", opId, "QUEUED"]],
  ]);
  const body = `)]}'\n\n123\n${JSON.stringify([["wrb.fr", FLOW_RPC_CATALOG.GEN_VIDEO_T2V, inner]])}`;

  const result = extractBatchTelemetry(body, {
    videoScope: { rpcId: FLOW_RPC_CATALOG.GEN_VIDEO_T2V, projectId: "proj-1" },
  });

  assert.deepEqual(result.rpcIds, [FLOW_RPC_CATALOG.GEN_VIDEO_T2V]);
  assert.deepEqual(result.operationIds, [opId]);
  assert.deepEqual(result.mediaIds, [mediaId]);
  assert.equal(result.hasErrorFrame, false);
  assert.equal(result.scopeError, undefined);
});

test("extractBatchTelemetry flags project mismatch in scoped video telemetry", () => {
  const opId = "11111111-2222-3333-4444-555555555555";
  const inner = JSON.stringify([null, 50, [[opId, "other-project", "scene-1", "PENDING"]]]);
  const body = `)]}'\n${JSON.stringify([["wrb.fr", FLOW_RPC_CATALOG.GEN_VIDEO_I2V, inner]])}`;

  const result = extractBatchTelemetry(body, {
    videoScope: { rpcId: FLOW_RPC_CATALOG.GEN_VIDEO_I2V, projectId: "my-project" },
  });

  assert.equal(result.scopeError, "project_mismatch");
  assert.deepEqual(result.operationIds, []);
});

test("extractBatchTelemetry detects error frames", () => {
  const body = `)]}'\n${JSON.stringify([["er", null, null, null, null, 429]])}`;
  const result = extractBatchTelemetry(body);
  assert.equal(result.hasErrorFrame, true);
});
