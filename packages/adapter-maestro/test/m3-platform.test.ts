import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { InspectUiNode, ToolResult } from "@mobile-e2e-mcp/contracts";
import {
  collectMacosDiagnosticReports,
  resolveIsolatedSandboxDir,
} from "../src/device-runtime-macos.ts";
import { isAxeHidQuarantinedError, axeHidQuarantineRecoveryHint, withAxeHidQuarantineFields } from "../src/ios-axe-input.ts";
import {
  acquireMacHostLock,
  inspectMacHostLock,
  releaseMacHostLock,
  withMacHostLock,
} from "../src/macos-host-lock.ts";
import { resetMacosAxHelperBinaryPathForTesting, setMacosAxHelperBinaryPathForTesting } from "../src/macos-ax-helper-runtime.ts";
import { resetExecuteRunnerForTesting, setExecuteRunnerForTesting } from "../src/runtime-shared.ts";
import { runMacosTapElement } from "../src/ui-action-macos.ts";
import {
  auditUiNodes,
  buildUiAuditNextSuggestions,
} from "../src/ui-audit-model.ts";
import {
  detectWrappedChips,
  resolveWindowAwareAuditScreenBounds,
} from "../src/ui-audit-geometry.ts";
import { filterCompactInspectNodes } from "../src/ui-model.ts";

function node(overrides: Partial<InspectUiNode>): InspectUiNode {
  return {
    clickable: false,
    enabled: true,
    scrollable: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Area 1: Geometry 2.0 wrapped chips + window-aware macOS bounds
// ---------------------------------------------------------------------------

test("detectWrappedChips flags wrapped-height chips and gates width_exceeded behind flagOversizedWidth", () => {
  const nodes: InspectUiNode[] = [
    node({ className: "Button", contentDesc: "template-chip", clickable: true, bounds: "[20,20][180,80]" }),
    node({ className: "Button", contentDesc: "grade-pill", clickable: true, bounds: "[20,100][320,132]" }),
    node({ className: "Button", contentDesc: "Short tag", clickable: true, bounds: "[20,140][120,172]" }),
    node({ className: "StaticText", contentDesc: "A very long ordinary label line", bounds: "[20,180][420,240]" }),
    node({ className: "Group", contentDesc: "template container", clickable: false, bounds: "[20,260][200,340]" }),
  ];
  // Default: wide single-line button (w=300,h=32) and non-chip static/group nodes do not flag.
  const defaults = detectWrappedChips(nodes);
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0]?.reason, "wrapped_height");
  assert.equal(defaults[0]?.keyword, "template");

  const flagged = detectWrappedChips(nodes, { flagOversizedWidth: true });
  assert.equal(flagged.length, 2);
  assert.equal(flagged[1]?.reason, "width_exceeded");
  assert.equal(flagged[1]?.keyword, "grade");

  const custom = detectWrappedChips(
    [node({ className: "Button", contentDesc: "special-badge", clickable: true, bounds: "[0,0][100,60]" })],
    { chipKeywords: ["badge"], maxChipHeightPt: 44 },
  );
  assert.equal(custom.length, 1);
  assert.equal(custom[0]?.keyword, "badge");
});

test("macOS audit on a shifted Window flags protruding children but not inside children", () => {
  const inside = auditUiNodes(
    [
      node({ className: "Window", contentDesc: "Main", depth: 0, bounds: "[1920,120][3200,920]" }),
      node({ className: "Button", contentDesc: "Close", clickable: true, bounds: "[1940,140][2030,180]", depth: 1 }),
    ],
    { platform: "macos", surfaceName: "shifted-inside" },
  );
  assert.equal(inside.edgeClipping.length, 0);

  const protruding = auditUiNodes(
    [
      node({ className: "Window", contentDesc: "Main", depth: 0, bounds: "[1920,120][3200,920]" }),
      node({ className: "Button", contentDesc: "Close", clickable: true, bounds: "[1900,140][1960,180]", depth: 1 }),
    ],
    { platform: "macos", surfaceName: "shifted-protruding" },
  );
  assert.equal(protruding.edgeClipping.length, 1);
});

test("auditUiNodes includes wrappedChips only when checkWrappedChips is enabled", () => {
  const nodes: InspectUiNode[] = [
    node({ className: "Application", contentDesc: "Demo", depth: 0, bounds: "[0,0][500,800]" }),
    node({ className: "Button", contentDesc: "template-chip", clickable: true, bounds: "[20,20][180,84]" }),
  ];
  const off = auditUiNodes(nodes, { platform: "ios", screenWidth: 500, screenHeight: 800 });
  assert.equal(off.wrappedChips, undefined);
  assert.equal(off.issueCounts.wrappedChips, undefined);

  const on = auditUiNodes(nodes, {
    platform: "ios",
    screenWidth: 500,
    screenHeight: 800,
    checkWrappedChips: true,
  });
  assert.equal(on.wrappedChips?.length, 1);
  assert.equal(on.issueCounts.wrappedChips, 1);
  assert.equal(on.issueCounts.total, on.issueCounts.edgeClipping + on.issueCounts.siblingOverlaps + on.issueCounts.smallTargets + on.issueCounts.missingA11yId + on.issueCounts.duplicateA11yIds + on.issueCounts.rawI18nKeys + on.issueCounts.zeroSize + (on.issueCounts.wrappedChips ?? 0));
  assert.ok(buildUiAuditNextSuggestions(on).some((s) => s.includes("chip")));
});

test("resolveWindowAwareAuditScreenBounds anchors at the window origin on offset displays", () => {
  const nodes: InspectUiNode[] = [
    node({ className: "Window", contentDesc: "Main", depth: 0, bounds: "[1920,120][3840,1200]" }),
    node({ className: "Button", contentDesc: "Close", clickable: true, bounds: "[1940,140][2030,180]" }),
  ];
  const rect = resolveWindowAwareAuditScreenBounds(nodes, { width: 1920, height: 1080 });
  assert.equal(rect.left, 1920);
  assert.equal(rect.top, 120);
  assert.equal(rect.right, 3840);

  // macOS audit on a secondary display must not false-flag edge clipping.
  const report = auditUiNodes(nodes, { platform: "macos", screenWidth: 1920, screenHeight: 1080 });
  assert.equal(report.edgeClipping.length, 0);

  // iOS keeps the legacy 0-origin rect.
  const iosRect = resolveWindowAwareAuditScreenBounds(
    [node({ className: "Button", bounds: "[10,10][110,60]" })],
    { width: 400, height: 800 },
  );
  assert.equal(iosRect.left, 10);
});

// ---------------------------------------------------------------------------
// Area 2: unified CompactUiNode + macOS tap_element CGEvent fallback
// ---------------------------------------------------------------------------

test("filterCompactInspectNodes emits unified fields across platform node shapes", () => {
  const nodes: InspectUiNode[] = [
    node({ className: "android.widget.Button", resourceId: "com.example:id/save", text: "Save", clickable: true, bounds: "[10,20][110,70]", depth: 2 }),
    node({ className: "Button", contentDesc: "Review Mode", clickable: true, enabled: false, bounds: "[30,90][180,130]", depth: 1, axPath: "w0/0" } as InspectUiNode),
    node({ className: "StaticText", text: "Title", clickable: false, bounds: "[0,0][400,40]", depth: 1 }),
  ];
  const compact = filterCompactInspectNodes(nodes);
  assert.equal(compact.length, 3);
  assert.equal(compact[0]?.id, "com.example:id/save");
  assert.equal(compact[0]?.label, "Save");
  assert.equal(compact[0]?.role, "android.widget.Button");
  assert.equal(compact[0]?.enabled, true);
  assert.equal(compact[0]?.clickable, true);
  assert.deepEqual(compact[0]?.frame, { x: 10, y: 20, width: 100, height: 50 });
  assert.equal(compact[0]?.bounds, "[10,20][110,70]");

  assert.equal(compact[1]?.id, "w0/0");
  assert.equal(compact[1]?.enabled, false);
  assert.equal(compact[1]?.clickable, true);

  assert.equal(compact[2]?.label, "Title");
  assert.equal(compact[2]?.clickable, false);
  assert.ok(compact[2]?.id, "nodes without resourceId still get a stable id");
});

const MOCK_HELPER = "/mock/macos-ax-helper-m3";

function installMacosMock(axActionResult: { performed: boolean; fallbackRecommended: boolean }) {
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
        case "list-windows":
          return { running: true, pid: 123, frontmost: true, windows: [{ windowId: 42, title: "Fixture", frame: { x: 0, y: 0, width: 800, height: 600 }, layer: 0, backingScaleFactor: 2, isMain: true }] };
        case "describe-ui":
          return [{
            type: "Button",
            title: "Review Mode",
            clickable: true,
            enabled: true,
            frame: { x: 100, y: 200, width: 120, height: 44 },
            axPath: "w0/0",
          }];
        case "ax-action":
          return axActionResult;
        case "click":
          return { performed: true, fallbackRecommended: false };
        default:
          return { errorCode: "INVALID_ARGUMENT", message: `mock: unknown ${subcommand}` };
      }
    })();
    return { exitCode: 0, stdout: JSON.stringify(payload), stderr: "" };
  });
  return calls;
}

function uninstallMacosMock(): void {
  resetExecuteRunnerForTesting();
  resetMacosAxHelperBinaryPathForTesting();
}

test("macOS tap_element falls back to CGEvent click with explicit metadata when AXPress does not perform", async () => {
  const calls = installMacosMock({ performed: false, fallbackRecommended: true });
  try {
    const result = await runMacosTapElement(
      {
        sessionId: "m3-tap-fallback",
        platform: "macos",
        appId: "com.mobilee2e.macos.fixture",
        text: "Review Mode",
      },
      Date.now(),
    );
    assert.equal(result.status, "success", JSON.stringify(result.nextSuggestions));
    assert.equal(result.data.fallbackUsed, true);
    assert.equal(result.data.fallbackStrategy, "cg_event_click");
    assert.equal(result.data.fallbackReason, "ax_action_fallback_recommended");
    assert.equal(calls.some((command) => command[1] === "click"), true, "CGEvent click must be dispatched");
  } finally {
    uninstallMacosMock();
  }
});

test("macOS tap_element reports fallbackUsed=false when AXPress performs", async () => {
  installMacosMock({ performed: true, fallbackRecommended: false });
  try {
    const result = await runMacosTapElement(
      {
        sessionId: "m3-tap-ax",
        platform: "macos",
        appId: "com.mobilee2e.macos.fixture",
        text: "Review Mode",
      },
      Date.now(),
    );
    assert.equal(result.status, "success");
    assert.equal(result.data.fallbackUsed, false);
  } finally {
    uninstallMacosMock();
  }
});

// ---------------------------------------------------------------------------
// Area 3: AXe HID quarantine structured semantics
// ---------------------------------------------------------------------------

test("isAxeHidQuarantinedError detects DTUHID barrier and quarantined-stream failures", () => {
  assert.equal(isAxeHidQuarantinedError("DTUHID initial guest barrier timed out"), true);
  assert.equal(isAxeHidQuarantinedError(new Error("axe failed: quarantined stream")), true);
  assert.equal(
    isAxeHidQuarantinedError({ stderr: "DTUHID initial guest barrier timed out after 5s", stdout: "" }),
    true,
  );
  assert.equal(isAxeHidQuarantinedError({ message: "Input stopped" }), false);
  assert.equal(isAxeHidQuarantinedError("some other failure"), false);
  assert.equal(isAxeHidQuarantinedError(undefined), false);
  assert.equal(isAxeHidQuarantinedError(null), false);
  assert.match(axeHidQuarantineRecoveryHint("ABC-123"), /simctl shutdown ABC-123 && xcrun simctl boot ABC-123/);
});

test("withAxeHidQuarantineFields elevates only failed quarantine results", () => {
  const failed: ToolResult<{ stderr?: string }> = {
    status: "failed",
    reasonCode: "ACTION_TAP_FAILED" as ToolResult<unknown>["reasonCode"],
    sessionId: "s1",
    durationMs: 1,
    attempts: 1,
    artifacts: [],
    data: { stderr: "DTUHID initial guest barrier timed out" },
    nextSuggestions: [],
  };
  const elevated = withAxeHidQuarantineFields(failed, "UDID-1");
  assert.equal(elevated.quarantined, true);
  assert.match(elevated.recoveryHint ?? "", /simctl shutdown UDID-1/);

  const ok = withAxeHidQuarantineFields({ ...failed, status: "success" as const }, "UDID-1");
  assert.equal(ok.quarantined, undefined);

  const plain = withAxeHidQuarantineFields({ ...failed, data: {} }, "UDID-1");
  assert.equal(plain.quarantined, undefined);
});

// ---------------------------------------------------------------------------
// Area 4: vendor-neutral desktop host safety + native crash gate
// ---------------------------------------------------------------------------

test("resolveIsolatedSandboxDir rejects escaping runIds and symlink escapes", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "m2e-m3-sandbox-"));
  const protectedTarget = path.join(os.homedir(), "Documents");
  const escapeLink = path.join(base, "escape-link");
  try {
    const resolved = resolveIsolatedSandboxDir(base, "run-1");
    assert.equal(resolved.startsWith(base) || resolved.includes("m2e-m3-sandbox-"), true);

    assert.throws(() => resolveIsolatedSandboxDir(base, "../escape"), /single non-empty path segment/);
    assert.throws(() => resolveIsolatedSandboxDir(base, ""), /single non-empty path segment/);
    assert.throws(() => resolveIsolatedSandboxDir(base, "a/b"), /single non-empty path segment/);

    await symlink(protectedTarget, escapeLink, "dir");
    assert.throws(() => resolveIsolatedSandboxDir(base, "escape-link"), /protected|escapes base directory/);
  } finally {
    await unlink(escapeLink).catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  }
});

test("macOS host lock: acquire/inspect/release, contention, stale reclaim, and withMacHostLock", async () => {
  const lockDir = await mkdtemp(path.join(os.tmpdir(), "m2e-m3-hostlock-"));
  try {
    const before = await inspectMacHostLock(lockDir);
    assert.equal(before.locked, false);

    const handle = await acquireMacHostLock({ lockDir });
    const during = await inspectMacHostLock(lockDir);
    assert.equal(during.locked, true);
    assert.equal(during.pid, process.pid);
    assert.equal(during.stale, false);

    await assert.rejects(
      () => acquireMacHostLock({ lockDir }),
      /host lock is held/,
    );

    assert.equal(await releaseMacHostLock(handle), true);
    assert.equal((await inspectMacHostLock(lockDir)).locked, false);
    assert.equal(await releaseMacHostLock(handle), false, "second release is a no-op");

    const value = await withMacHostLock(async () => {
      assert.equal((await inspectMacHostLock(lockDir)).locked, true);
      return 42;
    }, { lockDir });
    assert.equal(value, 42);
    assert.equal((await inspectMacHostLock(lockDir)).locked, false);

    await assert.rejects(
      () => withMacHostLock(async () => { throw new Error("boom"); }, { lockDir }),
      /boom/,
    );
    assert.equal((await inspectMacHostLock(lockDir)).locked, false, "lock releases even on throw");

    // Stale reclaim: plant a lock record owned by a dead pid.
    const stalePath = path.join(lockDir, ".macos-host.lock");
    await writeFile(stalePath, JSON.stringify({ pid: 999_999_999, token: "dead", acquiredAt: new Date().toISOString() }), "utf8");
    assert.equal((await inspectMacHostLock(lockDir)).stale, true);
    const reclaimed = await acquireMacHostLock({ lockDir });
    assert.equal(reclaimed.pid, process.pid);
    await releaseMacHostLock(reclaimed);
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
});

test("collectMacosDiagnosticReports scans only matching recent .ips/.crash reports read-only", async () => {
  const crashDir = await mkdtemp(path.join(os.tmpdir(), "m2e-m3-crash-"));
  try {
    await mkdir(crashDir, { recursive: true });
    const now = new Date();
    const recent = path.join(crashDir, "FixtureApp-2026.ips");
    const otherApp = path.join(crashDir, "OtherApp-2026.crash");
    const oldReport = path.join(crashDir, "FixtureApp-old.ips");
    await writeFile(recent, "{}", "utf8");
    await writeFile(otherApp, "{}", "utf8");
    await writeFile(oldReport, "{}", "utf8");
    const oldDate = new Date(now.getTime() - 1000 * 60 * 60 * 24 * 30);
    await utimes(oldReport, oldDate, oldDate);

    const all = await collectMacosDiagnosticReports({ appName: "FixtureApp", crashDir });
    assert.deepEqual(all.map((r) => r.name).sort(), ["FixtureApp-2026.ips", "FixtureApp-old.ips"]);

    const recentOnly = await collectMacosDiagnosticReports({ appName: "FixtureApp", sinceMs: 60_000, crashDir });
    assert.deepEqual(recentOnly.map((r) => r.name), ["FixtureApp-2026.ips"]);

    const missing = await collectMacosDiagnosticReports({
      appName: "FixtureApp",
      crashDir: path.join(crashDir, "does-not-exist"),
    });
    assert.deepEqual(missing, []);
  } finally {
    await rm(crashDir, { recursive: true, force: true });
  }
});

test("buildOcrHostSupportSummary reports providers honestly for the current host", async () => {
  const { buildOcrHostSupportSummary, resolveTesseractCliPath } = await import("../src/toolchain-runtime.ts");
  const summary = buildOcrHostSupportSummary();
  assert.equal(typeof summary.supported, "boolean");
  assert.equal(typeof summary.tesseractAvailable, "boolean");
  assert.equal(summary.tesseractAvailable, Boolean(resolveTesseractCliPath()));
  if (process.platform === "darwin") {
    assert.equal(summary.supported, true);
    assert.ok(summary.configuredProviders.includes("mac-vision"));
  }
  if (summary.tesseractAvailable) {
    assert.ok(summary.configuredProviders.includes("tesseract-cli"));
  }
  if (!summary.supported) {
    assert.equal(summary.defaultProvider, undefined);
    assert.deepEqual(summary.configuredProviders, []);
  }
});

test("macHostLock corrupt and empty lock files inspect as stale and are reclaimed by acquire", async () => {
  const lockDir = await mkdtemp(path.join(os.tmpdir(), "m2e-m51-lock-corrupt-"));
  const lockPath = path.join(lockDir, ".macos-host.lock");
  try {
    for (const corruptContent of ["", "   ", "{not-json", '{"pid":"nope"}']) {
      await writeFile(lockPath, corruptContent, "utf8");
      const status = await inspectMacHostLock(lockDir);
      assert.equal(status.locked, false, JSON.stringify(corruptContent));
      assert.equal(status.stale, true, JSON.stringify(corruptContent));

      const handle = await acquireMacHostLock({ lockDir, timeoutMs: 0 });
      assert.equal(await releaseMacHostLock(handle), true);
      assert.equal((await inspectMacHostLock(lockDir)).locked, false);
    }
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
});

test("macHostLock acquire fails fast when lockDir is an existing regular file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-m51-lock-file-"));
  const filePath = path.join(dir, "not-a-directory");
  try {
    await writeFile(filePath, "x", "utf8");
    await assert.rejects(() => acquireMacHostLock({ lockDir: filePath, timeoutMs: 0 }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveIsolatedSandboxDir rejects protected bases and symlink escapes into protected roots", async () => {
  assert.throws(
    () => resolveIsolatedSandboxDir(path.join(os.homedir(), "Library"), "run-1"),
    /protected/,
  );
  assert.throws(
    () => resolveIsolatedSandboxDir(path.join(os.homedir(), "Documents"), "run-1"),
    /protected/,
  );

  const base = await mkdtemp(path.join(os.tmpdir(), "m2e-m51-sandbox-"));
  const linkBase = path.join(base, "link-to-documents");
  try {
    await symlink(path.join(os.homedir(), "Documents"), linkBase, "dir");
    assert.throws(() => resolveIsolatedSandboxDir(linkBase, "run-1"), /protected/);

    const tmpResolved = resolveIsolatedSandboxDir(os.tmpdir(), "m2e-m51-run");
    assert.ok(tmpResolved.startsWith("/private/tmp") || tmpResolved.startsWith("/tmp") || tmpResolved.includes("m2e-m51-run"));

    const named = resolveIsolatedSandboxDir(base, ".e2e-sandbox");
    assert.ok(named.endsWith(".e2e-sandbox"));
  } finally {
    await unlink(linkBase).catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  }
});
