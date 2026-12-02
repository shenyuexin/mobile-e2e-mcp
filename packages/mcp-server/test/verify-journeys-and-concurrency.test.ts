import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { executeVerify, parseVerifyArgs } from "../src/cli/verify-command.ts";
import { parseProjectConfigYaml, serializeProjectConfigYaml } from "../src/cli/project-config.ts";
import {
  discoverJourneyFiles,
  executeVerifyJourney,
  loadJourneyModule,
  resolveJourneyInputs,
  VerifyJourneyAssertionError,
} from "../src/cli/verify-journeys.ts";
import {
  clampVerifyConcurrency,
  resolveWorkerWorkDir,
  reserveMatrixPortRange,
  runConcurrentVerifyMatrix,
} from "../src/cli/verify-matrix.ts";
import { loadProbeConfig } from "../src/cli/verify-probes.ts";
import {
  aggregateStepWatchdogResults,
  matchesStepProbeTarget,
  runConfiguredStepWatchdogs,
  runStepWatchdogProbe,
  type VerifyStepProbeResult,
} from "../src/cli/verify-watchdog.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeJourney(dir: string, name: string, source: string): string {
  const abs = path.join(dir, name);
  writeFileSync(abs, source, "utf-8");
  return abs;
}

// ─── Watchdog ────────────────────────────────────────────────────────────────

test("matchesStepProbeTarget supports index, substring, regex, and wildcard", () => {
  const context = { stepIndex: 3, stepName: "tap submit button", stepAction: "tap:submit" };

  assert.equal(matchesStepProbeTarget({ checks: [], stepIndex: 3 }, context), true);
  assert.equal(matchesStepProbeTarget({ checks: [], stepIndex: 2 }, context), false);
  assert.equal(matchesStepProbeTarget({ checks: [], stepName: "submit" }, context), true);
  assert.equal(matchesStepProbeTarget({ checks: [], stepName: "regex:^tap " }, context), true);
  assert.equal(matchesStepProbeTarget({ checks: [], stepAction: "regex:submit$" }, context), true);
  assert.equal(matchesStepProbeTarget({ checks: [], stepName: "*" }, context), true);
  assert.equal(matchesStepProbeTarget({ checks: [], stepName: "absent" }, context), false);
  assert.equal(matchesStepProbeTarget({ checks: [] }, context), false);
});

test("runStepWatchdogProbe passes, fails, and skips per available callbacks", async () => {
  const passing = await runStepWatchdogProbe({
    probe: { checks: ["ui-tree", "perf"] },
    stepIndex: 0,
    hasDevice: true,
    deps: {
      inspectUiTree: async () => ({ ok: true, detail: "tree ok", artifactPath: "tree.json" }),
      collectPerf: async () => ({ ok: true }),
    },
  });
  assert.equal(passing.status, "pass");
  assert.deepEqual(passing.checks.map((c) => c.status), ["pass", "pass"]);
  assert.equal(passing.checks[0]?.artifactPath, "tree.json");

  const failing = await runStepWatchdogProbe({
    probe: { checks: ["logcat"] },
    stepIndex: 1,
    hasDevice: true,
    deps: {
      collectLogs: async () => ({ ok: false, detail: "crash line", crash: true }),
    },
  });
  assert.equal(failing.status, "fail");
  assert.equal(failing.crashDetected, true);
  assert.equal(failing.checks[0]?.detail, "crash line");

  const skipping = await runStepWatchdogProbe({
    probe: { checks: ["ui-tree"] },
    stepIndex: 2,
    hasDevice: true,
  });
  assert.equal(skipping.status, "skip");
  assert.match(skipping.checks[0]?.detail ?? "", /No ui-tree inspector/);

  const dryRun = await runStepWatchdogProbe({
    probe: { checks: ["ui-tree", "hang"] },
    stepIndex: 3,
    dryRun: true,
    hasDevice: true,
    deps: { inspectUiTree: async () => ({ ok: true }) },
  });
  assert.equal(dryRun.status, "skip");
  assert.equal(dryRun.checks.length, 2);
});

test("runStepWatchdogProbe bounds hung callbacks with a timeout", async () => {
  const result = await runStepWatchdogProbe({
    probe: { checks: ["ui-tree"] },
    stepIndex: 0,
    timeoutMs: 20,
    hasDevice: true,
    deps: { inspectUiTree: async () => {
      await sleep(200);
      return { ok: true };
    } },
  });
  assert.equal(result.status, "skip");
  assert.match(result.checks[0]?.detail ?? "", /Timed out/);
  assert.ok(result.checks[0]!.durationMs < 150);
});

test("runConfiguredStepWatchdogs and aggregateStepWatchdogResults summarize failures/crashes/hangs", async () => {
  const results = await runConfiguredStepWatchdogs({
    specs: [
      { checks: ["ui-tree"], stepIndex: 0 },
      { checks: ["hang"], stepName: "regex:^tap" },
    ],
    steps: [
      { stepIndex: 0, stepName: "open screen" },
      { stepIndex: 1, stepName: "tap submit" },
    ],
    hasDevice: true,
    deps: {
      inspectUiTree: async () => ({ ok: false, crash: true }),
      detectHang: async () => ({ ok: false, hang: true }),
    },
  });
  assert.equal(results.length, 2);
  const summary = aggregateStepWatchdogResults(results);
  assert.equal(summary.totalStepsProbed, 2);
  assert.equal(summary.failedSteps, 2);
  assert.equal(summary.crashCount, 1);
  assert.equal(summary.hangCount, 1);

  const clean: VerifyStepProbeResult[] = [
    { stepIndex: 0, phase: "step", status: "pass", checks: [{ kind: "ui-tree", status: "pass", durationMs: 1 }] },
  ];
  assert.deepEqual(aggregateStepWatchdogResults(clean), {
    totalStepsProbed: 1,
    failedSteps: 0,
    crashCount: 0,
    hangCount: 0,
  });
});

// ─── Probe config parsing (step phase backward compatibility) ───────────────

test("loadProbeConfig recognizes stepProbes and phase:step entries without breaking HTTP probes", () => {
  const dir = tempDir("m2e-step-probe-");
  try {
    const configPath = path.join(dir, "probes.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        probes: [
          { name: "health", url: "http://127.0.0.1:8080/health" },
          { name: "stepCrash", phase: "step", stepIndex: 0, checks: ["logcat", "hang"], logPattern: "FATAL" },
          { name: "stepTap", onStep: "tap submit", checks: ["ui-tree"] },
        ],
        stepProbes: [{ id: "stepPerf", stepName: "scroll", checks: ["perf"], settleMs: 5 }],
      }),
      "utf-8",
    );
    const config = loadProbeConfig(configPath, dir);
    assert.equal(config.probes.length, 1);
    assert.equal(config.probes[0]?.name, "health");
    assert.equal(config.stepProbes?.length, 3);
    assert.equal(config.stepProbes?.[0]?.phase, "step");
    assert.deepEqual(config.stepProbes?.[0]?.checks, ["logcat", "hang"]);
    assert.equal(config.stepProbes?.[0]?.logPattern, "FATAL");
    assert.equal(config.stepProbes?.[1]?.stepName, "tap submit");
    assert.equal(config.stepProbes?.[2]?.id, "stepPerf");
    assert.equal(config.stepProbes?.[2]?.settleMs, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadProbeConfig accepts a step-only config", () => {
  const dir = tempDir("m2e-step-only-");
  try {
    const configPath = path.join(dir, "probes.json");
    writeFileSync(
      configPath,
      JSON.stringify({ stepProbes: [{ checks: ["ui-tree"] }] }),
      "utf-8",
    );
    const config = loadProbeConfig(configPath, dir);
    assert.deepEqual(config.probes, []);
    assert.equal(config.stepProbes?.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Journeys ───────────────────────────────────────────────────────────────

test("discoverJourneyFiles finds sorted .mjs/.js/.ts journeys and ignores .d.ts", () => {
  const dir = tempDir("m2e-journey-discover-");
  try {
    writeJourney(dir, "zeta.journey.mjs", "export default async () => {};");
    writeJourney(dir, "alpha.journey.js", "export default async () => {};");
    writeJourney(dir, "middle.journey.ts", "export default async () => {};");
    writeJourney(dir, "types.journey.d.ts", "export {};");
    writeJourney(dir, "ignore.txt", "no");

    const files = discoverJourneyFiles(dir).map((file) => path.basename(file));
    assert.deepEqual(files, ["alpha.journey.js", "middle.journey.ts", "zeta.journey.mjs"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveJourneyInputs expands comma-separated paths and suite dirs deterministically", () => {
  const dir = tempDir("m2e-journey-resolve-");
  try {
    const a = writeJourney(dir, "a.journey.mjs", "export default async () => {};");
    const b = writeJourney(dir, "b.journey.mjs", "export default async () => {};");
    const resolvedExplicit = resolveJourneyInputs([`${path.basename(a)},${path.basename(b)}`], [], dir);
    assert.deepEqual(resolvedExplicit, [a, b]);
    const resolvedSuite = resolveJourneyInputs([], [dir], dir);
    assert.deepEqual(resolvedSuite, [a, b]);
    const deduped = resolveJourneyInputs([a], [dir], dir);
    assert.deepEqual(deduped, [a, b]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadJourneyModule supports default export and named run module", async () => {
  const dir = tempDir("m2e-journey-load-");
  try {
    const defaultFile = writeJourney(
      dir,
      "default.journey.mjs",
      "export default async (ctx) => { ctx.log('default ran'); };",
    );
    const namedFile = writeJourney(
      dir,
      "named.journey.mjs",
      "export const name = 'named'; export const timeoutMs = 1234; export async function run(ctx) { ctx.log('named ran'); };",
    );

    const defaultMod = await loadJourneyModule(defaultFile);
    assert.equal(typeof defaultMod.run, "function");
    const namedMod = await loadJourneyModule(namedFile);
    assert.equal(namedMod.name, "named");
    assert.equal(namedMod.timeoutMs, 1234);

    const missing = await loadJourneyModule(path.join(dir, "missing.journey.mjs")).catch((error) => error);
    assert.match(String(missing), /Journey file not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("executeVerifyJourney runs a passing journey with full step timeline", async () => {
  const dir = tempDir("m2e-journey-pass-");
  try {
    const file = writeJourney(
      dir,
      "pass.journey.mjs",
      `export const name = "passing";
export default async (ctx) => {
  ctx.assert(true, "sanity");
  const first = await ctx.step("first step", async () => 1);
  ctx.assert(first === 1, "first step value");
  await ctx.step("second step", async () => 2, { settleMs: 1 });
  await ctx.step("watched step", async () => 3, { watchdog: true });
};`,
    );
    const result = await executeVerifyJourney({
      filePath: file,
      platform: "android",
      target: "unit-target",
      artifactsDir: dir,
      sessionId: "journey-pass-session",
      watchdogRunner: async ({ stepIndex, stepName }) => ({
        stepIndex,
        stepName,
        phase: "step",
        status: "pass",
        checks: [{ kind: "ui-tree", status: "pass", durationMs: 1 }],
      }),
    });
    assert.equal(result.status, "passed");
    assert.equal(result.name, "passing");
    assert.equal(result.steps.length, 3);
    assert.deepEqual(result.steps.map((step) => step.name), ["first step", "second step", "watched step"]);
    assert.deepEqual(result.steps.map((step) => step.status), ["passed", "passed", "passed"]);
    assert.ok(result.steps.every((step) => step.durationMs >= 0));
    assert.equal(result.steps[2]?.watchdog?.status, "pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("executeVerifyJourney captures assertion failures and step timeline", async () => {
  const dir = tempDir("m2e-journey-fail-");
  try {
    const file = writeJourney(
      dir,
      "fail.journey.mjs",
      `export default async (ctx) => {
  await ctx.step("ok step", async () => 1);
  await ctx.step("bad step", async () => {
    ctx.assert(false, "intentional failure");
  });
};`,
    );
    const result = await executeVerifyJourney({
      filePath: file,
      platform: "ios",
      target: "unit-target",
      artifactsDir: dir,
    });
    assert.equal(result.status, "failed");
    assert.match(result.error ?? "", /intentional failure/);
    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[0]?.status, "passed");
    assert.equal(result.steps[1]?.status, "failed");
    assert.match(result.steps[1]?.error ?? "", /intentional failure/);

    const assertion = new VerifyJourneyAssertionError("boom");
    assert.equal(assertion.name, "VerifyJourneyAssertionError");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("executeVerifyJourney bounds hung journeys by timeout and skips in dryRun", async () => {
  const dir = tempDir("m2e-journey-timeout-");
  try {
    const file = writeJourney(
      dir,
      "hang.journey.mjs",
      "export default async () => { await new Promise((resolve) => setTimeout(resolve, 500)); };",
    );
    const started = Date.now();
    const timedOut = await executeVerifyJourney({
      filePath: file,
      platform: "android",
      target: "unit-target",
      artifactsDir: dir,
      timeoutMs: 20,
    });
    assert.equal(timedOut.status, "failed");
    assert.match(timedOut.error ?? "", /timed out/);
    assert.ok(Date.now() - started < 300);

    const skipped = await executeVerifyJourney({
      filePath: file,
      platform: "android",
      target: "unit-target",
      artifactsDir: dir,
      dryRun: true,
    });
    assert.equal(skipped.status, "skipped");
    assert.deepEqual(skipped.steps, []);
    assert.equal(existsSync(file), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Matrix ─────────────────────────────────────────────────────────────────

test("clampVerifyConcurrency clamps to 1..8 and respects claimCeiling", () => {
  assert.equal(clampVerifyConcurrency(undefined), 1);
  assert.equal(clampVerifyConcurrency(0), 1);
  assert.equal(clampVerifyConcurrency(99), 8);
  assert.equal(clampVerifyConcurrency(6), 6);
  assert.equal(clampVerifyConcurrency(8, 3), 3);
  assert.equal(clampVerifyConcurrency(8, 0), 1);
});

test("runConcurrentVerifyMatrix preserves input order when earlier items sleep longer", async () => {
  const results = await runConcurrentVerifyMatrix(
    [0, 1, 2, 3],
    async (item) => {
      await sleep(item === 0 ? 40 : 2);
      return item * 10;
    },
    { concurrency: 2 },
  );
  assert.deepEqual(results, [0, 10, 20, 30]);
  assert.deepEqual(await runConcurrentVerifyMatrix([], async () => 1, { concurrency: 4 }), []);
});

test("runConcurrentVerifyMatrix enforces claimCeiling and assigns isolated worker indices", async () => {
  let active = 0;
  let maxActive = 0;
  const results = await runConcurrentVerifyMatrix(
    ["a", "b", "c", "d"],
    async (_item, _index, workerIndex) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(15);
      active -= 1;
      return workerIndex;
    },
    { concurrency: 8, claimCeiling: 2 },
  );
  assert.equal(maxActive, 2);
  assert.deepEqual(results, [0, 1, 0, 1]);
});

test("reserveMatrixPortRange allocates disjoint ports across workers", () => {
  const first = reserveMatrixPortRange(0, 9100, 50);
  const second = reserveMatrixPortRange(1, 9100, 50);
  const third = reserveMatrixPortRange(2, 9100, 50);
  assert.deepEqual(first, { startPort: 9100, endPort: 9149 });
  assert.deepEqual(second, { startPort: 9150, endPort: 9199 });
  assert.deepEqual(third, { startPort: 9200, endPort: 9249 });
  assert.ok(first.endPort < second.startPort);
  assert.ok(second.endPort < third.startPort);
  assert.throws(() => reserveMatrixPortRange(-1, 9100, 50), /Invalid matrix workerIndex/);
  assert.throws(() => reserveMatrixPortRange(0, 9100, 0), /Invalid matrix port stride/);
  assert.throws(() => reserveMatrixPortRange(2000, 9100, 50), /exceeds 65535/);
});

test("resolveWorkerWorkDir creates isolated per-target directories", () => {
  const base = path.join(os.tmpdir(), "m2e-matrix-work");
  const first = resolveWorkerWorkDir(base, "ipad mini", 0);
  const second = resolveWorkerWorkDir(base, "ipad mini", 1);
  const other = resolveWorkerWorkDir(base, "android-device", 0);
  assert.equal(first, path.join(base, "targets", "ipad-mini", "slot-0"));
  assert.equal(second, path.join(base, "targets", "ipad-mini", "slot-1"));
  assert.equal(other, path.join(base, "targets", "android-device", "slot-0"));
  assert.notEqual(first, second);
  assert.notEqual(first, other);
});

// ─── CLI flag parsing ───────────────────────────────────────────────────────

test("parseVerifyArgs parses --journeys, --journey-suite, --concurrency, and --claim-ceiling", () => {
  const options = parseVerifyArgs([
    "--journeys",
    "one.journey.mjs,two.journey.js",
    "--journeys",
    "three.journey.ts",
    "--journey-suite",
    "./e2e/journeys",
    "--concurrency",
    "4",
    "--claim-ceiling",
    "2",
  ]);
  assert.deepEqual(options.journeys, ["one.journey.mjs,two.journey.js", "three.journey.ts"]);
  assert.equal(options.journeySuite, "./e2e/journeys");
  assert.equal(options.concurrency, 4);
  assert.equal(options.claimCeiling, 2);
  assert.equal(options.error, undefined);

  const invalid = parseVerifyArgs(["--concurrency", "9"]);
  assert.match(invalid.error ?? "", /Invalid --concurrency/);
  const invalidCeiling = parseVerifyArgs(["--claim-ceiling", "0"]);
  assert.match(invalidCeiling.error ?? "", /Invalid --claim-ceiling/);
});

test("project-config round-trips audit Geometry 2.0 fields and executeVerify forwards audit, explorer, and in-flight watchdog", async () => {
  const serialized = serializeProjectConfigYaml({
    version: 1,
    platform: "ios",
    deviceId: "sim-1",
    appId: "com.example.app",
    audit: {
      minCenterDistancePt: 28,
      floatingChromeIds: ["toolbar.floating", "panel.overlay"],
      containmentRules: [{ targetIdPrefix: "toolbar.item.", containerId: "toolbar.floating", tolerancePt: 4 }],
      checkTextTruncation: true,
    },
    explorer: {
      mode: "scoped",
      maxDepth: 2,
      seedTapIds: ["tab.editor", "menu.inspector"],
      scopeContainerId: "panel.inspector",
      scopeBounds: { x: 10, y: 20, width: 300, height: 400 },
    },
  });
  const parsed = parseProjectConfigYaml(serialized);
  assert.equal(parsed.audit?.minCenterDistancePt, 28);
  assert.deepEqual(parsed.audit?.floatingChromeIds, ["toolbar.floating", "panel.overlay"]);
  assert.deepEqual(parsed.audit?.containmentRules, [
    { targetIdPrefix: "toolbar.item.", containerId: "toolbar.floating", tolerancePt: 4 },
  ]);
  assert.equal(parsed.audit?.checkTextTruncation, true);

  const dir = tempDir("m2e-verify-forward-");
  try {
    const configPath = path.join(dir, "config.yaml");
    writeFileSync(configPath, serialized, "utf-8");
    const probePath = path.join(dir, "probes.json");
    writeFileSync(
      probePath,
      JSON.stringify({
        stepProbes: [{ stepName: "watched action", checks: ["ui-tree"] }],
      }),
      "utf-8",
    );
    const journeyPath = writeJourney(
      dir,
      "watched.journey.mjs",
      `export default async (ctx) => {
  await ctx.step("watched action", async () => 42, { watchdog: true });
};`,
    );

    const auditInputs: unknown[] = [];
    const stubServer = {
      invoke: async (toolName: string, input: Record<string, unknown>) => {
        if (toolName === "audit_ui_surface") {
          auditInputs.push(input);
        }
        return {
          status: "success",
          reasonCode: "OK",
          sessionId: "fwd-sess",
          durationMs: 1,
          attempts: 1,
          artifacts: [],
          data: {
            sessionId: "fwd-sess",
            surfaceName: "HomeScreen",
            totalNodes: 10,
            issueCounts: { total: 0 },
          },
          nextSuggestions: [],
        };
      },
    } as never;

    const exploreInputs: unknown[] = [];
    let watchdogCalls = 0;
    const origLog = console.log;
    console.log = () => {};
    let exitCode = 1;
    try {
      exitCode = await executeVerify(
        stubServer,
        [
          "--config",
          configPath,
          "--probe-config",
          probePath,
          "--journeys",
          journeyPath,
          "--audit",
          "--explore",
          "--output",
          path.join(dir, "out"),
        ],
        {
          runExplore: async (_srv, input) => {
            exploreInputs.push(input);
            return {
              success: true,
              runId: input.runId ?? "run",
              visitedPages: 1,
              failedCount: 0,
              durationMs: 1,
            };
          },
          stepWatchdogDeps: {
            inspectUiTree: async () => {
              watchdogCalls += 1;
              return { ok: true, detail: "tree ok" };
            },
          },
        },
        dir,
      );
    } finally {
      console.log = origLog;
    }

    assert.equal(exitCode, 0);
    assert.equal(auditInputs.length, 1);
    const auditInput = auditInputs[0] as Record<string, unknown>;
    assert.equal(auditInput.minCenterDistancePt, 28);
    assert.deepEqual(auditInput.floatingChromeIds, ["toolbar.floating", "panel.overlay"]);
    assert.deepEqual(auditInput.containmentRules, [
      { targetIdPrefix: "toolbar.item.", containerId: "toolbar.floating", tolerancePt: 4 },
    ]);
    assert.equal(auditInput.checkTextTruncation, true);

    assert.equal(exploreInputs.length, 1);
    const expInput = exploreInputs[0] as Record<string, unknown>;
    assert.deepEqual(expInput.seedTapIds, ["tab.editor", "menu.inspector"]);
    assert.equal(expInput.scopeContainerId, "panel.inspector");
    assert.deepEqual(expInput.scopeBounds, { x: 10, y: 20, width: 300, height: 400 });

    assert.equal(watchdogCalls, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
