import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  executeCapture,
  parseCaptureArgs,
  parseCaptureStep,
  parseCaptureSteps,
} from "../src/cli/capture-command.ts";
import { runUnifiedCli } from "../src/cli/unified-cli.ts";

test("parseCaptureStep and parseCaptureSteps handle all ops, duplicate surfaces, and SSRF guard", () => {
  assert.deepEqual(parseCaptureStep("tap:btn.save"), { op: "tap", resourceId: "btn.save" });
  assert.deepEqual(parseCaptureStep("tapText:Done"), { op: "tapText", text: "Done" });
  assert.deepEqual(parseCaptureStep("tapPoint:120,340"), { op: "tapPoint", x: 120, y: 340 });
  assert.deepEqual(parseCaptureStep("type:field.title=A=B"), { op: "type", resourceId: "field.title", value: "A=B" });
  assert.deepEqual(parseCaptureStep("wait:sheet.ready"), { op: "wait", resourceId: "sheet.ready" });
  assert.deepEqual(parseCaptureStep("waitGone:spinner"), { op: "waitGone", resourceId: "spinner" });
  assert.deepEqual(parseCaptureStep("sleep:250"), { op: "sleep", ms: 250 });
  assert.deepEqual(parseCaptureStep("capture:home_main"), { op: "capture", surfaceName: "home_main" });
  assert.deepEqual(parseCaptureStep("httpPost:http://127.0.0.1:8091/debug/seed"), {
    op: "httpPost",
    url: "http://127.0.0.1:8091/debug/seed",
  });

  const parsedList = parseCaptureSteps("tap:open,tapPoint:10,20,sleep:50,capture:sheet");
  assert.equal(parsedList.length, 4);

  assert.throws(() => parseCaptureSteps("capture:dup,capture:dup"), /Duplicate capture surface/);
  assert.throws(() => parseCaptureStep("httpPost:https://example.com/hook"), /loopback/);
  assert.throws(() => parseCaptureStep("httpPost:http://192.168.1.50:8080/seed"), /loopback/);
});

test("parseCaptureArgs validates flags and fails fast on unknown flags or bad values", () => {
  const opts = parseCaptureArgs([
    "--platform", "ios",
    "--device-id", "11111111-1111-1111-1111-111111111111",
    "--app-id", "com.example.demo",
    "--appearance", "dark",
    "--showcase-status-bar",
    "--ensure-english-keyboard",
    "--launch-env", "DEMO_UI_TESTING=1",
    "--i18n-prefix", "reader.,library.",
    "--strict-ui",
    "--dry-run",
    "--json",
  ]);
  assert.equal(opts.platform, "ios");
  assert.equal(opts.appearance, "dark");
  assert.equal(opts.showcaseStatusBar, true);
  assert.equal(opts.ensureEnglishKeyboard, true);
  assert.deepEqual(opts.launchEnv, { DEMO_UI_TESTING: "1" });
  assert.deepEqual(opts.i18nKeyPrefixes, ["reader.", "library."]);
  assert.equal(opts.strictUi, true);
  assert.equal(opts.dryRun, true);
  assert.equal(opts.json, true);

  assert.match(parseCaptureArgs(["--appearance", "blue"]).error ?? "", /Invalid --appearance/);
  assert.match(parseCaptureArgs(["--bogus"]).error ?? "", /Unknown option/);
});

test("executeCapture executes steps under simulator UI lifecycle and writes 4-piece bundle", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-capture-cli-"));
  const origLog = console.log;
  const logs: string[] = [];
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  try {
    const outDir = path.join(dir, "out");
    const calls: Array<{ tool: string; input: Record<string, unknown> }> = [];
    let lifecycleCalled = false;
    let httpPosted = "";

    const server = {
      invoke: async (tool: string, input: Record<string, unknown>) => {
        calls.push({ tool, input });
        if (tool === "start_session") {
          return { status: "success", reasonCode: "OK", sessionId: "cap-sess", durationMs: 1, attempts: 1, artifacts: [], data: { sessionId: "cap-sess" }, nextSuggestions: [] };
        }
        if (tool === "audit_ui_surface") {
          await writeFile(String(input.outputPath), "[]", "utf-8");
          return {
            status: "success",
            reasonCode: "OK",
            sessionId: "cap-sess",
            durationMs: 1,
            attempts: 1,
            artifacts: [],
            data: {
              dryRun: false,
              runnerProfile: "native_ios",
              surfaceName: input.surfaceName,
              outputPath: input.outputPath,
              command: [],
              exitCode: 0,
              supportLevel: "full",
              screenBounds: { width: 1032, height: 1376 },
              totalNodes: 10,
              visibleInteractiveCount: 4,
              issueCounts: {
                edgeClipping: 0,
                siblingOverlaps: 1,
                smallTargets: 0,
                severeSmallTargets: 0,
                missingA11yId: 0,
                duplicateA11yIds: 0,
                rawI18nKeys: 0,
                zeroSize: 0,
                total: 1,
              },
              edgeClipping: [],
              smallTargets: [],
              siblingOverlaps: [],
              missingA11yId: [],
              duplicateA11yIds: [],
              rawI18nKeys: [],
              zeroSize: [],
            },
            nextSuggestions: [],
          };
        }
        if (tool === "take_screenshot") {
          await writeFile(String(input.outputPath), "png", "utf-8");
        }
        return { status: "success", reasonCode: "OK", sessionId: "cap-sess", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: [] };
      },
    } as never;

    const code = await executeCapture(
      server,
      [
        "--platform", "ios",
        "--device-id", "11111111-1111-1111-1111-111111111111",
        "--app-id", "com.example.demo",
        "--appearance", "dark",
        "--showcase-status-bar",
        "--steps", "httpPost:http://127.0.0.1:8091/debug/seed,tap:btn.open,sleep:5,capture:reader_dark",
        "--output", outDir,
        "--json",
      ],
      {
        withSimulatorUi: async (_opts, fn) => {
          lifecycleCalled = true;
          return fn();
        },
        httpPostFn: async (url) => {
          httpPosted = url;
          return { ok: true, status: 200, bodyText: "{}" };
        },
        sleep: async () => {},
      },
      dir,
    );

    assert.equal(code, 0);
    assert.equal(lifecycleCalled, true);
    assert.equal(httpPosted, "http://127.0.0.1:8091/debug/seed");
    assert.equal(existsSync(path.join(outDir, "screenshots", "reader_dark.png")), true);
    assert.equal(existsSync(path.join(outDir, "ui_tree", "reader_dark.json")), true);
    assert.equal(existsSync(path.join(outDir, "ax-audit.json")), true);
    assert.equal(existsSync(path.join(outDir, "visual-proof.md")), true);

    const axAudit = JSON.parse(await readFile(path.join(outDir, "ax-audit.json"), "utf-8")) as {
      passed: boolean;
      advisory: number;
      blocking: number;
      provenance?: { worktreeSlug: string };
    };
    assert.equal(axAudit.passed, true);
    assert.equal(axAudit.blocking, 0);
    assert.equal(axAudit.advisory, 1);
    assert.equal(typeof axAudit.provenance?.worktreeSlug, "string");
    assert.equal(parseCaptureArgs(["--shared-artifacts", "--no-launch"]).sharedArtifacts, true);

    const proofMd = await readFile(path.join(outDir, "visual-proof.md"), "utf-8");
    assert.match(proofMd, /reader_dark\.png/);
    assert.match(proofMd, /appearance: dark/);
    assert.equal(calls.some((c) => c.tool === "end_session"), true);

    // Unified CLI dispatch check
    let dispatched = false;
    await runUnifiedCli(["capture", "--help"], {
      executeCapture: async () => {
        dispatched = true;
        return 0;
      },
    });
    assert.equal(dispatched, true);
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeCapture captures visible IDs on step failure and sets non-zero exit code", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-capture-fail-"));
  const origLog = console.log;
  console.log = () => {};
  try {
    const outDir = path.join(dir, "fail-out");
    const server = {
      invoke: async (tool: string) => {
        if (tool === "start_session") {
          return { status: "success", reasonCode: "OK", sessionId: "cap-fail", durationMs: 1, attempts: 1, artifacts: [], data: { sessionId: "cap-fail" }, nextSuggestions: [] };
        }
        if (tool === "tap_element") {
          return { status: "failed", reasonCode: "NO_MATCH", sessionId: "cap-fail", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: ["check id"] };
        }
        if (tool === "inspect_ui") {
          return {
            status: "success",
            reasonCode: "OK",
            sessionId: "cap-fail",
            durationMs: 1,
            attempts: 1,
            artifacts: [],
            data: { nodes: [{ resourceId: "library.createManage.entry" }] },
            nextSuggestions: [],
          };
        }
        return { status: "success", reasonCode: "OK", sessionId: "cap-fail", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: [] };
      },
    } as never;

    const code = await executeCapture(
      server,
      ["--platform", "ios", "--no-launch", "--steps", "tap:missing.id,capture:home", "--output", outDir],
      {},
      dir,
    );
    assert.equal(code, 1);
    const proof = await readFile(path.join(outDir, "visual-proof.md"), "utf-8");
    assert.match(proof, /Visible ids at failure/);
    assert.match(proof, /library\.createManage\.entry/);
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeCapture supports --lock-simulator, baselineMetadata forwarding, and compact failure inspect_ui", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-capture-lock-"));
  const origLog = console.log;
  console.log = () => {};
  try {
    const outDir = path.join(dir, "cap-lock-out");
    const events: string[] = [];
    const seenAuditInputs: Array<Record<string, unknown>> = [];
    const seenInspectInputs: Array<Record<string, unknown>> = [];

    const okServer = {
      invoke: async (tool: string, input: Record<string, unknown>) => {
        if (tool === "start_session") {
          return { status: "success", reasonCode: "OK", sessionId: "cap-lock", durationMs: 1, attempts: 1, artifacts: [], data: { sessionId: "cap-lock" }, nextSuggestions: [] };
        }
        if (tool === "audit_ui_surface") {
          seenAuditInputs.push(input);
          await writeFile(String(input.outputPath), "[]", "utf-8");
          return {
            status: "success",
            reasonCode: "OK",
            sessionId: "cap-lock",
            durationMs: 1,
            attempts: 1,
            artifacts: [],
            data: { issueCounts: { total: 0 } },
            nextSuggestions: [],
          };
        }
        if (tool === "take_screenshot") {
          await writeFile(String(input.outputPath), "png", "utf-8");
        }
        return { status: "success", reasonCode: "OK", sessionId: "cap-lock", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: [] };
      },
    } as never;

    const okCode = await executeCapture(
      okServer,
      [
        "--platform", "ios",
        "--device-id", "SIM-CAP-1",
        "--appearance", "dark",
        "--lock-simulator",
        "--no-launch",
        "--steps", "capture:home",
        "--output", outDir,
      ],
      {
        withSimulatorLock: async (udid, fn) => {
          events.push(`lock:enter:${udid}`);
          try {
            return await fn({ udid, lockDir: "/tmp/mock.lock", pid: process.pid, release: async () => {} });
          } finally {
            events.push(`lock:exit:${udid}`);
          }
        },
        withSimulatorUi: async (_opts, fn) => {
          events.push("ui:enter");
          try {
            return await fn();
          } finally {
            events.push("ui:exit");
          }
        },
      },
      dir,
    );
    assert.equal(okCode, 0);
    assert.deepEqual(events, ["lock:enter:SIM-CAP-1", "ui:enter", "ui:exit", "lock:exit:SIM-CAP-1"]);
    assert.deepEqual(seenAuditInputs[0]?.baselineMetadata, {
      appearance: "dark",
      deviceId: "SIM-CAP-1",
    });

    const compactFailOut = path.join(dir, "cap-compact-fail");
    const compactFailServer = {
      invoke: async (tool: string, input: Record<string, unknown>) => {
        if (tool === "start_session") {
          return { status: "success", reasonCode: "OK", sessionId: "cap-compact", durationMs: 1, attempts: 1, artifacts: [], data: { sessionId: "cap-compact" }, nextSuggestions: [] };
        }
        if (tool === "tap_element") {
          return { status: "failed", reasonCode: "NO_MATCH", sessionId: "cap-compact", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: ["not found"] };
        }
        if (tool === "inspect_ui") {
          seenInspectInputs.push(input);
          return {
            status: "success",
            reasonCode: "OK",
            sessionId: "cap-compact",
            durationMs: 1,
            attempts: 1,
            artifacts: [],
            data: { compactNodes: [{ id: "reader.compact.closeButton", role: "Button" }] },
            nextSuggestions: [],
          };
        }
        return { status: "success", reasonCode: "OK", sessionId: "cap-compact", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: [] };
      },
    } as never;

    const failCode = await executeCapture(
      compactFailServer,
      ["--platform", "ios", "--no-launch", "--steps", "tap:missing.btn,capture:home", "--output", compactFailOut],
      {},
      dir,
    );
    assert.equal(failCode, 1);
    assert.equal(seenInspectInputs[0]?.compact, true);
    assert.equal(seenInspectInputs[0]?.maxNodes, 80);
    const failProof = await readFile(path.join(compactFailOut, "visual-proof.md"), "utf-8");
    assert.match(failProof, /reader\.compact\.closeButton/);
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeCapture auto-selects idle simulator via --device-family / --slot-prefix and cleans sandbox path before launch", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-capture-alloc-"));
  const origLog = console.log;
  console.log = () => {};
  try {
    const outDir = path.join(dir, "cap-alloc-out");
    const events: string[] = [];
    const parsed = parseCaptureArgs([
      "--platform", "ios",
      "--device-family", "ipad",
      "--slot-prefix", "Demo-UT-",
      "--clean-sandbox-path", "Library/Application Support/TestRuns/run-1",
      "--steps", "capture:home",
    ]);
    assert.equal(parsed.deviceFamily, "ipad");
    assert.equal(parsed.slotPrefix, "Demo-UT-");
    assert.deepEqual(parsed.cleanSandboxPaths, ["Library/Application Support/TestRuns/run-1"]);

    const server = {
      invoke: async (tool: string, input: Record<string, unknown>) => {
        if (tool === "list_devices") {
          events.push("list_devices");
          return {
            status: "success",
            reasonCode: "OK",
            sessionId: "list",
            durationMs: 1,
            attempts: 1,
            artifacts: [],
            data: {
              android: [],
              ios: [{ id: "SIM-ALLOC-IPAD", name: "iPad Pro", platform: "ios", state: "Booted", available: true }],
            },
            nextSuggestions: [],
          };
        }
        if (tool === "start_session") {
          events.push(`start_session:${String(input.deviceId)}`);
          return { status: "success", reasonCode: "OK", sessionId: "cap-alloc", durationMs: 1, attempts: 1, artifacts: [], data: { sessionId: "cap-alloc" }, nextSuggestions: [] };
        }
        if (tool === "launch_app") {
          events.push(`launch_app:${String(input.deviceId)}`);
          return { status: "success", reasonCode: "OK", sessionId: "cap-alloc", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: [] };
        }
        if (tool === "audit_ui_surface") {
          await writeFile(String(input.outputPath), "[]", "utf-8");
          return { status: "success", reasonCode: "OK", sessionId: "cap-alloc", durationMs: 1, attempts: 1, artifacts: [], data: { issueCounts: { total: 0 } }, nextSuggestions: [] };
        }
        if (tool === "take_screenshot") {
          await writeFile(String(input.outputPath), "png", "utf-8");
        }
        return { status: "success", reasonCode: "OK", sessionId: "cap-alloc", durationMs: 1, attempts: 1, artifacts: [], data: {}, nextSuggestions: [] };
      },
    } as never;

    const code = await executeCapture(
      server,
      [
        "--platform", "ios",
        "--app-id", "com.example.app",
        "--device-family", "ipad",
        "--slot-prefix", "Demo-UT-",
        "--clean-sandbox-path", "Library/Application Support/TestRuns/run-1",
        "--lock-simulator",
        "--steps", "capture:home",
        "--output", outDir,
      ],
      {
        selectUnlockedIosSimulator: async (devices) => ({
          selected: devices[0],
          checked: [],
          skippedLockedCount: 0,
        }),
        withSimulatorLock: async (udid, fn) => {
          events.push(`lock:acquire:${udid}`);
          try {
            return await fn({ udid, lockDir: "/tmp/mock.lock", pid: process.pid, release: async () => {} });
          } finally {
            events.push(`lock:release:${udid}`);
          }
        },
        removeIosAppSandboxPath: async ({ udid, relativePath }) => {
          events.push(`clean:${udid}:${relativePath}`);
          return { removed: true };
        },
      },
      dir,
    );
    assert.equal(code, 0);
    assert.deepEqual(events, [
      "list_devices",
      "lock:acquire:SIM-ALLOC-IPAD",
      "clean:SIM-ALLOC-IPAD:Library/Application Support/TestRuns/run-1",
      "start_session:SIM-ALLOC-IPAD",
      "launch_app:SIM-ALLOC-IPAD",
      "lock:release:SIM-ALLOC-IPAD",
    ]);
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});
