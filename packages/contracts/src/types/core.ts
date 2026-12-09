/** Core contracts: tool/state envelopes, evidence, failure attribution, and recovery traces.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { ReasonCode } from "../reason-codes.js";

export type ToolStatus = "success" | "failed" | "partial";

export type ManualHandoffReason = "otp_required" | "captcha_required" | "consent_required" | "protected_page" | "secure_input_required" | "unknown";

export type ProtectedPageObservability = "normal" | "ui_tree_only" | "screenshot_limited" | "limited";

export type ExecutionEvidenceKind = "ui_dump" | "screenshot" | "screen_recording" | "log" | "crash_signal" | "diagnostics_bundle" | "debug_summary" | "performance_trace" | "performance_summary" | "performance_export";

export type AppPhase = "launching" | "ready" | "loading" | "blocked" | "backgrounded" | "crashed" | "authentication" | "detail" | "catalog" | "empty" | "unknown";

export type StateReadiness = "ready" | "waiting_network" | "waiting_ui" | "degraded_success" | "backend_failed_terminal" | "offline_terminal" | "interrupted" | "unknown";

export type OrchestrationStepState = "ready_to_execute" | "recoverable_waiting" | "partial_progress" | "degraded_but_continue_safe" | "checkpoint_candidate" | "replay_recommended" | "terminal_stop";

export type EvidenceConfidence = "strong" | "moderate" | "weak" | "none";

export type ActionProgressMarker = "full" | "partial" | "none" | "ambiguous";

export type PostconditionStatus = "met" | "partial" | "not_met" | "unknown";

export type StateChangeCategory = "screen_transition" | "screen_title_transition" | "readiness_transition" | "blocking_signal_transition" | "same_screen_delta" | "no_material_change";

export type DiagnosisEscalationThreshold = "none" | "if_summary_inconclusive" | "if_no_action_record";

export type ReplayValue = "high" | "medium" | "low" | "unknown";

export type CheckpointDivergence = "none" | "screen_mismatch" | "readiness_mismatch" | "outcome_mismatch" | "signal_mismatch" | "unknown";

export type RetryBackoffClass = "none" | "short_ui_settle" | "bounded_wait_ready" | "reason_aware_retry";

export type TimelineEventLayer = "session" | "ui" | "state" | "action" | "log" | "crash" | "network" | "runtime" | "performance" | "environment" | "unknown";

export type EvidenceCompletenessLevel = "complete" | "partial" | "minimal" | "missing";

export type ActionResolutionStrategy = "deterministic" | "semantic" | "ocr" | "cv" | "vlm_grounding";

export type ActionOutcomeStatus = "success" | "failed" | "partial" | "unknown";

// SupportedActionType: canonical definition is in constants/action-types.ts.
// This inline alias mirrors that definition to avoid circular imports
// (types.ts → action-types.ts → types.ts).
// ⚠️ If you change action type values, update constants/action-types.ts AND this alias.
export type SupportedActionType = "tap_element" | "type_into_element" | "wait_for_ui" | "launch_app" | "terminate_app" | "swipe";

export type AffectedLayer = "ui_locator" | "ui_state" | "interruption" | "network" | "backend" | "runtime" | "crash" | "performance" | "environment" | "test_logic" | "unknown";

export type RecoveryStrategy = "none" | "wait_until_ready" | "relaunch_app" | "replay_last_successful_action";

export interface ExecutionEvidence {
  kind: ExecutionEvidenceKind;
  path: string;
  supportLevel: "full" | "partial";
  description: string;
}

export interface ProtectedPageAssessment {
  suspected: boolean;
  observability: ProtectedPageObservability;
  signals: string[];
  note?: string;
}

export interface ManualHandoffRecommendation {
  required: boolean;
  reason: ManualHandoffReason;
  summary: string;
  suggestedOperatorActions: string[];
  resumeHints: string[];
}

export interface StateSummary {
  screenId?: string;
  screenTitle?: string;
  routeName?: string;
  appPhase: AppPhase;
  readiness: StateReadiness;
  blockingSignals: string[];
   stateConfidence?: number;
   pageHints?: string[];
  derivedSignals?: string[];
  visibleTargetCount?: number;
  candidateActions?: string[];
  recentFailures?: string[];
  topVisibleTexts?: string[];
  protectedPage?: ProtectedPageAssessment;
  manualHandoff?: ManualHandoffRecommendation;
  /** Page identity signals (optional).
   *
   *  IMPORTANT: pageIdentity.treeHash is derived from InspectUiSummary.sampleNodes
   *  and is NOT cross-comparable with wait_for_ui_stable.stableFingerprint, which
   *  hashes the full raw hierarchy snapshot. Both use the same rolling-hash algorithm
   *  but operate on different input sets.
   *
   *  pageIdentity does NOT participate in JSON.stringify-based state comparisons
   *  used by perform_action_with_evidence, retry, and checkpoint logic. Use a
   *  dedicated StateSummary comparator if you need page-aware state comparison. */
  pageIdentity?: PageIdentity;
}

/** Page identity derived from the UI hierarchy. All fields optional to avoid
 *  breaking existing StateSummary comparison logic.
 *
 *  NOTE: treeHash is derived from InspectUiSummary.sampleNodes (a subset of
 *  the full hierarchy). It shares the same rolling-hash algorithm with
 *  wait_for_ui_stable.stableFingerprint but operates on a different input set,
 *  so the two values are NOT cross-comparable. */
export interface PageIdentity {
  /** Single-snapshot UI tree hash from sample nodes (NOT from wait_for_ui_stable stable poll). */
  treeHash?: string;
  /** Count of visible elements. */
  visibleElementCount?: number;
  /** Whether a back affordance (button or edge swipe) was detected. */
  hasBackAffordance?: boolean;
  /** Label on the back button if detected. */
  backAffordanceLabel?: string;
  /** Primary heading text if found. */
  primaryHeading?: string;
  /** Source of identity derivation. */
  identitySource?: "heading" | "tree-heuristic" | "unknown";
  /** Confidence in the page identity (0.0-1.0). */
  identityConfidence?: number;
  /** Whether this appears to be a top-level page. */
  isTopLevel?: boolean;
  /** Likely parent page identifier. */
  probableParentScreenId?: string;
}

export interface EvidenceCompleteness {
  level: EvidenceCompletenessLevel;
  capturedKinds: ExecutionEvidenceKind[];
  missingEvidence: string[];
}

export interface FailureAttribution {
  affectedLayer: AffectedLayer;
  mostLikelyCause: string;
  candidateCauses: string[];
  missingEvidence: string[];
  recommendedNextProbe?: string;
  recommendedRecovery?: string;
}

export interface DiagnosisPacket {
  strongestSuspectLayer: AffectedLayer;
  strongestCausalSignal: string;
  confidence: EvidenceConfidence;
  recommendedNextProbe?: string;
  recommendedRecovery?: string;
  escalationThreshold: DiagnosisEscalationThreshold;
}

export interface RecoverySummary {
  strategy: RecoveryStrategy;
  recovered: boolean;
  note: string;
  stateBefore?: StateSummary;
  stateAfter?: StateSummary;
  replayedActionId?: string;
  stopReasonCode?: ReasonCode;
  checkpointDecision?: CheckpointDecisionTrace;
  replayValue?: ReplayValue;
  checkpointDivergence?: CheckpointDivergence;
}

export interface RetryDecisionTrace {
  stepState: OrchestrationStepState;
  evidenceConfidence: EvidenceConfidence;
  retryAllowed: boolean;
  maxAttempts: number;
  attemptIndex: number;
  backoffClass: RetryBackoffClass;
  stateChangeRequired: boolean;
  stopReason?: string;
}

export interface PostActionVerificationTrace {
  postconditionMet: boolean;
  postconditionStatus?: PostconditionStatus;
  progressMarker?: ActionProgressMarker;
  attempts: number;
  verificationSignals: string[];
}

export interface CheckpointDecisionTrace {
  checkpointCandidate: boolean;
  checkpointActionId?: string;
  replayRecommended: boolean;
  replayRefused: boolean;
  replayRefusalReason?: string;
  stableBoundaryReason?: string;
}

export interface ToolResult<TData = unknown> { status: ToolStatus; reasonCode: ReasonCode; sessionId: string; durationMs: number; attempts: number; artifacts: string[]; data: TData; nextSuggestions: string[]; quarantined?: boolean; recoveryHint?: string; }

export interface UiPoint {
  x: number;
  y: number;
}

export interface UiBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  center: UiPoint;
}

export interface ScrollOnlyContainerBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
