import {
  type ActionIntent,
  type CompleteTaskData,
  type CompleteTaskInput,
  type DescribeCapabilitiesData,
  type DescribeCapabilitiesInput,
  type DeviceInfo,
  type ExecuteIntentData,
  type ExecuteIntentInput,
  type LaunchAppData,
  type ListDevicesData,
  type ListDevicesInput,
  type PerformActionWithEvidenceData,
  type PerformActionWithEvidenceInput,
  type Platform,
  type RecoverToKnownStateData,
  type RecoverToKnownStateInput,
  type ReplayCheckpointChainData,
  type ReplayCheckpointChainInput,
  type ReplayLastStablePathData,
  type ReplayLastStablePathInput,
  type ResumeInterruptedActionData,
  type ResumeInterruptedActionInput,
  type RunnerProfile,
  type TapElementData,
  type TerminateAppData,
  type ToolResult,
  type TypeIntoElementData,
  type WaitForUiData,
  REASON_CODES,
} from "@mobile-e2e-mcp/contracts";
import { performActionWithEvidenceWithMaestro as performActionWithEvidenceWithMaestroFromActionOrchestrator } from "./action-orchestrator.js";
import { terminateAppWithRuntime } from "./device-runtime.js";
import { launchAppWithRuntime as launchAppWithLifecycle } from "./app-lifecycle-tools.js";
import { buildCapabilityProfile } from "./capability-model.js";
import { listAvailableDevices as listAvailableDevicesRuntime } from "./device-runtime.js";
import { resolveRepoPath } from "./harness-config.js";
import { resumeInterruptedActionWithMaestro as resumeInterruptedActionWithMaestroFromInterruptionTools } from "./interruption-tools.js";
import {
  recoverToKnownStateWithMaestro as recoverToKnownStateWithMaestroFromRecoveryTools,
  replayLastStablePathWithMaestro as replayLastStablePathWithMaestroFromRecoveryTools,
} from "./recovery-tools.js";
import { replayCheckpointChain as replayCheckpointChainFromReplayChain } from "./replay-chain.js";
import { getSessionStateWithMaestro } from "./session-state.js";
import {
  completeTaskWithMaestro as completeTaskWithMaestroFromTaskPlanner,
  executeIntentPlanWithMaestro as executeIntentPlanWithMaestroFromTaskPlanner,
  executeIntentWithMaestro as executeIntentWithMaestroFromTaskPlanner,
} from "./task-planner.js";
import {
  tapElementWithMaestroTool as tapElementWithMaestro,
  typeIntoElementWithMaestroTool as typeIntoElementWithMaestro,
  waitForUiWithMaestroTool as waitForUiWithMaestro,
} from "./ui-tools.js";

export { buildCapabilityProfile } from "./capability-model.js";
export {
  buildArtifactsDir,
  buildDefaultAppId,
  buildDefaultDeviceId,
  DEFAULT_ANDROID_APP_ID,
  DEFAULT_ANDROID_DEVICE_ID,
  DEFAULT_IOS_APP_ID,
  DEFAULT_IOS_SIMULATOR_UDID,
  getScopedWorkDir,
  resolveRepoPath,
  resolveSessionDefaults,
  runWithWorkDir,
} from "./harness-config.js";
export {
  buildInspectorExceptionLogEntry,
  buildJsConsoleLogSummary,
  buildJsDebugTargetSelectionNarrativeLine,
  buildJsNetworkFailureSummary,
  buildJsNetworkSuspectSentences,
  captureJsConsoleLogsWithMaestro,
  captureJsNetworkEventsWithMaestro,
  listJsDebugTargetsWithMaestro,
  normalizeMetroBaseUrl,
  rankJsDebugTarget,
  selectPreferredJsDebugTarget,
  selectPreferredJsDebugTargetWithReason,
} from "./js-debug.js";
export {
  cancelRecordSessionWithMaestro,
  endRecordSessionWithMaestro,
  getRecordSessionStatusWithMaestro,
  startRecordSessionWithMaestro,
} from "./recording-runtime.js";
export {
  buildInitialReplayProgress,
  buildReplayPlanFromFlowYaml,
  buildReplayStepsFromRecordedSteps,
  buildReplayStepsFromFlowYaml,
  type ReplayFlowImportPlan,
  type ReplayStep,
  type UnsupportedReplayFlowCommand,
} from "./replay-step-planner.js";
export { classifyInterruptionFromSignals } from "./interruption-classifier.js";
export {
  adviseInterruptionClassificationWithDecision,
  DEFAULT_INTERRUPTION_DECISION_MIN_CONFIDENCE,
  type AdviseInterruptionClassificationParams,
  type AdviseInterruptionClassificationResult,
} from "./interruption-decision-advisor.js";
export {
  adviseFailureAttributionWithDecision,
  DEFAULT_FAILURE_DECISION_MIN_CONFIDENCE,
  type AdviseFailureAttributionParams,
  type AdviseFailureAttributionResult,
} from "./failure-decision-advisor.js";
export { detectInterruptionFromSummary } from "./interruption-detector.js";
export { buildInterruptionEvent, decideInterruptionResolution } from "./interruption-resolver.js";
export {
  buildInterruptionTimelineEvent,
  buildResumeCheckpoint,
  hasStateDrift,
  pickEventSource,
  summarizeInterruptionDetail,
} from "./interruption-orchestrator.js";
export type { InterruptionPolicyContext } from "@mobile-e2e-mcp/core";
export { classifyDoctorOutcome, isDoctorCriticalFailure, runDoctorWithMaestro as runDoctor } from "./doctor-runtime.js";
export { diagnoseNetworkFailureWithMaestro } from "./network-failure-diagnosis.js";
export { inspectNetworkPolicyWithMaestro } from "./network-policy-inspection.js";
export { classifyNetworkRecoveryStrategy, probeNetworkReadiness } from "./network-probe.js";
export {
  buildLogSummary,
  buildStateSummaryFromSignals,
  getScreenSummaryWithMaestro,
  getSessionStateWithMaestro,
} from "./session-state.js";
export {
  resetInterruptionGuardTestHooksForTesting,
  resetOcrFallbackTestHooksForTesting,
  setInterruptionGuardTestHooksForTesting,
  setOcrFallbackTestHooksForTesting,
} from "./action-orchestrator.js";
export {
  auditUiSurfaceWithMaestroTool as auditUiSurfaceWithMaestro,
  buildUiAuditBaselineSurface,
  diffUiAuditAgainstBaseline,
  evaluateUiAuditBaselineCompatibility,
  inspectUiWithMaestroTool as inspectUiWithMaestro,
  mergeUiAuditBaselineFile,
  navigateBackWithMaestroTool as navigateBackWithMaestro,
  parseUiAuditBaselineFile,
  performGestureWithMaestroTool as performGestureWithMaestro,
  queryUiWithMaestroTool as queryUiWithMaestro,
  resetNavigateBackTestHooksForTesting,
  resolveUiTargetWithMaestroTool as resolveUiTargetWithMaestro,
  scrollAndResolveUiTargetWithMaestroTool as scrollAndResolveUiTargetWithMaestro,
  scrollAndTapElementWithMaestroTool as scrollAndTapElementWithMaestro,
  scrollOnlyWithMaestroTool as scrollOnlyWithMaestro,
  setNavigateBackTestHooksForTesting,
  tapElementWithMaestroTool as tapElementWithMaestro,
  tapWithMaestroTool as tapWithMaestro,
  typeIntoElementWithMaestroTool as typeIntoElementWithMaestro,
  typeTextWithMaestroTool as typeTextWithMaestro,
  waitForUiStableWithMaestro,
  waitForUiWithMaestroTool as waitForUiWithMaestro,
} from "./ui-tools.js";
export { pressKeyWithMaestroTool as pressKeyWithMaestro } from "./ui-action-key.js";
export {
  buildDiagnosisBriefing,
  collectDebugEvidenceWithRuntime as collectDebugEvidenceWithMaestro,
} from "./diagnostics-tools.js";
export { getPageContextWithMaestro } from "./page-context-tools.js";
export {
  classifyInterruptionWithMaestro,
  detectInterruptionWithMaestro,
  resolveInterruptionWithMaestro,
} from "./interruption-tools.js";
export {
  compareAgainstBaselineWithMaestro,
  explainLastFailureWithMaestro,
  findSimilarFailuresWithMaestro,
  getActionOutcomeWithMaestro,
  rankFailureCandidatesWithMaestro,
  suggestKnownRemediationWithMaestro,
} from "./action-outcome.js";
export {
  collectBasicRunResultWithRuntime as collectBasicRunResult,
  runFlowWithRuntime as runFlowWithMaestro,
} from "./flow-runtime.js";
export {
  collectDiagnosticsWithRuntime as collectDiagnosticsWithMaestro,
  getCrashSignalsWithRuntime as getCrashSignalsWithMaestro,
  getLogsWithRuntime as getLogsWithMaestro,
  recordScreenWithRuntime as recordScreenWithMaestro,
  takeScreenshotWithRuntime as takeScreenshotWithMaestro,
  terminateAppWithRuntime as terminateAppWithMaestro,
} from "./device-runtime.js";
export {
  installAppWithRuntime as installAppWithMaestro,
  launchAppWithRuntime as launchAppWithMaestro,
  resetAppStateWithRuntime as resetAppStateWithMaestro,
} from "./app-lifecycle-tools.js";
export {
  buildIosAppScopeNote,
  isPerfettoShellProbeAvailable,
  measureAndroidPerformanceWithRuntime as measureAndroidPerformanceWithMaestro,
  measureIosPerformanceWithRuntime as measureIosPerformanceWithMaestro,
  shouldResolveIosAttachTarget,
} from "./performance-tools.js";
export { cropElementScreenshot } from "./element-screenshot.js";
export { auditUiNodes } from "./ui-audit-model.js";
export {
  DEFAULT_CHIP_KEYWORDS,
  DEFAULT_MAX_CHIP_HEIGHT_PT,
  DEFAULT_MAX_CHIP_WIDTH_PT,
  detectContainmentViolations,
  detectFloatingChromeOcclusions,
  detectHitTargetBites,
  detectTruncatedTextNodes,
  detectWrappedChips,
  resolveWindowAwareAuditScreenBounds,
} from "./ui-audit-geometry.js";
export { validateFlow } from "./flow-validation.js";
export {
  closeAllAxeServeSessions,
  closeAxeServeForDevice,
  forceKillAllAxeServeSessionsSync,
} from "./axe-serve-pool.js";
export {
  cleanupActiveRecordingsForSession,
  cleanupAllActiveRecordings,
  cleanupSessionRuntimeResources,
  forceCleanupAllRuntimeResourcesSync,
} from "./screen-recording-manager.js";
export {
  applyIosSimulatorShowcaseStatusBar,
  buildIosShowcaseStatusBarArgs,
  clearIosSimulatorShowcaseStatusBar,
  DEFAULT_IOS_ENGLISH_KEYBOARD,
  ensureIosSimulatorEnglishKeyboardFirst,
  getIosSimulatorAppearance,
  reorderEnglishKeyboardFirst,
  setIosSimulatorAppearance,
  withIosSimulatorUiEnvironment,
  type IosSimulatorAppearance,
  type IosSimulatorKeyboardReorderResult,
} from "./ios-simulator-env.js";
export {
  acquireSimulatorLock,
  annotateIosSimulatorLocks,
  compareIosRuntimeDesc,
  DEFAULT_IOS_SIMULATOR_LOCK_PREFIX,
  EXTERNAL_IOS_SIMULATOR_LOCK_PREFIXES,
  inspectSimulatorLock,
  matchesIosDeviceFamily,
  posixCksum,
  releaseSimulatorLock,
  removeIosAppSandboxPath,
  resolveWorktreeSimulatorSlot,
  selectUnlockedIosSimulator,
  withSimulatorLock,
  type IosSelectableDevice,
  type IosSimulatorDeviceFamily,
  type RemoveIosAppSandboxPathParams,
  type RemoveIosAppSandboxPathResult,
  type SimulatorLockHandle,
  type SimulatorLockOptions,
  type SimulatorLockStatus,
} from "./ios-simulator-lock.js";
export { DEFAULT_COMPACT_INSPECT_MAX_NODES, filterCompactInspectNodes } from "./ui-model.js";
export {
  AXE_SAFE_DRAG_MAX_DURATION_MS,
  AXE_SAFE_DRAG_MAX_STEPS,
  AXE_SAFE_DRAG_MIN_DURATION_MS,
  AXE_SAFE_DRAW_MAX_DURATION_MS,
  DEFAULT_AXE_INPUT_STOPPED_RETRY_DELAYS_MS,
  MAX_AXE_HID_KEY_SEQUENCE_LENGTH,
  buildAxeSelectedScreenArgs,
  clampAxeSafeGestureDuration,
  encodeAsciiToAxeHidCommands,
  encodeAsciiToAxeHidSteps,
  axeHidQuarantineRecoveryHint,
  isAxeHidQuarantinedError,
  isAxeQuarantinedError,
  isAxeRejectedBeforeInputError,
  withAxeHidQuarantineFields,
  isAxeSelectedScreenMismatchError,
  isTransientAxeInputStopped,
  resolveAxeSelectedScreen,
  type AxeHidStep,
  type AxeSelectedScreen,
} from "./ios-axe-input.js";
export { findVisibleIosSoftwareKeyboard } from "./ui-runtime-ios.js";
export {
  OUTPUT_ROOT,
  EVIDENCE_ROOT,
  REPORTS_ROOT,
  TMP_ROOT,
  LEGACY_ARTIFACTS_ROOT,
  LEGACY_REPORTS_ROOT,
  evidencePaths,
  reportPaths,
  tmpPaths,
} from "./artifact-paths.js";
export {
  collectMacosDiagnosticReports,
  guardMacosIsolatedDataRoot,
  resetMacosIsolatedDataRoot,
  resolveIsolatedSandboxDir,
  type CollectMacosDiagnosticReportsOptions,
} from "./device-runtime-macos.js";
export {
  acquireMacHostLock,
  inspectMacHostLock,
  releaseMacHostLock,
  withMacHostLock,
  type AcquireMacHostLockOptions,
  type MacHostLockHandle,
  type MacHostLockStatus,
} from "./macos-host-lock.js";

async function executeIntentWithMaestro(
  params: {
    sessionId: string;
    platform: Platform;
    runnerProfile: RunnerProfile;
    harnessConfigPath?: string;
    deviceId?: string;
    appId?: string;
    dryRun?: boolean;
  },
  action: ActionIntent,
): Promise<ToolResult<TapElementData | TypeIntoElementData | WaitForUiData | LaunchAppData | TerminateAppData>> {
  return executeIntentWithMaestroFromTaskPlanner(params, action, {
    tapElementWithMaestro,
    typeIntoElementWithMaestro,
    waitForUiWithMaestro,
    launchAppWithMaestro: launchAppWithLifecycle,
    terminateAppWithMaestro: terminateAppWithRuntime,
  });
}

export async function executeIntentPlanWithMaestro(
  input: ExecuteIntentInput,
): Promise<ToolResult<ExecuteIntentData>> {
  return executeIntentPlanWithMaestroFromTaskPlanner(input, {
    performActionWithEvidenceWithMaestro,
  });
}

export async function completeTaskWithMaestro(
  input: CompleteTaskInput,
): Promise<ToolResult<CompleteTaskData>> {
  return completeTaskWithMaestroFromTaskPlanner(input, {
    performActionWithEvidenceWithMaestro,
  });
}

export async function describeCapabilitiesWithMaestro(
  input: DescribeCapabilitiesInput,
): Promise<ToolResult<DescribeCapabilitiesData>> {
  const startTime = Date.now();
  const sessionId = input.sessionId ?? `capabilities-${Date.now()}`;
  const runnerProfile = input.runnerProfile ?? null;
  const capabilities = buildCapabilityProfile(input.platform, runnerProfile);

  return {
    status: "success",
    reasonCode: REASON_CODES.ok,
    sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: [],
    data: {
      platform: input.platform,
      runnerProfile,
      capabilities,
    },
    nextSuggestions: ["Use the returned capability profile to pick tools before invoking platform-specific UI actions."],
  };
}

export async function resumeInterruptedActionWithMaestro(
  input: ResumeInterruptedActionInput,
): Promise<ToolResult<ResumeInterruptedActionData>> {
  return resumeInterruptedActionWithMaestroFromInterruptionTools(input, {
    executeIntentWithMaestro,
  });
}

export async function performActionWithEvidenceWithMaestro(
  input: PerformActionWithEvidenceInput,
): Promise<ToolResult<PerformActionWithEvidenceData>> {
  return performActionWithEvidenceWithMaestroFromActionOrchestrator(input, {
    executeIntentWithMaestro,
  });
}

export async function recoverToKnownStateWithMaestro(
  input: RecoverToKnownStateInput,
): Promise<ToolResult<RecoverToKnownStateData>> {
  return recoverToKnownStateWithMaestroFromRecoveryTools(input, {
    getSessionStateWithMaestro,
    launchAppWithMaestro: launchAppWithLifecycle,
    performActionWithEvidenceWithMaestro,
  });
}

export async function replayLastStablePathWithMaestro(
  input: ReplayLastStablePathInput,
): Promise<ToolResult<ReplayLastStablePathData>> {
  return replayLastStablePathWithMaestroFromRecoveryTools(input, {
    getSessionStateWithMaestro,
    launchAppWithMaestro: launchAppWithLifecycle,
    performActionWithEvidenceWithMaestro,
  });
}

export async function replayCheckpointChainWithMaestro(
  input: ReplayCheckpointChainInput,
): Promise<ToolResult<ReplayCheckpointChainData>> {
  return replayCheckpointChainFromReplayChain(input, {
    getSessionStateWithMaestro,
    performActionWithEvidenceWithMaestro,
  });
}

export async function listAvailableDevices(
  input: ListDevicesInput = {},
): Promise<ToolResult<ListDevicesData>> {
  const startTime = Date.now();
  const sessionId = `device-scan-${Date.now()}`;
  const repoRoot = resolveRepoPath();
  const result = await listAvailableDevicesRuntime(repoRoot, input.includeUnavailable ?? false);
  const darwinHost = process.platform === "darwin";
  const macosLocalDevice: DeviceInfo = {
    id: "macos-local",
    name: "macOS local desktop host",
    platform: "macos",
    state: darwinHost ? "available" : "unavailable",
    available: darwinHost,
    capabilities: buildCapabilityProfile("macos", "native_macos"),
  };

  return {
    status: result.status,
    reasonCode: result.reasonCode,
    sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: [],
    data: {
      android: result.android,
      ios: result.ios,
      macos: [macosLocalDevice],
    },
    nextSuggestions: [
      ...result.nextSuggestions,
      darwinHost
        ? "macOS native execution requires an active GUI session plus TCC Accessibility and Screen Recording permissions; run doctor to verify."
        : "macOS native execution requires a Darwin host; this device is reported as unavailable on the current host.",
    ],
  };
}
