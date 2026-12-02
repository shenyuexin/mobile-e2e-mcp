import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildDeviceLeaseRecordRelativePath, buildSessionRecordRelativePath } from "@mobile-e2e-mcp/core";
import { MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE } from "@mobile-e2e-mcp/explorer";
import { createServer } from "../src/index.ts";
import {
  assertExplorerPlatformSupported,
  toExplorerPlatform,
} from "../src/cli/explore-platform.ts";
import { parseCliPlatform } from "../src/cli/types.ts";
import { normalizeExploreArgs, runUnifiedCli } from "../src/cli/unified-cli.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("parseCliPlatform accepts all supported platforms and rejects unknown values", () => {
  assert.equal(parseCliPlatform("android"), "android");
  assert.equal(parseCliPlatform("ios"), "ios");
  assert.equal(parseCliPlatform("macos"), "macos");
  assert.equal(parseCliPlatform("windows"), undefined);
  assert.equal(parseCliPlatform(""), undefined);
});

test("start_session and describe_capabilities complete a macOS Phase 0 loop", async () => {
  const sessionId = `phase0-macos-${Date.now()}`;
  const deviceId = `macos-local-${Date.now()}`;
  const server = createServer();
  const sessionPath = path.resolve(repoRoot, buildSessionRecordRelativePath(sessionId));
  const leasePath = path.resolve(repoRoot, buildDeviceLeaseRecordRelativePath("macos", deviceId));

  try {
    const started = await server.invoke("start_session", {
      sessionId,
      platform: "macos",
      deviceId,
      appId: "macos-local",
    });
    assert.equal(started.status, "success", `start_session failed: ${started.reasonCode}`);
    assert.equal(started.data.platform, "macos");
    assert.equal(started.data.deviceId, deviceId);

    const capabilities = await server.invoke("describe_capabilities", {
      sessionId,
      platform: "macos",
    });
    assert.equal(capabilities.status, "success");
    assert.equal(capabilities.data.platform, "macos");
    const inspect = capabilities.data.capabilities.toolCapabilities.find(
      (tool: { toolName: string }) => tool.toolName === "inspect_ui",
    );
    assert.equal(inspect?.supportLevel, "conditional");
    const doctor = capabilities.data.capabilities.toolCapabilities.find(
      (tool: { toolName: string }) => tool.toolName === "doctor",
    );
    assert.equal(doctor?.supportLevel, "full");

    const ended = await server.invoke("end_session", { sessionId });
    assert.equal(ended.status, "success", `end_session failed: ${ended.reasonCode}`);
  } finally {
    await rm(sessionPath, { force: true });
    await rm(leasePath, { force: true });
  }
});

test("toExplorerPlatform is exhaustive and rejects macOS instead of falling back to Android", () => {
  assert.equal(toExplorerPlatform("ios"), "ios-simulator");
  assert.equal(toExplorerPlatform("android"), "android-emulator");
  assert.throws(() => toExplorerPlatform("macos"), /native AXUIElement|not supported in Phase 0/);
  assert.throws(() => assertExplorerPlatformSupported("macos"), /not supported in Phase 0/);
  assert.doesNotThrow(() => assertExplorerPlatformSupported("ios-device"));
});

test("normalizeExploreArgs rejects macOS from CLI flags and project config", () => {
  assert.throws(
    () => normalizeExploreArgs(["--platform", "macos"]),
    (error: unknown) => error instanceof Error && error.message === MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE,
  );
  assert.throws(
    () => normalizeExploreArgs(["--platform=macos"]),
    (error: unknown) => error instanceof Error && error.message === MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE,
  );
  assert.throws(
    () => normalizeExploreArgs(["--no-prompt"], {
      version: 1,
      platform: "macos",
      appId: "com.example.app",
    }),
    (error: unknown) => error instanceof Error && error.message === MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE,
  );
  assert.deepEqual(normalizeExploreArgs(["--platform", "ios-simulator"]), [
    "--platform",
    "ios-simulator",
  ]);
});

test("unified CLI explore --platform macos exits with an error before invoking the explorer", async () => {
  const originalError = console.error;
  const errors: string[] = [];
  let exploreCalls = 0;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  try {
    const exitCode = await runUnifiedCli(
      ["explore", "--platform", "macos"],
      {
        loadProjectConfig: async () => undefined,
        runExplore: async () => {
          exploreCalls += 1;
        },
      },
      repoRoot,
    );
    assert.equal(exitCode, 2);
    assert.equal(exploreCalls, 0);
    assert.match(errors.join(" "), /not supported in Phase 0/);
  } finally {
    console.error = originalError;
  }
});
