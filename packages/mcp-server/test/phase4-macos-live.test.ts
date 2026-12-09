import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import {
  macosDoctor,
  macosListWindows,
} from "../../adapter-maestro/src/macos-ax-helper-runtime.ts";
import { withMacHostLock } from "../../adapter-maestro/src/macos-host-lock.ts";
import { resolveRepoPath } from "../../adapter-maestro/src/harness-config.ts";
import { createServer } from "../src/index.ts";
import { runUnifiedCli } from "../src/cli/unified-cli.ts";

const BUNDLE_ID = "com.mobilee2e.macos.fixture";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const fixtureRoot = path.join(repoRoot, ".cache", "macos-fixture-app");
const appPath = path.join(fixtureRoot, "MacosFixtureApp.app");
const executable = path.join(appPath, "Contents", "MacOS", "MacosFixtureApp");
const source = path.join(
  repoRoot,
  "packages/adapter-maestro/test/fixtures/macos-fixture-app/main.swift",
);
const infoPlist = path.join(
  repoRoot,
  "packages/adapter-maestro/test/fixtures/macos-fixture-app/Info.plist",
);

type CliOutput = { result: number; stdout: string; stderr: string };

async function captureConsole(fn: () => Promise<number>): Promise<CliOutput> {
  const originalLog = console.log;
  const originalError = console.error;
  let stdout = "";
  let stderr = "";
  console.log = (...args: unknown[]) => {
    stdout += `${args.map((arg) => String(arg)).join(" ")}\n`;
  };
  console.error = (...args: unknown[]) => {
    stderr += `${args.map((arg) => String(arg)).join(" ")}\n`;
  };
  try {
    return { result: await fn(), stdout, stderr };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

function parseJson<T>(text: string): T {
  const trimmed = text.trim();
  const start = trimmed.lastIndexOf("\n{");
  const jsonText = start >= 0 ? trimmed.slice(start + 1) : trimmed;
  const end = jsonText.lastIndexOf("}");
  return JSON.parse(end >= 0 ? jsonText.slice(0, end + 1) : jsonText) as T;
}

let fixturePromise: Promise<string> | undefined;

function compileFixture(): Promise<string> {
  if (!fixturePromise) {
    fixturePromise = Promise.resolve().then(() => {
      mkdirSync(path.dirname(executable), { recursive: true });
      copyFileSync(infoPlist, path.join(appPath, "Contents", "Info.plist"));
      execFileSync(
        "xcrun",
        ["swiftc", "-O", "-o", executable, source],
        { timeout: 120_000 },
      );
      assert.equal(existsSync(executable), true, "fixture binary must compile");
      return appPath;
    });
  }
  return fixturePromise;
}

async function requireLive(t: TestContext): Promise<boolean> {
  if (process.platform !== "darwin") {
    t.skip("live macOS window tests require Darwin");
    return false;
  }
  const doctor = await macosDoctor(repoRoot);
  if (!doctor.data.guiSession) {
    t.skip("No active GUI session for real-window verification");
    return false;
  }
  if (!doctor.data.axTrusted) {
    t.skip("Accessibility permission is not granted");
    return false;
  }
  if (!doctor.data.screenCaptureTrusted) {
    t.skip("Screen Recording permission is not granted");
    return false;
  }
  return true;
}

async function requireLiveWindow(t: TestContext): Promise<boolean> {
  if (process.env.M2E_LIVE_MACOS_TESTS !== "1") {
    t.skip("Set M2E_LIVE_MACOS_TESTS=1 (or run pnpm test:macos-live) to run interactive macOS GUI window tests");
    return false;
  }
  return requireLive(t);
}

function flatten(nodes: unknown[], result: Record<string, any>[] = []): Record<string, any>[] {
  for (const node of nodes) {
    if (node && typeof node === "object") {
      const record = node as Record<string, any>;
      result.push(record);
      if (Array.isArray(record.children)) flatten(record.children, result);
    }
  }
  return result;
}

function inspectNodes(content: unknown): Record<string, any>[] {
  if (typeof content === "string") {
    return flatten(JSON.parse(content) as unknown[]);
  }
  if (Array.isArray(content)) return flatten(content);
  return [];
}

async function terminateFixture(server: ReturnType<typeof createServer>, sessionId: string): Promise<void> {
  try {
    await server.invoke("terminate_app", {
      sessionId,
      platform: "macos",
      deviceId: "macos-local",
      appId: BUNDLE_ID,
      profile: "native_macos",
    });
  } catch {
    // Already terminated.
  }
  await server.invoke("end_session", { sessionId }).catch(() => {});
  let running = await macosListWindows(repoRoot, BUNDLE_ID);
  if (running.data.running) {
    try {
      execFileSync("pkill", ["-f", "MacosFixtureApp"], { stdio: "ignore" });
    } catch {
      // Process already exited.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    running = await macosListWindows(repoRoot, BUNDLE_ID);
  }
  assert.equal(running.data.running, false, "fixture must be terminated after cleanup");
}

test(
  "doctor --platform macos --json is live-ready with TCC trust and macos-local device",
  { timeout: 180_000 },
  async (t) => {
    if (!(await requireLive(t))) return;
    const out = await captureConsole(() =>
      runUnifiedCli(["doctor", "--platform", "macos", "--json"], {}, repoRoot),
    );
    assert.equal(out.result, 0, `doctor failed: ${out.stderr}\n${out.stdout}`);
    const result = parseJson<any>(out.stdout);
    assert.equal(result.status, "success");
    assert.equal(result.reasonCode, REASON_CODES.ok);
    assert.equal(result.data.platform, "macos");
    const byName = new Map<string, { status: string }>(
      (result.data.checks as Array<{ name: string; status: string }>).map((check) => [check.name, check]),
    );
    assert.equal(byName.get("macos_ax_trust")?.status, "pass");
    assert.equal(byName.get("macos_screen_capture_trust")?.status, "pass");
    assert.ok(
      (result.data.devices.macos as Array<{ id: string }>).some((device) => device.id === "macos-local"),
    );
  },
);

test(
  "live macOS window E2E: flow, polyline gesture, menu bar tap, and .mov recording",
  { timeout: 180_000 },
  async (t) => {
    if (!(await requireLiveWindow(t))) return;
    await withMacHostLock(async () => {
      const bundle = await compileFixture();
      const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase4-live-window-"));
      const server = createServer({ workDir: dir });
      const sessionId = `phase4-live-${Date.now()}`;
      const base = {
        sessionId,
        platform: "macos" as const,
        deviceId: "macos-local",
        appId: BUNDLE_ID,
        profile: "native_macos" as const,
      };
      try {
      const flowPath = path.join(dir, "live-flow.yaml");
      await writeFile(
        flowPath,
        [
          `appId: ${BUNDLE_ID}`,
          `appBundlePath: ${bundle}`,
          "env:",
          "  E2E_SANDBOX_MODE: isolated",
          "---",
          `- launchApp:`,
          `    appId: ${BUNDLE_ID}`,
          `    appBundlePath: ${bundle}`,
          "    stopApp: true",
          "    launchEnv:",
          "      E2E_SANDBOX_MODE: isolated",
          "- tapOn:",
          "    id: note-search",
          "- inputText: live-note",
          "- pressKey: Enter",
          "- hotkey: cmd+shift+r",
          "- extendedWaitUntil:",
          "    visible: REVIEW_STAGE_ACTIVE",
          "    timeout: 5000",
          "- takeScreenshot: live-review",
          "",
        ].join("\n"),
        "utf8",
      );

      const started = await server.invoke("start_session", base);
      assert.equal(started.status, "success", `start_session failed: ${started.reasonCode}`);

      const flow = await server.invoke("run_flow", {
        ...base,
        flowPath,
        dryRun: false,
      });
      assert.equal(flow.status, "success", `live flow failed: ${flow.reasonCode}: ${flow.nextSuggestions?.join("; ")}`);

      let strokeNode: Record<string, any> | undefined;
      for (let attempt = 0; attempt < 12 && !strokeNode?.frame; attempt += 1) {
        const inspect = await server.invoke("inspect_ui", base);
        assert.equal(inspect.status, "success", "inspect_ui failed on live window");
        strokeNode = inspectNodes(inspect.data?.content).find(
          (node) => node.identifier === "stroke-label",
        );
        if (!strokeNode?.frame) await new Promise((resolve) => setTimeout(resolve, 300));
      }
      assert.ok(strokeNode?.frame, "stroke-label must be visible in the live AX tree");

      const windows = await macosListWindows(resolveRepoPath(), BUNDLE_ID);
      const frame = windows.data.windows.find((window) => window.isMain) ?? windows.data.windows[0];
      assert.ok(frame, "fixture window must be visible");
      if (!windows.data.frontmost) {
        execFileSync("open", [bundle], { timeout: 15_000 });
        await new Promise((resolve) => setTimeout(resolve, 800));
        const reprobe = await macosListWindows(resolveRepoPath(), BUNDLE_ID);
        if (!reprobe.data.frontmost) {
          // CGEvent draw input is refused/misrouted when the fixture cannot
          // become frontmost (background/agent hosts); flow+inspect already verified.
          t.skip("Fixture window is not frontmost; skipping live gesture/menu/record assertions (focus guard)");
          return;
        }
      }

      // The ink canvas starts at the stroke label's leading edge and sits just
      // below it. Derive the point from the live AX frame instead of a fixed
      // window offset, which drifts when macOS restores a different window origin.
      const x = strokeNode.frame.x + 50;
      const y = strokeNode.frame.y + 40;
      assert.ok(
        x > frame.frame.x && x < frame.frame.x + frame.frame.width &&
        y > frame.frame.y && y < frame.frame.y + frame.frame.height,
        `gesture point (${x}, ${y}) must be inside the live window`,
      );
      const gesture = await server.invoke("perform_gesture", {
        ...base,
        gesture: {
          type: "draw",
          points: [
            { x, y },
            { x: x + 50, y: y - 8 },
            { x: x + 100, y: y + 6 },
          ],
          coordinateMode: "absolute",
          durationMs: 400,
        },
      });
      assert.equal(gesture.status, "success", `polyline gesture failed: ${gesture.reasonCode}`);

      const after = await server.invoke("inspect_ui", base);
      const afterNodes = inspectNodes(after.data?.content);
      const strokeAfter = afterNodes.find((node) => node.identifier === "stroke-label");
      const strokes = Number(String(strokeAfter?.value ?? "").match(/STROKES=(\d+)/)?.[1] ?? 0);
      if (strokes === 0) {
        const afterWin = await macosListWindows(resolveRepoPath(), BUNDLE_ID);
        if (!afterWin.data.frontmost) {
          t.skip("Fixture window lost focus during live CGEvent draw; skipping stroke assertion (focus guard)");
          return;
        }
      }
      assert.ok(strokes > 0, "polyline gesture must increment the live ink stroke counter");

      const menuTap = await server.invoke("tap_element", {
        ...base,
        resourceId: "menu-reset-stage",
      });
      assert.equal(menuTap.status, "success", `menu bar tap failed: ${menuTap.reasonCode}`);
      const menuWait = await server.invoke("wait_for_ui", {
        ...base,
        text: "STAGE_RESET_FROM_MENU",
        timeoutMs: 5000,
      });
      assert.equal(menuWait.status, "success", `menu reset stage not observed: ${menuWait.reasonCode}`);

      const moviePath = path.join(dir, "live-window.mov");
      const recording = await server.invoke("record_screen", {
        ...base,
        mode: "fixed",
        durationMs: 1200,
        outputPath: moviePath,
      });
      assert.equal(recording.status, "success", `record_screen failed: ${recording.reasonCode}`);
      const recorded = await stat(moviePath);
      assert.ok(recorded.size > 0, "recorded .mov must be non-empty");
      } finally {
        await terminateFixture(server, sessionId);
        await rm(dir, { recursive: true, force: true });
      }
    }, { timeoutMs: 60_000 });
  },
);

test(
  "live unified CLI audit, capture, and non-dry-run verify --explore on macOS",
  { timeout: 180_000 },
  async (t) => {
    if (!(await requireLiveWindow(t))) return;
    await withMacHostLock(async () => {
      const bundle = await compileFixture();
      const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase4-live-cli-"));
      const captureDir = path.join(dir, "capture");
      const verifyDir = path.join(dir, "verify");
      const launchServer = createServer({ workDir: repoRoot });
      const launchSession = `phase4-cli-launch-${Date.now()}`;
      try {
      execFileSync("open", [bundle], { timeout: 15_000 });
      await new Promise((resolve) => setTimeout(resolve, 1500));

      await mkdir(path.join(dir, ".e2e", "flows", "mac"), { recursive: true });
      await writeFile(
        path.join(dir, ".e2e", "config.yaml"),
        [
          "version: 1",
          "platform: macos",
          "deviceId: macos-local",
          `appId: ${BUNDLE_ID}`,
          `appBundlePath: ${bundle}`,
          "runnerProfile: native_macos",
          "explorer:",
          "  mode: smoke",
          "  maxDepth: 2",
          "",
        ].join("\n"),
        "utf8",
      );
      await writeFile(
        path.join(dir, ".e2e", "flows", "mac", "01-smoke.yaml"),
        [
          `appId: ${BUNDLE_ID}`,
          `appBundlePath: ${bundle}`,
          "---",
          '- assertVisible: "macOS E2E Fixture"',
          "- tapOn:",
          '    id: "review-btn"',
          "- extendedWaitUntil:",
          '    visible: "REVIEW_STAGE_ACTIVE"',
          "    timeout: 4000",
          "",
        ].join("\n"),
        "utf8",
      );

      const audit = await captureConsole(() =>
        runUnifiedCli(
          ["audit", "--platform", "macos", "--app-id", BUNDLE_ID, "--json"],
          {},
          dir,
        ),
      );
      assert.equal(audit.result, 0, `audit failed: ${audit.stderr}\n${audit.stdout}`);
      const auditSummary = parseJson<any>(audit.stdout);
      assert.ok(
        Number(auditSummary.auditResult?.data?.totalNodes ?? 0) > 5,
        `audit must inspect the live window: ${JSON.stringify(auditSummary).slice(0, 800)}`,
      );

      const capture = await captureConsole(() =>
        runUnifiedCli(
          [
            "capture",
            "--platform",
            "macos",
            "--app-id",
            BUNDLE_ID,
            "--no-launch",
            "--steps",
            "capture:workbench",
            "--output",
            captureDir,
            "--json",
          ],
          {},
          dir,
        ),
      );
      assert.equal(capture.result, 0, `capture failed: ${capture.stderr}\n${capture.stdout}`);
      const captureArtifacts = await readdir(captureDir, { recursive: true });
      assert.ok(captureArtifacts.some((name) => name.endsWith(".png")), "capture must write a PNG screenshot");
      assert.ok(captureArtifacts.includes("ax-audit.json"), "capture must write ax-audit.json");
      assert.ok(captureArtifacts.includes("visual-proof.md"), "capture must write visual-proof.md");

      let frontmostProbe = await macosListWindows(resolveRepoPath(), BUNDLE_ID);
      if (!frontmostProbe.data.frontmost) {
        execFileSync("open", [bundle], { timeout: 15_000 });
        await new Promise((resolve) => setTimeout(resolve, 800));
        frontmostProbe = await macosListWindows(resolveRepoPath(), BUNDLE_ID);
      }
      if (!frontmostProbe.data.frontmost) {
        t.skip("Fixture window is not frontmost; skipping non-dry-run verify --explore live subtest (audit+capture already verified)");
        return;
      }

      const verify = await captureConsole(() =>
        runUnifiedCli(
          [
            "verify",
            "--platform",
            "macos",
            "--flows",
            ".e2e/flows/mac",
            "--audit",
            "--explore",
            "--explore-timeout-ms",
            "60000",
            "--output",
            verifyDir,
            "--json",
          ],
          {},
          dir,
        ),
      );
      assert.equal(verify.result, 0, `verify failed: ${verify.stderr}\n${verify.stdout}`);
      const verifySummary = parseJson<any>(verify.stdout);
      assert.equal(verifySummary.overallStatus, "passed");
      assert.equal(verifySummary.flows.passed, 1);
      assert.equal(verifySummary.explorer.status, "passed");
      assert.ok(Number(verifySummary.explorer.visitedPages) >= 2);
      assert.equal(verifySummary.explorer.failedCount, 0);
      } finally {
        await terminateFixture(launchServer, launchSession);
        await rm(dir, { recursive: true, force: true });
      }
    }, { timeoutMs: 60_000 });
  },
);
