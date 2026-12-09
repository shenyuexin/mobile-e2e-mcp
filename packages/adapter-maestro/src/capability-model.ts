import { TOOL_NAMES } from "@mobile-e2e-mcp/contracts";
import { CAPABILITY_GROUPS } from "./constants/capability-groups.js";
import { DEFAULT_OCR_FALLBACK_POLICY } from "@mobile-e2e-mcp/adapter-vision";
import type { CapabilityGroup, CapabilityProfile, CapabilitySupportLevel, Platform, RunnerProfile, SupportPromotionGate, ToolCapability } from "@mobile-e2e-mcp/contracts";
import { buildOcrHostSupportSummary } from "./toolchain-runtime.js";

const FULL: CapabilitySupportLevel = "full";
const CONDITIONAL: CapabilitySupportLevel = "conditional";
const PARTIAL: CapabilitySupportLevel = "partial";
const UNSUPPORTED: CapabilitySupportLevel = "unsupported";

export const IOS_CONDITIONAL_TOOL_FRONTIER = [
  TOOL_NAMES.captureJsConsoleLogs,
  TOOL_NAMES.captureJsNetworkEvents,
  TOOL_NAMES.measureIosPerformance,
  TOOL_NAMES.inspectUi,
  TOOL_NAMES.resetAppState,
  TOOL_NAMES.startRecordSession,
  TOOL_NAMES.getRecordSessionStatus,
  TOOL_NAMES.endRecordSession,
  TOOL_NAMES.cancelRecordSession,
  TOOL_NAMES.recordScreen,
  TOOL_NAMES.tap,
  TOOL_NAMES.tapElement,
  TOOL_NAMES.navigateBack,
  TOOL_NAMES.typeText,
  TOOL_NAMES.typeIntoElement,
  TOOL_NAMES.performGesture,
] as const;

export const IOS_CONDITIONAL_GROUP_FRONTIER = [
  CAPABILITY_GROUPS.appLifecycle,
  CAPABILITY_GROUPS.recordingAndReplay,
  CAPABILITY_GROUPS.artifactsAndDiagnostics,
  CAPABILITY_GROUPS.uiInspection,
  CAPABILITY_GROUPS.uiActions,
] as const;

const IOS_CONDITIONAL_NOTE = "Code-complete but platform-dependent: works on iOS simulator; physical-device execution requires Apple signing entitlements.";

export const ANDROID_CONDITIONAL_TOOL_FRONTIER = [
  TOOL_NAMES.captureJsConsoleLogs,
  TOOL_NAMES.captureJsNetworkEvents,
] as const;

const ANDROID_CONDITIONAL_NOTE = "Code-complete but requires a running Metro inspector (RN/Expo debug runtime).";

function buildToolCapability(toolName: string, supportLevel: CapabilitySupportLevel, note: string, requiresSession = true, promotionGate?: SupportPromotionGate, condition?: string): ToolCapability {
  return { toolName, supportLevel, note, requiresSession, promotionGate, condition };
}

function buildAndroidToolCapabilities(): ToolCapability[] {
  return [
    buildToolCapability(TOOL_NAMES.captureJsConsoleLogs, CONDITIONAL, "JS console capture requires a running Metro inspector target and is available when the RN/Expo debug runtime is attached.", false, undefined, ANDROID_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.captureJsNetworkEvents, CONDITIONAL, "JS network capture requires a running Metro inspector target and is available when the RN/Expo debug runtime is attached.", false, undefined, ANDROID_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.collectDebugEvidence, FULL, "Android debug evidence summarization is supported through log and crash digest capture."),
    buildToolCapability(TOOL_NAMES.describeCapabilities, FULL, "Capability discovery is fully supported for Android sessions and devices.", false),
    buildToolCapability(TOOL_NAMES.collectDiagnostics, FULL, "Android diagnostics collection is supported through adb bugreport capture."),
    buildToolCapability(TOOL_NAMES.doctor, FULL, "Environment and device readiness checks are fully supported.", false),
    buildToolCapability(TOOL_NAMES.getCrashSignals, FULL, "Android crash and ANR signal capture is supported."),
    buildToolCapability(TOOL_NAMES.getLogs, FULL, "Android logcat capture is supported."),
    buildToolCapability(TOOL_NAMES.diagnoseNetworkFailure, FULL, "Android network failure policy diagnosis is supported for failed HTTP request evidence plus release policy inputs.", false),
    buildToolCapability(TOOL_NAMES.inspectNetworkPolicy, FULL, "Android release network policy inspection is supported for decoded AndroidManifest.xml and network security config inputs.", false),
    buildToolCapability(TOOL_NAMES.requestManualHandoff, FULL, "Android sessions can record explicit operator handoff checkpoints for OTP, consent, and protected-page workflows."),
    buildToolCapability(TOOL_NAMES.measureAndroidPerformance, FULL, "Android time-window performance capture is supported through Perfetto plus trace_processor summary generation."),
    buildToolCapability(TOOL_NAMES.measureIosPerformance, UNSUPPORTED, "iOS performance capture is not available on Android targets."),
    buildToolCapability(TOOL_NAMES.inspectUi, FULL, "Android UI hierarchy capture is fully supported."),
    buildToolCapability(TOOL_NAMES.queryUi, FULL, "Android UI query filtering is fully supported."),
    buildToolCapability(TOOL_NAMES.resolveUiTarget, FULL, "Android target resolution is fully supported."),
    buildToolCapability(TOOL_NAMES.scrollOnly, FULL, "Android standalone scroll gestures are fully supported when you want explicit control before wait_for_ui or resolve_ui_target."),
    buildToolCapability(TOOL_NAMES.performGesture, PARTIAL, "Android perform_gesture supports drag, 2-point draw, double_tap, and sequence flows limited to those steps via adb; multi-point draw, pinch, and two_finger_tap are unsupported on plain adb."),
    buildToolCapability(TOOL_NAMES.scrollAndResolveUiTarget, FULL, "Android scroll-assisted target resolution is fully supported."),
    buildToolCapability(TOOL_NAMES.installApp, FULL, "Android app installation is supported."),
    buildToolCapability(TOOL_NAMES.launchApp, FULL, "Android app launch is supported."),
    buildToolCapability(TOOL_NAMES.resetAppState, FULL, "Android app state reset is supported via clear_data and uninstall_reinstall strategies."),
    buildToolCapability(TOOL_NAMES.startRecordSession, FULL, "Android passive recording supports getevent-based capture with UI snapshots and flow export."),
    buildToolCapability(TOOL_NAMES.getRecordSessionStatus, FULL, "Android passive recording status reporting is fully supported."),
    buildToolCapability(TOOL_NAMES.endRecordSession, FULL, "Android passive recording supports event mapping and flow export."),
    buildToolCapability(TOOL_NAMES.cancelRecordSession, FULL, "Android passive recording cancellation is fully supported."),
    buildToolCapability(TOOL_NAMES.listDevices, FULL, "Android device discovery is supported.", false),
    buildToolCapability(TOOL_NAMES.startSession, FULL, "Android session initialization is supported.", false),
    buildToolCapability(TOOL_NAMES.runFlow, FULL, "Android flow execution uses owned-adb primary backend for physical-device replay (no helper-app install required for all common commands: launchApp, tapOn with selector or coordinates, inputText, assertVisible, assertNotVisible, swipe, back, home, hideKeyboard, stopApp, clearState). Maestro helper-app lane is fallback only for edge-case commands (runFlow with complex sub-flows, extendedWaitUntil, setClipboard, openLink)."),
    buildToolCapability(TOOL_NAMES.takeScreenshot, FULL, "Android screenshot capture is supported."),
    buildToolCapability(TOOL_NAMES.recordScreen, FULL, "Android screen recording supports fixed-duration and non-blocking start/stop (with discardOnStop) through adb shell screenrecord (180s cap)."),
    buildToolCapability(TOOL_NAMES.tap, FULL, "Android coordinate tap is supported."),
    buildToolCapability(TOOL_NAMES.tapElement, FULL, "Android element tap is supported after resolution."),
    buildToolCapability(TOOL_NAMES.navigateBack, FULL, "Android back navigation uses deterministic adb keyevent 4 dispatch. May navigate page-back or exit the current app depending on app state; verify screen transition separately."),
    buildToolCapability(TOOL_NAMES.terminateApp, FULL, "Android app termination is supported."),
    buildToolCapability(TOOL_NAMES.typeText, FULL, "Android text input is supported."),
    buildToolCapability(TOOL_NAMES.typeIntoElement, FULL, "Android element text input is supported after resolution."),
    buildToolCapability(TOOL_NAMES.pressKey, UNSUPPORTED, "press_key is a desktop-only canonical key primitive in Phase 1; Android uses adb keyevent flows instead."),
    buildToolCapability(TOOL_NAMES.waitForUi, FULL, "Android UI polling is supported."),
    buildToolCapability(TOOL_NAMES.waitForUiStable, FULL, "Android UI stabilization polling waits for the visible hierarchy to stop animating before returning."),
    buildToolCapability(TOOL_NAMES.auditUiSurface, FULL, "Android UI surface audit checks Material 48dp touch targets, overlaps, edge clipping, missing/duplicate IDs, and raw i18n keys."),
    buildToolCapability(TOOL_NAMES.endSession, FULL, "Android session shutdown is supported."),
  ];
}

function buildIosToolCapabilities(): ToolCapability[] {
  return [
    buildToolCapability(TOOL_NAMES.captureJsConsoleLogs, CONDITIONAL, `JS console capture requires a running Metro inspector target and is available when the RN/Expo debug runtime is attached. ${IOS_CONDITIONAL_NOTE}`, false, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.captureJsNetworkEvents, CONDITIONAL, `JS network capture requires a running Metro inspector target and is available when the RN/Expo debug runtime is attached. ${IOS_CONDITIONAL_NOTE}`, false, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.collectDebugEvidence, FULL, "iOS simulator debug evidence summarization is supported through log and crash digest capture."),
    buildToolCapability(TOOL_NAMES.describeCapabilities, FULL, "Capability discovery is fully supported for iOS sessions and simulators.", false),
    buildToolCapability(TOOL_NAMES.collectDiagnostics, FULL, "iOS simulator diagnostics bundle capture is supported."),
    buildToolCapability(TOOL_NAMES.doctor, FULL, "Environment and simulator readiness checks are fully supported.", false),
    buildToolCapability(TOOL_NAMES.getCrashSignals, FULL, "iOS simulator crash manifest capture is supported."),
    buildToolCapability(TOOL_NAMES.getLogs, FULL, "iOS simulator log capture is supported."),
    buildToolCapability(TOOL_NAMES.diagnoseNetworkFailure, FULL, "iOS network failure policy diagnosis is supported for failed HTTP request evidence plus ATS policy inputs.", false),
    buildToolCapability(TOOL_NAMES.inspectNetworkPolicy, FULL, "iOS release ATS policy inspection is supported for decoded Info.plist inputs.", false),
    buildToolCapability(TOOL_NAMES.requestManualHandoff, FULL, "iOS sessions can record explicit operator handoff checkpoints for OTP, consent, and protected-page workflows."),
    buildToolCapability(TOOL_NAMES.measureAndroidPerformance, UNSUPPORTED, "Android Perfetto performance capture is not available on iOS targets."),
    buildToolCapability(TOOL_NAMES.measureIosPerformance, CONDITIONAL, `iOS time-window performance capture: Time Profiler is real-validated on simulator, Allocations can be real-validated via attach-to-app, and Animation Hitches remains platform-limited on current simulator/runtime combinations. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.inspectUi, CONDITIONAL, `iOS hierarchy capture uses axe describe-ui (simulators) or WDA /source (physical devices). Query and action parity is full for simulators with axe, partial for physical devices. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.queryUi, FULL, "iOS query_ui filters captured hierarchy nodes through axe-backed hierarchy (simulators) or WDA /source (physical devices)."),
    buildToolCapability(TOOL_NAMES.resolveUiTarget, FULL, "iOS target resolution uses axe-backed hierarchy for simulators and WDA /source for physical devices."),
    buildToolCapability(TOOL_NAMES.scrollOnly, FULL, "iOS standalone scroll gestures are supported for explicit swipe control before wait_for_ui or resolve_ui_target."),
    buildToolCapability(TOOL_NAMES.performGesture, CONDITIONAL, `iOS perform_gesture supports draw, drag, pinch, double_tap, two_finger_tap, and coalesced sequence flows (via single-session axe batch) on simulators with AXe v2.2+. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.scrollAndResolveUiTarget, UNSUPPORTED, "scroll_and_resolve_ui_target is Android-only. On iOS, use scroll_only → wait_for_ui → resolve_ui_target instead."),
    buildToolCapability(TOOL_NAMES.scrollAndTapElement, UNSUPPORTED, "scroll_and_tap_element is Android-only. On iOS, use scroll_only → wait_for_ui → resolve_ui_target → tap_element instead."),
    buildToolCapability(TOOL_NAMES.installApp, FULL, "iOS simulator app installation is supported."),
    buildToolCapability(TOOL_NAMES.launchApp, FULL, "iOS simulator and physical-device app launch are supported, including optional launchEnv (SIMCTL_CHILD_/DEVICECTL_CHILD_) and launchArgs injection."),
    buildToolCapability(TOOL_NAMES.resetAppState, CONDITIONAL, `iOS simulator app reset is supported with strategy-specific caveats (simctl uninstall/reinstall and keychain reset); physical-device reset remains non-deterministic in the current adapter path and stays platform-dependent. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.startRecordSession, CONDITIONAL, `iOS recording uses simctl log-stream capture for simulators and devicectl/Maestro snapshot evidence for physical devices; physical-device sessions may produce sparse raw-event streams. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.getRecordSessionStatus, CONDITIONAL, `iOS recording status reporting is available with platform-specific guidance when capture remains sparse. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.endRecordSession, CONDITIONAL, `iOS recording supports bounded semantic mapping and flow export with confidence warnings. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.cancelRecordSession, CONDITIONAL, `iOS recording cancellation is supported for simulator/physical-device capture workers and snapshot loops. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.listDevices, FULL, "iOS simulator and physical-device discovery are supported when local Apple tooling can enumerate them.", false),
    buildToolCapability(TOOL_NAMES.startSession, FULL, "iOS session initialization is supported.", false),
    buildToolCapability(TOOL_NAMES.runFlow, FULL, "iOS flow execution is supported, subject to current runner-profile constraints."),
    buildToolCapability(TOOL_NAMES.takeScreenshot, FULL, "iOS simulator screenshot capture is supported."),
    buildToolCapability(TOOL_NAMES.recordScreen, CONDITIONAL, `iOS simulator screen recording supports fixed-duration and non-blocking start/stop (with discardOnStop, 180s cap) via axe record-video with simctl io recordVideo fallback; physical devices return UNSUPPORTED_OPERATION. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
  buildToolCapability(TOOL_NAMES.tap, CONDITIONAL, `Direct iOS coordinate tap uses axe (simulators) or WDA HTTP API (physical devices). Physical-device execution remains signing-dependent and platform-dependent. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
  buildToolCapability(TOOL_NAMES.tapElement, CONDITIONAL, `iOS element tap resolves targets through axe-backed hierarchy (simulators) or WDA HTTP API (physical devices), then executes tap. Physical-device execution remains platform-dependent. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
  buildToolCapability(TOOL_NAMES.navigateBack, CONDITIONAL, `iOS app-level back supports selector_tap, auto header discovery with bounded edge_swipe fallback (iosStrategy: 'auto'), and edge_swipe. iOS system back is unsupported (no universal OS back primitive). ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.terminateApp, FULL, "iOS simulator app termination is supported."),
  buildToolCapability(TOOL_NAMES.typeText, CONDITIONAL, `Direct iOS text input uses axe (simulators) or WDA HTTP API (physical devices). Physical-device execution remains signing-dependent and platform-dependent. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
  buildToolCapability(TOOL_NAMES.pressKey, UNSUPPORTED, "press_key is a desktop-only canonical key primitive in Phase 1; iOS uses axe/WDA key flows instead."),
  buildToolCapability(TOOL_NAMES.typeIntoElement, CONDITIONAL, `iOS element text input resolves targets through axe-backed hierarchy (simulators) or WDA HTTP API (physical devices), records keyboardState and AppleKeyboards IME diagnostics, and runs typed postcondition checks. Physical-device execution remains platform-dependent. ${IOS_CONDITIONAL_NOTE}`, true, undefined, IOS_CONDITIONAL_NOTE),
    buildToolCapability(TOOL_NAMES.waitForUi, FULL, "iOS wait_for_ui polls axe hierarchy capture for simulators; physical device wait uses WDA /source polling."),
  buildToolCapability(TOOL_NAMES.waitForUiStable, FULL, "iOS UI stabilization polling waits for the visible hierarchy to stop animating before returning."),
    buildToolCapability(TOOL_NAMES.auditUiSurface, FULL, "iOS UI surface audit checks HIG 44pt touch targets, sibling overlaps, edge clipping, missing/duplicate AX IDs, and raw i18n keys."),
    buildToolCapability(TOOL_NAMES.endSession, FULL, "iOS session shutdown is supported."),
  ];
}

export const MACOS_CONDITIONAL_NOTE = "Supported on macOS Darwin desktop hosts via native_macos (AXUIElement + CGEvent + window screencapture); requires an active GUI session and TCC Accessibility / Screen Recording permissions.";

/** Phase 1 desktop execution tools whose support is conditional on Darwin + GUI + TCC. */
const MACOS_CONDITIONAL_TOOLS = [
  TOOL_NAMES.launchApp,
  TOOL_NAMES.terminateApp,
  TOOL_NAMES.resetAppState,
  TOOL_NAMES.inspectUi,
  TOOL_NAMES.queryUi,
  TOOL_NAMES.resolveUiTarget,
  TOOL_NAMES.waitForUi,
  TOOL_NAMES.waitForUiStable,
  TOOL_NAMES.auditUiSurface,
  TOOL_NAMES.tap,
  TOOL_NAMES.tapElement,
  TOOL_NAMES.typeText,
  TOOL_NAMES.typeIntoElement,
  TOOL_NAMES.pressKey,
  TOOL_NAMES.scrollOnly,
  TOOL_NAMES.navigateBack,
  TOOL_NAMES.takeScreenshot,
  TOOL_NAMES.captureElementScreenshot,
  TOOL_NAMES.getLogs,
  TOOL_NAMES.getCrashSignals,
  TOOL_NAMES.collectDebugEvidence,
  // Phase 2 desktop capabilities
  TOOL_NAMES.runFlow,
  TOOL_NAMES.validateFlow,
  TOOL_NAMES.performGesture,
  TOOL_NAMES.recordScreen,
] as const;

/** Explicit allowlist of platform-independent macOS tools (session/discovery/offline analysis only). */
const MACOS_FULL_TOOLS = [
  TOOL_NAMES.describeCapabilities,
  TOOL_NAMES.doctor,
  TOOL_NAMES.listDevices,
  TOOL_NAMES.startSession,
  TOOL_NAMES.endSession,
  TOOL_NAMES.getSessionState,
  TOOL_NAMES.requestManualHandoff,
  TOOL_NAMES.explainLastFailure,
  TOOL_NAMES.findSimilarFailures,
  TOOL_NAMES.getActionOutcome,
  TOOL_NAMES.rankFailureCandidates,
  TOOL_NAMES.suggestKnownRemediation,
  TOOL_NAMES.compareAgainstBaseline,
  TOOL_NAMES.compareVisualBaseline,
] as const;

const MACOS_NO_SESSION_TOOLS = [
  TOOL_NAMES.describeCapabilities,
  TOOL_NAMES.doctor,
  TOOL_NAMES.listDevices,
  TOOL_NAMES.startSession,
] as const;

/** Honest per-tool caveats for desktop capabilities with partial coverage. */
const MACOS_TOOL_NOTES: Partial<Record<string, string>> = {
  [TOOL_NAMES.performGesture]: "perform_gesture supports drag, draw (polyline), double_tap and sequence on macOS; multi-touch pinch / two_finger_tap remain unsupported.",
  [TOOL_NAMES.runFlow]: "run_flow executes declarative macOS YAML steps natively (no Maestro CLI); launchApp.clearState requires an isolatedDataRoot sandbox.",
  [TOOL_NAMES.validateFlow]: "validate_flow structurally validates desktop YAML steps including pressKey, rightClickOn, assertOcrVisible and doubleTapOn.",
  [TOOL_NAMES.recordScreen]: "record_screen records the target application window with screencapture -v -x -R (fixed and start/stop with discardOnStop); requires TCC Screen Recording and a visible window.",
};

function buildMacosToolCapabilities(): ToolCapability[] {
  const conditional = new Set<string>(MACOS_CONDITIONAL_TOOLS);
  const full = new Set<string>(MACOS_FULL_TOOLS);
  const noSession = new Set<string>(MACOS_NO_SESSION_TOOLS);
  return Object.values(TOOL_NAMES).map((toolName) => {
    if (conditional.has(toolName)) {
      const detail = MACOS_TOOL_NOTES[toolName];
      return buildToolCapability(
        toolName,
        CONDITIONAL,
        `${toolName} is implemented by the native_macos execution backbone. ${detail ? `${detail} ` : ""}${MACOS_CONDITIONAL_NOTE}`,
        true,
        undefined,
        MACOS_CONDITIONAL_NOTE,
      );
    }
    if (full.has(toolName)) {
      return buildToolCapability(
        toolName,
        FULL,
        `${toolName} is platform-independent session, discovery, or offline analysis and is fully available on macOS.`,
        !noSession.has(toolName),
      );
    }
    // Fail closed: anything not explicitly landed for macOS is unsupported.
    return buildToolCapability(
      toolName,
      UNSUPPORTED,
      `${toolName} is not implemented for macOS in Phase 2 and fails closed.`,
    );
  });
}

const TOOL_CAPABILITIES_BY_PLATFORM: Record<Platform, () => ToolCapability[]> = {
  android: buildAndroidToolCapabilities,
  ios: buildIosToolCapabilities,
  macos: buildMacosToolCapabilities,
};

function summarizeGroup(toolCapabilities: ToolCapability[], groupName: string, toolNames: string[], note?: string): CapabilityGroup {
  const relevantLevels = toolNames
    .map((toolName) => toolCapabilities.find((tool) => tool.toolName === toolName)?.supportLevel)
    .filter((level): level is CapabilitySupportLevel => level !== undefined && level !== "unsupported");
  const hasRelevantTools = relevantLevels.length > 0;
  const supportLevel = hasRelevantTools
    ? (relevantLevels.every((level) => level === FULL) ? FULL
      : relevantLevels.every((level) => level === FULL || level === CONDITIONAL) ? CONDITIONAL
      : PARTIAL)
    : "unsupported";
  const conditions = toolNames
    .map((toolName) => toolCapabilities.find((tool) => tool.toolName === toolName)?.condition)
    .filter(Boolean);
  const condition = conditions.length > 0 ? [...new Set(conditions as string[])].join("; ") : undefined;
  const gates = toolNames
    .map((toolName) => toolCapabilities.find((tool) => tool.toolName === toolName)?.promotionGate)
    .filter((gate): gate is SupportPromotionGate => Boolean(gate));
  const promotionGate = gates.length > 0
    ? {
        blocked: gates.some((gate) => gate.blocked),
        requiredProofLanes: [...new Set(gates.flatMap((gate) => gate.requiredProofLanes))],
        blockingReasons: [...new Set(gates.flatMap((gate) => gate.blockingReasons))],
      }
    : undefined;
  return { groupName, supportLevel, toolNames, note, condition, promotionGate };
}

export function buildCapabilityProfile(platform: Platform, runnerProfile: RunnerProfile | null = null): CapabilityProfile {
  const toolCapabilities = TOOL_CAPABILITIES_BY_PLATFORM[platform]();
  const ocrHostSupport = buildOcrHostSupportSummary();

  return {
    platform,
    runnerProfile,
    toolCapabilities,
    ocrFallback: {
      supported: ocrHostSupport.supported,
      deterministicFirst: true,
      hostRequirement: ocrHostSupport.defaultProvider === "tesseract-cli" ? "cross-platform" : "darwin",
      defaultProvider: ocrHostSupport.defaultProvider,
      configuredProviders: ocrHostSupport.configuredProviders,
      allowedActions: [TOOL_NAMES.tap, "assertText"],
      blockedActions: ["delete", "purchase", "confirmPayment"],
      minConfidenceForAssert: DEFAULT_OCR_FALLBACK_POLICY.minConfidenceForAssert,
      minConfidenceForTap: DEFAULT_OCR_FALLBACK_POLICY.minConfidenceForTap,
      maxCandidatesBeforeFail: DEFAULT_OCR_FALLBACK_POLICY.maxCandidatesBeforeFail,
      retryLimit: DEFAULT_OCR_FALLBACK_POLICY.maxRetryCount,
    },
    groups: [
      summarizeGroup(toolCapabilities, CAPABILITY_GROUPS.sessionManagement, [TOOL_NAMES.describeCapabilities, TOOL_NAMES.startSession, TOOL_NAMES.requestManualHandoff, TOOL_NAMES.runFlow, TOOL_NAMES.endSession], "Session lifecycle, operator handoff, and capability discovery layer."),
      summarizeGroup(toolCapabilities, CAPABILITY_GROUPS.recordingAndReplay, [TOOL_NAMES.startRecordSession, TOOL_NAMES.getRecordSessionStatus, TOOL_NAMES.endRecordSession, TOOL_NAMES.cancelRecordSession, TOOL_NAMES.runFlow], "Passive record-session lifecycle and replay closure capabilities."),
      summarizeGroup(toolCapabilities, CAPABILITY_GROUPS.appLifecycle, [TOOL_NAMES.installApp, TOOL_NAMES.launchApp, TOOL_NAMES.terminateApp, TOOL_NAMES.resetAppState], "Install, launch, terminate, and reset application workflows."),
      summarizeGroup(toolCapabilities, CAPABILITY_GROUPS.artifactsAndDiagnostics, [TOOL_NAMES.takeScreenshot, TOOL_NAMES.recordScreen, TOOL_NAMES.getLogs, TOOL_NAMES.getCrashSignals, TOOL_NAMES.collectDebugEvidence, TOOL_NAMES.collectDiagnostics, TOOL_NAMES.diagnoseNetworkFailure, TOOL_NAMES.inspectNetworkPolicy, TOOL_NAMES.measureAndroidPerformance, TOOL_NAMES.measureIosPerformance], "Evidence capture, diagnostics collection, release policy diagnosis/inspection, and lightweight performance analysis tools."),
      summarizeGroup(toolCapabilities, CAPABILITY_GROUPS.uiInspection, [TOOL_NAMES.inspectUi, TOOL_NAMES.queryUi, TOOL_NAMES.resolveUiTarget, TOOL_NAMES.waitForUi, TOOL_NAMES.waitForUiStable, TOOL_NAMES.auditUiSurface, TOOL_NAMES.scrollAndResolveUiTarget], "Hierarchy capture, querying, target resolution, wait logic, UI stabilization polling, and structural/HIG UI audits."),
      summarizeGroup(toolCapabilities, CAPABILITY_GROUPS.uiActions, [TOOL_NAMES.tap, TOOL_NAMES.tapElement, TOOL_NAMES.typeText, TOOL_NAMES.typeIntoElement, TOOL_NAMES.pressKey, TOOL_NAMES.scrollOnly, TOOL_NAMES.performGesture, TOOL_NAMES.navigateBack], "Coordinate, text, scroll, and multi-touch/canvas gesture action tooling including back navigation."),
    ],
  };
}
