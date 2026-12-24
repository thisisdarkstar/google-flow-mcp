import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findFfmpeg } from "./platform.js";

function requireFfmpeg(): string {
  const bin = findFfmpeg();
  if (!bin) {
    throw new Error(
      "FFmpeg is not installed or not on PATH. Install it (Windows: `winget install Gyan.FFmpeg`, macOS: `brew install ffmpeg`).",
    );
  }
  return bin;
}

/**
 * Extract the last frame of a video as a PNG image (used for chaining consecutive shots).
 */
export function extractLastFrame(videoPath: string, outPngPath: string): string {
  const ffmpeg = requireFfmpeg();
  if (!existsSync(videoPath)) throw new Error(`Video file not found: ${videoPath}`);
  mkdirSync(dirname(outPngPath), { recursive: true });
  const res = spawnSync(
    ffmpeg,
    ["-y", "-sseof", "-0.1", "-i", videoPath, "-frames:v", "1", "-update", "1", outPngPath],
    { encoding: "utf8", windowsHide: true },
  );
  if (res.status !== 0 || !existsSync(outPngPath)) {
    throw new Error(`FFmpeg failed to extract last frame: ${res.stderr || res.stdout}`);
  }
  return outPngPath;
}

/**
 * Generate a 4x2 (8-frame) contact sheet image for visual QA review of a generated video
 * (inspired by Mitanshp5/Google-Flow_MCP's video-reviewer).
 */
export function createContactSheet(videoPath: string, outImagePath: string): string {
  const ffmpeg = requireFfmpeg();
  if (!existsSync(videoPath)) throw new Error(`Video file not found: ${videoPath}`);
  mkdirSync(dirname(outImagePath), { recursive: true });

  // Probe duration via ffprobe if available, else sample 1fps and tile 4x2.
  const vf = "fps=1,scale=480:-1,tile=4x2";
  const res = spawnSync(
    ffmpeg,
    ["-y", "-i", videoPath, "-vf", vf, "-frames:v", "1", "-q:v", "3", outImagePath],
    { encoding: "utf8", windowsHide: true },
  );
  if (res.status !== 0 || !existsSync(outImagePath)) {
    throw new Error(`FFmpeg failed to create contact sheet: ${res.stderr || res.stdout}`);
  }
  return outImagePath;
}

/**
 * Concatenate multiple video clips into a single MP4 using FFmpeg concat demuxer.
 * Falls back to re-encoding if stream copy fails (e.g. mixed resolutions).
 */
export function assembleVideos(
  clipPaths: string[],
  outPath: string,
  options: { audioPath?: string; clipVolume?: number } = {},
): string {
  const ffmpeg = requireFfmpeg();
  if (clipPaths.length === 0) throw new Error("No video clips provided to assemble.");
  for (const p of clipPaths) {
    if (!existsSync(p)) throw new Error(`Clip not found: ${p}`);
  }
  mkdirSync(dirname(outPath), { recursive: true });

  const listFile = join(tmpdir(), `flow-concat-${Date.now()}.txt`);
  const content = clipPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n");
  writeFileSync(listFile, content, "utf8");

  try {
    const args = ["-y", "-f", "concat", "-safe", "0", "-i", listFile];
    if (options.audioPath) {
      if (!existsSync(options.audioPath)) throw new Error(`Audio file not found: ${options.audioPath}`);
      args.push("-i", options.audioPath);
      const vol = options.clipVolume ?? 0.25;
      args.push(
        "-filter_complex",
        `[0:a]volume=${vol}[va];[va][1:a]amix=inputs=2:duration=first[aout]`,
        "-map",
        "0:v",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        outPath,
      );
    } else {
      args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", outPath);
    }

    const res = spawnSync(ffmpeg, args, { encoding: "utf8", windowsHide: true });
    if (res.status !== 0 || !existsSync(outPath)) {
      throw new Error(`FFmpeg assemble failed: ${res.stderr || res.stdout}`);
    }
    return outPath;
  } finally {
    if (existsSync(listFile)) {
      try {
        unlinkSync(listFile);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
