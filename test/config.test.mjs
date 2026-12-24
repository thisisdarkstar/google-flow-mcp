import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../dist/config.js";
import { sanitizeFileStem } from "../dist/platform.js";

test("loadConfig respects --no-spend and env overrides", () => {
  const cfg = loadConfig(["--no-spend", "--debug"], {
    FLOW_MCP_CDP_PORT: "9444",
    FLOW_MCP_MAX_CREDITS: "40",
    FLOW_MCP_PROJECT_BUDGET: "100",
  });
  assert.equal(cfg.noSpend, true);
  assert.equal(cfg.debug, true);
  assert.equal(cfg.cdpPort, 9444);
  assert.equal(cfg.cdpUrl, "http://127.0.0.1:9444");
  assert.equal(cfg.defaultMaxCredits, 40);
  assert.equal(cfg.defaultProjectBudget, 100);
});

test("sanitizeFileStem cleans unsafe characters", () => {
  assert.equal(sanitizeFileStem("Hello World! / Scene #1"), "hello-world-scene-1");
  assert.equal(sanitizeFileStem("   "), "item");
});
