/** Flow contracts: action outcomes, remediation/replay chains, intent execution, and flow validation.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile } from "./platform.js";
import type { ReasonCode } from "../reason-codes.js";
import type { ActionOutcomeStatus, ActionProgressMarker, ActionResolutionStrategy, AffectedLayer, AppPhase, CheckpointDecisionTrace, CheckpointDivergence, DiagnosisPacket, EvidenceConfidence, ExecutionEvidence, FailureAttribution, ManualHandoffReason, OrchestrationStepState, PostActionVerificationTrace, PostconditionStatus, RecoveryStrategy, RecoverySummary, ReplayValue, RetryDecisionTrace, StateChangeCategory, StateReadiness, StateSummary, SupportedActionType, ToolStatus } from "./core.js";
import type { AndroidTextInputStrategy, WaitForUiMode } from "./ui.js";
import type { CrashAttribution, InterruptionClassification, NetworkReadinessProbe, NetworkRecoveryStrategy, OcrEvidence, ResolveInterruptionData } from "./diagnostics.js";
import type { FailureDecisionAdvisory } from "./decision.js";

export interface ActionIntent {
  actionType: SupportedActionType;
  identifier?: string;
  resourceId?: string;
  contentDesc?: string;
  text?: string;
  className?: string;
  clickable?: boolean;
  limit?: number;
  value?: string;
  appId?: string;
  launchUrl?: string;
  timeoutMs?: number;
  intervalMs?: number;
  waitUntil?: WaitForUiMode;
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  durationMs?: number;
}

export interface EvidenceDeltaSummary {
  uiDiffSummary?: string;
  networkDeltaSummary?: string;
  runtimeDeltaSummary?: string;
  logDeltaSummary?: string;
}

export interface ActionOutcomeSummary {
  actionId: string;
  actionType: SupportedActionType;
  resolutionStrategy: ActionResolutionStrategy;
  preState?: StateSummary;
  postState?: StateSummary;
  stateChanged: boolean;
  fallbackUsed: boolean;
  retryCount: number;
  stepState?: OrchestrationStepState;
  progressMarker?: ActionProgressMarker;
  evidenceConfidence?: EvidenceConfidence;
  stateChangeCategory?: StateChangeCategory;
  stateChangeConfidence?: EvidenceConfidence;
  networkReadinessClass?: "retryable_waiting" | "degraded_success" | "terminal_backend_failed" | "terminal_offline" | "unknown";
  postconditionMet?: boolean;
  postconditionStatus?: PostconditionStatus;
  targetQuality?: "high" | "medium" | "low";
  failureCategory?: "selector_missing" | "selector_ambiguous" | "blocked" | "waiting" | "no_state_change" | "transport" | "unsupported";
  confidence?: number;
  ocrEvidence?: OcrEvidence;
  outcome: ActionOutcomeStatus;
}

export type AutoRemediationStopReason =
  | "not_requested"
  | "action_succeeded"
  | "manual_handoff_required"
  | "missing_session_record"
  | "missing_evidence_window"
  | "selector_missing"
  | "selector_ambiguous"
  | "target_obscured"
  | "blocked_by_state"
  | "low_target_quality"
  | "weak_attribution"
  | "allowlist_miss"
  | "policy_denied"
  | "audit_unavailable"
  | "already_attempted"
  | "high_risk_replay"
  | "retry_exhausted_no_state_change"
  | "backend_terminal"
  | "offline_terminal"
  | "recovery_failed"
  | "recovery_not_recovered"
  | "recovered";

export interface AutoRemediationResult {
  attempted: boolean;
  actionId?: string;
  triggerReason: string;
  selectedRecovery?: RecoveryStrategy;
  recovered: boolean;
  stopReason: AutoRemediationStopReason;
  stopDetail: string;
  stateMachineStatus?: OrchestrationStepState;
  stateMachineTrace?: string[];
  stateBefore?: StateSummary;
  stateAfter?: StateSummary;
  artifactRefs: string[];
  attribution?: FailureAttribution;
  remediationSuggestions: string[];
  candidateLayers?: AffectedLayer[];
  policyProfile?: string;
}

export interface FailureSignature {
  actionType: SupportedActionType;
  screenId?: string;
  affectedLayer: AffectedLayer;
  topSignal?: string;
  interruptionCategory?: string;
  readiness?: StateReadiness;
  progressMarker?: ActionProgressMarker;
  stateChangeCategory?: StateChangeCategory;
}

export interface SimilarFailure {
  actionId: string;
  sessionId: string;
  signature: FailureSignature;
  matchScore: number;
  matchedSignals?: string[];
  replayValue?: ReplayValue;
}

export interface BaselineComparison {
  baselineActionId?: string;
  comparedActionId: string;
  differences: string[];
  matched: boolean;
  divergenceSignals?: string[];
  replayValue?: ReplayValue;
  checkpointDivergence?: CheckpointDivergence;
}

export interface PerformActionWithEvidenceInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  backendUrl?: string;
  includeDebugSignals?: boolean;
  autoRemediate?: boolean;
  action: ActionIntent;
  dryRun?: boolean;
}

export interface PerformActionWithEvidenceData {
  sessionRecordFound: boolean;
  outcome: ActionOutcomeSummary;
  evidenceDelta: EvidenceDeltaSummary;
  preStateSummary?: StateSummary;
  postStateSummary?: StateSummary;
  preActionPageContext?: import("../page-context.js").PageContext;
  preActionInterruptionHint?: InterruptionClassification;
  postActionRefreshAttempted?: boolean;
  retryRecommendationTier?: "none" | "inspect_only" | "refine_selector" | "wait_then_retry" | "refresh_context" | "recover_first" | "handoff_required";
  retryRecommendation?: RetryRecommendation;
  retryDecisionTrace?: RetryDecisionTrace;
  postActionVerificationTrace?: PostActionVerificationTrace;
  checkpointDecisionTrace?: CheckpointDecisionTrace;
  timelineDecisionMarkers?: string[];
  actionabilityReview?: string[];
  manualHandoffRequired?: boolean;
  manualHandoffReason?: ManualHandoffReason;
  lowLevelStatus: ToolStatus;
  lowLevelReasonCode: ReasonCode;
  evidence?: ExecutionEvidence[];
  sessionAuditPath?: string;
  autoRemediation?: AutoRemediationResult;
  preActionInterruption?: ResolveInterruptionData;
  postActionInterruption?: ResolveInterruptionData;
  /** Structured crash attribution from post-action state. Only present when crash signals detected. */
  crashAttribution?: CrashAttribution;
  /** Network probe result attached when failure category is network-related (Plan 18-01). */
  networkProbe?: NetworkReadinessProbe;
  /** Recovery strategy derived from network probe (Plan 18-01). */
  networkRecoveryStrategy?: NetworkRecoveryStrategy;
}

export interface GetActionOutcomeInput {
  sessionId?: string;
  actionId: string;
}

export interface GetActionOutcomeData {
  found: boolean;
  actionId: string;
  sessionId?: string;
  outcome?: ActionOutcomeSummary;
  diagnosisPacket?: DiagnosisPacket;
  retryRecommendationTier?: PerformActionWithEvidenceData["retryRecommendationTier"];
  retryRecommendation?: RetryRecommendation;
  retryDecisionTrace?: RetryDecisionTrace;
  postActionVerificationTrace?: PostActionVerificationTrace;
  checkpointDecisionTrace?: CheckpointDecisionTrace;
  evidenceDelta?: EvidenceDeltaSummary;
  evidence?: ExecutionEvidence[];
  lowLevelStatus?: ToolStatus;
  lowLevelReasonCode?: ReasonCode;
}

export interface ExplainLastFailureInput {
  sessionId: string;
  useDecisionAdvisory?: boolean;
}

export interface ExplainLastFailureData {
  found: boolean;
  actionId?: string;
  outcome?: ActionOutcomeSummary;
  diagnosisPacket?: DiagnosisPacket;
  retryRecommendationTier?: PerformActionWithEvidenceData["retryRecommendationTier"];
  retryRecommendation?: RetryRecommendation;
  attribution?: FailureAttribution;
  decisionAdvisory?: FailureDecisionAdvisory;
}

export interface RetryRecommendation {
  tier: NonNullable<PerformActionWithEvidenceData["retryRecommendationTier"]>;
  reason: string;
  suggestedAction: string;
}

export interface RankFailureCandidatesInput {
  sessionId: string;
  useDecisionAdvisory?: boolean;
}

export interface RankFailureCandidatesData {
  found: boolean;
  actionId?: string;
  candidates: FailureAttribution[];
  decisionAdvisory?: FailureDecisionAdvisory;
}

export interface RecoverToKnownStateInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  dryRun?: boolean;
}

export interface RecoverToKnownStateData {
  summary: RecoverySummary;
}

export interface ReplayLastStablePathInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  dryRun?: boolean;
}

export interface ReplayLastStablePathData {
  summary: RecoverySummary;
  replayedOutcome?: ActionOutcomeSummary;
}

// --- Plan 18-02: Multi-Step Checkpoint Chain ---

export interface ReplayStepResult {
  stepIndex: number;
  actionId: string;
  actionType: string;
  status: "success" | "diverged" | "failed" | "skipped";
  reason?: string;
  originalOutcome?: ActionOutcomeSummary;
  replayedOutcome?: ActionOutcomeSummary;
}

export interface ReplayCheckpointChainInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  fromStep?: number;
  maxSteps?: number;
  dryRun?: boolean;
}

export interface ReplayCheckpointChainData {
  anchorActionId: string;
  replayedCount: number;
  succeededCount: number;
  divergedCount: number;
  skippedCount: number;
  perStepResults: ReplayStepResult[];
  overallStatus: "full" | "partial" | "failed";
  checkpointDecision?: CheckpointDecisionTrace;
  note: string;
}

export interface FindSimilarFailuresInput {
  sessionId: string;
  actionId?: string;
}

export interface FindSimilarFailuresData {
  found: boolean;
  actionId?: string;
  signature?: FailureSignature;
  similarFailures: SimilarFailure[];
}

export interface CompareAgainstBaselineInput {
  sessionId: string;
  actionId?: string;
}

export interface CompareAgainstBaselineData {
  found: boolean;
  actionId?: string;
  comparison?: BaselineComparison;
}

export interface SuggestKnownRemediationInput {
  sessionId: string;
  actionId?: string;
  platform?: Platform;
}

export interface SkillGuidedRemediation {
  route: string[];
  mostLikelyGap: string;
  why: string;
  askForNext: string[];
  firstFix: string;
  handoffSkill?: string;
}

export interface PolicyGuidanceToolStep {
  toolName: "end_session" | "start_session";
  input: Record<string, unknown>;
  reason: string;
}

export interface PolicyRemediationGuidance {
  currentPolicyProfile: string;
  recommendedPolicyProfile: string;
  nextSessionId: string;
  reason: string;
  toolSequence: PolicyGuidanceToolStep[];
}

export interface SuggestKnownRemediationData {
  found: boolean;
  actionId?: string;
  remediation: string[];
  skillGuidance?: SkillGuidedRemediation;
  policyGuidance?: PolicyRemediationGuidance;
}

export interface ExecuteIntentStepInput {
  intent: string;
  actionType?: SupportedActionType;
  resourceId?: string;
  contentDesc?: string;
  text?: string;
  className?: string;
  clickable?: boolean;
  limit?: number;
  value?: string;
  appId?: string;
  launchUrl?: string;
  timeoutMs?: number;
  intervalMs?: number;
  waitUntil?: WaitForUiMode;
}

export interface ExecuteIntentInput extends ExecuteIntentStepInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  dryRun?: boolean;
}

export interface ExecuteIntentData {
  intent: string;
  selectedAction: ActionIntent;
  decision: string;
  candidateActionTypes: SupportedActionType[];
  outcome: ActionOutcomeSummary;
  preStateSummary?: StateSummary;
  postStateSummary?: StateSummary;
  retryRecommendationTier?: PerformActionWithEvidenceData["retryRecommendationTier"];
  actionabilityReview?: string[];
}

export interface TaskStepPlan {
  stepNumber: number;
  intent: string;
  selectedAction: ActionIntent;
  decision: string;
}

export interface TaskStepOutcome {
  stepNumber: number;
  intent: string;
  status: ToolStatus;
  reasonCode: ReasonCode;
  actionId?: string;
  artifacts: string[];
  decision: string;
}

export interface CompleteTaskInput {
  sessionId: string;
  goal: string;
  steps?: ExecuteIntentStepInput[];
  maxSteps?: number;
  stopOnFailure?: boolean;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  dryRun?: boolean;
}

export interface CompleteTaskData {
  goal: string;
  plannedSteps: TaskStepPlan[];
  outcomes: TaskStepOutcome[];
  completed: boolean;
  executedSteps: number;
  totalSteps: number;
}

export interface ExportSessionFlowInput {
  sessionId: string;
  outputPath?: string;
  includeLaunchStep?: boolean;
}

export interface ExportSessionFlowData {
  outputPath: string;
  stepCount: number;
  skippedCount: number;
  warnings: string[];
  preview: string;
}

export interface ReplayDryRunSummary {
  status: ToolStatus;
  reasonCode: ReasonCode;
}

export type ReplayExecutionMode = "runner_compat" | "step_orchestrated";

export type ReplayStepStatus = "pending" | "running" | "success" | "partial" | "failed" | "skipped";

export interface ReplayProgressSummary {
  totalSteps: number;
  currentStepNumber?: number;
  completedSteps: number[];
  partialSteps: number[];
  failedSteps: number[];
  skippedSteps: number[];
  remainingSteps: number[];
  lastSuccessfulStepNumber?: number;
  firstFailedStepNumber?: number;
}

export interface ReplayStepOutcome {
  replayStepId: string;
  stepNumber: number;
  status: ReplayStepStatus;
  reasonCode: ReasonCode;
  actionId?: string;
  attempts: number;
  boundedRecoveryAttempted: boolean;
  selectedRecovery?: "none" | "wait_until_ready" | "recover_to_known_state" | "replay_last_stable_path";
  outcome?: ActionOutcomeSummary;
  retryDecisionTrace?: RetryDecisionTrace;
  postActionVerificationTrace?: PostActionVerificationTrace;
  checkpointDecisionTrace?: CheckpointDecisionTrace;
  actionabilityReview?: string[];
  artifacts: string[];
  evidence?: ExecutionEvidence[];
  blockingStepNumber?: number;
  stopReason?: string;
}

export interface FlowGenerationReport {
  flowPath?: string;
  stepCount: number;
  warnings: string[];
  confidenceSummary: {
    high: number;
    medium: number;
    low: number;
  };
  reviewRequired: boolean;
  replayDryRun?: ReplayDryRunSummary;
}

export interface AndroidReplayOptions {
  userId?: string;
  textInputStrategy?: AndroidTextInputStrategy;
  expectedAppPhase?: AppPhase;
}

export interface RunFlowInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  flowPath?: string;
  harnessConfigPath?: string;
  runnerScript?: string;
  runCount?: number;
  dryRun?: boolean;
  artifactRoot?: string;
  deviceId?: string;
  appId?: string;
  launchUrl?: string;
  env?: Record<string, string>;
  androidReplayOptions?: AndroidReplayOptions;
}

export interface RunFlowData {
  dryRun: boolean;
  harnessConfigPath: string;
  runnerProfile: RunnerProfile;
  runnerScript: string;
  flowPath: string;
  requestedFlowPath?: string;
  configuredFlows: string[];
  artifactsDir: string;
  totalRuns: number;
  passedRuns: number;
  failedRuns: number;
  command: string[];
  exitCode: number | null;
  summaryLine?: string;
  executionMode?: ReplayExecutionMode;
  replayProgress?: ReplayProgressSummary;
  stepOutcomes?: ReplayStepOutcome[];
  finalReplayState?: OrchestrationStepState;
  checkpointSummary?: {
    lastCheckpointStepNumber?: number;
    replayRecommendedFromStepNumber?: number;
  };
}

// --- Plan 18-03: Flow Validation Before Export ---

export interface FlowStepValidation {
  stepIndex: number;
  stepType: string;
  resourceId?: string;
  status: "pass" | "fail" | "warn";
  reason?: string;
  suggestion?: string;
}

export interface ValidateFlowInput {
  sessionId?: string;
  flowPath?: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  dryRun?: boolean;
}

export interface ValidateFlowData {
  valid: boolean;
  totalSteps: number;
  passedSteps: number;
  failedSteps: FlowStepValidation[];
  warnedSteps: FlowStepValidation[];
  overallConfidence: number;
  validationSummary: string;
}
