import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { PassThrough } from "node:stream";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChildProcess } from "node:child_process";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { buildCapabilityProfile } from "../src/capability-model.ts";
import { guardMacosIsolatedDataRoot } from "../src/device-runtime-macos.ts";
import { recordScreenWithRuntime, takeScreenshotWithRuntime } from "../src/device-runtime.ts";
import { validateFlow } from "../src/flow-validation.ts";
import { runFlowWithRuntime } from "../src/flow-runtime.ts";
import { resolveRepoPath } from "../src/harness-config.ts";
import {
  resetMacosAxHelperBinaryPathForTesting,
  setMacosAxHelperBinaryPathForTesting,
} from "../src/macos-ax-helper-runtime.ts";
import { resolveRecordScreenBackend, resolveRecordStopBackend } from "../src/platform-value-model.ts";
import {
  resetExecuteRunnerForTesting,
  setExecuteRunnerForTesting,
} from "../src/runtime-shared.ts";
import {
  resetScreenRecordingForTesting,
  setScreenRecordingSpawnForTesting,
  setScreenRecordingTimingsForTesting,
} from "../src/screen-recording-manager.ts";
import { performGestureWithMaestroTool } from "../src/ui-action-gesture.ts";

const MOCK_HELPER = "/mock/macos-ax-helper";
const BUNDLE_ID = "com.mobilee2e.macos.fixture";
const SESSION_ID = "phase2-macos-adapter";

function installMock(options: { nodes?: unknown[]; screenCaptureTrusted?: boolean; windows?: unknown[] } = {}): string[][] {
  const calls: string[][] = [];
  setMacosAxHelperBinaryPathForTesting(MOCK_HELPER);
  setExecuteRunnerForTesting(async (command) => {
    calls.push(command);
    if (command[0] !== MOCK_HELPER) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    const payload: unknown = (() => {
      switch (command[1]) {
        case "doctor":
          return {
            axTrusted: true,
            screenCaptureTrusted: options.screenCaptureTrusted ?? true,
            guiSession: true,
            macosVersion: "mock",
          };
        case "list-windows":
          return {
            running: true,
            pid: 123,
            frontmost: true,
            windows: options.windows ?? [{
              windowId: 42,
              title: "Fixture",
              frame: { x: 10, y: 20, width: 600, height: 400 },
              layer: 0,
              backingScaleFactor: 2,
              isMain: true,
            }],
          };
        case "describe-ui":
          return options.nodes ?? [{
            type: "Button", title: "Review Mode", clickable: true,
            frame: { x: 10, y: 20, width: 100, height: 30 }, axPath: "w0/0",
          }];
        case "click":
          return { performed: true, clickCount: 1, button: "left" };
        case "drag":
          return { performed: true, steps: 8 };
        case "polyline":
          return { performed: true, pointCount: 3 };
        case "press-key":
          return { performed: true, key: "r", repeat: 1 };
        case "type-text":
          return { performed: true, utf16Length: 1 };
        case "ax-action":
          return { performed: true, fallbackRecommended: false };
        case "scroll":
          return { performed: true, dx: 0, dy: 400 };
        case "terminate":
          return { terminatedCount: 1, requestedCount: 1 };
        default:
          return { errorCode: "INVALID_ARGUMENT", message: `mock: unknown ${command[1]}` };
      }
    })();
    return { exitCode: 0, stdout: JSON.stringify(payload), stderr: "" };
  });
  return calls;
}

function uninstallMock(): void {
  resetExecuteRunnerForTesting();
  resetMacosAxHelperBinaryPathForTesting();
}

const SAMPLE_MACOS_FLOW = `
appId: ${BUNDLE_ID}
env:
  E2E_SANDBOX_MODE: isolated
---
- launchApp:
    appId: ${BUNDLE_ID}
    clearState:
      isolatedDataRoot: /private/var/folders/e2e/phase2-sandbox
- tapOn: Review Mode
- inputText: ink-note
- pressKey: cmd+shift+r
- assertVisible: REVIEW_STAGE_ACTIVE
- scroll:
    direction: down
    count: 2
- takeScreenshot: after-review
- stopApp: ${BUNDLE_ID}
`;

test("native macOS YAML flow runs end-to-end without mobile or Maestro commands", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-flow-"));
  const flowPath = path.join(tempDir, "sample-macos-flow.yaml");
  const artifactRoot = path.relative(resolveRepoPath(), path.join(tempDir, "artifacts")).replaceAll("\\", "/");
  await writeFile(flowPath, SAMPLE_MACOS_FLOW, "utf8");
  const calls = installMock({ nodes: [
    { type: "Button", title: "Review Mode", clickable: true, frame: { x: 10, y: 20, width: 100, height: 30 }, axPath: "w0/0" },
    { type: "StaticText", title: "REVIEW_STAGE_ACTIVE", frame: { x: 0, y: 0, width: 200, height: 20 } },
  ] });
  try {
    const result = await runFlowWithRuntime({
      sessionId: SESSION_ID,
      platform: "macos",
      appId: BUNDLE_ID,
      flowPath,
      artifactRoot,
      dryRun: true,
      runCount: 2,
    });
    assert.equal(result.status, "success", `${String(result.reasonCode)}: ${result.nextSuggestions.join(" ")}`);
    assert.equal(result.data.executionMode, "step_orchestrated");
    assert.equal(result.data.totalRuns, 2);
    assert.equal(result.data.passedRuns, 2);
    assert.equal(result.data.failedRuns, 0);
    assert.equal(result.data.stepOutcomes?.length, 16);
    assert.equal(result.data.finalReplayState, "ready_to_execute");
    assert.equal(calls.every((command) => !/adb|simctl|devicectl|axe|wda|idb|maestro|bash/.test(command.join(" "))), true);

    const summaryPath = path.join(tempDir, "artifacts", SESSION_ID, "replay-summary.json");
    assert.equal(existsSync(summaryPath), true);
    const summary = JSON.parse(await readFile(summaryPath, "utf8")) as { stepOutcomes: unknown[] };
    assert.equal(summary.stepOutcomes.length, 16);
    for (const run of [1, 2]) {
      const resultPath = path.join(tempDir, "artifacts", SESSION_ID, `run-${String(run)}`, "result.txt");
      assert.equal((await readFile(resultPath, "utf8")).trim(), "PASS");
    }
  } finally {
    uninstallMock();
  }
});

test("macOS flow fails closed for clearState:true and unknown commands", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-redline-"));
  const clearPath = path.join(tempDir, "clear.yaml");
  const unknownPath = path.join(tempDir, "unknown.yaml");
  await writeFile(clearPath, `appId: ${BUNDLE_ID}\n---\n- launchApp:\n    clearState: true\n`, "utf8");
  await writeFile(unknownPath, `appId: ${BUNDLE_ID}\n---\n- vanishedCommand: x\n`, "utf8");
  const calls = installMock();
  try {
    const clear = await runFlowWithRuntime({
      sessionId: SESSION_ID, platform: "macos", flowPath: clearPath, dryRun: true,
    });
    assert.equal(clear.status, "failed");
    assert.equal(clear.reasonCode, REASON_CODES.policyDenied);
    assert.match(clear.nextSuggestions.join(" "), /isolatedDataRoot/);
    assert.equal(calls.length, 0);

    const unknown = await runFlowWithRuntime({
      sessionId: SESSION_ID, platform: "macos", flowPath: unknownPath, dryRun: true,
    });
    assert.equal(unknown.status, "failed");
    assert.equal(unknown.reasonCode, REASON_CODES.unsupportedOperation);
    assert.match(unknown.data.stepOutcomes?.[0]?.actionabilityReview?.join(" ") ?? "", /unsupported_flow_command:vanishedCommand/);
  } finally {
    uninstallMock();
  }
});

test("validate_flow recognizes desktop YAML steps and validates parameters", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-validate-"));
  const flowPath = path.join(tempDir, "desktop.yaml");
  await writeFile(flowPath, `appId: ${BUNDLE_ID}\n---\n- pressKey: cmd+shift+r\n- doubleTapOn: Review Mode\n- rightClickOn:\n    id: review-btn\n- assertOcrVisible: INK_OVERLAY_READY\n- scroll:\n    direction: down\n- takeScreenshot: after-review\n`, "utf8");
  const valid = await validateFlow({ flowPath });
  assert.equal(valid.status, "success");
  assert.equal(valid.data.totalSteps, 6);
  assert.equal(valid.data.valid, true);

  const invalidPath = path.join(tempDir, "invalid.yaml");
  await writeFile(invalidPath, `appId: ${BUNDLE_ID}\n---\n- pressKey:\n    modifiers: [cmd]\n- assertOcrVisible: {}\n`, "utf8");
  const invalid = await validateFlow({ flowPath: invalidPath });
  assert.equal(invalid.status, "failed");
  assert.equal(invalid.data.failedSteps.length, 2);
});

test("perform_gesture supports native desktop gestures and rejects multi-touch", async () => {
  const calls = installMock();
  try {
    const drag = await performGestureWithMaestroTool({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      gesture: { type: "drag", coordinateMode: "normalized", start: { x: 0.1, y: 0.1 }, end: { x: 0.9, y: 0.9 } },
    });
    assert.equal(drag.status, "success");
    assert.deepEqual(drag.data.resolvedPoints, [
      { x: 70, y: 60 }, { x: 550, y: 380 },
    ]);
    assert.equal(calls.some((command) => command[1] === "drag"), true);

    const draw = await performGestureWithMaestroTool({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      gesture: { type: "draw", points: [{ x: 100, y: 200 }, { x: 150, y: 220 }, { x: 200, y: 260 }] },
    });
    assert.equal(draw.status, "success");
    assert.equal(calls.filter((command) => command[1] === "polyline").length, 1);

    const doubleTap = await performGestureWithMaestroTool({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      gesture: { type: "double_tap", point: { x: 120, y: 240 } },
    });
    assert.equal(doubleTap.status, "success");
    assert.equal(calls.some((command) => command[1] === "click" && command.includes("2")), true);

    const sequence = await performGestureWithMaestroTool({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      gesture: {
        type: "sequence",
        steps: [
          { type: "sleep", durationMs: 1 },
          { type: "drag", start: { x: 120, y: 240 }, end: { x: 320, y: 300 } },
        ],
      },
    });
    assert.equal(sequence.status, "success");
    assert.equal(sequence.data.stepCount, 2);

    const pinch = await performGestureWithMaestroTool({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      gesture: { type: "pinch", scale: 1.5 },
    });
    assert.equal(pinch.status, "failed");
    assert.equal(pinch.reasonCode, REASON_CODES.unsupportedOperation);

    const invalid = await performGestureWithMaestroTool({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      gesture: { type: "drag", start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, durationMs: -1 },
    });
    assert.equal(invalid.status, "failed");
    assert.equal(invalid.reasonCode, REASON_CODES.configurationError);
  } finally {
    uninstallMock();
  }
});

function createFakeRecorder(outputPath: string): ChildProcess & { signals: string[] } {
  const child = new EventEmitter() as ChildProcess & { signals: string[] };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.killed = false;
  child.signals = [];
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.signals.push(String(signal ?? "SIGTERM"));
    void (async () => {
      await writeFile(outputPath, "FAKE_MOV_DATA", "utf8");
      child.exitCode = 0;
      child.emit("close", 0, typeof signal === "string" ? signal : null);
    })();
    return true;
  }) as ChildProcess["kill"];
  return child;
}

test("macOS record_screen uses window-scoped screencapture and enforces preflight", async () => {
  const calls = installMock();
  setScreenRecordingTimingsForTesting({ startupProbeMs: 10 });
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-record-"));
  const outputPath = path.relative(resolveRepoPath(), path.join(tempDir, "capture.mov")).replaceAll("\\", "/");
  try {
    const fixed = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      outputPath, durationMs: 2000,
    });
    assert.equal(fixed.status, "success");
    assert.deepEqual(fixed.data.commands[0], [
      "/usr/sbin/screencapture", "-v", "-x", "-R10,20,600,400", "-V2",
      path.resolve(resolveRepoPath(), outputPath),
    ]);
    assert.equal(fixed.data.backend, "screencapture");

    setScreenRecordingSpawnForTesting((cmd, args) => {
      calls.push([cmd, ...args]);
      return createFakeRecorder(args.at(-1) ?? outputPath);
    });
    const started = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      outputPath, mode: "start", durationMs: 5000,
    });
    assert.equal(started.status, "success");
    assert.equal(started.data.mode, "start");
    assert.equal(started.data.backend, "screencapture");
    assert.equal(started.data.commands[0]?.[3], "-R10,20,600,400");

    const stopped = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", outputPath, mode: "stop",
      recordingId: started.data.recordingId,
    });
    assert.equal(stopped.status, "success");
    assert.equal(stopped.data.discarded, false);
    assert.equal(existsSync(path.resolve(resolveRepoPath(), outputPath)), true);

    const discarded = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      outputPath, mode: "start", durationMs: 5000,
    });
    const discardedStop = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", outputPath, mode: "stop",
      recordingId: discarded.data.recordingId, discardOnStop: true,
    });
    assert.equal(discardedStop.status, "success");
    assert.equal(discardedStop.data.discarded, true);
    assert.equal(existsSync(path.resolve(resolveRepoPath(), outputPath)), false);
  } finally {
    resetScreenRecordingForTesting();
    uninstallMock();
  }

  const noTrust = installMock({ screenCaptureTrusted: false });
  try {
    const fixed = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID, outputPath,
    });
    assert.equal(fixed.status, "failed");
    assert.equal(fixed.reasonCode, REASON_CODES.configurationError);
    assert.match(fixed.nextSuggestions.join(" "), /Screen Recording/);
  } finally {
    uninstallMock();
    void noTrust;
  }

  const noWindow = installMock({ windows: [] });
  try {
    const fixed = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID, outputPath,
    });
    assert.equal(fixed.status, "failed");
    assert.equal(fixed.reasonCode, REASON_CODES.noMatch);
  } finally {
    uninstallMock();
    void noWindow;
  }
});

test("macOS capability matrix promotes Phase 2 tools honestly", () => {
  const byName = new Map(
    buildCapabilityProfile("macos").toolCapabilities.map((tool) => [tool.toolName, tool]),
  );
  for (const toolName of ["run_flow", "validate_flow", "record_screen", "perform_gesture"]) {
    assert.equal(byName.get(toolName)?.supportLevel, "conditional", `${toolName} must be conditional`);
  }
  assert.match(byName.get("perform_gesture")?.note ?? "", /drag, draw .*double_tap and sequence/);
  assert.match(byName.get("perform_gesture")?.note ?? "", /pinch \/ two_finger_tap remain unsupported/);
  assert.equal(byName.get("install_app")?.supportLevel, "unsupported");
  assert.equal(resolveRecordScreenBackend("macos"), "screencapture");
  assert.equal(resolveRecordStopBackend("macos"), "screencapture");
  assert.equal(guardMacosIsolatedDataRoot(resolveRepoPath(), "clear_data", "/").allowed, false);
});

test(
  "Darwin compiles the drag/polyline helper subcommands",
  { timeout: 180_000 },
  (t) => {
    if (process.platform !== "darwin") {
      t.skip("Swift compilation requires a Darwin host");
      return;
    }
    const source = path.resolve(
      resolveRepoPath(),
      "packages/adapter-maestro/runner/macos-ax-helper/main.swift",
    );
    const binary = path.join(os.tmpdir(), `m2e-phase2-helper-${process.pid}`);
    execFileSync("xcrun", ["swiftc", "-O", "-o", binary, source], { stdio: "pipe" });
    assert.equal(existsSync(binary), true);
    let invalidOutput = "";
    try {
      execFileSync(binary, ["polyline", "--bundle-id", "com.none", "--points", "1,2"], { encoding: "utf8" });
    } catch (error) {
      invalidOutput = String((error as { stdout?: string }).stdout ?? "");
    }
    assert.match(invalidOutput, /INVALID_ARGUMENT/);
  },
);

test("window screenshot remains window-scoped", async () => {
  installMock();
  try {
    const shot = await takeScreenshotWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
    });
    assert.equal(shot.status, "success");
    assert.match(shot.data.command.join(" "), /-R|-l 42/);
  } finally {
    uninstallMock();
  }
});

test("non-dryRun macOS YAML flow handles bare steps, literal input and canonical keys", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-live-flow-"));
  const flowPath = path.join(tempDir, "live-flow.yaml");
  const artifactRoot = path.relative(resolveRepoPath(), path.join(tempDir, "artifacts")).replaceAll("\\", "/");
  await writeFile(flowPath, `appId: ${BUNDLE_ID}
env:
  E2E_SANDBOX_MODE: isolated
---
- launchApp
- scroll
- back
- inputText: ink-note
- pressKey: Enter
- pressKey: Backspace
- hotkey: cmd+Backspace
- extendedWaitUntil:
    visible: "REVIEW_STAGE_ACTIVE"
    timeout: 2000
- stopApp
`, "utf8");
  const calls = installMock({ nodes: [
    { type: "TextField", title: "Search Field", identifier: "search-box", clickable: true },
    { type: "Button", title: "Review Mode", clickable: true },
    { type: "StaticText", title: "REVIEW_STAGE_ACTIVE" },
  ] });
  try {
    const result = await runFlowWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      flowPath, artifactRoot, dryRun: false,
    });
    assert.equal(result.status, "success", `${String(result.reasonCode)}: ${result.nextSuggestions.join(" ")}`);
    assert.equal(result.data.stepOutcomes?.length, 9);

    // The literal input must be typed globally, never used as an AX selector.
    assert.equal(calls.some((command) => command[1] === "type-text" && command.includes("ink-note")), true);
    assert.equal(calls.some((command) => command[1] === "describe-ui" && command.includes("ink-note")), false);

    const keyCalls = calls.filter((command) => command[1] === "press-key");
    assert.equal(keyCalls.some((command) => command.includes("return") && !command.includes("cmd")), true);
    assert.equal(keyCalls.some((command) => command.includes("delete") && !command.includes("cmd")), true);
    assert.equal(keyCalls.some((command) => command.includes("delete") && command.includes("cmd")), true);

    assert.equal(calls.some((command) => command[1] === "describe-ui"), true);
    assert.equal(calls.every((command) => !/adb|simctl|devicectl|axe|wda|idb|maestro/.test(command.join(" "))), true);
  } finally {
    uninstallMock();
  }
});

test("non-dryRun inputText with id resolves the target via describe-ui then types", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-live-input-"));
  const flowPath = path.join(tempDir, "input-flow.yaml");
  await writeFile(flowPath, `appId: ${BUNDLE_ID}\n---\n- inputText:\n    id: search-box\n    text: query\n`, "utf8");
  const calls = installMock({ nodes: [
    {
      type: "TextField", title: "Search Field", identifier: "search-box", clickable: true,
      frame: { x: 10, y: 20, width: 200, height: 30 }, axPath: "w0/0",
    },
  ] });
  try {
    const result = await runFlowWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID, flowPath, dryRun: false,
    });
    assert.equal(result.status, "success", `${String(result.reasonCode)}: ${result.nextSuggestions.join(" ")}`);
    assert.equal(calls.some((command) => command[1] === "describe-ui"), true);
    assert.equal(calls.some((command) => command.includes("query")), true);
  } finally {
    uninstallMock();
  }
});

test("extendedWaitUntil and assertVisible fail closed on missing selectors", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-wait-"));
  const waitPath = path.join(tempDir, "wait.yaml");
  const assertPath = path.join(tempDir, "assert.yaml");
  await writeFile(waitPath, `appId: ${BUNDLE_ID}\n---\n- extendedWaitUntil:\n    timeout: 100\n`, "utf8");
  await writeFile(assertPath, `appId: ${BUNDLE_ID}\n---\n- assertVisible: {}\n`, "utf8");
  installMock();
  try {
    const wait = await runFlowWithRuntime({ sessionId: SESSION_ID, platform: "macos", flowPath: waitPath, dryRun: false });
    assert.equal(wait.status, "failed");
    assert.equal(wait.reasonCode, REASON_CODES.configurationError);
    assert.match(wait.nextSuggestions.join(" "), /visible or notVisible/);

    const assertResult = await runFlowWithRuntime({ sessionId: SESSION_ID, platform: "macos", flowPath: assertPath, dryRun: false });
    assert.equal(assertResult.status, "failed");
    assert.equal(assertResult.reasonCode, REASON_CODES.configurationError);
    assert.match(assertResult.nextSuggestions.join(" "), /non-empty text or id selector/);
  } finally {
    uninstallMock();
  }
});

test("validate_flow accepts bare steps and string selectors and rejects inputText without text", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-validate-bare-"));
  const flowPath = path.join(tempDir, "bare.yaml");
  await writeFile(flowPath, `- launchApp\n- back\n- tapOn: Review Mode\n- inputText: {}\n`, "utf8");
  const result = await validateFlow({ flowPath });
  assert.equal(result.data.totalSteps, 4);
  assert.equal(result.data.failedSteps.length, 1);
  assert.match(result.data.failedSteps[0]?.reason ?? "", /inputText requires a non-empty text value/);
});

test("macOS background recording rejects a duplicate start on the same host device", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-record-mutex-"));
  const outputA = path.relative(resolveRepoPath(), path.join(tempDir, "a.mov")).replaceAll("\\", "/");
  const outputB = path.relative(resolveRepoPath(), path.join(tempDir, "b.mov")).replaceAll("\\", "/");
  installMock();
  setScreenRecordingTimingsForTesting({ startupProbeMs: 10 });
  try {
    setScreenRecordingSpawnForTesting((cmd, args) => {
      return createFakeRecorder(args.at(-1) ?? outputA);
    });
    const first = await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", appId: BUNDLE_ID,
      outputPath: outputA, mode: "start", durationMs: 5000,
    });
    assert.equal(first.status, "success");

    const duplicate = await recordScreenWithRuntime({
      sessionId: "phase2-other-session", platform: "macos", appId: BUNDLE_ID,
      outputPath: outputB, mode: "start", durationMs: 5000,
    });
    assert.equal(duplicate.status, "failed");
    assert.equal(duplicate.reasonCode, REASON_CODES.configurationError);
    assert.equal(duplicate.data.recordingId, first.data.recordingId);
    assert.match(duplicate.nextSuggestions.join(" "), /record_screen.*stop/);

    await recordScreenWithRuntime({
      sessionId: SESSION_ID, platform: "macos", outputPath: outputA,
      mode: "stop", recordingId: first.data.recordingId,
    });
  } finally {
    resetScreenRecordingForTesting();
    uninstallMock();
  }
});
