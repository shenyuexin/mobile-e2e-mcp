import { execFile } from "node:child_process";
import type { Stats } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  VideoPrecheckConstraints,
  VideoPrecheckResult,
  VideoPrecheckViolation,
  VideoTechnicalMetadata,
} from "@mobile-e2e-mcp/contracts";
import { composeContactSheet } from "../contact-sheet.js";
import { VisionProviderError } from "./types.js";

export type VideoExecFileFn = (
  file: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>;

function defaultExecFile(file: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const enriched = error as Error & { stdout?: string; stderr?: string };
        enriched.stdout = typeof stdout === "string" ? stdout : "";
        enriched.stderr = typeof stderr === "string" ? stderr : "";
        reject(enriched);
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const VIDEO_MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

export function detectVideoMimeType(videoPath: string): string {
  const ext = path.extname(videoPath).toLowerCase();
  return VIDEO_MIME_BY_EXT[ext] ?? "video/mp4";
}

/** Parse ffprobe frame-rate fraction strings (e.g. "60/1", "30000/1001", "30"). */
export function parseFfprobeFraction(raw: string | undefined): number {
  if (!raw || typeof raw !== "string") return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const slash = trimmed.indexOf("/");
  if (slash >= 0) {
    const num = Number(trimmed.slice(0, slash));
    const den = Number(trimmed.slice(slash + 1));
    if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 0;
    return Math.max(0, Math.round((num / den) * 1000) / 1000);
  }
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/** Deterministic technical video inspection via local `ffprobe` CLI (no shell). */
export async function probeVideoMetadata(
  videoPath: string,
  options: { ffprobeBin?: string; execFileFn?: VideoExecFileFn } = {},
): Promise<VideoTechnicalMetadata> {
  let fileInfo: Stats;
  try {
    fileInfo = await stat(videoPath);
  } catch (error) {
    throw new VisionProviderError(
      "execution_failed",
      `Failed to stat video at ${videoPath}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }

  const ffprobeBin = options.ffprobeBin ?? "ffprobe";
  const execFn = options.execFileFn ?? defaultExecFile;
  let stdout: string;
  try {
    const out = await execFn(ffprobeBin, [
      "-v", "error",
      "-print_format", "json",
      "-show_format",
      "-show_streams",
      videoPath,
    ]);
    stdout = out.stdout;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      throw new VisionProviderError(
        "execution_failed",
        `ffprobe binary not found (${ffprobeBin}). Install ffmpeg/ffprobe (e.g. brew install ffmpeg / apt-get install ffmpeg).`,
        error,
      );
    }
    const detail = (error as { stderr?: string } | undefined)?.stderr?.trim() || (error instanceof Error ? error.message : String(error));
    throw new VisionProviderError("execution_failed", `ffprobe failed for ${videoPath}: ${detail}`, error);
  }

  let parsed: {
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: unknown;
      height?: unknown;
      avg_frame_rate?: string;
      r_frame_rate?: string;
    }>;
    format?: { duration?: unknown; bit_rate?: unknown };
  };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch (error) {
    throw new VisionProviderError("invalid_response", "ffprobe returned non-JSON metadata.", error);
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");
  const durationNum = Number(parsed.format?.duration ?? 0);
  const bitrateNum = Number(parsed.format?.bit_rate);
  const fps = parseFfprobeFraction(videoStream?.avg_frame_rate) || parseFfprobeFraction(videoStream?.r_frame_rate);

  return {
    videoPath,
    sizeBytes: fileInfo.size,
    durationSec: Number.isFinite(durationNum) && durationNum > 0 ? durationNum : 0,
    width: Number(videoStream?.width) || 0,
    height: Number(videoStream?.height) || 0,
    fps,
    ...(videoStream?.codec_name ? { codec: videoStream.codec_name } : {}),
    hasAudio: Boolean(audioStream),
    ...(audioStream?.codec_name ? { audioCodec: audioStream.codec_name } : {}),
    ...(Number.isFinite(bitrateNum) && bitrateNum > 0 ? { bitrateBps: bitrateNum } : {}),
  };
}

/** Deterministic pass/fail gate on probed video technical properties. */
export function evaluateVideoPrecheck(
  metadata: VideoTechnicalMetadata,
  constraints: VideoPrecheckConstraints = {},
): VideoPrecheckResult {
  const violations: VideoPrecheckViolation[] = [];
  if (constraints.minDurationSec !== undefined && metadata.durationSec < constraints.minDurationSec) {
    violations.push({ check: "minDurationSec", expected: `>= ${constraints.minDurationSec}s`, actual: `${metadata.durationSec}s` });
  }
  if (constraints.maxDurationSec !== undefined && metadata.durationSec > constraints.maxDurationSec) {
    violations.push({ check: "maxDurationSec", expected: `<= ${constraints.maxDurationSec}s`, actual: `${metadata.durationSec}s` });
  }
  if (constraints.minWidth !== undefined && metadata.width < constraints.minWidth) {
    violations.push({ check: "minWidth", expected: `>= ${constraints.minWidth}px`, actual: `${metadata.width}px` });
  }
  if (constraints.minHeight !== undefined && metadata.height < constraints.minHeight) {
    violations.push({ check: "minHeight", expected: `>= ${constraints.minHeight}px`, actual: `${metadata.height}px` });
  }
  if (constraints.minFps !== undefined && metadata.fps < constraints.minFps) {
    violations.push({ check: "minFps", expected: `>= ${constraints.minFps}fps`, actual: `${metadata.fps}fps` });
  }
  if (constraints.maxSizeBytes !== undefined && metadata.sizeBytes > constraints.maxSizeBytes) {
    violations.push({ check: "maxSizeBytes", expected: `<= ${constraints.maxSizeBytes}B`, actual: `${metadata.sizeBytes}B` });
  }
  if (constraints.requireAudio === true && !metadata.hasAudio) {
    violations.push({ check: "requireAudio", expected: "audio stream present", actual: "no audio stream" });
  }
  return { passed: violations.length === 0, metadata, violations };
}

export function computeSampleTimestamps(
  durationSec: number,
  options: { maxFrames?: number; startSec?: number; endSec?: number } = {},
): number[] {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const maxFrames = Math.min(16, Math.max(1, Math.floor(options.maxFrames ?? 9)));
  const start = Math.min(safeDuration, Math.max(0, options.startSec ?? 0));
  const rawEnd = options.endSec !== undefined ? options.endSec : safeDuration;
  const end = Math.min(safeDuration, Math.max(start, rawEnd));
  const round2 = (n: number): number => Math.round(n * 100) / 100;
  const span = end - start;
  if (maxFrames === 1 || span <= 0.01) {
    return [round2(start)];
  }
  // Keep final sample safely inside the last frame PTS even for 15-24fps clips.
  const tailMargin = end === safeDuration && safeDuration > 0.2 ? Math.min(0.12, safeDuration * 0.05) : 0;
  const effectiveEnd = Math.max(start, end - tailMargin);
  const timestamps: number[] = [];
  for (let i = 0; i < maxFrames; i += 1) {
    const t = start + ((effectiveEnd - start) * i) / (maxFrames - 1);
    timestamps.push(round2(t));
  }
  return timestamps;
}

async function hasNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function invokeFfmpegFrame(
  execFn: VideoExecFileFn,
  ffmpegBin: string,
  args: string[],
  label: string,
): Promise<void> {
  try {
    await execFn(ffmpegBin, args);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      throw new VisionProviderError(
        "execution_failed",
        `ffmpeg binary not found (${ffmpegBin}). Install ffmpeg (e.g. brew install ffmpeg / apt-get install ffmpeg).`,
        error,
      );
    }
    const detail = (error as { stderr?: string } | undefined)?.stderr?.trim() || (error instanceof Error ? error.message : String(error));
    throw new VisionProviderError("execution_failed", `ffmpeg keyframe extraction failed (${label}): ${detail}`, error);
  }
}

export interface ExtractVideoKeyframeContactSheetOptions {
  metadata?: VideoTechnicalMetadata;
  maxFrames?: number;
  startSec?: number;
  endSec?: number;
  outputPath?: string;
  ffmpegBin?: string;
  ffprobeBin?: string;
  execFileFn?: VideoExecFileFn;
}

export interface ExtractedVideoKeyframeContactSheet {
  contactSheetPath: string;
  timestampsSec: number[];
  frameCount: number;
  cleanupDir?: string;
}

/** Extract evenly-spaced keyframes with `ffmpeg` and compose a single contact sheet PNG via Jimp. */
export async function extractVideoKeyframeContactSheet(
  videoPath: string,
  options: ExtractVideoKeyframeContactSheetOptions = {},
): Promise<ExtractedVideoKeyframeContactSheet> {
  const execFn = options.execFileFn ?? defaultExecFile;
  const ffmpegBin = options.ffmpegBin ?? "ffmpeg";
  const metadata =
    options.metadata ??
    (await probeVideoMetadata(videoPath, { ffprobeBin: options.ffprobeBin, execFileFn: execFn }));
  const timestampsSec = computeSampleTimestamps(metadata.durationSec, {
    maxFrames: options.maxFrames,
    startSec: options.startSec,
    endSec: options.endSec,
  });

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-video-frames-"));
  const framePaths: string[] = [];
  const emittedTimestampsSec: number[] = [];
  try {
    for (let i = 0; i < timestampsSec.length; i += 1) {
      const t = timestampsSec[i] ?? 0;
      const framePath = path.join(tempDir, `frame-${String(i).padStart(2, "0")}.png`);
      await invokeFfmpegFrame(
        execFn,
        ffmpegBin,
        ["-v", "error", "-y", "-ss", String(t), "-i", videoPath, "-frames:v", "1", framePath],
        `at ${t}s`,
      );
      if (!(await hasNonEmptyFile(framePath))) {
        await invokeFfmpegFrame(
          execFn,
          ffmpegBin,
          ["-v", "error", "-y", "-sseof", "-0.15", "-i", videoPath, "-frames:v", "1", framePath],
          `sseof fallback after ${t}s`,
        );
      }
      if (await hasNonEmptyFile(framePath)) {
        framePaths.push(framePath);
        emittedTimestampsSec.push(t);
      }
    }
    if (framePaths.length === 0) {
      throw new VisionProviderError(
        "execution_failed",
        `ffmpeg extracted zero keyframes from ${videoPath}.`,
      );
    }

    const contactSheetPath = options.outputPath ?? path.join(tempDir, "contact-sheet.png");
    await composeContactSheet(
      framePaths.map((imagePath, index) => ({
        imagePath,
        label: `${(emittedTimestampsSec[index] ?? 0).toFixed(2)}s`,
      })),
      {
        outputPath: contactSheetPath,
        columns: Math.min(3, framePaths.length),
        scale: 1,
        maxTileWidth: 480,
      },
    );
    await Promise.all(framePaths.map((p) => rm(p, { force: true }).catch(() => {})));
    return {
      contactSheetPath,
      timestampsSec: emittedTimestampsSec,
      frameCount: framePaths.length,
      ...(options.outputPath ? {} : { cleanupDir: tempDir }),
    };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
