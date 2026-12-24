#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ChromeManager } from "./chrome.js";
import { loadConfig } from "./config.js";
import { extractProjectId, FlowDriver } from "./flow.js";
import { assembleVideos, createContactSheet } from "./media.js";
import { sanitizeFileStem } from "./platform.js";
import { PLAYBOOK } from "./playbook.js";
import { JobQueue } from "./queue.js";
import { getProjectLedgerSummary, setProjectBudget } from "./safety/ledger.js";
import { findTechnique, TECHNIQUES } from "./techniques.js";
import {
  AssembleInput,
  BudgetInput,
  ContactSheetInput,
  DownloadInput,
  GenerateInput,
  JobIdInput,
  StatusInput,
  TrashInput,
  WaitInput,
} from "./tools.js";
import { FlowError } from "./types.js";

const config = loadConfig();
const chrome = new ChromeManager(config);
const driver = new FlowDriver(chrome, config);

const queue = new JobQueue(
  async (job) => {
    return driver.runGeneration(job);
  },
  { pauseMinMs: config.pauseMinMs, pauseMaxMs: config.pauseMaxMs },
);

const server = new McpServer({
  name: "google-flow-mcp",
  version: "1.0.0",
});

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

async function respond(work: Promise<unknown>, extra: Record<string, unknown> = {}): Promise<ToolResult> {
  try {
    const data = await work;
    const body = Array.isArray(data) ? { items: data, ...extra } : { ...(data as Record<string, unknown>), ...extra };
    return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
  } catch (err) {
    if (err instanceof FlowError) {
      return { content: [{ type: "text", text: JSON.stringify(err.toJSON(), null, 2) }], isError: true };
    }
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              error: err instanceof Error ? err.message : String(err),
              charged: "no",
            },
            null,
            2,
          ),
        },
      ],
      isError: true,
    };
  }
}

interface SlowTask {
  task_id: string;
  tool: string;
  started: string;
  status: "running" | "done" | "failed";
  result?: unknown;
  error?: string;
}

const slowTasks = new Map<string, SlowTask>();

/**
 * Wraps potentially slow browser calls so no MCP tool call ever hits a 60s client timeout.
 */
async function patient(tool: string, work: Promise<unknown>): Promise<unknown> {
  const task: SlowTask = {
    task_id: `task-${randomUUID().slice(0, 8)}`,
    tool,
    started: new Date().toISOString(),
    status: "running",
  };
  const settled = work.then(
    (result) => {
      task.status = "done";
      task.result = result;
    },
    (err) => {
      task.status = "failed";
      task.error = err instanceof Error ? err.message : String(err);
    },
  );
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), config.patienceMs);
  });
  const winner = await Promise.race([settled.then(() => "settled" as const), timeout]);
  if (timer) clearTimeout(timer);
  if (winner === "settled") return work;
  slowTasks.set(task.task_id, task);
  return {
    still_working: true,
    task_id: task.task_id,
    note: `Flow is still working on ${tool}. Call flow_wait with job_ids: ["${task.task_id}"] to collect the result. Do NOT repeat the original call.`,
  };
}

server.registerTool(
  "flow_status",
  {
    title: "Flow status",
    description:
      "Check Google Flow session status (signed in, project open, layout, plan, remaining credits, active safety cooldown), queue state, and the prompt/model playbook. Call this first.",
    inputSchema: StatusInput,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  (args) =>
    respond(patient("flow_status", driver.getState(args.detailed)), {
      queue: {
        busy: queue.busy,
        paused_reason: queue.pausedReason,
        counts: queue.list().reduce<Record<string, number>>((acc, j) => {
          acc[j.status] = (acc[j.status] ?? 0) + 1;
          return acc;
        }, {}),
      },
      playbook: PLAYBOOK,
    }),
);

server.registerTool(
  "flow_generate",
  {
    title: "Queue Flow image/video generations",
    description: config.noSpend
      ? "Queue image generations in Google Flow (--no-spend mode active: paid video generation is DISABLED). Use dry_run: true to prepare without submitting."
      : "Queue one or more image or video generations in the open Google Flow project. Runs serially with human-paced pauses, reads live credit quotes, enforces max_credits and project budget caps, and monitors safety signals.",
    inputSchema: GenerateInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async (args) => {
    const outDir = join(config.outputDir, sanitizeFileStem(args.project_name));
    const defaultCap = args.max_credits ?? config.defaultMaxCredits;
    const queued: Array<{ job_id: string; type: string; file_stem: string; dry_run: boolean }> = [];
    let prevJobId: string | undefined;

    for (let i = 0; i < args.scenes.length; i++) {
      const scene = args.scenes[i];
      if (config.noSpend && scene.type === "video") {
        return respond(
          Promise.reject(
            new FlowError("Video generation is blocked because --no-spend mode is enabled.", {
              code: "NO_SPEND_MODE",
              charged: "no",
              next_action: "Use type: 'image' (0 credits) or restart without --no-spend.",
            }),
          ),
        );
      }

      const tech = scene.technique ? findTechnique(scene.technique) : undefined;
      const fullPrompt = tech ? `${scene.prompt.trim()} ${tech.prompt_suffix}` : scene.prompt.trim();
      const stem = `scene-${String(i + 1).padStart(2, "0")}`;
      const chainFromPath =
        scene.chain_previous && prevJobId ? queue.get(prevJobId)?.files?.[0] : undefined;

      const job = queue.add({
        prompt: fullPrompt,
        type: scene.type,
        model: scene.model,
        aspect_ratio: scene.aspect_ratio,
        duration: scene.duration,
        resolution: scene.resolution,
        variants: scene.variants,
        max_credits: scene.max_credits ?? defaultCap,
        dry_run: scene.dry_run,
        first_frame: scene.first_frame,
        last_frame: scene.last_frame,
        reference_images: scene.reference_images,
        chain_from: chainFromPath,
        technique: tech?.id,
        retries: scene.retries ?? 1,
        output_dir: outDir,
        file_stem: stem,
      });

      prevJobId = job.id;
      queued.push({
        job_id: job.id,
        type: scene.type,
        file_stem: stem,
        dry_run: Boolean(scene.dry_run),
      });
    }

    return respond(
      Promise.resolve({
        output_dir: outDir,
        jobs: queued,
        note: "Call flow_wait with these job_ids to poll until finished is true.",
      }),
    );
  },
);

server.registerTool(
  "flow_wait",
  {
    title: "Wait for Flow jobs",
    description:
      "Wait for queued generation jobs or slow task_id calls (returns within ~40 s). Call repeatedly until finished is true.",
    inputSchema: WaitInput,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async (args) => {
    const isTask = (id: string) => slowTasks.has(id) || id.startsWith("task-");
    const taskIds = (args.job_ids ?? []).filter(isTask);
    const jobIds = args.job_ids?.filter((id) => !isTask(id));
    const timeoutMs = Math.min((args.timeout_seconds ?? 35) * 1000, config.waitMs);
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline && taskIds.some((id) => slowTasks.get(id)?.status === "running")) {
      await new Promise((r) => setTimeout(r, 500));
    }

    const tasks = taskIds.map(
      (id) =>
        slowTasks.get(id) ?? {
          task_id: id,
          status: "unknown",
          note: "Server restarted since this task was created. Check flow_assets before retrying.",
        },
    );
    const tasksDone = tasks.every((t) => t.status !== "running");
    if (taskIds.length > 0 && (!jobIds || jobIds.length === 0)) {
      return respond(Promise.resolve({ finished: tasksDone, tasks }));
    }

    const leftMs = Math.max(1000, deadline - Date.now());
    const result = await queue.waitFor(jobIds, leftMs);
    return respond(
      Promise.resolve({
        finished: result.finished && tasksDone,
        paused_reason: queue.pausedReason,
        jobs: result.jobs,
        ...(tasks.length ? { tasks } : {}),
      }),
    );
  },
);

server.registerTool(
  "flow_cancel",
  {
    title: "Cancel queued Flow job",
    description: "Cancel a job that has not started running yet.",
    inputSchema: JobIdInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  (args) => respond(Promise.resolve({ job: queue.cancel(args.job_id) ?? null })),
);

server.registerTool(
  "flow_retry",
  {
    title: "Retry failed/cancelled Flow job",
    description:
      "Re-queue a failed or cancelled job. Refuses to retry jobs whose charged status is 'unknown' to prevent double-spending.",
    inputSchema: JobIdInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
  (args) =>
    respond(
      Promise.resolve().then(() => {
        const job = queue.retry(args.job_id);
        if (!job) throw new FlowError(`Job "${args.job_id}" not found.`, { code: "JOB_NOT_FOUND", charged: "no", next_action: "Check flow_wait for valid job ids." });
        return { job };
      }),
    ),
);

server.registerTool(
  "flow_assets",
  {
    title: "List Flow project assets",
    description: "List images, videos, and characters currently visible in the open Google Flow project.",
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  () => respond(patient("flow_assets", driver.listAssets())),
);

server.registerTool(
  "flow_download",
  {
    title: "Download Flow asset",
    description: "Download an existing image or video from the open Flow project without regenerating (0 credits).",
    inputSchema: DownloadInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  (args) => {
    const outDir = join(config.outputDir, sanitizeFileStem(args.project_name));
    return respond(patient("flow_download", driver.downloadAsset(args.title, outDir)));
  },
);

server.registerTool(
  "flow_trash",
  {
    title: "Move Flow asset to Trash",
    description: "Move a single Flow asset with an exact unique title to Flow's Trash (recoverable).",
    inputSchema: TrashInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  (args) => respond(patient("flow_trash", driver.trashAsset(args.title))),
);

server.registerTool(
  "flow_budget",
  {
    title: "Inspect or set project credit budget",
    description: "Check spent credits vs. budget for the current (or specified) Flow project, or update the budget cap.",
    inputSchema: BudgetInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  async (args) => {
    let projectId = args.project_id;
    if (!projectId) {
      const state = await driver.getState(false).catch(() => null);
      projectId = state ? extractProjectId(state.url) : "default";
    }
    if (args.set_budget !== undefined) {
      setProjectBudget(config.homeDir, projectId, args.set_budget);
    }
    return respond(
      Promise.resolve(
        getProjectLedgerSummary(config.homeDir, projectId, config.defaultProjectBudget),
      ),
    );
  },
);

server.registerTool(
  "flow_techniques",
  {
    title: "List film technique prompt presets",
    description: "Return curated camera, lighting, product, transition, and style prompt presets usable via technique in flow_generate.",
    annotations: { readOnlyHint: true },
  },
  () => respond(Promise.resolve({ techniques: TECHNIQUES })),
);

server.registerTool(
  "flow_contact_sheet",
  {
    title: "Generate video QA contact sheet",
    description: "Extract a 4x2 frame grid image from a local video file using FFmpeg for quick visual inspection (0 credits).",
    inputSchema: ContactSheetInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  (args) => {
    const outPath = args.out_path || `${args.video_path}.contact-sheet.jpg`;
    return respond(Promise.resolve().then(() => ({ file: createContactSheet(args.video_path, outPath) })));
  },
);

server.registerTool(
  "flow_assemble",
  {
    title: "Assemble video clips",
    description: "Join multiple local MP4 clips into one MP4 with optional background audio/narration using local FFmpeg (0 credits).",
    inputSchema: AssembleInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  (args) =>
    respond(
      Promise.resolve().then(() => ({
        file: assembleVideos(args.clip_paths, args.out_path, {
          audioPath: args.audio_path,
          clipVolume: args.clip_volume,
        }),
      })),
    ),
);

const transport = new StdioServerTransport();
await server.connect(transport);
