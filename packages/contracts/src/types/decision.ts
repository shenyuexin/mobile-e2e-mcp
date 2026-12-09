import type { AffectedLayer } from "./core.js";
import type { InterruptionType } from "./diagnostics.js";

/** Control-plane System-1 multimodal decision contracts (strictly opt-in, ADR-010). */

export type DecisionQuestionKind = "boolean" | "choice" | "score";

export interface DecisionQuestion {
  id: string;
  prompt: string;
  kind: DecisionQuestionKind;
  expectedAnswer?: boolean | string;
  minScore?: number;
  choices?: string[];
  scoreCriteria?: string[];
  minConfidence?: number;
}

export type DecisionInputBlock =
  | { type: "text"; text: string }
  | { type: "json"; label?: string; data: unknown }
  | { type: "image"; path?: string; base64?: string; mimeType?: string; label?: string }
  | { type: "video"; path?: string; base64?: string; mimeType?: string; label?: string };

export interface DecisionVerdict {
  id: string;
  answer: boolean | string | number;
  confidence: number;
  passed: boolean;
  rationale?: string;
  rawProbability?: number;
  probabilities?: Record<string, number>;
}

export interface DecisionRequest {
  input: DecisionInputBlock[];
  questions: DecisionQuestion[];
  context?: string;
  minConfidence?: number;
}

export interface DecisionUsage {
  totalTokens?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
}

export interface DecisionResponse {
  provider: string;
  engine: string;
  model: string;
  durationMs: number;
  capturedAt: string;
  verdicts: Record<string, DecisionVerdict>;
  allPassed: boolean;
  failedIds: string[];
  lowConfidenceIds: string[];
  usage?: DecisionUsage;
}

export type DecisionAdvisoryStatus =
  | "applied"
  | "disabled"
  | "not_configured"
  | "deterministic_sufficient"
  | "low_confidence"
  | "error";

export interface DecisionAdvisoryMetadata {
  applied: boolean;
  status: DecisionAdvisoryStatus;
  provider?: string;
  model?: string;
  durationMs?: number;
  confidence?: number;
  reason: string;
  verdicts?: Record<string, DecisionVerdict>;
}

export interface InterruptionDecisionAdvisory extends DecisionAdvisoryMetadata {
  suggestedType?: InterruptionType;
  suggestedAction?: "allow" | "dismiss" | "handoff_to_human";
  requiresHumanHandoff?: boolean;
}

export type FailureRootCauseCategory =
  | "app_bug"
  | "selector_drift"
  | "timing_settle_issue"
  | "infra_or_hid_flake"
  | "env_or_network"
  | "test_data_issue"
  | "unknown";

export interface FailureDecisionAdvisory extends DecisionAdvisoryMetadata {
  suggestedLayer?: AffectedLayer;
  rootCauseCategory?: FailureRootCauseCategory;
  isRetryable?: boolean;
  needsHumanTriage?: boolean;
  severityScore?: number;
}

export interface ExplorerDecisionConfig {
  enabled: boolean;
  minConfidence?: number;
  enablePageContextFallback?: boolean;
  enableElementRiskScoring?: boolean;
  enableElementPriorityBoost?: boolean;
  maxElementsPerBatch?: number;
  includeScreenshot?: boolean;
}
