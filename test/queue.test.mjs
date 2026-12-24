import test from "node:test";
import assert from "node:assert/strict";
import { JobQueue } from "../dist/queue.js";
import { FlowError } from "../dist/types.js";

const baseParams = {
  prompt: "test prompt",
  type: "image",
  max_credits: 25,
  retries: 0,
  output_dir: "/tmp",
  file_stem: "scene-01",
};

test("JobQueue executes jobs serially and supports cancel", async () => {
  const order = [];
  const queue = new JobQueue(
    async (job) => {
      order.push(job.params.file_stem);
      return { files: [`${job.params.file_stem}.png`], credits: 0 };
    },
    { pauseMinMs: 0, pauseMaxMs: 0, sleep: async () => {} },
  );

  const j1 = queue.add({ ...baseParams, file_stem: "scene-01" });
  const j2 = queue.add({ ...baseParams, file_stem: "scene-02" });
  queue.cancel(j2.id);

  const res = await queue.waitFor([j1.id, j2.id], 5000);
  assert.equal(res.finished, true);
  assert.equal(queue.get(j1.id)?.status, "done");
  assert.equal(queue.get(j2.id)?.status, "cancelled");
  assert.deepEqual(order, ["scene-01"]);
});

test("JobQueue blocks blind retry when charged is unknown", async () => {
  const queue = new JobQueue(
    async () => {
      throw new FlowError("Network drop during submit", {
        code: "SUBMISSION_UNKNOWN",
        charged: "unknown",
        next_action: "Check flow_assets first.",
      });
    },
    { pauseMinMs: 0, pauseMaxMs: 0, sleep: async () => {} },
  );

  const job = queue.add({ ...baseParams, type: "video" });
  await queue.waitFor([job.id], 5000);

  assert.equal(queue.get(job.id)?.status, "failed");
  assert.equal(queue.get(job.id)?.charged, "unknown");
  assert.throws(() => queue.retry(job.id), /double-spending/i);
});
