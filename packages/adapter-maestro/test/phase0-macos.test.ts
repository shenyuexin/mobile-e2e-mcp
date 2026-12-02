import assert from "node:assert/strict";
import test from "node:test";
import { REASON_CODES, SUPPORTED_PLATFORMS } from "@mobile-e2e-mcp/contracts";
import { buildCapabilityProfile } from "../src/capability-model.ts";
import { launchAppWithRuntime } from "../src/app-lifecycle-tools.ts";
import { getLogsWithRuntime, recordScreenWithRuntime } from "../src/device-runtime.ts";
import { detectInterruptionFromSummary } from "../src/interruption-detector.ts";
import { diagnoseNetworkFailureWithMaestro } from "../src/network-failure-diagnosis.ts";
import { inspectNetworkPolicyWithMaestro } from "../src/network-policy-inspection.ts";
import { detectPageContext, resolveRuntimeFlavor } from "../src/page-context-detector.ts";
import {
  buildDefaultAppId,
  buildDefaultDeviceId,
  DEFAULT_HARNESS_CONFIG_PATH,
  loadHarnessSelection,
} from "../src/harness-config.ts";
import {
  resolveRecordScreenBackend,
  resolveRecordStopBackend,
} from "../src/platform-value-model.ts";
import { resetExecuteRunnerForTesting, setExecuteRunnerForTesting } from "../src/runtime-shared.ts";
import { tapElementWithMaestroTool } from "../src/ui-action-tools.ts";
import { getUiAuditProfile } from "../src/ui-audit-model.ts";
import { inspectUiWithMaestroTool } from "../src/ui-inspect-tool.ts";
import { buildPlatformUiDumpOutputPath } from "../src/ui-tool-shared.ts";

const sessionId = "phase0-macos-adapter";

test("macOS capability profile is honest: desktop primitives conditional, higher-order tools unsupported", () => {
  const profile = buildCapabilityProfile("macos");
  assert.equal(profile.platform, "macos");
  assert.equal(profile.runnerProfile, null);

  const byName = new Map(profile.toolCapabilities.map((tool) => [tool.toolName, tool]));
  for (const toolName of ["describe_capabilities", "doctor", "list_devices", "start_session", "end_session", "get_session_state"]) {
    assert.equal(byName.get(toolName)?.supportLevel, "full", `${toolName} should be available on macOS Phase 0`);
  }
  for (const toolName of ["inspect_ui", "tap_element", "press_key", "launch_app", "take_screenshot", "get_logs", "run_flow", "validate_flow", "record_screen", "perform_gesture"]) {
    assert.equal(byName.get(toolName)?.supportLevel, "conditional", `${toolName} should be conditional on macOS Phase 1`);
    assert.match(byName.get(toolName)?.note ?? "", /AXUIElement/);
  }
  for (const toolName of ["measure_android_performance", "measure_ios_performance", "install_app"]) {
    assert.equal(byName.get(toolName)?.supportLevel, "unsupported", `${toolName} must remain unsupported on macOS Phase 1`);
    assert.match(byName.get(toolName)?.note ?? "", /not implemented/);
  }

  for (const platform of SUPPORTED_PLATFORMS) {
    assert.equal(buildCapabilityProfile(platform).platform, platform);
  }
});

test("macOS implementation reads descriptor defaults and desktop audit profile", async () => {
  assert.equal(buildDefaultDeviceId("macos"), "macos-local");
  assert.equal(buildDefaultAppId("macos"), "macos-local");
  assert.match(buildPlatformUiDumpOutputPath({
    sessionId,
    runnerProfile: "native_macos",
    platform: "macos",
  }), /macos-native_macos\.json$/);

  const profile = getUiAuditProfile("macos");
  assert.equal(profile.formFactor, "desktop");
  assert.equal(profile.minTouchTargetPt, 28);
  assert.equal(getUiAuditProfile("ios").minTouchTargetPt, 44);
  assert.equal(getUiAuditProfile("android").minTouchTargetPt, 48);

  const selection = await loadHarnessSelection(
    process.cwd(),
    "macos",
    "native_macos",
    DEFAULT_HARNESS_CONFIG_PATH,
  );
  assert.equal(selection.appId, "macos-local");
  assert.equal(selection.runnerScript, "");
});

test("macOS execution tools fail closed without dispatching any mobile command", async () => {
  const calls: string[][] = [];
  setExecuteRunnerForTesting(async (command) => {
    calls.push(command);
    return { exitCode: 1, stdout: "", stderr: "macOS must not execute mobile commands" };
  });
  try {
    const inspect = await inspectUiWithMaestroTool({ sessionId, platform: "macos", dryRun: false });
    assert.equal(inspect.status, "failed");
    assert.equal(inspect.reasonCode, REASON_CODES.configurationError);
    assert.match(inspect.nextSuggestions.join(" "), /appId/);

    const tap = await tapElementWithMaestroTool({ sessionId, platform: "macos", text: "OK", dryRun: false });
    assert.equal(tap.status, "failed");
    assert.equal(tap.reasonCode, REASON_CODES.configurationError);

    const record = await recordScreenWithRuntime({ sessionId, platform: "macos", mode: "fixed", dryRun: false });
    assert.equal(record.status, "failed");
    assert.equal(record.reasonCode, REASON_CODES.deviceUnavailable);

    assert.equal(calls.every((command) => !/adb|simctl|devicectl|axe|wda|idb|maestro/.test(command.join(" "))), true);
  } finally {
    resetExecuteRunnerForTesting();
  }
});

test("macOS network policy tools fail closed with structured unsupportedOperation", async () => {
  const policy = await inspectNetworkPolicyWithMaestro({
    sessionId,
    platform: "macos",
    urls: ["http://example.com"],
    artifactPath: "/definitely/not/present.apk",
  });
  assert.equal(policy.status, "failed");
  assert.equal(policy.reasonCode, REASON_CODES.unsupportedOperation);
  assert.equal(policy.data.platform, "macos");
  assert.deepEqual(policy.data.findings, []);
  assert.deepEqual(policy.data.evidence, []);
  assert.match(policy.data.limitations.join(" "), /Phase 1/);

  const diagnosis = await diagnoseNetworkFailureWithMaestro({
    sessionId,
    platform: "macos",
    failedRequest: { url: "http://example.com", source: "manual" },
  });
  assert.equal(diagnosis.status, "failed");
  assert.equal(diagnosis.reasonCode, REASON_CODES.unsupportedOperation);
  assert.equal(diagnosis.data.platform, "macos");
  assert.equal(diagnosis.data.classification.reason, "unsupported_platform");
  assert.equal(diagnosis.data.confidence, "low");
  assert.match(diagnosis.nextSuggestions.join(" "), /Phase 1/);
});

test("macOS dry-run results carry native execution fields without mobile commands", async () => {
  const calls: string[][] = [];
  setExecuteRunnerForTesting(async (command) => {
    calls.push(command);
    return { exitCode: 1, stdout: "", stderr: "no mobile command may be issued" };
  });
  try {
    const inspect = await inspectUiWithMaestroTool({
      sessionId,
      platform: "macos",
      appId: "com.example.app",
      dryRun: true,
    });
    assert.equal(inspect.status, "success");
    assert.equal(inspect.data.dryRun, true);
    assert.equal(inspect.data.runnerProfile, "native_macos");
    assert.deepEqual(inspect.data.command, ["macos-ax-helper", "describe-ui", "--bundle-id", "com.example.app"]);
    assert.equal(inspect.data.exitCode, 0);
    assert.match(inspect.data.outputPath ?? "", /macos-native_macos\.json$/);

    const launch = await launchAppWithRuntime({
      sessionId,
      platform: "macos",
      appId: "com.example.app",
    });
    assert.equal(launch.data.dryRun, false);
    assert.equal(launch.data.runnerProfile, "native_macos");
    assert.equal(launch.data.appId, "com.example.app");
    assert.deepEqual(launch.data.launchCommand.slice(0, 4), ["/usr/bin/open", "-n", "-b", "com.example.app"]);
    assert.equal(launch.data.exitCode, 1);
    assert.equal(calls.every((command) => !/adb|simctl|devicectl|axe|wda|idb/.test(command.join(" "))), true);

    const logs = await getLogsWithRuntime({
      sessionId,
      platform: "macos",
      outputPath: "output/macos-logs.txt",
    });
    assert.equal(logs.status, "failed");
    assert.equal(logs.reasonCode, REASON_CODES.configurationError);
    assert.deepEqual(logs.data.command, []);

    const record = await recordScreenWithRuntime({ sessionId, platform: "macos", mode: "fixed", dryRun: true });
    assert.equal(record.data.runnerProfile, "native_macos");
    assert.equal(record.data.commands[0]?.[1], "-v");
    assert.equal(record.data.exitCode, 0);
    assert.equal(record.data.supportLevel, "partial");
    assert.equal(record.data.backend, "screencapture");
  } finally {
    resetExecuteRunnerForTesting();
  }
});

test("macOS recording backends use native screencapture instead of axe", () => {
  assert.equal(resolveRecordScreenBackend("macos"), "screencapture");
  assert.equal(resolveRecordScreenBackend("macos", true), "screencapture");
  assert.equal(resolveRecordStopBackend("macos"), "screencapture");
  assert.equal(resolveRecordScreenBackend("android"), "adb");
  assert.equal(resolveRecordScreenBackend("ios"), "simctl");
  assert.equal(resolveRecordScreenBackend("ios", true), "axe");
});

test("page context detector maps macOS to native flavor without mobile owner attribution", async () => {
  assert.equal(resolveRuntimeFlavor("macos"), "macos_native");
  assert.equal(resolveRuntimeFlavor("android"), "android_default");
  assert.equal(resolveRuntimeFlavor(undefined), "unknown");

  const result = await detectPageContext({
    platform: "macos",
    stateSummary: {
      appPhase: "ready",
      readiness: "ready",
      blockingSignals: [],
      topVisibleTexts: ["Finder"],
    },
    uiSummary: {
      totalNodes: 1,
      clickableNodes: 0,
      scrollableNodes: 0,
      nodesWithText: 1,
      nodesWithContentDesc: 0,
      sampleNodes: [
        {
          clickable: false,
          enabled: true,
          scrollable: false,
          text: "Finder",
          packageName: "com.apple.finder",
        },
      ],
    },
    appId: "com.apple.finder",
    appIdentitySource: "session",
    deviceId: "macos-local",
  });
  assert.equal(result.pageContext.runtimeFlavor, "macos_native");
  assert.equal(result.pageContext.ownerBundle, "com.apple.finder");
  assert.equal(result.pageContext.ownerPackage, undefined);
  assert.equal(result.preflightProbe, undefined);
});

test("interruption detector uses owner_bundle signal key on macOS", () => {
  const result = detectInterruptionFromSummary({
    platform: "macos",
    stateSummary: {
      appPhase: "blocked",
      readiness: "interrupted",
      blockingSignals: ["dialog_actions"],
      topVisibleTexts: ["Notification"],
    },
    uiSummary: {
      totalNodes: 1,
      clickableNodes: 0,
      scrollableNodes: 0,
      nodesWithText: 1,
      nodesWithContentDesc: 0,
      sampleNodes: [
        {
          text: "Notification",
          className: "AXAlert",
          packageName: "com.apple.springboard",
          clickable: false,
          enabled: true,
          scrollable: false,
        },
      ],
    },
  });
  assert.equal(result.classification.ownerBundle, "com.apple.springboard");
  assert.equal(result.classification.ownerPackage, undefined);
  assert.equal(result.signals.some((signal) => signal.key === "owner_bundle"), true);
  assert.equal(result.signals.some((signal) => signal.key === "owner_package"), false);
});
