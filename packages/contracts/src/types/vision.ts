import type { OcrBounds } from "./diagnostics.js";

/** Vision 2.0 contracts: VLM judge verdicts and visual grounding candidates. */

export type VisualCheckKind = "boolean" | "choice" | "score";

export interface VisualCheckQuestion {
  id: string;
  prompt: string;
  kind: VisualCheckKind;
  expectedAnswer?: boolean | string;
  minScore?: number;
  choices?: string[];
  scoreCriteria?: string[];
  minConfidence?: number;
}

export interface VisualCheckVerdict {
  id: string;
  answer: boolean | string | number;
  confidence: number;
  passed: boolean;
  rationale?: string;
}

export interface VisualJudgeInput {
  screenshotPath: string;
  questions: VisualCheckQuestion[];
  context?: string;
  crop?: OcrBounds;
  baselineScreenshotPath?: string;
}

export interface VisualJudgeOutput {
  provider: string;
  engine: string;
  model: string;
  durationMs: number;
  screenshotPath: string;
  capturedAt: string;
  verdicts: Record<string, VisualCheckVerdict>;
  allPassed: boolean;
  failedIds: string[];
  lowConfidenceIds: string[];
}

export interface VisualGroundingInput {
  screenshotPath: string;
  targetDescription: string;
  viewport: { width: number; height: number };
  crop?: OcrBounds;
  maxCandidates?: number;
}

export interface VisualGroundingCandidate {
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
  box?: { left: number; top: number; right: number; bottom: number };
  confidence: number;
  label?: string;
}

export interface VisualGroundingOutput {
  provider: string;
  engine: string;
  model: string;
  durationMs: number;
  screenshotPath: string;
  capturedAt: string;
  targetDescription: string;
  candidates: VisualGroundingCandidate[];
}

export type VisualGroundingFallbackActionType =
  | "tap"
  | "longPress"
  | "assertVisible"
  | "delete"
  | "purchase"
  | "confirmPayment"
  | (string & {});

export interface VisualFallbackPolicy {
  enabled: boolean;
  allowedActions: VisualGroundingFallbackActionType[];
  blockedActions: VisualGroundingFallbackActionType[];
  minConfidenceForJudge: number;
  minConfidenceForTap: number;
  minConfidenceForRiskyAction: number;
  maxCandidatesBeforeFail: number;
  ambiguityMargin: number;
  screenshotMaxAgeMs: number;
  maxRetryCount: number;
  timeoutMs: number;
}

export type VisualGroundingBlockReason =
  | "disabled"
  | "deterministic_not_failed"
  | "semantic_not_failed"
  | "ocr_not_failed"
  | "action_not_allowed"
  | "action_blocked"
  | "screenshot_stale"
  | "loading"
  | "transition"
  | "retry_limit"
  | "low_confidence"
  | "too_many_candidates"
  | "ambiguous"
  | "provider_not_configured";

export interface VisualGroundingResolution {
  status: "matched" | "no_match" | "ambiguous" | "blocked_by_policy" | "provider_unavailable";
  fallbackUsed: boolean;
  fallbackStrategy: "vlm_grounding";
  selected?: VisualGroundingCandidate;
  candidates: VisualGroundingCandidate[];
  blockReasons: VisualGroundingBlockReason[];
  confidence?: number;
  provider?: string;
  model?: string;
  durationMs: number;
  nextSuggestions: string[];
}

export type VideoJudgeMode = "auto" | "native" | "keyframes";
export type VideoJudgeResolvedMode = "native" | "keyframes";

export interface VideoTechnicalMetadata {
  videoPath: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  codec?: string;
  hasAudio: boolean;
  audioCodec?: string;
  bitrateBps?: number;
}

export interface VideoPrecheckConstraints {
  minDurationSec?: number;
  maxDurationSec?: number;
  minWidth?: number;
  minHeight?: number;
  minFps?: number;
  maxSizeBytes?: number;
  requireAudio?: boolean;
}

export interface VideoPrecheckViolation {
  check: string;
  expected: string;
  actual: string;
}

export interface VideoPrecheckResult {
  passed: boolean;
  metadata: VideoTechnicalMetadata;
  violations: VideoPrecheckViolation[];
}

export interface VideoJudgeInput {
  videoPath: string;
  questions: VisualCheckQuestion[];
  context?: string;
  mode?: VideoJudgeMode;
  maxFrames?: number;
  startSec?: number;
  endSec?: number;
  maxNativeBytes?: number;
  maxNativeDurationSec?: number;
  contactSheetPath?: string;
  keepContactSheet?: boolean;
  precheck?: VideoPrecheckConstraints;
  skipVlmOnPrecheckFailure?: boolean;
}

export interface VideoJudgeOutput {
  provider: string;
  engine: string;
  model: string;
  modeUsed: VideoJudgeResolvedMode | "precheck_only";
  durationMs: number;
  videoPath: string;
  capturedAt: string;
  precheck: VideoPrecheckResult;
  contactSheetPath?: string;
  extractedFrameCount?: number;
  extractedTimestampsSec?: number[];
  verdicts: Record<string, VisualCheckVerdict>;
  allPassed: boolean;
  failedIds: string[];
  lowConfidenceIds: string[];
}
