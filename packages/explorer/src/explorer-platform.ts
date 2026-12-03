import { assertNever, type Platform } from "@mobile-e2e-mcp/contracts";
import type { ExplorerPlatform, UiHierarchy } from "./types.js";
import { createExplorerPlatformAndroidHooks } from "./explorer-platform-android.js";
import { createExplorerPlatformIosHooks } from "./explorer-platform-ios.js";
import { createExplorerPlatformMacosHooks } from "./explorer-platform-macos.js";

export interface ExplorerNavigateBackSelector {
  resourceId?: string;
  contentDesc?: string;
  text?: string;
  className?: string;
  clickable?: boolean;
}

export interface ExplorerNavigateBackInput {
  parentPageTitle?: string;
  iosStrategy?: "selector_tap" | "edge_swipe";
  selector?: ExplorerNavigateBackSelector;
}

export interface ExplorerPlatformHooks {
  platform: "ios" | "android" | "macos";
  parseInspectUi: (data: Record<string, unknown>, options: { fallbackToDataRoot: boolean }) => UiHierarchy | null;
  extractScreenTitle: (uiTree: UiHierarchy) => string | undefined;
  extractAppId: (uiTree: UiHierarchy) => string | undefined;
  buildNavigateBackSelector: (args?: ExplorerNavigateBackInput) => ExplorerNavigateBackSelector | undefined;
}

const EXPLORER_PLATFORM_HOOKS: Record<"ios" | "android" | "macos", ExplorerPlatformHooks> = {
  ios: createExplorerPlatformIosHooks(),
  android: createExplorerPlatformAndroidHooks(),
  macos: createExplorerPlatformMacosHooks(),
};

/** @deprecated macOS Explorer is supported via native AX hooks; retained for older CI messages. */
export const MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE =
  "macOS desktop exploration is not supported in Phase 0; native AXUIElement + CGEvent exploration is planned for Phase 1.";

/**
 * Explicit, exhaustive platform resolution. There is no implicit "else -> android"
 * fallback: an unknown platform fails loudly instead of silently dispatching
 * mobile back/selection semantics. macOS uses its own AX-scoped hooks.
 */
export function resolveExplorerPlatformHooks(platform: Platform | ExplorerPlatform): ExplorerPlatformHooks {
  switch (platform) {
    case "ios":
    case "ios-simulator":
    case "ios-device":
      return EXPLORER_PLATFORM_HOOKS.ios;
    case "android":
    case "android-emulator":
    case "android-device":
      return EXPLORER_PLATFORM_HOOKS.android;
    case "macos":
      return EXPLORER_PLATFORM_HOOKS.macos;
    default:
      return assertNever(platform, "resolveExplorerPlatformHooks");
  }
}
