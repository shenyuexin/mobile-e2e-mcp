import type {
  VisualFallbackPolicy,
  VisualGroundingBlockReason,
} from "@mobile-e2e-mcp/contracts";
import {
  createOcrFallbackPolicy,
  hasLoadingBlockers,
  hasTransitionBlockers,
  isScreenshotFresh,
} from "../ocr/policy/fallback-policy.js";
import type {
  VisualGroundingFallbackContext,
  VisualGroundingFallbackDecision,
} from "./types.js";

export const DEFAULT_VISUAL_FALLBACK_POLICY: VisualFallbackPolicy = {
  enabled: true,
  allowedActions: ["tap", "assertVisible"],
  blockedActions: ["delete", "purchase", "confirmPayment"],
  minConfidenceForJudge: 0.7,
  minConfidenceForTap: 0.82,
  minConfidenceForRiskyAction: 0.93,
  maxCandidatesBeforeFail: 5,
  ambiguityMargin: 0.12,
  screenshotMaxAgeMs: 5000,
  maxRetryCount: 1,
  timeoutMs: 15000,
};

export function createVisualFallbackPolicy(
  overrides: Partial<VisualFallbackPolicy> = {},
): VisualFallbackPolicy {
  return {
    ...DEFAULT_VISUAL_FALLBACK_POLICY,
    ...overrides,
    allowedActions: overrides.allowedActions ?? DEFAULT_VISUAL_FALLBACK_POLICY.allowedActions,
    blockedActions: overrides.blockedActions ?? DEFAULT_VISUAL_FALLBACK_POLICY.blockedActions,
  };
}

export function minimumConfidenceForVisualAction(
  action: VisualGroundingFallbackContext["action"],
  policy: VisualFallbackPolicy = DEFAULT_VISUAL_FALLBACK_POLICY,
): number {
  if (action === "assertVisible") {
    return policy.minConfidenceForJudge;
  }
  if (action === "tap" || action === "longPress") {
    return policy.minConfidenceForTap;
  }
  return policy.minConfidenceForRiskyAction;
}

/**
 * ADR-001 boundedness gate for VLM grounding fallback: only after
 * deterministic, semantic, and OCR resolution have all explicitly failed,
 * for allowed actions, on a fresh screenshot without loading/transition
 * blockers, within the retry budget.
 */
export function shouldUseVisualGroundingFallback(
  context: VisualGroundingFallbackContext,
  policy: VisualFallbackPolicy = DEFAULT_VISUAL_FALLBACK_POLICY,
): VisualGroundingFallbackDecision {
  const reasons: VisualGroundingBlockReason[] = [];
  const minimumConfidence = minimumConfidenceForVisualAction(context.action, policy);
  const ocrPolicyView = createOcrFallbackPolicy({
    screenshotMaxAgeMs: policy.screenshotMaxAgeMs,
  });

  if (!policy.enabled) {
    reasons.push("disabled");
  }
  if (context.deterministicFailed !== true) {
    reasons.push("deterministic_not_failed");
  }
  if (context.semanticFailed !== true) {
    reasons.push("semantic_not_failed");
  }
  if (context.ocrFailed !== true) {
    reasons.push("ocr_not_failed");
  }
  if (!policy.allowedActions.includes(context.action)) {
    reasons.push("action_not_allowed");
  }
  if (policy.blockedActions.includes(context.action)) {
    reasons.push("action_blocked");
  }
  if (!isScreenshotFresh(context.screenshotCapturedAt, ocrPolicyView, context.nowMs ?? Date.now())) {
    reasons.push("screenshot_stale");
  }
  if (hasLoadingBlockers(context.state, ocrPolicyView)) {
    reasons.push("loading");
  }
  if (hasTransitionBlockers(context.state, ocrPolicyView)) {
    reasons.push("transition");
  }
  if ((context.retryCount ?? 0) >= policy.maxRetryCount) {
    reasons.push("retry_limit");
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    minimumConfidence,
  };
}
