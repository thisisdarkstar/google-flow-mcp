import { randomUUID } from "node:crypto";
import { FlowError, type GenerationParams, type Job } from "./types.js";

export type JobRunner = (job: Job) => Promise<{
  files: string[];
  credits?: number;
  note?: string;
  operationIds?: string[];
  mediaIds?: string[];
}>;

export interface QueueOptions {
  pauseMinMs?: number;
  pauseMaxMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Serial job queue that drives Google Flow one generation at a time with randomized
 * human-paced pauses between consecutive generations.
 */
export class JobQueue {
  private readonly jobs = new Map<string, Job>();
  private working = false;
  private lastFinished = 0;
  private readonly pauseMinMs: number;
  private readonly pauseMaxMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  pausedReason: string | null = null;

  constructor(private readonly runner: JobRunner, options: QueueOptions = {}) {
    this.pauseMinMs = options.pauseMinMs ?? 25_000;
    this.pauseMaxMs = Math.max(this.pauseMinMs, options.pauseMaxMs ?? 70_000);
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  add(params: GenerationParams): Job {
    const job: Job = {
      id: randomUUID().slice(0, 8),
      status: "queued",
      params,
      files: [],
      attempts: 0,
      charged: "no",
      createdAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    void this.work();
    return job;
  }

  get busy(): boolean {
    return this.list().some((j) => j.status === "running");
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }

  cancel(id: string): Job | undefined {
    const job = this.jobs.get(id);
    if (job && job.status === "queued") {
      job.status = "cancelled";
      job.finishedAt = new Date().toISOString();
    }
    return job;
  }

  retry(id: string): Job | undefined {
    const job = this.jobs.get(id);
    if (job && (job.status === "failed" || job.status === "cancelled")) {
      if (job.charged === "unknown") {
        throw new FlowError(
          `Refusing to blindly retry job ${id} because charged status is "unknown". Check Flow assets first to avoid double-spending credits.`,
          {
            code: "RETRY_BLOCKED_CHARGED_UNKNOWN",
            charged: "unknown",
            next_action: "Call flow_assets to check whether the previous attempt actually generated media before creating a new job.",
          },
        );
      }
      job.status = "queued";
      job.error = undefined;
      job.error_code = undefined;
      job.next_action = undefined;
      job.finishedAt = undefined;
      void this.work();
    }
    return job;
  }

  async waitFor(jobIds: string[] | undefined, timeoutMs: number): Promise<{ finished: boolean; jobs: Job[] }> {
    const deadline = Date.now() + Math.max(1000, timeoutMs);
    const select = () =>
      jobIds?.length
        ? jobIds.map((id) => this.jobs.get(id)).filter((j): j is Job => Boolean(j))
        : this.list();

    const isDone = (jobs: Job[]) => jobs.every((j) => j.status !== "queued" && j.status !== "running");

    while (Date.now() < deadline && !isDone(select())) {
      await this.sleep(500);
    }
    const jobs = select();
    return { finished: isDone(jobs), jobs };
  }

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      while (true) {
        const next = this.list().find((j) => j.status === "queued");
        if (!next) break;

        // Apply human-paced pause only between real (non-dry-run) consecutive generations.
        if (this.lastFinished > 0 && !next.params.dry_run && this.pauseMaxMs > 0) {
          const targetDelay =
            this.pauseMinMs + Math.random() * (this.pauseMaxMs - this.pauseMinMs);
          const remaining = targetDelay - (Date.now() - this.lastFinished);
          if (remaining > 0) {
            this.pausedReason = `Human-paced cooldown (${Math.ceil(remaining / 1000)}s)`;
            await this.sleep(remaining);
            this.pausedReason = null;
          }
        }

        // Job may have been cancelled during the cooldown pause.
        if (next.status !== "queued") continue;

        next.status = "running";
        next.startedAt = new Date().toISOString();
        next.attempts += 1;

        try {
          const result = await this.runner(next);
          next.files = result.files;
          next.credits = result.credits;
          next.note = result.note;
          next.operationIds = result.operationIds;
          next.mediaIds = result.mediaIds;
          next.status = next.params.dry_run ? "dry_run" : "done";
          next.charged = next.params.dry_run ? "no" : (result.credits && result.credits > 0 ? "yes" : "no");
        } catch (err) {
          next.status = "failed";
          if (err instanceof FlowError) {
            next.error = err.message;
            next.error_code = err.code;
            next.charged = err.charged;
            next.next_action = err.nextAction;
          } else {
            next.error = err instanceof Error ? err.message : String(err);
            next.error_code = "FLOW_EXECUTION_ERROR";
            next.charged = next.params.type === "video" && !next.params.dry_run ? "unknown" : "no";
            next.next_action = "Check flow_assets and flow_status before retrying.";
          }
        } finally {
          next.finishedAt = new Date().toISOString();
          if (!next.params.dry_run) {
            this.lastFinished = Date.now();
          }
        }
      }
    } finally {
      this.pausedReason = null;
      this.working = false;
    }
  }
}
