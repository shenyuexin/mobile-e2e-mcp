import {
  AXE_SAFE_DRAG_MAX_DURATION_MS,
  AXE_SAFE_DRAG_MAX_STEPS,
  AXE_SAFE_DRAG_MIN_DURATION_MS,
  AXE_SAFE_DRAW_MAX_DURATION_MS,
  MAX_AXE_HID_KEY_SEQUENCE_LENGTH,
  acquireSimulatorLock,
  acquireMacHostLock,
  annotateIosSimulatorLocks,
  applyIosSimulatorShowcaseStatusBar,
  auditUiNodes,
  clampAxeSafeGestureDuration,
  clearIosSimulatorShowcaseStatusBar,
  collectMacosDiagnosticReports,
  cleanupAllActiveRecordings,
  closeAllAxeServeSessions,
  compareIosRuntimeDesc,
  detectContainmentViolations,
  detectFloatingChromeOcclusions,
  detectHitTargetBites,
  detectWrappedChips,
  resolveWindowAwareAuditScreenBounds,
  detectTruncatedTextNodes,
  encodeAsciiToAxeHidCommands,
  encodeAsciiToAxeHidSteps,
  ensureIosSimulatorEnglishKeyboardFirst,
  findVisibleIosSoftwareKeyboard,
  getIosSimulatorAppearance,
  getScopedWorkDir,
  inspectSimulatorLock,
  inspectMacHostLock,
  isAxeHidQuarantinedError,
  matchesIosDeviceFamily,
  posixCksum,
  releaseSimulatorLock,
  releaseMacHostLock,
  resolveIsolatedSandboxDir,
  removeIosAppSandboxPath,
  resolveWorktreeSimulatorSlot,
  runWithWorkDir,
  selectUnlockedIosSimulator,
  setIosSimulatorAppearance,
  withIosSimulatorUiEnvironment,
  withSimulatorLock,
  withMacHostLock,
  adviseFailureAttributionWithDecision,
  adviseInterruptionClassificationWithDecision,
  DEFAULT_FAILURE_DECISION_MIN_CONFIDENCE,
  DEFAULT_INTERRUPTION_DECISION_MIN_CONFIDENCE,
  type AcquireMacHostLockOptions,
  type AdviseFailureAttributionParams,
  type AdviseFailureAttributionResult,
  type AdviseInterruptionClassificationParams,
  type AdviseInterruptionClassificationResult,
  type AxeHidStep,
  type CollectMacosDiagnosticReportsOptions,
  type IosSelectableDevice,
  type IosSimulatorAppearance,
  type IosSimulatorDeviceFamily,
  type RemoveIosAppSandboxPathParams,
  type RemoveIosAppSandboxPathResult,
  type MacHostLockHandle,
  type MacHostLockStatus,
  type SimulatorLockHandle,
  type SimulatorLockOptions,
  type SimulatorLockStatus,
} from "@mobile-e2e-mcp/adapter-maestro";
import {
  compareImagesWithMask,
  computeSampleTimestamps,
  createVisualFallbackPolicy,
  createVisualJudgeFromDecisionEngine,
  DEFAULT_MAX_NATIVE_VIDEO_BYTES,
  DEFAULT_MAX_NATIVE_VIDEO_DURATION_SEC,
  DEFAULT_PROJECT_VISION_ENV_RELATIVE_PATH,
  DEFAULT_USER_VISION_ENV_RELATIVE_PATH,
  detectVideoMimeType,
  evaluateVideoPrecheck,
  extractVideoKeyframeContactSheet,
  GeminiDecisionsJudgeProvider,
  isAllowedVisionEnvKey,
  loadVisionEnv,
  normalizeGroundingPoint,
  OpenAiCompatibleGroundingProvider,
  OpenAiCompatibleJudgeProvider,
  parseFfprobeFraction,
  parseVisionEnvFile,
  probeVideoMetadata,
  resolveVisualGroundingProvider,
  resolveVisualJudgeProvider,
  shouldUseVisualGroundingFallback,
  VisionProviderError,
  VisualGroundingService,
  VisualJudgeService,
  composeContactSheet,
  computePixelRegionStats,
  inspectPixelRegion,
  resolveChromeIgnoreRects,
  resolveTopIgnoreHeightPx,
  type ExtractedVideoKeyframeContactSheet,
  type ExtractVideoKeyframeContactSheetOptions,
  type LoadVisionEnvOptions,
  type ScreenRecordingTriageInput,
  type ShowcaseVideoTriageInput,
  type VideoExecFileFn,
  type VideoJudgeRuntimeOptions,
  type ChromeIgnoreMaskResult,
  type ContactSheetOptions,
  type ContactSheetResult,
  type ContactSheetTileInput,
  type ContactSheetTilePlacement,
  type IgnoreRect,
  type PixelBitmapData,
  type PixelRegionBounds,
  type PixelRegionInspectionResult,
  type PixelRegionInvariantRule,
  type PixelRegionStats,
} from "@mobile-e2e-mcp/adapter-vision";
import {
  DEFAULT_GEMINI_DECISION_ENDPOINT,
  DEFAULT_GEMINI_DECISION_MODEL,
  DEFAULT_PROJECT_DECISION_ENV_RELATIVE_PATH,
  DEFAULT_USER_DECISION_ENV_RELATIVE_PATH,
  DecisionProviderError,
  DecisionService,
  GeminiDecisionEngine,
  isAllowedDecisionEnvKey,
  loadDecisionEnv,
  MAX_GEMINI_DECISIONS_QUESTIONS,
  OpenAiCompatibleDecisionEngine,
  parseDecisionEnvFile,
  resolveDecisionEngine,
  type DecisionEngineProvider,
  type DecisionFetchFn,
  type DecisionProviderErrorCode,
  type GeminiDecisionEngineOptions,
  type LoadDecisionEnvOptions,
  type OpenAiCompatibleDecisionEngineOptions,
  type ResolveDecisionEngineOptions,
  type TryDecideResult,
} from "@mobile-e2e-mcp/core";
import {
  allocateFreeLocalPort,
  buildPerfBaselineDocument,
  directHttpRequest,
  evaluatePerfRatchet,
  evaluateProbeAssertions,
  executeVerifyProbes,
  isDirectLanOrLoopbackHttp,
  loadPerfBaseline,
  loadProbeConfig,
  resolveProbeTemplate,
  writePerfBaselineAtomic,
  type PerfBaselineDocument,
  type PerfBaselineMetadata,
  type PerfRatchetResult,
  type PerfRatchetTolerance,
  type VerifyProbeRatchetDetail,
  type VerifyProbeRatchetMode,
} from "./cli/verify-probes.js";
import {
  collectGitProvenance,
  resolveArtifactBaseDir,
  resolveCommonRepoRoot,
  resolveWorktreeSlug,
  type GitProvenance,
} from "./cli/provenance.js";
import {
  freezeReleaseBaseline,
  listArtifactInventory,
  normalizeReleaseVersionTag,
  runPruneArtifacts,
} from "./cli/prune-command.js";
import {
  buildVerifyFailurePacket,
  formatVerifyHtml,
  formatVerifyMarkdown,
} from "./cli/verify-report.js";
import {
  TOOL_NAMES,
  type AuditUiSurfaceData,
  type AuditUiSurfaceInput,
  type DoctorData,
  type DoctorInput,
  type EndSessionData,
  type EndSessionInput,
  type InspectUiData,
  type InspectUiInput,
  type LaunchAppData,
  type LaunchAppInput,
  type ListDevicesData,
  type ListDevicesInput,
  type NavigateBackData,
  type NavigateBackInput,
  type PerformGestureData,
  type PerformGestureInput,
  type QueryUiData,
  type QueryUiInput,
  type RecordScreenData,
  type RecordScreenInput,
  type ScreenshotData,
  type ScreenshotInput,
  type ScrollOnlyData,
  type ScrollOnlyInput,
  type Session,
  type StartSessionInput,
  type PressKeyData,
  type PressKeyInput,
  type TapData,
  type TapElementData,
  type TapElementInput,
  type TapInput,
  type TerminateAppData,
  type TerminateAppInput,
  type ToolResult,
  type TypeIntoElementData,
  type TypeIntoElementInput,
  type TypeTextData,
  type TypeTextInput,
  type WaitForUiData,
  type WaitForUiInput,
} from "@mobile-e2e-mcp/contracts";
import {
  createRedactionSummary,
  explore,
  executeSeedEntry,
  adviseExplorerElementsWithDecision,
  adviseExplorerPageWithDecision,
  DEFAULT_EXPLORER_DECISION_MAX_ELEMENTS,
  DEFAULT_EXPLORER_DECISION_MIN_CONFIDENCE,
  isElementWithinScopeBounds,
  redactJsonValue,
  redactText,
  resolveScopedUiSubtree,
  runExplore,
  type AdviseExplorerElementsParams,
  type AdviseExplorerElementsResult,
  type AdviseExplorerPageParams,
  type AdviseExplorerPageResult,
  type ExplorerRedactionConfig,
  type ExplorerRedactionSummary,
  type ExplorerResult,
  type InvokableServer,
  type RunnerInput,
} from "@mobile-e2e-mcp/explorer";
import {
  aggregateStepWatchdogResults,
  matchesStepProbeTarget,
  runConfiguredStepWatchdogs,
  runStepWatchdogProbe,
  type VerifyStepCheckResult,
  type VerifyStepProbeResult,
  type VerifyStepProbeSpec,
  type VerifyStepWatchdogSummary,
} from "./cli/verify-watchdog.js";
import {
  discoverJourneyFiles,
  executeVerifyJourney,
  loadJourneyModule,
  resolveJourneyInputs,
  type ExecuteVerifyJourneyInput,
  type VerifyJourneyContext,
  type VerifyJourneyModule,
  type VerifyJourneyResult,
} from "./cli/verify-journeys.js";
import {
  clampVerifyConcurrency,
  reserveMatrixPortRange,
  resolveWorkerWorkDir,
  runConcurrentVerifyMatrix,
  type VerifyMatrixConcurrencyOptions,
  type VerifyMatrixPortRange,
  type VerifyMatrixTargetSpec,
} from "./cli/verify-matrix.js";
import {
  inspectExportedArtifact,
  resolveIosSimulatorAppDataPath,
  type ArtifactInspectionResult,
  type ArtifactInspectorExpectations,
  type ArtifactKind,
} from "./cli/sandbox-artifact-inspector.js";
import {
  auditSelectorContracts,
  type SelectorAuditInput,
  type SelectorAuditResult,
} from "./cli/selector-contract-audit.js";
import {
  collectChangedFilesFromGit,
  planVerificationFromDiff,
  type DiffPlanInput,
  type DiffPlanResult,
  type ImpactMapEntry,
} from "./cli/diff-impact-planner.js";
import {
  addMediaToIosSimulator,
  openIosDeepLink,
  resolveIosAppGroupContainer,
  setIosSimulatorPermission,
  stageFilesIntoIosContainer,
  type AddMediaToIosSimulatorInput,
  type IosSimctlExecFn,
  type IosSimctlExecResult,
  type OpenIosDeepLinkInput,
  type SetIosSimulatorPermissionInput,
  type StageFilesIntoIosContainerInput,
  type StageFilesIntoIosContainerResult,
} from "./cli/ios-extension-env.js";
import {
  computeMatrixDirDiff,
  computeVisualDirDiff,
  concatWipeVideos,
  detectDiffRunKind,
  exportMediaBundle,
  formatVisualDiffHtml,
  formatVisualDiffMarkdown,
  generateWipeComparisonVideo,
  readPngDimensions,
  type ExportMediaBundleItem,
  type ExportMediaBundleManifest,
  type ExportMediaBundleResult,
} from "./cli/visual-diff.js";
import { createServer } from "./index.js";
import type { MobileE2EMcpServer } from "./server.js";

export interface PollUntilOptions {
  timeoutMs?: number;
  intervalMs?: number;
  label?: string;
}

/**
 * Polls `predicate` until it returns a truthy value (`!= null && !== false`) or throws on timeout.
 */
export async function pollUntil<T>(
  predicate: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  options: PollUntilOptions = {},
): Promise<T> {
  const timeoutMs = Math.max(1, options.timeoutMs ?? 10_000);
  const intervalMs = Math.max(0, options.intervalMs ?? 250);
  const label = options.label ?? "pollUntil";
  const deadline = Date.now() + timeoutMs;
  let attempts = 0;

  while (true) {
    attempts += 1;
    const value = await predicate();
    if (value !== null && value !== undefined && value !== false) {
      return value;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms (${attempts} attempt(s)) waiting for ${label}.`);
    }
    if (intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}

export interface TapUntilOptions<T> {
  tap: () => Promise<unknown>;
  check: () => Promise<T | null | undefined | false> | T | null | undefined | false;
  maxAttempts?: number;
  retryDelayMs?: number;
  label?: string;
}

/**
 * Repeatedly executes `tap` and evaluates `check` up to `maxAttempts` times until `check` passes.
 */
export async function tapUntil<T>(
  options: TapUntilOptions<T>,
): Promise<{ value: T; attempts: number }> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 300);
  const label = options.label ?? "tapUntil";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await options.tap();
    const matched = await options.check();
    if (matched !== null && matched !== undefined && matched !== false) {
      return { value: matched, attempts: attempt };
    }
    if (attempt < maxAttempts && retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
  throw new Error(`tapUntil failed for ${label} after ${maxAttempts} attempt(s).`);
}

export interface MobileE2EClientOptions {
  server?: MobileE2EMcpServer;
  workDir?: string;
  evidenceDir?: string;
}

let activeSdkClientCount = 0;

/**
 * In-process programmatic SDK client wrapping `MobileE2EClientOptions`, Explorer,
 * simulator UI lifecycle helpers, and masked visual diffing without stdio JSON-RPC overhead.
 */
export interface MobileE2EClient {
  readonly server: MobileE2EMcpServer;
  invoke: MobileE2EMcpServer["invoke"];
  listTools(): ReturnType<MobileE2EMcpServer["listTools"]>;
  doctor(input?: DoctorInput): Promise<ToolResult<DoctorData>>;
  listDevices(input?: ListDevicesInput): Promise<ToolResult<ListDevicesData>>;
  startSession(input: StartSessionInput): Promise<ToolResult<Session>>;
  endSession(input: EndSessionInput): Promise<ToolResult<EndSessionData>>;
  launchApp(input: LaunchAppInput): Promise<ToolResult<LaunchAppData>>;
  terminateApp(input: TerminateAppInput): Promise<ToolResult<TerminateAppData>>;
  inspectUi(input: InspectUiInput): Promise<ToolResult<InspectUiData>>;
  queryUi(input: QueryUiInput): Promise<ToolResult<QueryUiData>>;
  waitForUi(input: WaitForUiInput): Promise<ToolResult<WaitForUiData>>;
  waitForVisible(input: Omit<WaitForUiInput, "waitUntil">): Promise<ToolResult<WaitForUiData>>;
  waitForGone(input: Omit<WaitForUiInput, "waitUntil">): Promise<ToolResult<WaitForUiData>>;
  pressKey(input: PressKeyInput): Promise<ToolResult<PressKeyData>>;
  tap(input: TapInput): Promise<ToolResult<TapData>>;
  tapElement(input: TapElementInput): Promise<ToolResult<TapElementData>>;
  typeText(input: TypeTextInput): Promise<ToolResult<TypeTextData>>;
  typeIntoElement(input: TypeIntoElementInput): Promise<ToolResult<TypeIntoElementData>>;
  performGesture(input: PerformGestureInput): Promise<ToolResult<PerformGestureData>>;
  auditUiSurface(input: AuditUiSurfaceInput): Promise<ToolResult<AuditUiSurfaceData>>;
  takeScreenshot(input: ScreenshotInput): Promise<ToolResult<ScreenshotData>>;
  recordScreen(input: RecordScreenInput): Promise<ToolResult<RecordScreenData>>;
  navigateBack(input: NavigateBackInput): Promise<ToolResult<NavigateBackData>>;
  scrollOnly(input: ScrollOnlyInput): Promise<ToolResult<ScrollOnlyData>>;
  explore(args: string[]): Promise<void>;
  runExplore(input: RunnerInput): Promise<ExplorerResult>;
  close(): Promise<void>;
}

/** Creates an in-process `MobileE2EClient` backed by `createServer()`. */
export function createMobileE2EClient(options: MobileE2EClientOptions = {}): MobileE2EClient {
  const effectiveWorkDir = options.workDir?.trim() || options.evidenceDir?.trim() || undefined;
  const server = options.server ?? createServer(effectiveWorkDir ? { workDir: effectiveWorkDir } : undefined);
  activeSdkClientCount += 1;
  let closed = false;
  const invokeScoped: MobileE2EMcpServer["invoke"] = (toolName, input) =>
    runWithWorkDir(effectiveWorkDir, () => server.invoke(toolName, input));

  return {
    server,
    invoke: invokeScoped,
    listTools: () => server.listTools(),
    doctor: (input = {}) => invokeScoped(TOOL_NAMES.doctor, input),
    listDevices: (input = {}) => invokeScoped(TOOL_NAMES.listDevices, input),
    startSession: (input) => invokeScoped(TOOL_NAMES.startSession, input),
    endSession: (input) => invokeScoped(TOOL_NAMES.endSession, input),
    launchApp: (input) => invokeScoped(TOOL_NAMES.launchApp, input),
    terminateApp: (input) => invokeScoped(TOOL_NAMES.terminateApp, input),
    inspectUi: (input) => invokeScoped(TOOL_NAMES.inspectUi, input),
    queryUi: (input) => invokeScoped(TOOL_NAMES.queryUi, input),
    waitForUi: (input) => invokeScoped(TOOL_NAMES.waitForUi, input),
    waitForVisible: (input) => invokeScoped(TOOL_NAMES.waitForUi, { ...input, waitUntil: "visible" }),
    waitForGone: (input) => invokeScoped(TOOL_NAMES.waitForUi, { ...input, waitUntil: "gone" }),
    pressKey: (input) => invokeScoped(TOOL_NAMES.pressKey, input),
    tap: (input) => invokeScoped(TOOL_NAMES.tap, input),
    tapElement: (input) => invokeScoped(TOOL_NAMES.tapElement, input),
    typeText: (input) => invokeScoped(TOOL_NAMES.typeText, input),
    typeIntoElement: (input) => invokeScoped(TOOL_NAMES.typeIntoElement, input),
    performGesture: (input) => invokeScoped(TOOL_NAMES.performGesture, input),
    auditUiSurface: (input) => invokeScoped(TOOL_NAMES.auditUiSurface, input),
    takeScreenshot: (input) => invokeScoped(TOOL_NAMES.takeScreenshot, input),
    recordScreen: (input) => invokeScoped(TOOL_NAMES.recordScreen, input),
    navigateBack: (input) => invokeScoped(TOOL_NAMES.navigateBack, input),
    scrollOnly: (input) => invokeScoped(TOOL_NAMES.scrollOnly, input),
    explore: (args) =>
      runWithWorkDir(effectiveWorkDir, () => explore(args, server as unknown as InvokableServer)),
    runExplore: (input) =>
      runWithWorkDir(effectiveWorkDir, () => runExplore(server as unknown as InvokableServer, input)),
    close: async () => {
      if (closed) {
        return;
      }
      closed = true;
      activeSdkClientCount = Math.max(0, activeSdkClientCount - 1);
      if (activeSdkClientCount === 0) {
        await cleanupAllActiveRecordings().catch(() => {});
        closeAllAxeServeSessions();
      }
    },
  };
}

export {
  AXE_SAFE_DRAG_MAX_DURATION_MS,
  AXE_SAFE_DRAG_MAX_STEPS,
  AXE_SAFE_DRAG_MIN_DURATION_MS,
  AXE_SAFE_DRAW_MAX_DURATION_MS,
  MAX_AXE_HID_KEY_SEQUENCE_LENGTH,
  acquireSimulatorLock,
  allocateFreeLocalPort,
  annotateIosSimulatorLocks,
  applyIosSimulatorShowcaseStatusBar,
  buildPerfBaselineDocument,
  buildVerifyFailurePacket,
  clampAxeSafeGestureDuration,
  clearIosSimulatorShowcaseStatusBar,
  collectGitProvenance,
  compareImagesWithMask,
  compareIosRuntimeDesc,
  computeMatrixDirDiff,
  computeVisualDirDiff,
  concatWipeVideos,
  createRedactionSummary,
  createServer,
  detectDiffRunKind,
  directHttpRequest,
  encodeAsciiToAxeHidCommands,
  encodeAsciiToAxeHidSteps,
  ensureIosSimulatorEnglishKeyboardFirst,
  evaluatePerfRatchet,
  evaluateProbeAssertions,
  executeVerifyProbes,
  exportMediaBundle,
  findVisibleIosSoftwareKeyboard,
  formatVerifyHtml,
  formatVerifyMarkdown,
  formatVisualDiffHtml,
  formatVisualDiffMarkdown,
  freezeReleaseBaseline,
  generateWipeComparisonVideo,
  getIosSimulatorAppearance,
  getScopedWorkDir,
  inspectSimulatorLock,
  isDirectLanOrLoopbackHttp,
  listArtifactInventory,
  loadPerfBaseline,
  loadProbeConfig,
  matchesIosDeviceFamily,
  normalizeReleaseVersionTag,
  posixCksum,
  readPngDimensions,
  redactJsonValue,
  redactText,
  releaseSimulatorLock,
  removeIosAppSandboxPath,
  resolveArtifactBaseDir,
  resolveChromeIgnoreRects,
  resolveCommonRepoRoot,
  resolveProbeTemplate,
  resolveTopIgnoreHeightPx,
  resolveWorktreeSimulatorSlot,
  resolveWorktreeSlug,
  runPruneArtifacts,
  runWithWorkDir,
  selectUnlockedIosSimulator,
  setIosSimulatorAppearance,
  withIosSimulatorUiEnvironment,
  withSimulatorLock,
  writePerfBaselineAtomic,
  type AxeHidStep,
  type ChromeIgnoreMaskResult,
  type ExplorerRedactionConfig,
  type ExplorerRedactionSummary,
  type ExportMediaBundleItem,
  type ExportMediaBundleManifest,
  type ExportMediaBundleResult,
  type GitProvenance,
  type IgnoreRect,
  type IosSelectableDevice,
  type IosSimulatorAppearance,
  type IosSimulatorDeviceFamily,
  type PerfBaselineDocument,
  type PerfBaselineMetadata,
  type PerfRatchetResult,
  type PerfRatchetTolerance,
  type RemoveIosAppSandboxPathParams,
  type RemoveIosAppSandboxPathResult,
  type AcquireMacHostLockOptions,
  type CollectMacosDiagnosticReportsOptions,
  type MacHostLockHandle,
  type MacHostLockStatus,
  type SimulatorLockHandle,
  type SimulatorLockOptions,
  type SimulatorLockStatus,
  type VerifyProbeRatchetDetail,
  type VerifyProbeRatchetMode,
};

// Wave 1–3 programmatic helpers (geometry, vision, verification, staging).
export {
  addMediaToIosSimulator,
  createVisualJudgeFromDecisionEngine,
  // Control-plane Decision Engine & optional advisors (M8, ADR-010).
  adviseExplorerElementsWithDecision,
  adviseExplorerPageWithDecision,
  adviseFailureAttributionWithDecision,
  adviseInterruptionClassificationWithDecision,
  DecisionProviderError,
  DecisionService,
  DEFAULT_EXPLORER_DECISION_MAX_ELEMENTS,
  DEFAULT_EXPLORER_DECISION_MIN_CONFIDENCE,
  DEFAULT_FAILURE_DECISION_MIN_CONFIDENCE,
  DEFAULT_GEMINI_DECISION_ENDPOINT,
  DEFAULT_GEMINI_DECISION_MODEL,
  DEFAULT_INTERRUPTION_DECISION_MIN_CONFIDENCE,
  DEFAULT_PROJECT_DECISION_ENV_RELATIVE_PATH,
  DEFAULT_USER_DECISION_ENV_RELATIVE_PATH,
  GeminiDecisionEngine,
  isAllowedDecisionEnvKey,
  loadDecisionEnv,
  MAX_GEMINI_DECISIONS_QUESTIONS,
  OpenAiCompatibleDecisionEngine,
  parseDecisionEnvFile,
  resolveDecisionEngine,
  type AdviseExplorerElementsParams,
  type AdviseExplorerElementsResult,
  type AdviseExplorerPageParams,
  type AdviseExplorerPageResult,
  type AdviseFailureAttributionParams,
  type AdviseFailureAttributionResult,
  type AdviseInterruptionClassificationParams,
  type AdviseInterruptionClassificationResult,
  type DecisionEngineProvider,
  type DecisionFetchFn,
  type DecisionProviderErrorCode,
  type GeminiDecisionEngineOptions,
  type LoadDecisionEnvOptions,
  type OpenAiCompatibleDecisionEngineOptions,
  type ResolveDecisionEngineOptions,
  type TryDecideResult,
  aggregateStepWatchdogResults,
  auditSelectorContracts,
  auditUiNodes,
  clampVerifyConcurrency,
  collectChangedFilesFromGit,
  composeContactSheet,
  createVisualFallbackPolicy,
  GeminiDecisionsJudgeProvider,
  normalizeGroundingPoint,
  OpenAiCompatibleGroundingProvider,
  OpenAiCompatibleJudgeProvider,
  resolveVisualGroundingProvider,
  resolveVisualJudgeProvider,
  shouldUseVisualGroundingFallback,
  VisionProviderError,
  VisualGroundingService,
  VisualJudgeService,
  loadVisionEnv,
  parseVisionEnvFile,
  isAllowedVisionEnvKey,
  DEFAULT_PROJECT_VISION_ENV_RELATIVE_PATH,
  DEFAULT_USER_VISION_ENV_RELATIVE_PATH,
  probeVideoMetadata,
  evaluateVideoPrecheck,
  computeSampleTimestamps,
  extractVideoKeyframeContactSheet,
  detectVideoMimeType,
  parseFfprobeFraction,
  DEFAULT_MAX_NATIVE_VIDEO_BYTES,
  DEFAULT_MAX_NATIVE_VIDEO_DURATION_SEC,
  type ExtractedVideoKeyframeContactSheet,
  type ExtractVideoKeyframeContactSheetOptions,
  type LoadVisionEnvOptions,
  type ScreenRecordingTriageInput,
  type ShowcaseVideoTriageInput,
  type VideoExecFileFn,
  type VideoJudgeRuntimeOptions,
  computePixelRegionStats,
  detectContainmentViolations,
  detectFloatingChromeOcclusions,
  detectHitTargetBites,
  detectTruncatedTextNodes,
  detectWrappedChips,
  discoverJourneyFiles,
  executeSeedEntry,
  executeVerifyJourney,
  inspectExportedArtifact,
  inspectPixelRegion,
  isElementWithinScopeBounds,
  loadJourneyModule,
  matchesStepProbeTarget,
  openIosDeepLink,
  planVerificationFromDiff,
  reserveMatrixPortRange,
  resolveIosAppGroupContainer,
  resolveIosSimulatorAppDataPath,
  resolveJourneyInputs,
  resolveScopedUiSubtree,
  resolveWindowAwareAuditScreenBounds,
  acquireMacHostLock,
  collectMacosDiagnosticReports,
  inspectMacHostLock,
  isAxeHidQuarantinedError,
  releaseMacHostLock,
  resolveIsolatedSandboxDir,
  withMacHostLock,
  resolveWorkerWorkDir,
  runConfiguredStepWatchdogs,
  runConcurrentVerifyMatrix,
  runStepWatchdogProbe,
  setIosSimulatorPermission,
  stageFilesIntoIosContainer,
  type AddMediaToIosSimulatorInput,
  type ArtifactInspectionResult,
  type ArtifactInspectorExpectations,
  type ArtifactKind,
  type ContactSheetOptions,
  type ContactSheetResult,
  type ContactSheetTileInput,
  type ContactSheetTilePlacement,
  type DiffPlanInput,
  type DiffPlanResult,
  type ExecuteVerifyJourneyInput,
  type ImpactMapEntry,
  type IosSimctlExecFn,
  type IosSimctlExecResult,
  type OpenIosDeepLinkInput,
  type PixelBitmapData,
  type PixelRegionBounds,
  type PixelRegionInspectionResult,
  type PixelRegionInvariantRule,
  type PixelRegionStats,
  type SelectorAuditInput,
  type SelectorAuditResult,
  type SetIosSimulatorPermissionInput,
  type StageFilesIntoIosContainerInput,
  type StageFilesIntoIosContainerResult,
  type VerifyJourneyContext,
  type VerifyJourneyModule,
  type VerifyJourneyResult,
  type VerifyMatrixConcurrencyOptions,
  type VerifyMatrixPortRange,
  type VerifyMatrixTargetSpec,
  type VerifyStepCheckResult,
  type VerifyStepProbeResult,
  type VerifyStepProbeSpec,
  type VerifyStepWatchdogSummary,
};
