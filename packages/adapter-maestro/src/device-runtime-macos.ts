import type { DeviceRuntimePlatformHooks } from "./device-runtime-platform.js";
import { MACOS_PHASE0_UNSUPPORTED_NOTE } from "./macos-phase0.js";

/**
 * Phase 0 macOS device-runtime stub.
 *
 * These hooks exist only to complete the `Record<Platform, ...>` registry. They
 * never construct or execute adb / simctl / axe / wda commands: every command
 * builder returns an empty command array, so even an accidental caller cannot
 * dispatch a mobile command against a desktop target. Tool-level entrypoints
 * short-circuit macOS earlier with REASON_CODES.unsupportedOperation.
 */

export function createMacosDeviceRuntimeHooks(): DeviceRuntimePlatformHooks {
  return {
    platform: "macos",
    buildLaunchCommand: () => [],
    buildLaunchProcessEnv: ({ baseEnv }) => ({ env: { ...(baseEnv ?? process.env) }, appliedKeys: [] }),
    buildInstallCommand: () => [],
    buildResetPlan: ({ strategy }) => ({
      commandLabels: [],
      commands: [],
      supportLevel: "partial",
      unsupportedReason: `${MACOS_PHASE0_UNSUPPORTED_NOTE} Cannot apply reset strategy '${strategy}'.`,
    }),
    buildTerminateCommand: () => [],
    buildScreenshotCommand: () => [],
    screenshotUsesStdoutCapture: false,
    screenshotSupportLevel: "partial",
    screenshotDryRunSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    screenshotFailureSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    buildRecordScreenPlan: () => ({
      commandLabels: [],
      commands: [],
      supportLevel: "partial",
      dryRunSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
      failureSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    }),
    buildGetLogsCapturePlan: (params) => ({
      relativeOutputPath: params.outputPath ?? "",
      absoluteOutputPath: "",
      command: [],
      supportLevel: "partial",
      sinceSeconds: params.sinceSeconds,
      appFilterApplied: false,
      actualLevelFilterApplied: false,
      platformLevelNote: MACOS_PHASE0_UNSUPPORTED_NOTE,
    }),
    buildGetCrashSignalsCapturePlan: (params) => ({
      relativeOutputPath: params.outputPath ?? "",
      absoluteOutputPath: "",
      commands: [],
      supportLevel: "partial",
      linesRequested: params.linesRequested,
    }),
    executeCrashSignalsCapture: async ({ capture }) => ({
      exitCode: null,
      stderr: MACOS_PHASE0_UNSUPPORTED_NOTE,
      commands: capture.commands,
      entries: [],
      signalCount: 0,
    }),
    buildCollectDiagnosticsCapturePlan: (params) => ({
      relativeOutputPath: params.outputPath ?? "",
      absoluteOutputPath: "",
      commands: [],
      supportLevel: "partial",
    }),
    collectDiagnosticsArtifacts: async () => [],
  };
}
