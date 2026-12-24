import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertAccountActive,
  clearAccountCooldown,
  detectSafetySignal,
  getAccountCooldown,
  tripAccountCooldown,
} from "../dist/safety/circuit-breaker.js";

test("detectSafetySignal recognizes unusual activity, captcha, and rate limit", () => {
  assert.equal(detectSafetySignal("PUBLIC_ERROR_UNUSUAL_ACTIVITY detected"), "unusual_activity");
  assert.equal(detectSafetySignal("Please verify you are human to continue"), "captcha_gate");
  assert.equal(detectSafetySignal("RESOURCE_EXHAUSTED: quota exceeded"), "rate_limit");
  assert.equal(detectSafetySignal("All good, image ready"), null);
});

test("circuit breaker persists cooldown and blocks until expiry", () => {
  const dir = mkdtempSync(join(tmpdir(), "flow-cb-"));
  try {
    const now = 1_700_000_000_000;
    tripAccountCooldown(dir, "User@Example.com", "rate_limit", { now, rpc: "ogiZ0b" });
    const status = getAccountCooldown(dir, "user@example.com", now + 10_000);
    assert.equal(status.active, true);
    assert.equal(status.reason, "rate_limit");
    assert.equal(status.remainingSec, 290);

    assert.throws(() => assertAccountActive(dir, "user@example.com", now + 10_000), /cooldown active/i);
    assert.doesNotThrow(() => assertAccountActive(dir, "user@example.com", now + 400_000));

    clearAccountCooldown(dir, "user@example.com");
    assert.equal(getAccountCooldown(dir, "user@example.com", now + 10_000).active, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
