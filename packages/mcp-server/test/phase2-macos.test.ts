import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  isSupportedRunnerProfile,
  SUPPORTED_RUNNER_PROFILES,
} from "@mobile-e2e-mcp/contracts";
import { defaultRecordingExtensionForPlatform } from "../src/cli/run-command.ts";
import { executeVerifyJourney } from "../src/cli/verify-journeys.ts";
import {
  loadMatrixConfig,
  parseInlineTargetFlag,
  runConcurrentVerifyMatrix,
} from "../src/cli/verify-matrix.ts";
import { runUnifiedCli } from "../src/cli/unified-cli.ts";

const BUNDLE_ID = "com.mobilee2e.macos.fixture";
const FLOW = `appId: ${BUNDLE_ID}\n---\n- assertVisible: INK_OVERLAY_READY\n`;

interface Invocation {
  tool: string;
  input: Record<string, unknown>;
}

function createMockServer(invocations: Invocation[]): never {
  return {
    invoke: async (tool: string, input: Record<string, unknown>) => {
      invocations.push({ tool, input });
      if (tool === "start_session") {
        return {
          status: "success",
          reasonCode: "OK",
          sessionId: "phase2-cli-sess",
          durationMs: 1,
          attempts: 1,
          artifacts: [],
          data: { sessionId: "phase2-cli-sess", profile: input.profile ?? "native_macos" },
          nextSuggestions: [],
        };
      }
      return {
        status: "success",
        reasonCode: "OK",
        sessionId: "phase2-cli-sess",
        durationMs: 1,
        attempts: 1,
        artifacts: [],
        data: {},
        nextSuggestions: [],
      };
    },
  } as never;
}

async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; stdout: string; stderr: string }> {
  const originalLog = console.log;
  const originalError = console.error;
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  console.log = (...args: unknown[]) => stdoutLines.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => stderrLines.push(args.map(String).join(" "));
  try {
    const result = await fn();
    return { result, stdout: stdoutLines.join("\n"), stderr: stderrLines.join("\n") };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

test("native_macos is a supported runner profile across CLI validation", () => {
  assert.equal(isSupportedRunnerProfile("native_macos"), true);
  assert.equal(isSupportedRunnerProfile("windows_profile"), false);
  assert.deepEqual([...SUPPORTED_RUNNER_PROFILES], [
    "phase1", "native_android", "native_ios", "native_macos", "flutter_android",
  ]);
});

test("CLI run --platform macos --dry-run exits 0 and defaults native_macos", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-cli-run-"));
  const flowPath = path.join(dir, "desktop.yaml");
  await writeFile(flowPath, FLOW, "utf8");
  const invocations: Invocation[] = [];
  try {
    const out = await captureConsole(() =>
      runUnifiedCli(
        ["run", flowPath, "--platform", "macos", "--app-id", BUNDLE_ID, "--dry-run", "--json"],
        { createServer: () => createMockServer(invocations) },
        dir,
      ),
    );
    assert.equal(out.result, 0, `run failed: ${out.stderr}`);
    const start = invocations.find((item) => item.tool === "start_session");
    assert.equal(start?.input.profile, "native_macos");
    const runFlow = invocations.find((item) => item.tool === "run_flow");
    assert.equal(runFlow?.input.dryRun, true);
    assert.equal(runFlow?.input.platform, "macos");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI verify --platform macos --dry-run exits 0", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-cli-verify-"));
  const flowPath = path.join(dir, "desktop.yaml");
  await mkdir(path.join(dir, ".e2e"), { recursive: true });
  await writeFile(flowPath, FLOW, "utf8");
  await writeFile(path.join(dir, ".e2e", "config.yaml"), "version: 1\nplatform: macos\nappId: " + BUNDLE_ID + "\n", "utf8");
  const invocations: Invocation[] = [];
  try {
    const out = await captureConsole(() =>
      runUnifiedCli(
        ["verify", "--platform", "macos", "--app-id", BUNDLE_ID, "--flows", flowPath, "--dry-run", "--json"],
        { createServer: () => createMockServer(invocations) },
        dir,
      ),
    );
    assert.equal(out.result, 0, `verify failed: ${out.stderr}`);
    assert.equal(invocations.some((item) => item.tool === "start_session"), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI verify --platform macos --explore is accepted and skipped in dry-run", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-cli-explore-"));
  const flowPath = path.join(dir, "desktop.yaml");
  await mkdir(path.join(dir, ".e2e"), { recursive: true });
  await writeFile(flowPath, FLOW, "utf8");
  await writeFile(path.join(dir, ".e2e", "config.yaml"), "version: 1\nplatform: macos\nappId: " + BUNDLE_ID + "\n", "utf8");
  const invocations: Invocation[] = [];
  try {
    const out = await captureConsole(() =>
      runUnifiedCli(
        ["verify", "--platform", "macos", "--app-id", BUNDLE_ID, "--flows", flowPath, "--explore", "--dry-run", "--json"],
        { createServer: () => createMockServer(invocations) },
        dir,
      ),
    );
    assert.equal(out.result, 0, `verify failed: ${out.stderr}`);
    assert.equal(out.stderr.includes("not supported in Phase 0"), false);
    const summary = JSON.parse(out.stdout);
    assert.equal(summary.explorer.status, "skipped_dry_run");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify-journeys executes a .journey.mjs module on platform macos", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-journey-"));
  const journeyPath = path.join(dir, "desktop.journey.mjs");
  await writeFile(
    journeyPath,
    `export default async ({ step }) => { await step("native-mac-step", async () => ({ ok: true })); };\n`,
    "utf8",
  );
  try {
    const result = await executeVerifyJourney({
      filePath: journeyPath,
      platform: "macos",
      appId: BUNDLE_ID,
      sessionId: "phase2-journey-sess",
      artifactsDir: dir,
    });
    assert.equal(result.status, "passed", result.error ?? "journey failed");
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0]?.name, "native-mac-step");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify matrix with a macOS target is forced to single-worker concurrency", async () => {
  const workerIndexes: number[] = [];
  const results = await runConcurrentVerifyMatrix(
    [
      { label: "macos", platform: "macos" as const },
      { label: "android", platform: "android" as const },
      { label: "ios", platform: "ios" as const },
    ],
    async (_item, _index, workerIndex) => {
      workerIndexes.push(workerIndex);
      return true;
    },
    { concurrency: 4, platforms: ["macos", "android", "ios"] },
  );
  assert.equal(results.length, 3);
  assert.deepEqual(workerIndexes, [0, 0, 0]);
});

test("verify matrix parses macOS inline targets and config targets", async () => {
  const inline = parseInlineTargetFlag("desktop:macos");
  assert.equal(inline.error, undefined);
  assert.equal(inline.target?.platform, "macos");
  assert.equal(inline.target?.label, "desktop");

  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-matrix-config-"));
  const configPath = path.join(dir, "matrix.json");
  await writeFile(configPath, JSON.stringify({ targets: [{ label: "desktop", platform: "macos" }] }), "utf8");
  try {
    const config = loadMatrixConfig(configPath, dir);
    assert.equal(config.targets.length, 1);
    assert.equal(config.targets[0]?.platform, "macos");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("default failure-video extension is .mov on macOS and .mp4 on mobile", () => {
  assert.equal(defaultRecordingExtensionForPlatform("macos"), ".mov");
  assert.equal(defaultRecordingExtensionForPlatform("android"), ".mp4");
  assert.equal(defaultRecordingExtensionForPlatform("ios"), ".mp4");
});

test("CLI run --platform macos --record-on-failure derives a .mov video path", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-cli-record-"));
  const flowPath = path.join(dir, "desktop.yaml");
  await writeFile(flowPath, FLOW, "utf8");
  const invocations: Invocation[] = [];
  try {
    const out = await captureConsole(() =>
      runUnifiedCli(
        ["run", flowPath, "--platform", "macos", "--app-id", BUNDLE_ID,
          "--record-on-failure", "--output", path.join(dir, "out")],
        { createServer: () => createMockServer(invocations) },
        dir,
      ),
    );
    assert.equal(out.result, 0, `run failed: ${out.stderr}`);
    const records = invocations.filter((item) => item.tool === "record_screen");
    assert.equal(records.length >= 2, true);
    assert.equal(records.every((item) => String(item.input.outputPath ?? "").endsWith(".mov")), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI verify --platform macos --record-on-failure derives a .mov video path", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-phase2-cli-verify-record-"));
  const flowPath = path.join(dir, "desktop.yaml");
  await mkdir(path.join(dir, ".e2e"), { recursive: true });
  await writeFile(flowPath, FLOW, "utf8");
  await writeFile(path.join(dir, ".e2e", "config.yaml"), "version: 1\nplatform: macos\nappId: " + BUNDLE_ID + "\n", "utf8");
  const invocations: Invocation[] = [];
  try {
    const out = await captureConsole(() =>
      runUnifiedCli(
        ["verify", "--platform", "macos", "--app-id", BUNDLE_ID, "--flows", flowPath,
          "--record-on-failure", "--output", path.join(dir, "out")],
        { createServer: () => createMockServer(invocations) },
        dir,
      ),
    );
    assert.equal(out.result, 0, `verify failed: ${out.stderr}`);
    const records = invocations.filter((item) => item.tool === "record_screen");
    assert.equal(records.length >= 2, true);
    assert.equal(records.every((item) => String(item.input.outputPath ?? "").endsWith(".mov")), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
