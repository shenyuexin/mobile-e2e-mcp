// Platform-related types extracted from types.ts
// These are re-exported from types.ts to preserve all existing import paths.

/** Single source of truth for the platforms the harness understands. */
export const SUPPORTED_PLATFORMS = ["android", "ios", "macos"] as const;

export type Platform = (typeof SUPPORTED_PLATFORMS)[number];

/** Physical form factor; drives touch vs pointer interaction semantics. */
export type PlatformFormFactor = "mobile" | "desktop";

/** Shape of the UI hierarchy dump; macOS and iOS share the Apple AX JSON format. */
export type UiTreeFormat = "android_xml" | "apple_ax_json";

/** Single source of truth for runner profiles accepted by CLI and session APIs. */
export const SUPPORTED_RUNNER_PROFILES = [
  "phase1",
  "native_android",
  "native_ios",
  "native_macos",
  "flutter_android",
] as const;

export type RunnerProfile = (typeof SUPPORTED_RUNNER_PROFILES)[number];

export function isSupportedRunnerProfile(value: unknown): value is RunnerProfile {
  return typeof value === "string" && (SUPPORTED_RUNNER_PROFILES as readonly string[]).includes(value);
}

export interface PlatformDescriptor {
  platform: Platform;
  formFactor: PlatformFormFactor;
  uiTreeFormat: UiTreeFormat;
  uiDumpExtension: "xml" | "json";
  defaultRunnerProfile: RunnerProfile;
  defaultDeviceId: string;
  defaultAppId: string;
  supportsMobileTouchGestures: boolean;
}

export function isSupportedPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (SUPPORTED_PLATFORMS as readonly string[]).includes(value);
}

export function assertNever(value: never, context?: string): never {
  throw new Error(context ? `Unhandled case in ${context}: ${String(value)}` : `Unhandled case: ${String(value)}`);
}

/**
 * Pure, side-effect-free platform metadata. All platform *behavior* must live in
 * strategy modules keyed by these descriptors or exhaustive switches — never in
 * ad-hoc `platform === "android" ? ... : ...` branches.
 */
export const PLATFORM_DESCRIPTORS: Record<Platform, PlatformDescriptor> = {
  android: {
    platform: "android",
    formFactor: "mobile",
    uiTreeFormat: "android_xml",
    uiDumpExtension: "xml",
    defaultRunnerProfile: "native_android",
    defaultDeviceId: "emulator-5554",
    defaultAppId: "host.exp.exponent",
    supportsMobileTouchGestures: true,
  },
  ios: {
    platform: "ios",
    formFactor: "mobile",
    uiTreeFormat: "apple_ax_json",
    uiDumpExtension: "json",
    defaultRunnerProfile: "native_ios",
    defaultDeviceId: "ADA078B9-3C6B-4875-8B85-A7789F368816",
    defaultAppId: "host.exp.Exponent",
    supportsMobileTouchGestures: true,
  },
  macos: {
    platform: "macos",
    formFactor: "desktop",
    uiTreeFormat: "apple_ax_json",
    uiDumpExtension: "json",
    defaultRunnerProfile: "native_macos",
    defaultDeviceId: "macos-local",
    defaultAppId: "macos-local",
    supportsMobileTouchGestures: false,
  },
};

export function getPlatformDescriptor(platform: Platform): PlatformDescriptor {
  const descriptor = PLATFORM_DESCRIPTORS[platform];
  if (!descriptor) {
    throw new Error(`Unknown platform: ${String(platform)}`);
  }
  return descriptor;
}

export type CapabilitySupportLevel = "full" | "conditional" | "partial" | "unsupported";
