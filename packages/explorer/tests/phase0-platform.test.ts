import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveExplorerPlatformHooks,
} from "../src/explorer-platform.js";

test("explorer platform hooks resolve every platform without an implicit Android fallback", () => {
  assert.equal(resolveExplorerPlatformHooks("ios-simulator").platform, "ios");
  assert.equal(resolveExplorerPlatformHooks("ios-device").platform, "ios");
  assert.equal(resolveExplorerPlatformHooks("android-emulator").platform, "android");
  assert.equal(resolveExplorerPlatformHooks("android-device").platform, "android");
  assert.equal(resolveExplorerPlatformHooks("macos").platform, "macos");
});

test("explorer platform hooks reject unknown platforms", () => {
  assert.throws(
    () => resolveExplorerPlatformHooks("windows" as never),
    /Unhandled case/,
  );
});
