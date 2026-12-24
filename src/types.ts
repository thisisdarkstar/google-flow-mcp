export type ChargedState = "no" | "yes" | "unknown";

export type MediaType = "image" | "video";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled" | "dry_run";

export type FlowLayout = "classic" | "agent_first" | "unknown";

export interface FlowErrorDetails {
  code: string;
  charged: ChargedState;
  next_action: string;
  context?: Record<string, unknown>;
}

/**
 * Structured error carrying credit-charge certainty and recovery guidance
 * (inspired by gflow-cli's charged: yes/no/unknown error contract).
 */
export class FlowError extends Error {
  readonly code: string;
  readonly charged: ChargedState;
  readonly nextAction: string;
  readonly context?: Record<string, unknown>;

  constructor(message: string, details: FlowErrorDetails) {
    super(message);
    this.name = "FlowError";
    this.code = details.code;
    this.charged = details.charged;
    this.nextAction = details.next_action;
    this.context = details.context;
  }

  toJSON(): Record<string, unknown> {
    return {
      error: this.message,
      code: this.code,
      charged: this.charged,
      next_action: this.nextAction,
      ...(this.context ? { context: this.context } : {}),
    };
  }
}

export interface FlowState {
  url: string;
  signedIn: boolean;
  inProject: boolean;
  layout?: FlowLayout;
  account?: string;
  plan?: string;
  credits_remaining?: number;
  composer?: string;
  hint?: string;
  cooldown?: {
    active: boolean;
    remaining_sec: number;
    reason: string | null;
    held_until: string | null;
  };
  no_spend_mode?: boolean;
}

export interface RpcTelemetryResult {
  rpcIds: string[];
  operationIds: string[];
  mediaIds: string[];
  urls: string[];
  hasErrorFrame: boolean;
  scopeError?: "ambiguous_rpc_frames" | "project_mismatch";
}

export interface GenerationParams {
  prompt: string;
  type: MediaType;
  model?: string;
  aspect_ratio?: string;
  duration?: number;
  resolution?: "360p" | "720p";
  variants?: number;
  max_credits: number;
  dry_run?: boolean;
  first_frame?: string;
  last_frame?: string;
  reference_images?: string[];
  chain_from?: string;
  edit_asset?: string;
  extend_asset?: string;
  technique?: string;
  retries: number;
  output_dir: string;
  file_stem: string;
  download_quality?: "original" | "upscaled";
}

export interface Job {
  id: string;
  status: JobStatus;
  params: GenerationParams;
  files: string[];
  attempts: number;
  credits?: number;
  charged?: ChargedState;
  operationIds?: string[];
  mediaIds?: string[];
  progress?: string;
  note?: string;
  error?: string;
  error_code?: string;
  next_action?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface FlowAsset {
  title: string;
  kind: "image" | "video" | "scene" | "character" | "unknown";
  mediaId?: string;
  url?: string;
}

export interface TechniquePreset {
  id: string;
  category: "camera" | "lighting" | "transition" | "product" | "style";
  name: string;
  description: string;
  prompt_suffix: string;
}
