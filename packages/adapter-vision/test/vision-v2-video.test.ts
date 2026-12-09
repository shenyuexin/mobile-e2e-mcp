import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { VisualCheckQuestion } from "@mobile-e2e-mcp/contracts";
import {
  GeminiDecisionsJudgeProvider,
  OpenAiCompatibleJudgeProvider,
  VisionProviderError,
  VisualJudgeService,
  computeSampleTimestamps,
  detectVideoMimeType,
  evaluateVideoPrecheck,
  extractVideoKeyframeContactSheet,
  parseFfprobeFraction,
  probeVideoMetadata,
  type VideoExecFileFn,
  type VisionFetchFn,
} from "../src/index.ts";

const FAKE_VIDEO_BYTES = Buffer.from("00000018667479706d703432", "hex");
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function makeFakeFfprobeJson(overrides: {
  duration?: string;
  width?: number;
  height?: number;
  fps?: string;
  hasAudio?: boolean;
} = {}): string {
  const streams: Array<Record<string, unknown>> = [
    {
      codec_type: "video",
      codec_name: "h264",
      width: overrides.width ?? 1280,
      height: overrides.height ?? 720,
      avg_frame_rate: overrides.fps ?? "60/1",
      r_frame_rate: overrides.fps ?? "60/1",
    },
  ];
  if (overrides.hasAudio !== false) {
    streams.push({ codec_type: "audio", codec_name: "aac" });
  }
  return JSON.stringify({
    streams,
    format: { duration: overrides.duration ?? "8.5", bit_rate: "2400000" },
  });
}

const VIDEO_QUESTIONS: VisualCheckQuestion[] = [
  { id: "smooth_ui", prompt: "Does the UI transition smoothly?", kind: "boolean", expectedAnswer: true },
  { id: "quality", prompt: "Visual clarity score", kind: "score", minScore: 0.7 },
];

test("parseFfprobeFraction, detectVideoMimeType, and computeSampleTimestamps handle edge cases", () => {
  assert.equal(parseFfprobeFraction("60/1"), 60);
  assert.equal(parseFfprobeFraction("30000/1001"), 29.97);
  assert.equal(parseFfprobeFraction("0/0"), 0);
  assert.equal(parseFfprobeFraction(undefined), 0);

  assert.equal(detectVideoMimeType("/tmp/clip.mp4"), "video/mp4");
  assert.equal(detectVideoMimeType("/tmp/clip.MOV"), "video/quicktime");
  assert.equal(detectVideoMimeType("/tmp/clip.webm"), "video/webm");

  const full = computeSampleTimestamps(10, { maxFrames: 5 });
  assert.equal(full.length, 5);
  assert.equal(full[0], 0);
  assert.ok((full[4] ?? 0) >= 9.85 && (full[4] ?? 0) < 10);

  const clipped = computeSampleTimestamps(12, { maxFrames: 3, startSec: 2, endSec: 8 });
  assert.deepEqual(clipped, [2, 5, 8]);

  assert.deepEqual(computeSampleTimestamps(10, { maxFrames: 1, startSec: 3 }), [3]);
  assert.equal(computeSampleTimestamps(20, { maxFrames: 99 }).length, 16);
});

test("probeVideoMetadata parses ffprobe JSON and maps ENOENT to VisionProviderError", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-video-probe-"));
  const videoPath = path.join(dir, "sample.mp4");
  await writeFile(videoPath, FAKE_VIDEO_BYTES);
  try {
    const mockExec: VideoExecFileFn = async () => ({
      stdout: makeFakeFfprobeJson({ duration: "6.25", width: 1440, height: 900, fps: "30000/1001", hasAudio: true }),
      stderr: "",
    });
    const metadata = await probeVideoMetadata(videoPath, { execFileFn: mockExec });
    assert.equal(metadata.durationSec, 6.25);
    assert.equal(metadata.width, 1440);
    assert.equal(metadata.height, 900);
    assert.equal(metadata.fps, 29.97);
    assert.equal(metadata.hasAudio, true);
    assert.equal(metadata.codec, "h264");

    const precheckPass = evaluateVideoPrecheck(metadata, { minDurationSec: 2, minWidth: 1280, minFps: 24, requireAudio: true });
    assert.equal(precheckPass.passed, true);
    assert.equal(precheckPass.violations.length, 0);

    const precheckFail = evaluateVideoPrecheck(metadata, { minWidth: 1920, minFps: 60 });
    assert.equal(precheckFail.passed, false);
    assert.deepEqual(precheckFail.violations.map((v) => v.check), ["minWidth", "minFps"]);

    const missingBinaryExec: VideoExecFileFn = async () => {
      throw Object.assign(new Error("spawn ffprobe ENOENT"), { code: "ENOENT" });
    };
    await assert.rejects(
      () => probeVideoMetadata(videoPath, { execFileFn: missingBinaryExec }),
      (error: unknown) => error instanceof VisionProviderError && error.code === "execution_failed",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("VisualJudgeService assertVideoChecks short-circuits on deterministic precheck failure before calling VLM", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-video-precheck-"));
  const videoPath = path.join(dir, "tiny.mp4");
  await writeFile(videoPath, FAKE_VIDEO_BYTES);
  try {
    let fetchCalls = 0;
    const provider = new GeminiDecisionsJudgeProvider({
      apiKey: "test-key",
      fetchFn: async () => {
        fetchCalls += 1;
        return jsonResponse({});
      },
    });
    const service = new VisualJudgeService({ provider });
    const output = await service.assertVideoChecks(
      {
        videoPath,
        questions: VIDEO_QUESTIONS,
        precheck: { minWidth: 1920, minDurationSec: 5 },
      },
      {
        execFileFn: async () => ({
          stdout: makeFakeFfprobeJson({ duration: "2.0", width: 640, height: 480, fps: "30/1" }),
          stderr: "",
        }),
      },
    );
    assert.equal(fetchCalls, 0, "precheck failure must avoid VLM calls");
    assert.equal(output.modeUsed, "precheck_only");
    assert.equal(output.allPassed, false);
    assert.deepEqual(output.failedIds, ["precheck:minDurationSec", "precheck:minWidth"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("VisualJudgeService routes Gemini short videos natively and auto-falls back to keyframes when oversized/clipped or local", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-video-dual-"));
  const videoPath = path.join(dir, "demo.mp4");
  const fakeSheetPath = path.join(dir, "sheet.png");
  await writeFile(videoPath, FAKE_VIDEO_BYTES);
  await writeFile(fakeSheetPath, PNG_BYTES);
  try {
    const geminiBodies: Array<Record<string, unknown>> = [];
    const geminiProvider = new GeminiDecisionsJudgeProvider({
      apiKey: "test-key",
      fetchFn: async (_url, init) => {
        geminiBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      verdicts: [
                        { id: "smooth_ui", answer: "true", confidence: 0.95 },
                        { id: "quality", answer: "0.88", confidence: 0.92 },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        });
      },
    });
    const geminiService = new VisualJudgeService({ provider: geminiProvider });

    // 1) Short small clip -> native video/mp4 inlineData
    const nativeRes = await geminiService.assertVideoChecks(
      { videoPath, questions: VIDEO_QUESTIONS },
      {
        execFileFn: async () => ({
          stdout: makeFakeFfprobeJson({ duration: "8.0", width: 1280, height: 720, fps: "30/1" }),
          stderr: "",
        }),
      },
    );
    assert.equal(nativeRes.modeUsed, "native");
    assert.equal(nativeRes.allPassed, true);
    const nativeParts = ((geminiBodies[0]?.contents as Array<{ parts: Array<{ inlineData?: { mimeType: string } }> }>)[0]?.parts) ?? [];
    assert.equal(nativeParts[1]?.inlineData?.mimeType, "video/mp4");

    // 2) Long video (> maxNativeDurationSec) -> auto keyframe contact-sheet fallback
    let receivedContext = "";
    const keyframeRes = await geminiService.assertVideoChecks(
      { videoPath, questions: VIDEO_QUESTIONS, maxNativeDurationSec: 5, context: "Check whiteboard ink" },
      {
        execFileFn: async () => ({
          stdout: makeFakeFfprobeJson({ duration: "12.0", width: 1280, height: 720, fps: "30/1" }),
          stderr: "",
        }),
        extractKeyframesFn: async () => ({
          contactSheetPath: fakeSheetPath,
          timestampsSec: [0, 3, 6, 9, 11.96],
          frameCount: 5,
        }),
      },
    );
    assert.equal(keyframeRes.modeUsed, "keyframes");
    assert.equal(keyframeRes.extractedFrameCount, 5);
    assert.deepEqual(keyframeRes.extractedTimestampsSec, [0, 3, 6, 9, 11.96]);
    const keyframeParts = ((geminiBodies[1]?.contents as Array<{ parts: Array<{ text?: string; inlineData?: { mimeType: string } }> }>)[0]?.parts) ?? [];
    receivedContext = String(keyframeParts[0]?.text ?? "");
    assert.match(receivedContext, /0\.00s, 3\.00s/);
    assert.equal(keyframeParts[1]?.inlineData?.mimeType, "image/png");

    // 3) Local OpenAI-compatible provider -> auto chooses keyframes; forced native throws
    const localRequests: string[] = [];
    const localProvider = new OpenAiCompatibleJudgeProvider({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5vl:3b",
      fetchFn: async (_url, init) => {
        localRequests.push(String(init.body));
        return jsonResponse({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdicts: [
                    { id: "has_flicker_or_blank_flash", answer: false, confidence: 0.94 },
                    { id: "has_rendering_glitch_or_ghosting", answer: false, confidence: 0.91 },
                    { id: "has_animation_stutter_or_freeze", answer: false, confidence: 0.9 },
                    { id: "ui_progressed_cleanly", answer: true, confidence: 0.95 },
                    { id: "has_clipped_or_occluded_captions", answer: false, confidence: 0.92 },
                    { id: "has_unintended_black_or_dead_frames", answer: false, confidence: 0.93 },
                    { id: "clean_framing_and_chrome", answer: true, confidence: 0.9 },
                    { id: "smooth_transitions_no_artifacts", answer: true, confidence: 0.89 },
                  ],
                }),
              },
            },
          ],
        });
      },
    });
    const localService = new VisualJudgeService({ provider: localProvider });
    const mockRuntime = {
      execFileFn: async () => ({
        stdout: makeFakeFfprobeJson({ duration: "6.0", width: 1080, height: 1920, fps: "60/1" }),
        stderr: "",
      }),
      extractKeyframesFn: async () => ({
        contactSheetPath: fakeSheetPath,
        timestampsSec: [0, 2, 4, 5.96],
        frameCount: 4,
      }),
    };

    const bugTriage = await localService.triageScreenRecording({ videoPath }, mockRuntime);
    assert.equal(bugTriage.modeUsed, "keyframes");
    assert.equal(bugTriage.allPassed, true);

    const showcaseQa = await localService.triageShowcaseVideo({ videoPath }, mockRuntime);
    assert.equal(showcaseQa.modeUsed, "keyframes");
    assert.equal(showcaseQa.allPassed, true);

    await assert.rejects(
      () => localService.assertVideoChecks({ videoPath, questions: VIDEO_QUESTIONS, mode: "native" }, mockRuntime),
      (error: unknown) => error instanceof VisionProviderError && error.code === "execution_failed",
    );
    assert.equal(localRequests.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function runRawExecFile(bin: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

test("real ffmpeg + ffprobe integration: probe synthetic mp4 and extract keyframe contact sheet", async (t) => {
  try {
    await Promise.all([runRawExecFile("ffmpeg", ["-version"]), runRawExecFile("ffprobe", ["-version"])]);
  } catch {
    t.skip("ffmpeg/ffprobe binaries not available in PATH");
    return;
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-video-real-"));
  const videoPath = path.join(dir, "synthetic.mp4");
  const sheetPath = path.join(dir, "sheet.png");
  try {
    await runRawExecFile("ffmpeg", [
      "-v", "error",
      "-y",
      "-f", "lavfi",
      "-i", "color=c=blue:s=320x240:d=1",
      "-pix_fmt", "yuv420p",
      videoPath,
    ]);
    const metadata = await probeVideoMetadata(videoPath);
    assert.equal(metadata.width, 320);
    assert.equal(metadata.height, 240);
    assert.ok(metadata.durationSec >= 0.9);
    assert.ok(metadata.fps > 0);

    const extracted = await extractVideoKeyframeContactSheet(videoPath, {
      metadata,
      maxFrames: 4,
      outputPath: sheetPath,
    });
    assert.equal(extracted.frameCount, 4);
    assert.equal(extracted.timestampsSec.length, 4);
    const pngBytes = await readFile(sheetPath);
    assert.deepEqual([...pngBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // 2s @ 24fps clip (regression check: last frame PTS ~1.958s must still emit 4/4 frames).
    const fps24Path = path.join(dir, "clip24.mp4");
    const fps24SheetPath = path.join(dir, "sheet24.png");
    await runRawExecFile("ffmpeg", [
      "-v", "error",
      "-y",
      "-f", "lavfi",
      "-i", "testsrc2=size=320x240:rate=24:duration=2",
      "-pix_fmt", "yuv420p",
      fps24Path,
    ]);
    const extracted24 = await extractVideoKeyframeContactSheet(fps24Path, {
      maxFrames: 4,
      outputPath: fps24SheetPath,
    });
    assert.equal(extracted24.frameCount, 4);
    const png24Bytes = await readFile(fps24SheetPath);
    assert.deepEqual([...png24Bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
