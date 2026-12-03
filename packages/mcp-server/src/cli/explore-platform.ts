import { assertNever, type Platform } from "@mobile-e2e-mcp/contracts";
import type { ExplorerPlatform } from "@mobile-e2e-mcp/explorer";

const SUPPORTED_EXPLORER_PLATFORMS: readonly string[] = [
  "ios-simulator",
  "ios-device",
  "android-emulator",
  "android-device",
  "macos",
];

/** Single exhaustive conversion from a CLI `Platform` to the Explorer platform id. */
export function toExplorerPlatform(platform: Platform): ExplorerPlatform {
  switch (platform) {
    case "ios":
      return "ios-simulator";
    case "android":
      return "android-emulator";
    case "macos":
      return "macos";
    default:
      return assertNever(platform, "toExplorerPlatform");
  }
}

/** Guard for `--platform` values that bypass the short platform parser. */
export function assertExplorerPlatformSupported(value: string): void {
  if (!SUPPORTED_EXPLORER_PLATFORMS.includes(value)) {
    throw new Error(
      `Unsupported Explorer platform "${value}". Expected one of: ${SUPPORTED_EXPLORER_PLATFORMS.join(", ")}.`,
    );
  }
}
