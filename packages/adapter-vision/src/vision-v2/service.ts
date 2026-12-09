import { rm } from "node:fs/promises";
import type {
  VideoJudgeInput,
  VideoJudgeOutput,
  VisualCheckVerdict,
  VisualFallbackPolicy,
  VisualGroundingResolution,
  VisualJudgeInput,
  VisualJudgeOutput,
} from "@mobile-e2e-mcp/contracts";
import {
  DecisionProviderError,
  type DecisionEngineProvider,
} from "@mobile-e2e-mcp/core";
import { loadVisionEnv } from "./env-loader.js";
import {
  evaluateVideoPrecheck,
  extractVideoKeyframeContactSheet,
  probeVideoMetadata,
} from "./video-media.js";
import { GeminiDecisionsJudgeProvider } from "./providers/gemini-decisions-judge-provider.js";
import { OpenAiCompatibleGroundingProvider } from "./providers/openai-compatible-grounding-provider.js";
import { OpenAiCompatibleJudgeProvider } from "./providers/openai-compatible-judge-provider.js";
import {
  createVisualFallbackPolicy,
  shouldUseVisualGroundingFallback,
} from "./policy.js";
import {
  VisionProviderError,
  type ScreenRecordingTriageInput,
  type ShowcaseVideoTriageInput,
  type VideoJudgeRuntimeOptions,
  type VisualGroundingCoordinateScale,
  type VisualGroundingFallbackContext,
  type VisualGroundingProvider,
  type VisualJudgeProvider,
  type VisionFetchFn,
  type VisualDiffTriageInput,
} from "./types.js";

export const DEFAULT_MAX_NATIVE_VIDEO_BYTES = 15 * 1024 * 1024;
export const DEFAULT_MAX_NATIVE_VIDEO_DURATION_SEC = 30;

export interface ResolveVisualJudgeProviderOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: VisionFetchFn;
  cwd?: string;
  homeDir?: string;
  loadEnvFiles?: boolean;
}

function resolveEffectiveVisionEnv(
  options: ResolveVisualJudgeProviderOptions,
): Record<string, string | undefined> {
  const shouldLoadFiles = options.loadEnvFiles ?? options.env === undefined;
  if (!shouldLoadFiles) {
    return options.env ?? process.env;
  }
  return loadVisionEnv({
    baseEnv: options.env ?? process.env,
    cwd: options.cwd,
    homeDir: options.homeDir,
    loadFiles: true,
  });
}

/**
 * Strict opt-in judge resolution: returns undefined unless the operator
 * explicitly configured a provider via env or E2E vision.env files
 * (zero unexpected network calls, never mutates process.env).
 */
export function resolveVisualJudgeProvider(
  options: ResolveVisualJudgeProviderOptions = {},
): VisualJudgeProvider | undefined {
  const env = resolveEffectiveVisionEnv(options);
  const selection = env.M2E_VISUAL_JUDGE_PROVIDER?.trim().toLowerCase();
  if (selection === "gemini") {
    const apiKey = env.M2E_GEMINI_API_KEY ?? env.GEMINI_API_KEY;
    if (!apiKey?.trim()) {
      return undefined;
    }
    return new GeminiDecisionsJudgeProvider({
      apiKey,
      model: env.M2E_GEMINI_DECISIONS_MODEL,
      endpointUrl: env.M2E_GEMINI_ENDPOINT_URL,
      fetchFn: options.fetchFn,
    });
  }
  if (selection === "openai-compatible" || selection === "local") {
    const baseUrl = env.M2E_VISUAL_JUDGE_BASE_URL ?? env.M2E_VISION_BASE_URL;
    const model = env.M2E_VISUAL_JUDGE_MODEL ?? env.M2E_VISION_MODEL;
    if (!baseUrl?.trim() || !model?.trim()) {
      return undefined;
    }
    return new OpenAiCompatibleJudgeProvider({
      baseUrl,
      model,
      apiKey: env.M2E_VISUAL_JUDGE_API_KEY ?? env.M2E_VISION_API_KEY,
      fetchFn: options.fetchFn,
    });
  }
  return undefined;
}

const GROUNDING_SCALES: readonly VisualGroundingCoordinateScale[] = [
  "auto",
  "unit",
  "thousand",
  "pixels",
];

/** Strict opt-in grounding resolution (see resolveVisualJudgeProvider). */
export function resolveVisualGroundingProvider(
  options: ResolveVisualJudgeProviderOptions = {},
): VisualGroundingProvider | undefined {
  const env = resolveEffectiveVisionEnv(options);
  const selection = env.M2E_VISUAL_GROUNDING_PROVIDER?.trim().toLowerCase();
  if (selection !== "openai-compatible" && selection !== "local") {
    return undefined;
  }
  const baseUrl = env.M2E_VISUAL_GROUNDING_BASE_URL ?? env.M2E_VISION_BASE_URL;
  const model = env.M2E_VISUAL_GROUNDING_MODEL;
  if (!baseUrl?.trim() || !model?.trim()) {
    return undefined;
  }
  const rawScale = env.M2E_VISUAL_GROUNDING_SCALE?.trim().toLowerCase();
  const coordinateScale = GROUNDING_SCALES.includes(rawScale as VisualGroundingCoordinateScale)
    ? (rawScale as VisualGroundingCoordinateScale)
    : "auto";
  return new OpenAiCompatibleGroundingProvider({
    baseUrl,
    model,
    apiKey: env.M2E_VISUAL_GROUNDING_API_KEY ?? env.M2E_VISION_API_KEY,
    coordinateScale,
    fetchFn: options.fetchFn,
  });
}

export function createVisualJudgeFromDecisionEngine(
  engine: DecisionEngineProvider,
): VisualJudgeProvider {
  const toVisionError = (error: unknown): VisionProviderError => {
    if (error instanceof VisionProviderError) return error;
    if (error instanceof DecisionProviderError) {
      return new VisionProviderError(error.code, error.message, error.cause ?? error);
    }
    return new VisionProviderError(
      "execution_failed",
      error instanceof Error ? error.message : String(error),
      error,
    );
  };

  return {
    providerName: engine.providerName,
    engineName: engine.engineName,
    model: engine.model,
    supportsNativeVideo: engine.supportsNativeVideo,
    async judgeScreenshot(input) {
      try {
        const res = await engine.decide({
          input: [
            ...(input.baselineScreenshotPath
              ? [
                  { type: "image" as const, path: input.baselineScreenshotPath, label: "baseline" },
                  { type: "image" as const, path: input.screenshotPath, label: "current" },
                ]
              : [{ type: "image" as const, path: input.screenshotPath }]),
          ],
          questions: input.questions,
          context: input.context,
        });
        return {
          provider: res.provider,
          engine: res.engine,
          model: res.model,
          durationMs: res.durationMs,
          screenshotPath: input.screenshotPath,
          capturedAt: res.capturedAt,
          verdicts: res.verdicts as Record<string, VisualCheckVerdict>,
          allPassed: res.allPassed,
          failedIds: res.failedIds,
          lowConfidenceIds: res.lowConfidenceIds,
        };
      } catch (error) {
        throw toVisionError(error);
      }
    },
    ...(engine.supportsNativeVideo
      ? {
          async judgeVideo(input) {
            try {
              const res = await engine.decide({
                input: [{ type: "video", path: input.videoPath }],
                questions: input.questions,
                context: input.context,
              });
              return {
                provider: res.provider,
                engine: res.engine,
                model: res.model,
                durationMs: res.durationMs,
                screenshotPath: input.videoPath,
                capturedAt: res.capturedAt,
                verdicts: res.verdicts as Record<string, VisualCheckVerdict>,
                allPassed: res.allPassed,
                failedIds: res.failedIds,
                lowConfidenceIds: res.lowConfidenceIds,
              };
            } catch (error) {
              throw toVisionError(error);
            }
          },
        }
      : {}),
  };
}

export interface VisualJudgeServiceOptions {
  provider?: VisualJudgeProvider;
  policy?: Partial<VisualFallbackPolicy>;
}

export class VisualJudgeService {
  private readonly provider?: VisualJudgeProvider;
  readonly policy: VisualFallbackPolicy;

  constructor(options: VisualJudgeServiceOptions = {}) {
    this.provider = options.provider;
    this.policy = createVisualFallbackPolicy(options.policy);
  }

  isConfigured(): boolean {
    return this.provider !== undefined;
  }

  async assertVisualChecks(input: VisualJudgeInput): Promise<VisualJudgeOutput> {
    if (!this.provider) {
      throw new VisionProviderError(
        "provider_not_configured",
        "VisualJudgeService has no provider configured; set M2E_VISUAL_JUDGE_PROVIDER or pass a provider explicitly.",
      );
    }
    return this.provider.judgeScreenshot(input);
  }

  /** Canonical visual-diff triage: layout regression / overlap-clipping / cosmetic-only. */
  async triageVisualDiff(input: VisualDiffTriageInput): Promise<VisualJudgeOutput> {
    return this.assertVisualChecks({
      screenshotPath: input.screenshotPath,
      baselineScreenshotPath: input.baselineScreenshotPath,
      context: input.context,
      questions: [
        {
          id: "has_layout_regression",
          prompt: "Does the screenshot show a layout regression compared with the baseline (misaligned, shifted, or missing major UI regions)?",
          kind: "boolean",
          expectedAnswer: false,
        },
        {
          id: "has_visual_overlap_or_clipping",
          prompt: "Does the screenshot show overlapping or clipped UI elements?",
          kind: "boolean",
          expectedAnswer: false,
        },
        {
          id: "is_cosmetic_noise_only",
          prompt: "Are all differences from the baseline purely cosmetic noise (e.g. timestamps, clocks, animation frames) with no structural change?",
          kind: "boolean",
          expectedAnswer: true,
        },
      ],
    });
  }

  /**
   * ADR-001 bounded multimodal video judge:
   * 1) Deterministic `ffprobe` metadata + precheck gate runs first; failures
   *    short-circuit (`modeUsed: "precheck_only"`) before touching a VLM.
   * 2) Dual-path VLM check: native video bytes when supported and within size/
   *    duration/no-clip bounds; otherwise `ffmpeg` keyframe contact sheet.
   */
  async assertVideoChecks(
    input: VideoJudgeInput,
    runtimeOptions: VideoJudgeRuntimeOptions = {},
  ): Promise<VideoJudgeOutput> {
    const startedMs = Date.now();
    const metadata = await probeVideoMetadata(input.videoPath, {
      ffprobeBin: runtimeOptions.ffprobeBin,
      execFileFn: runtimeOptions.execFileFn,
    });
    const precheck = evaluateVideoPrecheck(metadata, input.precheck);

    if (!precheck.passed && input.skipVlmOnPrecheckFailure !== false) {
      return {
        provider: this.provider?.providerName ?? "precheck",
        engine: this.provider?.engineName ?? "ffprobe",
        model: this.provider?.model ?? "deterministic",
        modeUsed: "precheck_only",
        durationMs: Math.max(0, Date.now() - startedMs),
        videoPath: input.videoPath,
        capturedAt: new Date().toISOString(),
        precheck,
        verdicts: {},
        allPassed: false,
        failedIds: precheck.violations.map((v) => `precheck:${v.check}`),
        lowConfidenceIds: [],
      };
    }

    if (!this.provider) {
      throw new VisionProviderError(
        "provider_not_configured",
        "VisualJudgeService has no provider configured; set M2E_VISUAL_JUDGE_PROVIDER or pass a provider explicitly.",
      );
    }

    const mode = input.mode ?? "auto";
    const maxNativeBytes = input.maxNativeBytes ?? DEFAULT_MAX_NATIVE_VIDEO_BYTES;
    const maxNativeDurationSec =
      input.maxNativeDurationSec ?? DEFAULT_MAX_NATIVE_VIDEO_DURATION_SEC;
    const hasNativeMethod =
      this.provider.supportsNativeVideo === true &&
      typeof this.provider.judgeVideo === "function";
    const withinNativeBounds =
      metadata.sizeBytes <= maxNativeBytes &&
      metadata.durationSec <= maxNativeDurationSec &&
      input.startSec === undefined &&
      input.endSec === undefined;

    if (mode === "native") {
      if (!hasNativeMethod) {
        throw new VisionProviderError(
          "execution_failed",
          `Provider ${this.provider.providerName} does not support native video input; use mode "keyframes" or "auto".`,
        );
      }
      if (!withinNativeBounds) {
        throw new VisionProviderError(
          "execution_failed",
          `Video ${input.videoPath} exceeds native bounds (${metadata.sizeBytes}B/${metadata.durationSec}s vs limit ${maxNativeBytes}B/${maxNativeDurationSec}s, or startSec/endSec clip requested); use mode "keyframes" or "auto".`,
        );
      }
    }

    if (mode === "native" || (mode === "auto" && hasNativeMethod && withinNativeBounds)) {
      const judged = await this.provider.judgeVideo!({
        videoPath: input.videoPath,
        questions: input.questions,
        context: input.context,
      });
      return {
        provider: judged.provider,
        engine: judged.engine,
        model: judged.model,
        modeUsed: "native",
        durationMs: Math.max(0, Date.now() - startedMs),
        videoPath: input.videoPath,
        capturedAt: judged.capturedAt,
        precheck,
        verdicts: judged.verdicts,
        allPassed: precheck.passed && judged.allPassed,
        failedIds: judged.failedIds,
        lowConfidenceIds: judged.lowConfidenceIds,
      };
    }

    const extractFn =
      runtimeOptions.extractKeyframesFn ??
      ((videoPath, opts) => extractVideoKeyframeContactSheet(videoPath, opts));
    const sheet = await extractFn(input.videoPath, {
      metadata,
      maxFrames: input.maxFrames,
      startSec: input.startSec,
      endSec: input.endSec,
      outputPath: input.contactSheetPath,
      ffmpegBin: runtimeOptions.ffmpegBin,
      ffprobeBin: runtimeOptions.ffprobeBin,
      execFileFn: runtimeOptions.execFileFn,
    });

    try {
      const stampText = sheet.timestampsSec.map((t) => `${t.toFixed(2)}s`).join(", ");
      const keyframeContext = [
        `Keyframe contact sheet ordered left-to-right, top-to-bottom across timestamps: ${stampText}.`,
        ...(input.context ? [input.context] : []),
      ].join(" ");
      const judged = await this.provider.judgeScreenshot({
        screenshotPath: sheet.contactSheetPath,
        questions: input.questions,
        context: keyframeContext,
      });
      const persistSheet = input.keepContactSheet === true || Boolean(input.contactSheetPath);
      return {
        provider: judged.provider,
        engine: judged.engine,
        model: judged.model,
        modeUsed: "keyframes",
        durationMs: Math.max(0, Date.now() - startedMs),
        videoPath: input.videoPath,
        capturedAt: judged.capturedAt,
        precheck,
        ...(persistSheet ? { contactSheetPath: sheet.contactSheetPath } : {}),
        extractedFrameCount: sheet.frameCount,
        extractedTimestampsSec: sheet.timestampsSec,
        verdicts: judged.verdicts,
        allPassed: precheck.passed && judged.allPassed,
        failedIds: judged.failedIds,
        lowConfidenceIds: judged.lowConfidenceIds,
      };
    } finally {
      if (sheet.cleanupDir && input.keepContactSheet !== true) {
        await rm(sheet.cleanupDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  /** Canonical QA preset for debugging bug-reproduction screen recordings. */
  async triageScreenRecording(
    input: ScreenRecordingTriageInput,
    runtimeOptions: VideoJudgeRuntimeOptions = {},
  ): Promise<VideoJudgeOutput> {
    return this.assertVideoChecks(
      {
        videoPath: input.videoPath,
        context: input.context,
        mode: input.mode,
        maxFrames: input.maxFrames,
        startSec: input.startSec,
        endSec: input.endSec,
        precheck: input.precheck,
        questions: [
          {
            id: "has_flicker_or_blank_flash",
            prompt: "Does the recording show unexpected white flashes, blank frames, or rapid UI flickering?",
            kind: "boolean",
            expectedAnswer: false,
          },
          {
            id: "has_rendering_glitch_or_ghosting",
            prompt: "Does the recording show corrupted canvas/ink strokes, ghost trails, or broken graphic tiles?",
            kind: "boolean",
            expectedAnswer: false,
          },
          {
            id: "has_animation_stutter_or_freeze",
            prompt: "Does the UI appear frozen or suffer severe animation/scroll stutter after interactions?",
            kind: "boolean",
            expectedAnswer: false,
          },
          {
            id: "ui_progressed_cleanly",
            prompt: "Did the UI transition and progress cleanly across the recorded sequence?",
            kind: "boolean",
            expectedAnswer: true,
          },
        ],
      },
      runtimeOptions,
    );
  }

  /** Canonical QA preset for deliverable showcase / promo / comparison videos. */
  async triageShowcaseVideo(
    input: ShowcaseVideoTriageInput,
    runtimeOptions: VideoJudgeRuntimeOptions = {},
  ): Promise<VideoJudgeOutput> {
    return this.assertVideoChecks(
      {
        videoPath: input.videoPath,
        context: input.context,
        mode: input.mode,
        maxFrames: input.maxFrames,
        precheck: input.precheck,
        questions: [
          {
            id: "has_clipped_or_occluded_captions",
            prompt: "Are any overlays, titles, or captions clipped at screen edges or occluded by controls?",
            kind: "boolean",
            expectedAnswer: false,
          },
          {
            id: "has_unintended_black_or_dead_frames",
            prompt: "Are there unintended solid black/blank frames or stalled dead segments in the video?",
            kind: "boolean",
            expectedAnswer: false,
          },
          {
            id: "clean_framing_and_chrome",
            prompt: "Is device framing, aspect ratio, and status-bar/chrome presentation clean throughout?",
            kind: "boolean",
            expectedAnswer: true,
          },
          {
            id: "smooth_transitions_no_artifacts",
            prompt: "Are transitions and comparisons smooth without obvious compression/tearing artifacts?",
            kind: "boolean",
            expectedAnswer: true,
          },
        ],
      },
      runtimeOptions,
    );
  }
}

export interface VisualGroundingServiceOptions {
  provider?: VisualGroundingProvider;
  policy?: Partial<VisualFallbackPolicy>;
}

export class VisualGroundingService {
  private readonly provider?: VisualGroundingProvider;
  readonly policy: VisualFallbackPolicy;

  constructor(options: VisualGroundingServiceOptions = {}) {
    this.provider = options.provider;
    this.policy = createVisualFallbackPolicy(options.policy);
  }

  isConfigured(): boolean {
    return this.provider !== undefined;
  }

  async resolveTarget(
    input: Parameters<VisualGroundingProvider["locateTarget"]>[0],
    context: VisualGroundingFallbackContext,
  ): Promise<VisualGroundingResolution> {
    const startedMs = Date.now();
    const decision = shouldUseVisualGroundingFallback(context, this.policy);
    if (!decision.allowed) {
      return {
        status: "blocked_by_policy",
        fallbackUsed: false,
        fallbackStrategy: "vlm_grounding",
        candidates: [],
        blockReasons: decision.reasons,
        durationMs: Math.max(0, Date.now() - startedMs),
        nextSuggestions: [
          "Visual grounding fallback is gated by ADR-001 boundedness (deterministic/semantic/OCR failure, allowed action, fresh screenshot); fix the earlier resolution stages or the policy inputs above.",
        ],
      };
    }

    if (!this.provider) {
      return {
        status: "provider_unavailable",
        fallbackUsed: false,
        fallbackStrategy: "vlm_grounding",
        candidates: [],
        blockReasons: ["provider_not_configured"],
        durationMs: Math.max(0, Date.now() - startedMs),
        nextSuggestions: [
          "Configure a grounding provider via M2E_VISUAL_GROUNDING_PROVIDER=openai-compatible plus M2E_VISUAL_GROUNDING_BASE_URL/MODEL, or pass a provider explicitly.",
        ],
      };
    }

    const output = await this.provider.locateTarget(input);
    const durationMs = Math.max(0, Date.now() - startedMs);
    const base = {
      fallbackUsed: true,
      fallbackStrategy: "vlm_grounding" as const,
      provider: output.provider,
      model: output.model,
      durationMs: output.durationMs > 0 ? output.durationMs : durationMs,
    };

    if (output.candidates.length === 0) {
      return {
        ...base,
        status: "no_match",
        candidates: [],
        blockReasons: [],
        nextSuggestions: [
          "No visual grounding candidate matched; refresh the screenshot or refine the target description.",
        ],
      };
    }

    if (output.candidates.length > this.policy.maxCandidatesBeforeFail) {
      return {
        ...base,
        status: "ambiguous",
        candidates: output.candidates,
        blockReasons: ["too_many_candidates"],
        confidence: output.candidates[0]?.confidence,
        nextSuggestions: [
          `Provider returned ${output.candidates.length} candidates (limit ${this.policy.maxCandidatesBeforeFail}); narrow the crop or description.`,
        ],
      };
    }

    const [top, second] = output.candidates;
    if (!top || top.confidence < decision.minimumConfidence) {
      return {
        ...base,
        status: "blocked_by_policy",
        candidates: output.candidates,
        blockReasons: ["low_confidence"],
        confidence: top?.confidence,
        nextSuggestions: [
          `Top grounding confidence ${top?.confidence ?? "none"} is below the ${decision.minimumConfidence} minimum for this action.`,
        ],
      };
    }

    if (second && top.confidence - second.confidence < this.policy.ambiguityMargin) {
      return {
        ...base,
        status: "ambiguous",
        candidates: output.candidates,
        blockReasons: ["ambiguous"],
        confidence: top.confidence,
        nextSuggestions: [
          "Top grounding candidates are within the ambiguity margin; refine the description or crop to disambiguate.",
        ],
      };
    }

    return {
      ...base,
      status: "matched",
      selected: top,
      candidates: output.candidates,
      blockReasons: [],
      confidence: top.confidence,
      nextSuggestions: [],
    };
  }
}
