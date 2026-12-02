import { assertNever, type Platform } from "@mobile-e2e-mcp/contracts";
import { MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE, type ExplorerPlatform } from "@mobile-e2e-mcp/explorer";

/**
 * Single conversion from a CLI `Platform` to the Explorer's full platform id.
 * There is no implicit "else -> android-emulator": every platform is handled
 * explicitly and macOS fails loudly in Phase 0.
 */
export function toExplorerPlatform(platform: Platform): ExplorerPlatform {
  switch (platform) {
    case "ios":
      return "ios-simulator";
    case "android":
      return "android-emulator";
    case "macos":
      throw new Error(MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE);
    default:
      return assertNever(platform, "toExplorerPlatform");
  }
}

/**
 * Guard for `--explore-platform` values that bypass the short platform parser.
 * Full mobile platform ids pass through; macOS is rejected explicitly.
 */
export function assertExplorerPlatformSupported(value: string): void {
  if (value === "macos") {
    throw new Error(MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE);
  }
}
