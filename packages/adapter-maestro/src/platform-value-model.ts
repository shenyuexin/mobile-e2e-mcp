import { assertNever, REASON_CODES, type Platform, type ReasonCode, type RunnerProfile } from "@mobile-e2e-mcp/contracts";

/**
 * Pure platform-derived values. Every decision is an exhaustive switch, so adding
 * a platform forces an explicit choice instead of silently inheriting the
 * Android or iOS behavior.
 */

export type UiToolSupportLevel = "full" | "partial";
/** `screencapture` is the native macOS window recorder; `none` is only a Phase 0 leftover. */
export type RecordScreenBackend = "adb" | "simctl" | "axe" | "screencapture" | "none";

export type OwnerSignalKey = "owner_package" | "owner_bundle";

/** Owner identity convention: Android uses package names; Apple platforms use bundle IDs. */
export function resolveOwnerSignalKey(platform: Platform): OwnerSignalKey {
  switch (platform) {
    case "android":
      return "owner_package";
    case "ios":
    case "macos":
      return "owner_bundle";
    default:
      return assertNever(platform, "resolveOwnerSignalKey");
  }
}

/** Pure exhaustive runner-profile default for UI tools (no config import). */
export function resolveDefaultUiRunnerProfile(platform: Platform): RunnerProfile {
  switch (platform) {
    case "macos":
      return "native_macos";
    case "android":
    case "ios":
      return "phase1";
    default:
      return assertNever(platform, "resolveDefaultUiRunnerProfile");
  }
}

export function resolveUiToolSupportLevel(platform: Platform): UiToolSupportLevel {
  switch (platform) {
    case "android":
      return "full";
    case "ios":
    case "macos":
      return "partial";
    default:
      return assertNever(platform, "resolveUiToolSupportLevel");
  }
}

export function resolveRecordScreenSupportLevel(platform: Platform | undefined): UiToolSupportLevel {
  switch (platform) {
    case "android":
      return "full";
    case "ios":
    case "macos":
    case undefined:
      return "partial";
    default:
      return assertNever(platform, "resolveRecordScreenSupportLevel");
  }
}

export function resolveRecordScreenBackend(platform: Platform, usedFallback = false): RecordScreenBackend {
  switch (platform) {
    case "android":
      return "adb";
    case "ios":
      return usedFallback ? "axe" : "simctl";
    case "macos":
      return "screencapture";
    default:
      return assertNever(platform, "resolveRecordScreenBackend");
  }
}

export function describeCapturePlatform(platform: Platform): string {
  switch (platform) {
    case "android":
      return "Android";
    case "ios":
      return "iOS simulator";
    case "macos":
      return "macOS";
    default:
      return assertNever(platform, "describeCapturePlatform");
  }
}

export function shouldCaptureLogLines(platform: Platform): boolean {
  switch (platform) {
    case "android":
      return true;
    case "ios":
    case "macos":
      return false;
    default:
      return assertNever(platform, "shouldCaptureLogLines");
  }
}

export function supportsIosRecordScreenOptions(platform: Platform): boolean {
  switch (platform) {
    case "ios":
      return true;
    case "android":
    case "macos":
      return false;
    default:
      return assertNever(platform, "supportsIosRecordScreenOptions");
  }
}

export function resolveRecordStopBackend(platform: Platform | undefined): RecordScreenBackend {
  switch (platform) {
    case "android":
      return "adb";
    case "ios":
    case undefined:
      return "axe";
    case "macos":
      return "screencapture";
    default:
      return assertNever(platform, "resolveRecordStopBackend");
  }
}

export function resolveRuntimeHookStatus(platform: Platform): "success" | "partial" {
  switch (platform) {
    case "ios":
      return "success";
    case "android":
    case "macos":
      return "partial";
    default:
      return assertNever(platform, "resolveRuntimeHookStatus");
  }
}

export function resolveRuntimeHookReasonCode(platform: Platform): ReasonCode {
  switch (platform) {
    case "ios":
      return REASON_CODES.ok;
    case "android":
    case "macos":
      return REASON_CODES.unsupportedOperation;
    default:
      return assertNever(platform, "resolveRuntimeHookReasonCode");
  }
}
