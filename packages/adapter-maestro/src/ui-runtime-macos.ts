import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import type { UiRuntimePlatformHooks } from "./ui-runtime-platform.js";
import { MACOS_PHASE0_UNSUPPORTED_NOTE } from "./macos-phase0.js";

/**
 * Phase 0 macOS UI-runtime stub.
 *
 * Completes the `Record<Platform, ...>` registry without building any
 * adb / idb / simctl / axe / wda command. All command builders return an empty
 * array; tool entrypoints short-circuit macOS with UNSUPPORTED_OPERATION before
 * these hooks are consulted.
 */
export function createMacosUiRuntimeHooks(): UiRuntimePlatformHooks {
  return {
    platform: "macos",
    requiresProbe: true,
    probeFailureReasonCode: REASON_CODES.unsupportedOperation,
    buildTapCommand: () => [],
    buildBackPressedCommand: () => [],
    buildTypeTextCommand: () => [],
    buildSwipeCommand: () => [],
    buildHierarchyCapturePreviewCommand: () => [],
    probeUnavailableSuggestion: () => MACOS_PHASE0_UNSUPPORTED_NOTE,
    tapDryRunSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    tapFailureSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    typeTextDryRunSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    typeTextFailureSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
  };
}
