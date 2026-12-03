import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildDeviceLeaseRecordRelativePath, buildSessionRecordRelativePath } from "@mobile-e2e-mcp/core";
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

test("toExplorerPlatform maps macos explicitly and rejects only unknown values", () => {
  assert.equal(toExplorerPlatform("ios"), "ios-simulator");
  assert.equal(toExplorerPlatform("android"), "android-emulator");
  assert.equal(toExplorerPlatform("macos"), "macos");
  assert.doesNotThrow(() => assertExplorerPlatformSupported("macos"));
  assert.doesNotThrow(() => assertExplorerPlatformSupported("ios-device"));
  assert.throws(() => assertExplorerPlatformSupported("windows"), /Unsupported Explorer platform/);
});

test("normalizeExploreArgs passes macOS through CLI flags and project config", () => {
  assert.deepEqual(normalizeExploreArgs(["--platform", "macos"]), ["--platform", "macos"]);
  assert.deepEqual(normalizeExploreArgs(["--platform=macos"]), ["--platform", "macos"]);
  assert.deepEqual(
    normalizeExploreArgs(["--no-prompt"], {
      version: 1,
      platform: "macos",
      appId: "com.example.app",
      appBundlePath: "/tmp/SampleDesktopApp.app",
    }),
    [
      "--no-prompt",
      "--app-id",
      "com.example.app",
      "--app-bundle-path",
      "/tmp/SampleDesktopApp.app",
      "--platform",
      "macos",
    ],
  );
  assert.deepEqual(normalizeExploreArgs(["--platform", "ios-simulator"]), [
    "--platform",
    "ios-simulator",
  ]);
});

test("unified CLI explore --platform macos invokes the explorer", async () => {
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
    assert.equal(exitCode, 0);
    assert.equal(exploreCalls, 1);
    assert.equal(errors.join(" ").includes("not supported in Phase 0"), false);
  } finally {
    console.error = originalError;
  }
});
