import { z } from "zod";

export const StatusInput = z.object({
  detailed: z
    .boolean()
    .optional()
    .default(true)
    .describe("If true, opens the account panel briefly to read plan, account email, and remaining credits."),
});

export const SceneInput = z.object({
  prompt: z.string().min(1).describe("Detailed English prompt describing one continuous shot."),
  type: z.enum(["image", "video"]).default("image").describe("image (0 credits) or video (spends credits)."),
  model: z
    .string()
    .optional()
    .describe("Optional model name (e.g. 'Nano Banana 3', 'Omni 1.2 Flash', 'Veo 3.1 - Lite')."),
  aspect_ratio: z
    .string()
    .optional()
    .describe("Aspect ratio such as '16:9', '9:16', '1:1', '4:3', '3:4'."),
  duration: z
    .number()
    .int()
    .min(3)
    .max(15)
    .optional()
    .describe("Video duration in seconds (3-15 for Omni 1.2 Flash; 4, 6, or 8 for Veo 3.1 Lite)."),
  resolution: z
    .enum(["360p", "720p"])
    .optional()
    .describe("Video resolution. 360p is ~1/3 the credit cost of 720p."),
  variants: z
    .number()
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe("Number of output variants (1-4)."),
  max_credits: z
    .number()
    .nonnegative()
    .optional()
    .describe("Override max credits allowed for this scene."),
  dry_run: z
    .boolean()
    .optional()
    .default(false)
    .describe("If true, fills prompt/settings and reads quote WITHOUT clicking Generate or spending credits."),
  first_frame: z
    .string()
    .optional()
    .describe("Absolute path to a start-frame image for image-to-video."),
  last_frame: z
    .string()
    .optional()
    .describe("Absolute path to an end-frame image."),
  reference_images: z
    .array(z.string())
    .max(3)
    .optional()
    .describe("Up to 3 local reference image paths for character/product consistency."),
  chain_previous: z
    .boolean()
    .optional()
    .default(false)
    .describe("If true, extracts the last frame of the previous scene in this call as this scene's start frame (requires FFmpeg)."),
  technique: z
    .string()
    .optional()
    .describe("Optional technique preset id from flow_techniques (e.g. 'slow-push-in', 'macro-product')."),
  retries: z
    .number()
    .int()
    .min(0)
    .max(2)
    .optional()
    .default(1),
});

export const GenerateInput = z.object({
  project_name: z
    .string()
    .optional()
    .default("session")
    .describe("Subfolder name under output directory where generated files are saved."),
  max_credits: z
    .number()
    .nonnegative()
    .optional()
    .describe("Default credit cap applied to each scene that does not specify its own."),
  scenes: z.array(SceneInput).min(1).max(20).describe("Ordered list of scenes to queue serially."),
});

export const WaitInput = z.object({
  job_ids: z
    .array(z.string())
    .optional()
    .describe("Specific job ids or slow task ids (task-...) to wait for. Omit to wait for all queued jobs."),
  timeout_seconds: z
    .number()
    .int()
    .min(1)
    .max(45)
    .optional()
    .default(35)
    .describe("Max seconds to wait before returning (capped safely below typical 60s MCP client timeouts)."),
});

export const JobIdInput = z.object({
  job_id: z.string().min(1).describe("The job id returned by flow_generate."),
});

export const DownloadInput = z.object({
  title: z.string().min(1).describe("Exact asset title from flow_assets."),
  project_name: z.string().optional().default("downloads"),
});

export const TrashInput = z.object({
  title: z.string().min(1).describe("Exact asset title from flow_assets to move to Flow's Trash."),
});

export const BudgetInput = z.object({
  project_id: z.string().optional().describe("Flow project id. Defaults to the currently open project."),
  set_budget: z.number().nonnegative().optional().describe("Optional new credit budget cap to persist."),
});

export const ContactSheetInput = z.object({
  video_path: z.string().min(1).describe("Absolute path to a local MP4 video file."),
  out_path: z.string().optional().describe("Optional output PNG/JPG path for the 4x2 contact sheet."),
});

export const AssembleInput = z.object({
  clip_paths: z.array(z.string()).min(1).describe("Ordered list of local MP4 clip paths."),
  out_path: z.string().min(1).describe("Absolute output path for the joined MP4."),
  audio_path: z.string().optional().describe("Optional narration or music track path to mix in."),
  clip_volume: z.number().min(0).max(2).optional().default(0.25),
});
