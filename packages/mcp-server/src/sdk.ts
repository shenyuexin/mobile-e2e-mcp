import {
  acquireSimulatorLock,
  annotateIosSimulatorLocks,
  applyIosSimulatorShowcaseStatusBar,
  clearIosSimulatorShowcaseStatusBar,
  cleanupAllActiveRecordings,
  closeAllAxeServeSessions,
  compareIosRuntimeDesc,
  ensureIosSimulatorEnglishKeyboardFirst,
  getIosSimulatorAppearance,
  inspectSimulatorLock,
  matchesIosDeviceFamily,
  posixCksum,
  releaseSimulatorLock,
  removeIosAppSandboxPath,
  resolveWorktreeSimulatorSlot,
  selectUnlockedIosSimulator,
  setIosSimulatorAppearance,
  withIosSimulatorUiEnvironment,
  withSimulatorLock,
  type IosSelectableDevice,
  type IosSimulatorAppearance,
  type IosSimulatorDeviceFamily,
  type RemoveIosAppSandboxPathParams,
  type RemoveIosAppSandboxPathResult,
  type SimulatorLockHandle,
  type SimulatorLockOptions,
  type SimulatorLockStatus,
} from "@mobile-e2e-mcp/adapter-maestro";
import { compareImagesWithMask, resolveTopIgnoreHeightPx } from "@mobile-e2e-mcp/adapter-vision";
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
  redactJsonValue,
  redactText,
  runExplore,
  type ExplorerRedactionConfig,
  type ExplorerRedactionSummary,
  type ExplorerResult,
  type InvokableServer,
  type RunnerInput,
} from "@mobile-e2e-mcp/explorer";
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
}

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
  const server = options.server ?? createServer();

  return {
    server,
    invoke: server.invoke.bind(server),
    listTools: () => server.listTools(),
    doctor: (input = {}) => server.invoke(TOOL_NAMES.doctor, input),
    listDevices: (input = {}) => server.invoke(TOOL_NAMES.listDevices, input),
    startSession: (input) => server.invoke(TOOL_NAMES.startSession, input),
    endSession: (input) => server.invoke(TOOL_NAMES.endSession, input),
    launchApp: (input) => server.invoke(TOOL_NAMES.launchApp, input),
    terminateApp: (input) => server.invoke(TOOL_NAMES.terminateApp, input),
    inspectUi: (input) => server.invoke(TOOL_NAMES.inspectUi, input),
    queryUi: (input) => server.invoke(TOOL_NAMES.queryUi, input),
    waitForUi: (input) => server.invoke(TOOL_NAMES.waitForUi, input),
    waitForVisible: (input) => server.invoke(TOOL_NAMES.waitForUi, { ...input, waitUntil: "visible" }),
    waitForGone: (input) => server.invoke(TOOL_NAMES.waitForUi, { ...input, waitUntil: "gone" }),
    tap: (input) => server.invoke(TOOL_NAMES.tap, input),
    tapElement: (input) => server.invoke(TOOL_NAMES.tapElement, input),
    typeText: (input) => server.invoke(TOOL_NAMES.typeText, input),
    typeIntoElement: (input) => server.invoke(TOOL_NAMES.typeIntoElement, input),
    performGesture: (input) => server.invoke(TOOL_NAMES.performGesture, input),
    auditUiSurface: (input) => server.invoke(TOOL_NAMES.auditUiSurface, input),
    takeScreenshot: (input) => server.invoke(TOOL_NAMES.takeScreenshot, input),
    recordScreen: (input) => server.invoke(TOOL_NAMES.recordScreen, input),
    navigateBack: (input) => server.invoke(TOOL_NAMES.navigateBack, input),
    scrollOnly: (input) => server.invoke(TOOL_NAMES.scrollOnly, input),
    explore: (args) => explore(args, server as unknown as InvokableServer),
    runExplore: (input) => runExplore(server as unknown as InvokableServer, input),
    close: async () => {
      await cleanupAllActiveRecordings().catch(() => {});
      closeAllAxeServeSessions();
    },
  };
}

export {
  acquireSimulatorLock,
  allocateFreeLocalPort,
  annotateIosSimulatorLocks,
  applyIosSimulatorShowcaseStatusBar,
  buildPerfBaselineDocument,
  buildVerifyFailurePacket,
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
  ensureIosSimulatorEnglishKeyboardFirst,
  evaluatePerfRatchet,
  evaluateProbeAssertions,
  executeVerifyProbes,
  exportMediaBundle,
  formatVerifyHtml,
  formatVerifyMarkdown,
  formatVisualDiffHtml,
  formatVisualDiffMarkdown,
  freezeReleaseBaseline,
  generateWipeComparisonVideo,
  getIosSimulatorAppearance,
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
  resolveCommonRepoRoot,
  resolveProbeTemplate,
  resolveTopIgnoreHeightPx,
  resolveWorktreeSimulatorSlot,
  resolveWorktreeSlug,
  runPruneArtifacts,
  selectUnlockedIosSimulator,
  setIosSimulatorAppearance,
  withIosSimulatorUiEnvironment,
  withSimulatorLock,
  writePerfBaselineAtomic,
  type ExplorerRedactionConfig,
  type ExplorerRedactionSummary,
  type ExportMediaBundleItem,
  type ExportMediaBundleManifest,
  type ExportMediaBundleResult,
  type GitProvenance,
  type IosSelectableDevice,
  type IosSimulatorAppearance,
  type IosSimulatorDeviceFamily,
  type PerfBaselineDocument,
  type PerfBaselineMetadata,
  type PerfRatchetResult,
  type PerfRatchetTolerance,
  type RemoveIosAppSandboxPathParams,
  type RemoveIosAppSandboxPathResult,
  type SimulatorLockHandle,
  type SimulatorLockOptions,
  type SimulatorLockStatus,
  type VerifyProbeRatchetDetail,
  type VerifyProbeRatchetMode,
};
