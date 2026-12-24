import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertWithinBudget,
  getProjectLedgerSummary,
  recordCreditSpend,
  setProjectBudget,
} from "../dist/safety/ledger.js";

test("ledger enforces per-scene max_credits and cumulative project budget", () => {
  const dir = mkdtempSync(join(tmpdir(), "flow-ledger-"));
  try {
    setProjectBudget(dir, "proj-a", 30);
    assert.doesNotThrow(() => assertWithinBudget(dir, "proj-a", 15, 20, 50));
    assert.throws(() => assertWithinBudget(dir, "proj-a", 25, 20, 50), /exceeds max_credits/i);

    recordCreditSpend(dir, { id: "j1", project: "proj-a", kind: "video", credits: 20, promptSnippet: "shot 1" }, 50);
    const summary = getProjectLedgerSummary(dir, "proj-a", 50);
    assert.equal(summary.spent, 20);
    assert.equal(summary.remaining, 10);

    assert.throws(() => assertWithinBudget(dir, "proj-a", 15, 20, 50), /exceed the project budget/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
