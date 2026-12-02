import type { RecordingPlatformHooks } from "./recording-runtime-platform.js";
import { MACOS_PHASE0_UNSUPPORTED_NOTE } from "./macos-phase0.js";

/**
 * Phase 0 macOS recording stub.
 *
 * Completes the `Record<Platform, ...>` registry with an inert implementation:
 * no capture process is spawned and no mobile command is built. Recording tools
 * short-circuit macOS with UNSUPPORTED_OPERATION before these hooks are used.
 */
export function createMacosRecordingHooks(): RecordingPlatformHooks {
  return {
    platform: "macos",
    captureChannels: [],
    resolveDeviceId: async () => undefined,
    readCaptureStartMonotonicMs: async () => undefined,
    startCaptureProcesses: async () => ({ failureSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE }),
    captureContextSnapshot: async () => ({
      uiSnapshotRef: undefined,
      foregroundApp: undefined,
      warnings: [MACOS_PHASE0_UNSUPPORTED_NOTE],
    }),
    parseRawEvents: () => [],
    unavailableDeviceSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    startSuccessSuggestions: [MACOS_PHASE0_UNSUPPORTED_NOTE],
    runningStatusSuggestions: [MACOS_PHASE0_UNSUPPORTED_NOTE],
    endSessionNoFlowSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    cancelSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
  };
}
