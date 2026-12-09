import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { MacVisionOcrProvider } from "@mobile-e2e-mcp/adapter-vision";
import {
  buildCapabilityProfile,
  MACOS_CONDITIONAL_NOTE,
} from "../src/capability-model.ts";
import {
  guardMacosIsolatedDataRoot,
  resetMacosIsolatedDataRoot,
} from "../src/device-runtime-macos.ts";
import { resolveRepoPath } from "../src/harness-config.ts";
import { takeScreenshotWithRuntime } from "../src/device-runtime.ts";
import {
  macosDoctor,
  macosListWindows,
  resetMacosAxHelperBinaryPathForTesting,
  setMacosAxHelperBinaryPathForTesting,
} from "../src/macos-ax-helper-runtime.ts";
import { parseDesktopKeyPress, pressKeyWithMaestroTool } from "../src/ui-action-key.ts";
import { tapElementWithMaestroTool, tapWithMaestroTool } from "../src/ui-action-tools.ts";
import { auditUiSurfaceWithMaestroTool } from "../src/ui-audit-tool.ts";
import { resolveDefaultUiRunnerProfile } from "../src/platform-value-model.ts";
import { parseUiHierarchyByFormat } from "../src/ui-model.ts";
import {
  resetExecuteRunnerForTesting,
  setExecuteRunnerForTesting,
} from "../src/runtime-shared.ts";

const MOCK_HELPER = "/mock/macos-ax-helper";
const FIXTURE_BUNDLE_ID = "com.mobilee2e.macos.fixture";
const SESSION_ID = "phase1-macos-adapter";

interface MockOptions {
  windows?: unknown[];
  nodes?: unknown[];
}

function installMock(options: MockOptions = {}): string[][] {
  const calls: string[][] = [];
  setMacosAxHelperBinaryPathForTesting(MOCK_HELPER);
  setExecuteRunnerForTesting(async (command) => {
    calls.push(command);
    if (command[0] !== MOCK_HELPER) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    const subcommand = command[1];
    const payload: unknown = (() => {
      switch (subcommand) {
        case "doctor":
          return { axTrusted: true, screenCaptureTrusted: true, guiSession: true, macosVersion: "mock" };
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
          return options.nodes ?? [];
        case "ax-action":
          return { performed: true, fallbackRecommended: false };
        case "click":
          return { performed: true, clickCount: 1, button: "left" };
        case "press-key":
          return { performed: true, key: "r", repeat: 1 };
        case "type-text":
          return { performed: true, utf16Length: 1 };
        case "scroll":
          return { performed: true, dx: 0, dy: 400 };
        case "terminate":
          return { terminatedCount: 1, requestedCount: 1 };
        default:
          return { errorCode: "INVALID_ARGUMENT", message: `mock: unknown ${subcommand}` };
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

test("press_key parses canonical combos and rejects unknown keys", () => {
  assert.deepEqual(parseDesktopKeyPress({ combo: "cmd+shift+r" }), {
    ok: true,
    value: { key: "r", modifiers: ["cmd", "shift"], repeat: 1 },
  });
  assert.deepEqual(parseDesktopKeyPress({ combo: "cmd++" }), {
    ok: true,
    value: { key: "+", modifiers: ["cmd"], repeat: 1 },
  });
  assert.deepEqual(parseDesktopKeyPress({ combo: "cmd+-" }), {
    ok: true,
    value: { key: "-", modifiers: ["cmd"], repeat: 1 },
  });
  assert.deepEqual(parseDesktopKeyPress({ key: "space" }), {
    ok: true,
    value: { key: "space", modifiers: [], repeat: 1 },
  });
  assert.equal(parseDesktopKeyPress({ key: "not-a-key" }).ok, false);
  assert.equal(parseDesktopKeyPress({ combo: "hyper+r" }).ok, false);
  assert.equal(parseDesktopKeyPress({ key: "r", repeat: 21 }).ok, false);
});

test("press_key fails closed on Android and iOS without dispatching commands", async () => {
  const calls = installMock();
  try {
    for (const platform of ["android", "ios"] as const) {
      const result = await pressKeyWithMaestroTool({
        sessionId: SESSION_ID,
        platform,
        combo: "cmd+shift+r",
      });
      assert.equal(result.status, "failed");
      assert.equal(result.reasonCode, REASON_CODES.unsupportedOperation);
      assert.equal(result.data.key, "r");
      assert.deepEqual(result.data.modifiers, ["cmd", "shift"]);
    }
    assert.deepEqual(calls, []);
  } finally {
    uninstallMock();
  }
});

test("press_key dispatches native helper on macOS with focus guard", async () => {
  const calls = installMock();
  try {
    const result = await pressKeyWithMaestroTool({
      sessionId: SESSION_ID,
      platform: "macos",
      appId: FIXTURE_BUNDLE_ID,
      combo: "cmd+shift+r",
      repeat: 2,
    });
    assert.equal(result.status, "success");
    assert.equal(result.data.runnerProfile, "native_macos");
    assert.equal(result.data.repeat, 2);
    assert.deepEqual(result.data.command.slice(0, 8), [
      MOCK_HELPER, "press-key", "--bundle-id", FIXTURE_BUNDLE_ID,
      "--key", "r", "--modifiers", "cmd,shift",
    ]);
    assert.equal(calls.some((command) => /adb|simctl|devicectl|axe|wda|idb/.test(command.join(" "))), false);
  } finally {
    uninstallMock();
  }
});

test("reset_app_state red line rejects real user paths and only clears sandbox roots", async () => {
  const home = os.homedir();
  const repoRoot = resolveRepoPath();
  for (const root of [
    undefined,
    "/",
    "/Users",
    "/Applications",
    "/System",
    "/Library",
    "/tmp",
    "/private/tmp",
    "/private/var/folders",
    os.tmpdir(),
    home,
    path.join(home, "Library", "Containers"),
    path.join(home, "Library", "Containers", "com.example.desktopapp", ".e2e-sandbox"),
    path.join(home, "Documents"),
    path.join(home, "Desktop"),
    path.join(home, "Downloads"),
  ]) {
    const guard = guardMacosIsolatedDataRoot(process.cwd(), "clear_data", root);
    assert.equal(guard.allowed, false, `must reject ${String(root)}`);
    assert.equal(guard.allowed === false && guard.reasonCode, "policyDenied");
  }
  for (const root of [
    path.join(repoRoot, ".tmp", "case-1"),
    path.join(home, "Developer", "SampleApp", ".e2e-sandbox"),
    path.join(os.tmpdir(), "m2e-phase1-allowed"),
  ]) {
    const guard = guardMacosIsolatedDataRoot(repoRoot, "clear_data", root);
    assert.equal(guard.allowed, true, `must allow ${root}`);
  }

  const reinstall = guardMacosIsolatedDataRoot(process.cwd(), "uninstall_reinstall", path.join(os.tmpdir(), "safe"));
  assert.equal(reinstall.allowed, false);
  assert.equal(reinstall.allowed === false && reinstall.reasonCode, "unsupportedOperation");

  const root = path.join(await mkdtemp(path.join(os.tmpdir(), "m2e-phase1-")), ".e2e-sandbox");
  await mkdir(root, { recursive: true });
  const marker = path.join(root, "stale.txt");
  await writeFile(marker, "stale", "utf8");
  const outcome = await resetMacosIsolatedDataRoot(root, false);
  assert.equal(outcome.exitCode, 0);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(root), true);
  await resetMacosIsolatedDataRoot(root, false);
});

test("reset_app_state guard rejects tmpdir symlink escaping into a protected root", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "m2e-phase1-symlink-"));
  const protectedRoot = path.join(os.homedir(), "Documents");
  const escapeLink = path.join(base, "escape-link");
  const danglingLink = path.join(base, "dangling-protected-link");
  const safeTarget = path.join(base, "real-sandbox");
  const safeLink = path.join(base, "safe-link");
  try {
    await mkdir(safeTarget, { recursive: true });
    await symlink(protectedRoot, escapeLink, "dir");
    await symlink(path.join(protectedRoot, "nonexistent-e2e-dangling-target"), danglingLink, "dir");
    await symlink(safeTarget, safeLink, "dir");

    const escaped = guardMacosIsolatedDataRoot(process.cwd(), "clear_data", escapeLink);
    assert.equal(escaped.allowed, false, "symlink into a protected user root must be rejected");
    assert.equal(escaped.allowed === false && escaped.reasonCode, "policyDenied");

    const escapedSubpath = guardMacosIsolatedDataRoot(
      process.cwd(),
      "clear_data",
      path.join(escapeLink, "nested-data"),
    );
    assert.equal(escapedSubpath.allowed, false, "symlink subpath into a protected user root must be rejected");
    assert.equal(escapedSubpath.allowed === false && escapedSubpath.reasonCode, "policyDenied");

    const dangling = guardMacosIsolatedDataRoot(resolveRepoPath(), "clear_data", danglingLink);
    assert.equal(dangling.allowed, false, "dangling symlink into a protected user root must be rejected");
    assert.equal(dangling.allowed === false && dangling.reasonCode, "policyDenied");

    const safe = guardMacosIsolatedDataRoot(process.cwd(), "clear_data", safeLink);
    assert.equal(safe.allowed, true, "symlink resolving inside an ephemeral sandbox stays allowed");
  } finally {
    await unlink(escapeLink).catch(() => undefined);
    await unlink(danglingLink).catch(() => undefined);
    await unlink(safeLink).catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  }
});

test("tap with desktop button/modifiers fails closed on mobile and builds native args on macOS", async () => {
  const calls = installMock();
  try {
    for (const platform of ["android", "ios"] as const) {
      const result = await tapWithMaestroTool({
        sessionId: SESSION_ID,
        platform,
        x: 10,
        y: 20,
        button: "right",
      });
      assert.equal(result.status, "failed");
      assert.equal(result.reasonCode, REASON_CODES.unsupportedOperation);
    }
    const macos = await tapWithMaestroTool({
      sessionId: SESSION_ID,
      platform: "macos",
      appId: FIXTURE_BUNDLE_ID,
      x: 120,
      y: 240,
      button: "right",
      clickCount: 2,
      modifiers: ["cmd", "shift"],
    });
    assert.equal(macos.status, "success");
    assert.equal(macos.data.runnerProfile, "native_macos");
    assert.deepEqual(macos.data.command, [
      MOCK_HELPER, "click", "--bundle-id", FIXTURE_BUNDLE_ID,
      "--x", "120", "--y", "240", "--button", "right", "--count", "2", "--modifiers", "cmd,shift",
    ]);
  } finally {
    uninstallMock();
  }
});

test("apple_ax_json parses desktop roles and explicit boolean flags", () => {
  const nodes = parseUiHierarchyByFormat("apple_ax_json", JSON.stringify([
    {
      type: "MenuItem",
      title: "Open",
      clickable: false,
      enabled: true,
      frame: { x: 1, y: 2, width: 30, height: 12 },
    },
    {
      type: "PopUpButton",
      title: "Format",
      custom_actions: ["AXShowMenu"],
      children: [
        { type: "Table", title: "Rows", scrollable: false },
        { type: "Outline", title: "Tree", scrollable: true },
      ],
    },
  ]));
  assert.equal(nodes.length, 4);
  assert.equal(nodes[0]?.clickable, false);
  assert.equal(nodes[1]?.clickable, true);
  assert.equal(nodes[2]?.scrollable, false);
  assert.equal(nodes[3]?.scrollable, true);
});

test("tap_element reuses one describe-ui capture; audit dry-run previews native command", async () => {
  const calls = installMock({
    nodes: [{
      type: "Button",
      title: "Review Mode",
      clickable: true,
      frame: { x: 10, y: 20, width: 100, height: 30 },
      axPath: "w0/0",
    }],
  });
  try {
    const tap = await tapElementWithMaestroTool({
      sessionId: SESSION_ID,
      platform: "macos",
      appId: FIXTURE_BUNDLE_ID,
      text: "Review Mode",
    });
    assert.equal(tap.status, "success");
    assert.equal(calls.filter((command) => command[1] === "describe-ui").length, 1);

    const audit = await auditUiSurfaceWithMaestroTool({
      sessionId: SESSION_ID,
      platform: "macos",
      appId: FIXTURE_BUNDLE_ID,
      dryRun: true,
    });
    assert.equal(audit.data.dryRun, true);
    assert.match(audit.data.command.join(" "), /describe-ui/);
  } finally {
    uninstallMock();
  }
});

test("UI runner profile default is exhaustive and macOS-native", () => {
  assert.equal(resolveDefaultUiRunnerProfile("macos"), "native_macos");
  assert.equal(resolveDefaultUiRunnerProfile("android"), "phase1");
  assert.equal(resolveDefaultUiRunnerProfile("ios"), "phase1");
});

test("Swift helper source uses system key codes and safe scalar handling", async () => {
  const source = await readFile(
    path.resolve(resolveRepoPath(), "packages/adapter-maestro/runner/macos-ax-helper/main.swift"),
    "utf8",
  );
  assert.equal(source.includes("UInt16(kVK_ANSI_I)"), true);
  assert.equal(source.includes("UInt16(kVK_ForwardDelete)"), true);
  assert.equal(source.includes("UInt16(kVK_ANSI_Grave)"), true);
  assert.equal(source.includes('"i": 18'), false);
  assert.equal(source.includes("axScalarString"), true);
  assert.equal(source.includes("activateAndRequireFrontmost"), true);
  assert.equal(source.includes("as! AXValue"), false);
});

test("window screenshot builds screencapture -x -o -l and fails closed without a window", async () => {
  let calls = installMock();
  try {
    const screenshot = await takeScreenshotWithRuntime({
      sessionId: SESSION_ID,
      platform: "macos",
      appId: FIXTURE_BUNDLE_ID,
      outputPath: "output/evidence/screenshots/phase1-window.png",
    });
    assert.equal(screenshot.status, "success");
    const screencapture = calls.find((command) => command[0] === "/usr/sbin/screencapture");
    assert.deepEqual(screencapture?.slice(0, 5), [
      "/usr/sbin/screencapture", "-x", "-o", "-l", "42",
    ]);
    assert.equal(calls.some((command) => /adb|simctl|devicectl|axe|wda|idb/.test(command.join(" "))), false);
  } finally {
    uninstallMock();
  }

  calls = installMock({ windows: [] });
  try {
    const screenshot = await takeScreenshotWithRuntime({
      sessionId: SESSION_ID,
      platform: "macos",
      appId: FIXTURE_BUNDLE_ID,
    });
    assert.equal(screenshot.status, "failed");
    assert.equal(screenshot.reasonCode, REASON_CODES.noMatch);
    assert.equal(calls.some((command) => command[0] === "/usr/sbin/screencapture"), false);
  } finally {
    uninstallMock();
  }
});

test("capability matrix promotes only Phase 1 desktop primitives", () => {
  const profile = buildCapabilityProfile("macos", "native_macos");
  const byName = new Map(profile.toolCapabilities.map((tool) => [tool.toolName, tool]));
  for (const toolName of ["press_key", "tap", "inspect_ui", "take_screenshot", "get_logs", "reset_app_state"]) {
    assert.equal(byName.get(toolName)?.supportLevel, "conditional");
    assert.equal(byName.get(toolName)?.condition, MACOS_CONDITIONAL_NOTE);
  }
  for (const toolName of [
    "install_app", "collect_diagnostics", "probe_network_readiness", "record_task_flow", "execute_intent",
  ]) {
    assert.equal(byName.get(toolName)?.supportLevel, "unsupported", `${toolName} must fail closed on macOS`);
    assert.match(byName.get(toolName)?.note ?? "", /not implemented/);
  }
  assert.equal(
    buildCapabilityProfile("android").toolCapabilities.find((tool) => tool.toolName === "press_key")?.supportLevel,
    "unsupported",
  );
});

test(
  "Darwin: compile helper and fixture, verify doctor, and conditionally run native E2E loop",
  { timeout: 180_000 },
  async (t) => {
    if (process.platform !== "darwin") {
      t.skip("native Swift compilation requires Darwin");
      return;
    }
    uninstallMock();
    const repoRoot = resolveRepoPath();
    const helperBinary = await (await import("../src/macos-ax-helper-runtime.ts")).resolveMacosAxHelperBinary(repoRoot);
    assert.equal(existsSync(helperBinary), true);

    const fixtureRoot = path.resolve(repoRoot, ".cache/macos-fixture-app");
    const appPath = path.join(fixtureRoot, "MacosFixtureApp.app");
    const executable = path.join(appPath, "Contents", "MacOS", "MacosFixtureApp");
    await mkdir(path.dirname(executable), { recursive: true });
    execFileSync("cp", [
      path.resolve(repoRoot, "packages/adapter-maestro/test/fixtures/macos-fixture-app/Info.plist"),
      path.join(appPath, "Contents", "Info.plist"),
    ]);
    execFileSync("xcrun", [
      "swiftc", "-O", "-o", executable,
      path.resolve(repoRoot, "packages/adapter-maestro/test/fixtures/macos-fixture-app/main.swift"),
    ], { timeout: 120_000 });
    assert.equal(existsSync(executable), true);

    const doctor = await macosDoctor(repoRoot);
    assert.equal(typeof doctor.data.axTrusted, "boolean");
    assert.equal(typeof doctor.data.screenCaptureTrusted, "boolean");
    assert.equal(typeof doctor.data.guiSession, "boolean");
    assert.equal(doctor.data.macosVersion.length > 0, true);

    if (!doctor.data.guiSession) {
      t.skip("No active GUI session; desktop lifecycle cannot be exercised headlessly");
      return;
    }

    const { launchAppWithRuntime } = await import("../src/app-lifecycle-tools.ts");
    const { inspectUiWithMaestroTool } = await import("../src/ui-inspect-tool.ts");
    const { tapElementWithMaestroTool } = await import("../src/ui-action-tools.ts");
    const { pressKeyWithMaestroTool } = await import("../src/ui-action-key.ts");
    const { waitForUiWithMaestroTool } = await import("../src/ui-wait-tool.ts");
    const { terminateAppWithRuntime } = await import("../src/device-runtime.ts");

    try {
      // Lifecycle/list-windows do not require TCC Accessibility: always exercise them on Darwin.
      const launch = await launchAppWithRuntime({
        sessionId: SESSION_ID,
        platform: "macos",
        appId: FIXTURE_BUNDLE_ID,
        appBundlePath: appPath,
        launchEnv: { E2E_SANDBOX_MODE: "isolated" },
        terminateRunning: true,
      });
      assert.equal(launch.status === "success" || launch.status === "partial", true);

      const windows = await macosListWindows(repoRoot, FIXTURE_BUNDLE_ID);
      assert.equal(windows.data.running, true);
      assert.equal(windows.data.windows.length >= 1, true);

      if (!doctor.data.axTrusted) {
        t.skip("TCC Accessibility not granted; AX/CGEvent interaction subtest skipped after live launch/list-windows/terminate verification");
        return;
      }

      const inspect = await inspectUiWithMaestroTool({
        sessionId: SESSION_ID,
        platform: "macos",
        appId: FIXTURE_BUNDLE_ID,
      });
      assert.equal(inspect.status, "success");

      const tap = await tapElementWithMaestroTool({
        sessionId: SESSION_ID,
        platform: "macos",
        appId: FIXTURE_BUNDLE_ID,
        text: "Review Mode",
      });
      if (
        tap.status !== "success" &&
        tap.status !== "partial" &&
        (tap.nextSuggestions ?? []).join(" ").includes("frontmost")
      ) {
        // Focus guard correctly refuses desktop input when the fixture cannot
        // become frontmost (background/agent hosts); skip live input asserts.
        t.skip("Fixture window is not frontmost; live desktop-input subtest skipped (focus guard refuses input)");
        return;
      }
      assert.equal(tap.status === "success" || tap.status === "partial", true);

      const press = await pressKeyWithMaestroTool({
        sessionId: SESSION_ID,
        platform: "macos",
        appId: FIXTURE_BUNDLE_ID,
        combo: "cmd+shift+r",
      });
      assert.equal(press.status, "success");

      const wait = await waitForUiWithMaestroTool({
        sessionId: SESSION_ID,
        platform: "macos",
        appId: FIXTURE_BUNDLE_ID,
        text: "REVIEW_STAGE_ACTIVE",
        timeoutMs: 5000,
      });
      assert.equal(wait.status === "success" || wait.status === "partial", true);

      const screenshot = await takeScreenshotWithRuntime({
        sessionId: SESSION_ID,
        platform: "macos",
        appId: FIXTURE_BUNDLE_ID,
      });
      assert.equal(screenshot.status === "success" || screenshot.status === "partial", true);

      if (doctor.data.screenCaptureTrusted && screenshot.status === "success") {
        const ocr = await new MacVisionOcrProvider().extractTextRegions({
          screenshotPath: path.resolve(repoRoot, screenshot.data.outputPath),
          platform: "macos",
        });
        assert.equal(
          ocr.blocks.some((block) => block.text.includes("INK_OVERLAY_READY")),
          true,
          `OCR should see INK_OVERLAY_READY; saw ${ocr.blocks.map((block) => block.text).join(", ")}`,
        );
      }
    } finally {
      const terminate = await terminateAppWithRuntime({
        sessionId: SESSION_ID,
        platform: "macos",
        appId: FIXTURE_BUNDLE_ID,
      });
      assert.equal(terminate.status, "success");
      assert.equal(
        (terminate.data.terminatedCount ?? 0) >= 1,
        true,
        "fixture window must not be left on the desktop",
      );
    }
  },
);
