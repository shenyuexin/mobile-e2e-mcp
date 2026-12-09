/** Diagnostics contracts: OCR evidence, interruptions, logs/crash/perf/JS/network evidence.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile } from "./platform.js";
import type { DiagnosisPacket, ExecutionEvidence, StateSummary, SupportedActionType } from "./core.js";
import type { InterruptionDecisionAdvisory } from "./decision.js";
import type { InspectUiQuery, InspectUiSummary } from "./ui.js";

export type OcrAllowedAction = "tap" | "assertText" | "longPress";

export type OcrBlockedAction = "delete" | "purchase" | "confirmPayment";

export type OcrMatchType = "exact" | "normalized" | "fuzzy" | "ai-reranked";

export type CrashType = "anr" | "native_crash" | "oom" | "uncaught_exception" | "watchdog" | "unknown";

export interface CrashAttribution {
  crashTypes: CrashType[];
  primaryCrashType: CrashType;
  processName?: string;
  signal?: string;
  faultAddress?: string;
  crashedThread?: {
    name?: string;
    state?: string;
    topFrames: string[];
  };
  suspectedCause?: string;
  confidence: "high" | "medium" | "low";
  relatedSignals: string[];
  suggestedActions: string[];
}

export type InterruptionType = "system_alert" | "action_sheet" | "permission_prompt" | "app_modal" | "overlay" | "keyboard_blocking" | "unknown";

export type InterruptionSignalSource = "ui_tree" | "state_summary" | "runtime" | "visual";

export type InterruptionActionSlot = "primary" | "secondary" | "cancel" | "destructive";

export type InterruptionResolutionStatus = "resolved" | "denied" | "not_needed" | "failed";

export type InterruptionResolutionStrategy = "choose_slot" | "tap_selector" | "coordinate_tap" | "none";

export interface OcrBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface OcrInput {
  screenshotPath: string;
  platform: Platform;
  languageHints?: string[];
  crop?: OcrBounds;
}

export interface OcrTextBlock {
  text: string;
  confidence: number;
  bounds: OcrBounds;
}

export interface OcrOutput {
  provider: string;
  engine: string;
  model?: string;
  durationMs: number;
  screenshotPath: string;
  capturedAt: string;
  blocks: OcrTextBlock[];
}

export interface OcrProvider {
  extractTextRegions(input: OcrInput): Promise<OcrOutput>;
}

export interface ResolveTextTargetInput {
  targetText: string;
  blocks: OcrTextBlock[];
  exact?: boolean;
  fuzzy?: boolean;
  maxCandidatesBeforeFail?: number;
}

export interface ResolveTextTargetResult {
  matched: boolean;
  confidence: number;
  bestCandidate?: OcrTextBlock;
  candidates: OcrTextBlock[];
  matchType?: OcrMatchType;
}

export interface OcrFallbackPolicy {
  enabled: boolean;
  allowedActions: OcrAllowedAction[];
  blockedActions: OcrBlockedAction[];
  minConfidenceForAssert: number;
  minConfidenceForTap: number;
  minConfidenceForRiskyAction: number;
  maxCandidatesBeforeFail: number;
  maxScreenshotAgeMs: number;
  retryLimit: number;
}

export interface OcrEvidence {
  provider: string;
  engine: string;
  model?: string;
  durationMs: number;
  matchedText?: string;
  candidateCount: number;
  matchType?: OcrMatchType;
  ocrConfidence?: number;
  screenshotPath?: string;
  selectedBounds?: OcrBounds;
  fallbackReason?: string;
  postVerificationResult?: "passed" | "failed" | "not_run";
}

export interface OcrCapabilitySummary {
  supported: boolean;
  deterministicFirst: boolean;
  hostRequirement: "darwin" | "cross-platform";
  defaultProvider?: string;
  configuredProviders: string[];
  allowedActions: OcrAllowedAction[];
  blockedActions: OcrBlockedAction[];
  minConfidenceForAssert: number;
  minConfidenceForTap: number;
  maxCandidatesBeforeFail: number;
  retryLimit: number;
}

export interface InterruptionSignal {
  source: InterruptionSignalSource;
  key: string;
  value?: string;
  confidence: number;
  evidence?: string;
}

export interface InterruptionClassification {
  type: InterruptionType;
  confidence: number;
  rationale: string[];
  ownerPackage?: string;
  ownerBundle?: string;
  containerRole?: string;
  buttonSlots?: InterruptionActionSlot[];
}

export interface InterruptionPolicySignature {
  ownerPackage?: string;
  ownerBundle?: string;
  containerRole?: string;
  requiredSignals?: string[];
  anyText?: string[];
}

export interface InterruptionPolicyRuleV2 {
  id: string;
  platform: Platform;
  type: InterruptionType;
  priority: "high" | "medium" | "low";
  auto: boolean;
  signature: InterruptionPolicySignature;
  action: {
    strategy: InterruptionResolutionStrategy;
    slot?: InterruptionActionSlot;
    tapText?: string;
    tapResourceId?: string;
    firstAvailableText?: string[];
  };
  retry?: {
    maxAttempts: number;
  };
}

export interface ResumeCheckpoint {
  actionId: string;
  sessionId: string;
  platform: Platform;
  actionType: SupportedActionType;
  selector?: InspectUiQuery;
  params?: Record<string, unknown>;
  createdAt: string;
}

export interface InterruptionEvent {
  eventId: string;
  timestamp: string;
  actionId?: string;
  type: InterruptionType;
  confidence: number;
  source: InterruptionSignalSource;
  ruleId?: string;
  status: InterruptionResolutionStatus;
  detail?: string;
  artifactRefs: string[];
  signals: InterruptionSignal[];
  classification?: InterruptionClassification;
}

export interface GetLogsInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  outputPath?: string;
  lines?: number;
  sinceSeconds?: number;
  query?: string;
  /** Minimum log level to include. Android: V/D/I/W/E/F. iOS: approximate mapping (see docs). Default: include all. */
  minLogLevel?: "V" | "D" | "I" | "W" | "E" | "F";
  dryRun?: boolean;
}

export interface DebugSignalSummary {
  category: "crash" | "anr" | "exception" | "error" | "warning" | "timeout" | "other";
  count: number;
  sample: string;
}

export interface LogSummary {
  totalLines: number;
  matchedLines: number;
  query?: string;
  topSignals: DebugSignalSummary[];
  sampleLines: string[];
}

export interface GetLogsData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  command: string[];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  lineCount: number;
  linesRequested?: number;
  sinceSeconds: number;
  appId?: string;
  appFilterApplied: boolean;
  evidence?: ExecutionEvidence[];
  query?: string;
  content?: string;
  summary?: LogSummary;
  /** Whether the requested minLogLevel was actually applied (iOS may return false for I/D/V levels). */
  actualLevelFilterApplied?: boolean;
  /** Platform-specific note when the requested level cannot be exactly matched (e.g., iOS INFO-only filtering not supported). */
  platformLevelNote?: string;
}

export interface GetCrashSignalsInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  outputPath?: string;
  lines?: number;
  dryRun?: boolean;
}

export interface GetCrashSignalsData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  commands: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  signalCount: number;
  linesRequested?: number;
  appId?: string;
  entries: string[];
  evidence?: ExecutionEvidence[];
  content?: string;
  summary?: LogSummary;
  /** Structured crash attribution (Phase 11-03). Only present when crash signals are detected. */
  crashAttribution?: CrashAttribution;
}

export interface CollectDiagnosticsInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  outputPath?: string;
  dryRun?: boolean;
}

export interface CollectDiagnosticsData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  commands: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  artifactCount: number;
  artifacts: string[];
  evidence?: ExecutionEvidence[];
}

export interface CollectDebugEvidenceInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  metroBaseUrl?: string;
  outputPath?: string;
  logLines?: number;
  targetId?: string;
  webSocketDebuggerUrl?: string;
  includeJsInspector?: boolean;
  jsInspectorTimeoutMs?: number;
  sinceSeconds?: number;
  query?: string;
  includeDiagnostics?: boolean;
  dryRun?: boolean;
}

export interface CollectDebugEvidenceData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  supportLevel: "full" | "partial";
  appId?: string;
  jsDebugMetroBaseUrl?: string;
  jsDebugTargetEndpoint?: string;
  jsDebugTargetCandidateCount?: number;
  jsDebugTargetId?: string;
  jsDebugTargetTitle?: string;
  jsDebugTargetSelectionReason?: string;
  logSummary?: LogSummary;
  crashSummary?: LogSummary;
  jsConsoleLogCount?: number;
  jsNetworkEventCount?: number;
  jsConsoleSummary?: JsConsoleLogSummary;
  jsNetworkSummary?: JsNetworkFailureSummary;
  diagnosisPacket?: DiagnosisPacket;
  diagnosisBriefing: string[];
  suspectAreas: string[];
  interestingSignals: DebugSignalSummary[];
  evidencePaths: string[];
  evidenceCount: number;
  evidence?: ExecutionEvidence[];
  narrative: string[];
}

export type PerformanceCaptureMode = "time_window";

export type PerformanceLikelihood = "yes" | "no" | "unknown";

export type PerformanceSuspectCategory = "cpu" | "jank" | "memory" | "unknown";

export type PerformanceSeverity = "none" | "low" | "moderate" | "high" | "unknown";

export type AndroidPerformancePreset = "general" | "startup" | "interaction" | "scroll";

export type IosPerformanceTemplate = "time-profiler" | "animation-hitches" | "memory";

export interface PerformanceArtifactBundle {
  configPath?: string;
  tracePath?: string;
  traceBundlePath?: string;
  exportPath?: string;
  tocPath?: string;
  rawAnalysisPath?: string;
  summaryPath: string;
  reportPath: string;
}

export interface PerformanceProcessSignal {
  name: string;
  cpuPercent?: number;
  scheduledMs?: number;
}

export interface PerformanceHotspot {
  name: string;
  processName?: string;
  totalDurMs?: number;
  occurrences?: number;
}

export interface PerformanceSignalSummary {
  status: PerformanceSeverity;
  note: string;
}

export interface PerformanceCpuSummary extends PerformanceSignalSummary {
  topProcess?: string;
  topProcessCpuPercent?: number;
  topProcesses: PerformanceProcessSignal[];
  topHotspots: PerformanceHotspot[];
}

export interface PerformanceJankSummary extends PerformanceSignalSummary {
  slowFrameCount?: number;
  frozenFrameCount?: number;
  avgFrameTimeMs?: number;
  worstFrameTimeMs?: number;
}

export interface PerformanceMemorySummary extends PerformanceSignalSummary {
  rssDeltaKb?: number;
  peakRssKb?: number;
  dominantProcess?: string;
  allocationRowCount?: number;
  largestAllocationKb?: number;
  totalAllocatedKb?: number;
  topAllocationCategories?: string[];
  allocationCountByProcess?: Record<string, number>;
  memoryPressureSignal?: "growth_spike" | "steady" | "unknown";
  captureScope?: "attached_process" | "all_processes" | "unknown";
}

export interface PerformanceStructuredSummary {
  captureMode: PerformanceCaptureMode;
  durationMs: number;
  supportLevel: "full" | "partial";
  performanceProblemLikely: PerformanceLikelihood;
  likelyCategory: PerformanceSuspectCategory;
  confidence: "low" | "medium" | "high";
  cpu: PerformanceCpuSummary;
  jank: PerformanceJankSummary;
  memory: PerformanceMemorySummary;
}

export interface MeasureAndroidPerformanceInput {
  sessionId: string;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  durationMs?: number;
  preset?: AndroidPerformancePreset;
  outputPath?: string;
  dryRun?: boolean;
}

export interface MeasureAndroidPerformanceData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  durationMs: number;
  captureMode: PerformanceCaptureMode;
  preset: AndroidPerformancePreset;
  appId?: string;
  commandLabels: string[];
  commands: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  artifactPaths: string[];
  artifactsByKind: PerformanceArtifactBundle;
  summary: PerformanceStructuredSummary;
  suspectAreas: string[];
  diagnosisBriefing: string[];
  evidence?: ExecutionEvidence[];
}

export interface MeasureIosPerformanceInput {
  sessionId: string;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  durationMs?: number;
  template?: IosPerformanceTemplate;
  outputPath?: string;
  dryRun?: boolean;
}

export interface MeasureIosPerformanceData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  durationMs: number;
  captureMode: PerformanceCaptureMode;
  template: IosPerformanceTemplate;
  appId?: string;
  commandLabels: string[];
  commands: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  artifactPaths: string[];
  artifactsByKind: PerformanceArtifactBundle;
  summary: PerformanceStructuredSummary;
  suspectAreas: string[];
  diagnosisBriefing: string[];
  evidence?: ExecutionEvidence[];
}

export interface JsDebugTarget {
  id: string;
  title?: string;
  description?: string;
  deviceName?: string;
  webSocketDebuggerUrl?: string;
}

export interface ListJsDebugTargetsInput {
  sessionId?: string;
  metroBaseUrl?: string;
  timeoutMs?: number;
  dryRun?: boolean;
}

export interface ListJsDebugTargetsData {
  dryRun: boolean;
  metroBaseUrl: string;
  endpoint: string;
  targetCount: number;
  targets: JsDebugTarget[];
}

export interface JsConsoleLogEntry {
  level: string;
  text: string;
  timestamp?: number;
  exceptionId?: number;
  executionContextId?: number;
  sourceUrl?: string;
  lineNumber?: number;
  columnNumber?: number;
  exceptionType?: string;
  exceptionDescription?: string;
  stackTraceText?: string;
  remote?: boolean;
  stackFrameCount?: number;
  stackFrames?: JsStackFrame[];
}

export interface JsConsoleLogSummary {
  totalLogs: number;
  exceptionCount: number;
  levelCounts: Record<string, number>;
}

export interface JsStackFrame {
  functionName?: string;
  scriptId?: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
  native?: boolean;
}

export interface CaptureJsConsoleLogsInput {
  sessionId?: string;
  metroBaseUrl?: string;
  targetId?: string;
  webSocketDebuggerUrl?: string;
  maxLogs?: number;
  timeoutMs?: number;
  dryRun?: boolean;
}

export interface CaptureJsConsoleLogsData {
  dryRun: boolean;
  metroBaseUrl: string;
  targetId?: string;
  webSocketDebuggerUrl: string;
  collectedCount: number;
  logs: JsConsoleLogEntry[];
  summary: JsConsoleLogSummary;
}

export interface JsNetworkEvent {
  requestId: string;
  url?: string;
  method?: string;
  status?: number;
  statusText?: string;
  errorText?: string;
  mimeType?: string;
}

export interface JsFailureGroup {
  key: string;
  count: number;
  sampleUrl?: string;
}

export interface JsNetworkFailureSummary {
  totalTrackedRequests: number;
  failedRequestCount: number;
  clientErrors: number;
  serverErrors: number;
  networkErrors: number;
  statusGroups: JsFailureGroup[];
  errorGroups: JsFailureGroup[];
  hostGroups: JsFailureGroup[];
}

export interface CaptureJsNetworkEventsInput {
  sessionId?: string;
  metroBaseUrl?: string;
  targetId?: string;
  webSocketDebuggerUrl?: string;
  maxEvents?: number;
  timeoutMs?: number;
  failuresOnly?: boolean;
  dryRun?: boolean;
}

export interface CaptureJsNetworkEventsData {
  dryRun: boolean;
  metroBaseUrl: string;
  targetId?: string;
  webSocketDebuggerUrl: string;
  collectedCount: number;
  failuresOnly: boolean;
  events: JsNetworkEvent[];
  summary: JsNetworkFailureSummary;
}

export interface GetScreenSummaryInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  outputPath?: string;
  includeDebugSignals?: boolean;
  dryRun?: boolean;
}

export interface GetScreenSummaryData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  command: string[];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  summarySource: "ui_only" | "ui_and_debug_signals";
  screenSummary: StateSummary;
  evidence?: ExecutionEvidence[];
  content?: string;
  pageContext?: import("../page-context.js").PageContext;
  uiSummary?: InspectUiSummary;
  logSummary?: LogSummary;
  crashSummary?: LogSummary;
  /** Crash attribution from internal getCrashSignals call (Phase 11). Only present when crash signals detected. */
  crashAttribution?: CrashAttribution;
}

export interface DetectInterruptionInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  actionId?: string;
  dryRun?: boolean;
}

export interface DetectInterruptionData {
  detected: boolean;
  sessionRecordFound: boolean;
  stateSummary?: StateSummary;
  classification?: InterruptionClassification;
  signals: InterruptionSignal[];
  evidence?: ExecutionEvidence[];
}

export interface ClassifyInterruptionInput extends DetectInterruptionInput {
  signals?: InterruptionSignal[];
  useDecisionAdvisory?: boolean;
}

export interface ClassifyInterruptionData {
  found: boolean;
  classification?: InterruptionClassification;
  signals: InterruptionSignal[];
  decisionAdvisory?: InterruptionDecisionAdvisory;
}

export interface ResolveInterruptionInput extends DetectInterruptionInput {
  classification?: InterruptionClassification;
  preferredSlot?: InterruptionActionSlot;
  checkpoint?: ResumeCheckpoint;
}

export interface ResolveInterruptionData {
  attempted: boolean;
  status: InterruptionResolutionStatus;
  strategy: InterruptionResolutionStrategy;
  classification?: InterruptionClassification;
  matchedRuleId?: string;
  selectedSlot?: InterruptionActionSlot;
  resolutionAttempts?: number;
  verifiedCleared?: boolean;
  event?: InterruptionEvent;
}

export interface ResumeInterruptedActionInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  checkpoint?: ResumeCheckpoint;
  dryRun?: boolean;
}

export interface ResumeInterruptedActionData {
  attempted: boolean;
  resumed: boolean;
  checkpoint?: ResumeCheckpoint;
  stateBefore?: StateSummary;
  stateAfter?: StateSummary;
  driftDetected?: boolean;
}

// --- Plan 18-01: Network-Aware Orchestration ---

export interface NetworkReadinessProbe {
  connected: boolean;
  latencyMs?: number;
  type: "wifi" | "cellular" | "ethernet" | "unknown";
  dnsOk: boolean;
  backendReachable: boolean;
  backendLatencyMs?: number;
  platform: Platform;
  /** Additional context about probe limitations (e.g., physical device probing is limited). */
  probeNote?: string;
}

export interface NetworkRecoveryStrategy {
  strategy: "toggle_airplane_mode" | "retry_extended_timeout" | "check_network_config" | "wait_and_retry" | "bounded_wait_for_backend" | "none";
  reason: string;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface NetworkProbeInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  backendUrl?: string;
  dryRun?: boolean;
}

export interface NetworkProbeData {
  probe: NetworkReadinessProbe;
  recoveryStrategy?: NetworkRecoveryStrategy;
  durationMs: number;
}

// --- Release Network Policy Inspection ---

export type NetworkPolicyInspectionStatus = "allowed" | "blocked" | "unknown" | "not_applicable";

export type NetworkPolicyFindingReason =
  | "android_cleartext_permitted"
  | "android_cleartext_not_permitted"
  | "ios_ats_allows_http"
  | "ios_ats_requires_https"
  | "https_endpoint_not_subject_to_cleartext_policy"
  | "invalid_endpoint"
  | "policy_evidence_missing"
  | "artifact_decode_unavailable";

export interface NetworkPolicyEndpointFinding {
  endpoint: string;
  host?: string;
  scheme?: string;
  status: NetworkPolicyInspectionStatus;
  reason: NetworkPolicyFindingReason;
  matchedRule?: string;
  evidenceRefs: string[];
}

export interface NetworkPolicyEvidence {
  kind: "android_manifest" | "android_network_security_config" | "ios_info_plist" | "artifact";
  path?: string;
  status: "read" | "missing" | "unsupported" | "not_provided";
  summary: string;
}

export interface InspectNetworkPolicyInput {
  sessionId: string;
  platform: Platform;
  urls?: string[];
  domains?: string[];
  artifactPath?: string;
  androidManifestPath?: string;
  androidNetworkSecurityConfigPath?: string;
  iosInfoPlistPath?: string;
  dryRun?: boolean;
}

export interface InspectNetworkPolicyData {
  platform: Platform;
  checkedEndpoints: string[];
  overallStatus: NetworkPolicyInspectionStatus;
  findings: NetworkPolicyEndpointFinding[];
  evidence: NetworkPolicyEvidence[];
  supportLevel: "full" | "conditional";
  limitations: string[];
}

// --- Network Failure Policy Diagnosis ---

export type NetworkFailureRequestSource = "js_debug" | "log" | "manual" | "unknown";

export interface NetworkFailureRequest {
  url?: string;
  method?: string;
  status?: number;
  statusText?: string;
  errorText?: string;
  source?: NetworkFailureRequestSource;
}

export type NetworkFailureReleaseHint = "release" | "debug" | "unknown";

export type NetworkFailureDiagnosisReason =
  | "likely_android_cleartext_blocked"
  | "likely_ios_ats_blocked"
  | "unsupported_platform"
  | "http_allowed_by_policy_failure_elsewhere"
  | "https_not_cleartext_policy_related"
  | "http_status_error"
  | "backend_or_dns_unreachable"
  | "policy_evidence_missing"
  | "artifact_decode_unavailable"
  | "invalid_or_missing_failed_request";

export interface NetworkFailureDiagnosisClassification {
  reason: NetworkFailureDiagnosisReason;
  policyRelated: boolean;
  summary: string;
}

export interface NetworkFailureReleaseAssessment {
  releaseHint: NetworkFailureReleaseHint;
  releaseLike: boolean;
  source: "release_hint" | "policy_evidence" | "unknown";
}

export type NetworkFailureDiagnosisConfidence = "high" | "medium" | "low";

export interface DiagnoseNetworkFailureInput {
  sessionId?: string;
  platform: Platform;
  failedRequest?: NetworkFailureRequest;
  events?: JsNetworkEvent[];
  artifactPath?: string;
  androidManifestPath?: string;
  androidNetworkSecurityConfigPath?: string;
  iosInfoPlistPath?: string;
  releaseHint?: NetworkFailureReleaseHint;
  dryRun?: boolean;
}

export interface DiagnoseNetworkFailureData {
  platform: Platform;
  analyzedRequest?: NetworkFailureRequest;
  classification: NetworkFailureDiagnosisClassification;
  confidence: NetworkFailureDiagnosisConfidence;
  policyInspection?: InspectNetworkPolicyData;
  releaseAssessment: NetworkFailureReleaseAssessment;
  evidence: NetworkPolicyEvidence[];
}

// ─── Navigate Back ────────────────────────────────────────────────────────
