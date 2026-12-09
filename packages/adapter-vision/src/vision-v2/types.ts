import type {
  StateSummary,
  VisualCheckQuestion,
  VisualCheckVerdict,
  VisualFallbackPolicy,
  VisualGroundingBlockReason,
  VisualGroundingFallbackActionType,
  VisualGroundingInput,
  VisualGroundingOutput,
  VisualJudgeInput,
  VisualJudgeOutput,
  VideoJudgeInput,
  VideoJudgeOutput,
  VideoPrecheckConstraints,
} from "@mobile-e2e-mcp/contracts";

export type {
  VisualCheckKind,
  VisualCheckQuestion,
  VisualCheckVerdict,
  VisualFallbackPolicy,
  VisualGroundingBlockReason,
  VisualGroundingCandidate,
  VisualGroundingFallbackActionType,
  VisualGroundingInput,
  VisualGroundingOutput,
  VisualGroundingResolution,
  VisualJudgeInput,
  VisualJudgeOutput,
  VideoJudgeInput,
  VideoJudgeMode,
  VideoJudgeOutput,
  VideoJudgeResolvedMode,
  VideoPrecheckConstraints,
  VideoPrecheckResult,
  VideoPrecheckViolation,
  VideoTechnicalMetadata,
} from "@mobile-e2e-mcp/contracts";

/** System-1 visual judge: answers structured questions about a screenshot (and optionally native video). */
export interface VisualJudgeProvider {
  readonly providerName: string;
  readonly engineName: string;
  readonly model: string;
  readonly supportsNativeVideo?: boolean;
  judgeScreenshot(input: VisualJudgeInput): Promise<VisualJudgeOutput>;
  judgeVideo?(input: {
    videoPath: string;
    questions: VisualCheckQuestion[];
    context?: string;
  }): Promise<VisualJudgeOutput>;
}

export interface VideoJudgeRuntimeOptions {
  ffprobeBin?: string;
  ffmpegBin?: string;
  execFileFn?: (file: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  extractKeyframesFn?: (
    videoPath: string,
    options: Record<string, unknown>,
  ) => Promise<{ contactSheetPath: string; timestampsSec: number[]; frameCount: number; cleanupDir?: string }>;
}

export interface ScreenRecordingTriageInput {
  videoPath: string;
  context?: string;
  mode?: "auto" | "native" | "keyframes";
  maxFrames?: number;
  startSec?: number;
  endSec?: number;
  precheck?: VideoPrecheckConstraints;
}

export interface ShowcaseVideoTriageInput {
  videoPath: string;
  context?: string;
  mode?: "auto" | "native" | "keyframes";
  maxFrames?: number;
  precheck?: VideoPrecheckConstraints;
}

/** Visual grounding provider: locates a described target in a screenshot. */
export interface VisualGroundingProvider {
  readonly providerName: string;
  readonly engineName: string;
  readonly model: string;
  locateTarget(input: VisualGroundingInput): Promise<VisualGroundingOutput>;
}

export type VisionProviderErrorCode =
  | "provider_not_configured"
  | "timeout"
  | "http_error"
  | "invalid_response"
  | "execution_failed";

export class VisionProviderError extends Error {
  readonly code: VisionProviderErrorCode;
  readonly cause?: unknown;

  constructor(code: VisionProviderErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = "VisionProviderError";
    this.code = code;
    this.cause = cause;
  }
}

export type VisionFetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface VisualGroundingFallbackContext {
  action: VisualGroundingFallbackActionType;
  deterministicFailed?: boolean;
  semanticFailed?: boolean;
  ocrFailed?: boolean;
  screenshotCapturedAt?: string | number | Date;
  state?: StateSummary;
  retryCount?: number;
  nowMs?: number;
}

export interface VisualGroundingFallbackDecision {
  allowed: boolean;
  reasons: VisualGroundingBlockReason[];
  minimumConfidence: number;
}

export interface VisualDiffTriageInput {
  screenshotPath: string;
  baselineScreenshotPath?: string;
  context?: string;
}

/**
 * Coordinate spaces for grounding providers:
 * - "unit": fractions in [0..1]
 * - "thousand": normalized [0..1000] (Qwen2.5-VL / UI-TARS style)
 * - "pixels": raw viewport pixels
 * - "auto": fractions when both coords <= 1, otherwise pixels
 *   (callers in thousand-space must opt in explicitly via "thousand")
 */
export type VisualGroundingCoordinateScale = "auto" | "unit" | "thousand" | "pixels";

export interface NormalizedGroundingPoint {
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
}

/**
 * Normalize a raw grounding point to clamped integer pixel coordinates
 * `[0, viewport.width] x [0, viewport.height]` plus [0..1] fractions.
 *
 * "auto" heuristic (deterministic, documented): both coordinates <= 1 are
 * treated as unit fractions; anything larger is treated as pixels and must
 * fall inside the viewport. Thousand-space providers must pass
 * `coordinateScale: "thousand"` explicitly — on a 390x844 viewport a raw
 * pixel value of 400 is also <= 1000, so magnitude alone cannot disambiguate.
 */
export function normalizeGroundingPoint(
  rawX: number,
  rawY: number,
  viewport: { width: number; height: number },
  scale: VisualGroundingCoordinateScale = "auto",
): NormalizedGroundingPoint {
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || rawX < 0 || rawY < 0) {
    throw new VisionProviderError(
      "invalid_response",
      `Invalid grounding coordinates (${rawX}, ${rawY}): must be finite and non-negative.`,
    );
  }
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) {
    throw new VisionProviderError(
      "invalid_response",
      `Invalid grounding viewport ${viewport.width}x${viewport.height}: dimensions must be positive.`,
    );
  }

  let fractionX: number;
  let fractionY: number;
  if (scale === "unit") {
    if (rawX > 1 || rawY > 1) {
      throw new VisionProviderError("invalid_response", `Unit grounding coordinates must be within [0, 1], got (${rawX}, ${rawY}).`);
    }
    fractionX = rawX;
    fractionY = rawY;
  } else if (scale === "thousand") {
    if (rawX > 1000 || rawY > 1000) {
      throw new VisionProviderError("invalid_response", `Thousand-scale grounding coordinates must be within [0, 1000], got (${rawX}, ${rawY}).`);
    }
    fractionX = rawX / 1000;
    fractionY = rawY / 1000;
  } else if (scale === "pixels") {
    if (rawX > viewport.width || rawY > viewport.height) {
      throw new VisionProviderError(
        "invalid_response",
        `Pixel grounding coordinates (${rawX}, ${rawY}) exceed viewport ${viewport.width}x${viewport.height}.`,
      );
    }
    fractionX = rawX / viewport.width;
    fractionY = rawY / viewport.height;
  } else {
    // auto
    if (rawX <= 1 && rawY <= 1) {
      fractionX = rawX;
      fractionY = rawY;
    } else {
      if (rawX > viewport.width || rawY > viewport.height) {
        throw new VisionProviderError(
          "invalid_response",
          `Grounding coordinates (${rawX}, ${rawY}) exceed viewport ${viewport.width}x${viewport.height} in auto scale; pass coordinateScale "thousand" for normalized [0..1000] providers.`,
        );
      }
      fractionX = rawX / viewport.width;
      fractionY = rawY / viewport.height;
    }
  }

  const clamp = (value: number, max: number): number => Math.min(max, Math.max(0, Math.round(value)));
  return {
    x: clamp(fractionX * viewport.width, viewport.width),
    y: clamp(fractionY * viewport.height, viewport.height),
    normalizedX: Math.min(1, Math.max(0, fractionX)),
    normalizedY: Math.min(1, Math.max(0, fractionY)),
  };
}

