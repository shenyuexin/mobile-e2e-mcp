import assert from "node:assert/strict";
import test from "node:test";
import {
  MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE,
  resolveExplorerPlatformHooks,
} from "../src/explorer-platform.js";

test("explorer platform hooks resolve mobile platforms without an implicit Android fallback", () => {
  assert.equal(resolveExplorerPlatformHooks("ios-simulator").platform, "ios");
  assert.equal(resolveExplorerPlatformHooks("ios-device").platform, "ios");
  assert.equal(resolveExplorerPlatformHooks("android-emulator").platform, "android");
  assert.equal(resolveExplorerPlatformHooks("android-device").platform, "android");
});

test("explorer platform hooks reject macOS Phase 0 explicitly", () => {
  assert.throws(
    () => resolveExplorerPlatformHooks("macos"),
    (error: unknown) => error instanceof Error && error.message === MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE,
  );
  assert.throws(
    () => resolveExplorerPlatformHooks("windows" as never),
    /Unhandled case/,
  );
});
