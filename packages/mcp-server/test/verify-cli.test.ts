import http from "node:http";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runUnifiedCli } from "../src/cli/unified-cli.ts";
import { executeVerify, parseVerifyArgs } from "../src/cli/verify-command.ts";
import {
  allocateFreeLocalPort,
  executeVerifyProbes,
  isDirectLanOrLoopbackHttp,
  loadProbeConfig,
  resolveProbeTemplate,
} from "../src/cli/verify-probes.ts";

function result(data: Record<string, unknown> = {}, status: "success" | "failed" = "success") {
  return {
    status,
    reasonCode: status === "success" ? "OK" : "FLOW_FAILED",
    sessionId: "verify-sess",
    durationMs: 10,
    attempts: 1,
    artifacts: [],
    data: { sessionId: "verify-sess", ...data },
    nextSuggestions: status === "failed" ? ["Inspect selector and retry."] : [],
  };
}

function makeVerifyServer(opts: { failFlowName?: string; auditRegression?: boolean } = {}) {
  const invocations: Array<{ tool: string; input: Record<string, unknown> }> = [];
  const server = {
    invoke: async (tool: string, input: Record<string, unknown>) => {
      invocations.push({ tool, input });
      if (tool === "start_session") return result();
      if (tool === "record_screen") {
        return result({
          mode: input.mode,
          recordingId: "rec-verify",
          discarded: Boolean(input.discardOnStop),
          outputPath: String(input.outputPath ?? ""),
        });
      }
      if (tool === "run_flow") {
        const flowPath = String(input.flowPath ?? "");
        const shouldFail = Boolean(opts.failFlowName && flowPath.includes(opts.failFlowName));
        return result({ durationMs: 15 }, shouldFail ? "failed" : "success");
      }
      if (tool === "explain_last_failure") {
        return result({ found: true, actionId: "act-v1", attribution: { mostLikelyCause: "missing button" } });
      }
      if (tool === "suggest_known_remediation") {
        return result({ found: true, remediation: ["Use stable resourceId"] });
      }
      if (tool === "inspect_ui") {
        return result({
          summary: {
            sampleNodes: [{ resourceId: "btn_submit", clickable: true, enabled: true, scrollable: false }],
          },
        });
      }
      if (tool === "audit_ui_surface") {
        return result({
          dryRun: Boolean(input.dryRun),
          surfaceName: "HomeScreen",
          totalNodes: 20,
          issueCounts: { total: opts.auditRegression ? 2 : 0 },
          baselineDiff: {
            baselinePath: ".e2e/ui-baseline.json",
            mode: "compare",
            baselineFound: true,
            matchedSurface: true,
            baselineUpdated: false,
            newRegressions: opts.auditRegression
              ? [{ category: "severeSmallTargets", fingerprint: "fp", delta: 1, baselineCount: 0, currentCount: 1 }]
              : [],
            newIssueCounts: { total: opts.auditRegression ? 1 : 0 },
          },
        });
      }
      return result();
    },
  } as never;
  return { server, invocations };
}

async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T; stdout: string; stderr: string }> {
  const originalLog = console.log;
  const originalErr = console.error;
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  console.log = (...args: unknown[]) => stdoutLines.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => stderrLines.push(args.map(String).join(" "));
  try {
    return { result: await fn(), stdout: stdoutLines.join("\n"), stderr: stderrLines.join("\n") };
  } finally {
    console.log = originalLog;
    console.error = originalErr;
  }
}

test("parseVerifyArgs validates flags and rejects unknown options", () => {
  const parsed = parseVerifyArgs([
    "--flows", "flows/a.yaml",
    "--flows", "flows/dir",
    "--audit",
    "--no-explore",
    "--fail-fast",
    "--fail-on-regression",
    "--output", "out/verify",
    "--json",
  ]);
  assert.deepEqual(parsed.flows, ["flows/a.yaml", "flows/dir"]);
  assert.equal(parsed.audit, true);
  assert.equal(parsed.explore, false);
  assert.equal(parsed.failFast, true);
  assert.equal(parsed.failOnRegression, true);
  assert.equal(parsed.output, "out/verify");
  assert.equal(parsed.json, true);

  assert.match(parseVerifyArgs(["--bogus"]).error ?? "", /Unknown option/);
  assert.match(parseVerifyArgs(["--flows"]).error ?? "", /Missing value/);
  assert.match(parseVerifyArgs(["positional"]).error ?? "", /Unexpected argument/);
});

test("executeVerify orchestrates flows directory, UI audit, and Explorer into unified reports", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-verify-full-"));
  try {
    const flowsDir = path.join(dir, "flows");
    await mkdir(path.join(dir, ".e2e"), { recursive: true });
    await mkdir(flowsDir, { recursive: true });
    await writeFile(path.join(flowsDir, "01-a.yaml"), "appId: com.example.verify\n---\n- launchApp\n", "utf-8");
    await writeFile(path.join(flowsDir, "02-b.yaml"), "appId: com.example.verify\n---\n- launchApp\n", "utf-8");
    await writeFile(
      path.join(dir, ".e2e", "config.yaml"),
      [
        "version: 1",
        "platform: ios",
        "appId: com.example.verify",
        "verify:",
        "  flows:",
        "    - flows",
        "  audit: true",
        "  explore: true",
        "",
      ].join("\n"),
      "utf-8",
    );

    const { server } = makeVerifyServer();
    const outDir = path.join(dir, "verify-out");
    const captured = await captureConsole(() =>
      executeVerify(
        server,
        ["--output", outDir, "--json"],
        {
          runExplore: async (_srv, input) => {
            const runId = input.runId ?? "run-1";
            const runDir = path.join(input.reportDir ?? outDir, runId);
            await mkdir(runDir, { recursive: true });
            const htmlPath = path.join(runDir, "report.html");
            const summaryPath = path.join(runDir, "summary.json");
            await writeFile(htmlPath, "<!doctype html><html><body>explorer</body></html>", "utf-8");
            await writeFile(summaryPath, "{}", "utf-8");
            return {
              success: true,
              exitCode: 0,
              visitedPages: 7,
              failedCount: 0,
              durationMs: 120,
              reportPath: path.join(input.reportDir ?? outDir, "index.json"),
              runId,
              runDir,
              reportHtmlPath: htmlPath,
              summaryJsonPath: summaryPath,
              stage: "complete",
            };
          },
        },
        dir,
      ),
    );

    assert.equal(captured.result, 0);
    const summary = JSON.parse(captured.stdout) as {
      overallStatus: string;
      flows: { passed: number; total: number };
      audit: { status: string };
      explorer: { status: string; visitedPages: number; htmlReportRelPath: string };
      artifacts: { summaryJsonPath: string; reportMdPath: string; reportHtmlPath: string };
    };
    assert.equal(summary.overallStatus, "passed");
    assert.equal(summary.flows.passed, 2);
    assert.equal(summary.flows.total, 2);
    assert.equal(summary.audit.status, "passed");
    assert.equal(summary.explorer.status, "passed");
    assert.equal(summary.explorer.visitedPages, 7);
    assert.match(summary.explorer.htmlReportRelPath, /^explore\/.+\/report\.html$/);

    assert.equal(existsSync(summary.artifacts.summaryJsonPath), true);
    assert.equal(existsSync(summary.artifacts.reportMdPath), true);
    assert.equal(existsSync(summary.artifacts.reportHtmlPath), true);

    const md = await readFile(summary.artifacts.reportMdPath, "utf-8");
    assert.match(md, /explore\/.+\/report\.html/);
    const html = await readFile(summary.artifacts.reportHtmlPath, "utf-8");
    assert.match(html, /^<!doctype html>/);
    assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)\s*=\s*["']https?:/i);
    assert.match(html, /2\/2/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeVerify fails exit code 1 on flow failure or audit regression and handles --dry-run", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-verify-fail-"));
  try {
    const flowPath = path.join(dir, "smoke.yaml");
    await writeFile(flowPath, 'appId: "com.example.fail"\n---\n- tapOn: "Missing"\n', "utf-8");

    const { server } = makeVerifyServer({ failFlowName: "smoke.yaml", auditRegression: true });
    const outDir = path.join(dir, "out-fail");
    const failedRun = await captureConsole(() =>
      executeVerify(
        server,
        ["--flows", flowPath, "--audit", "--explore", "--app-id", "com.example.fail", "--fail-on-regression", "--dry-run", "--output", outDir, "--json"],
        { runExplore: async () => { throw new Error("should skip under dry-run"); } },
        dir,
      ),
    );
    assert.equal(failedRun.result, 1);
    const parsed = JSON.parse(failedRun.stdout) as {
      overallStatus: string;
      flows: { entries: Array<{ healProposal?: { proposalOnly: boolean } }> };
      audit: { status: string; regressionDetected: boolean };
      explorer: { status: string };
    };
    assert.equal(parsed.overallStatus, "failed");
    assert.equal(parsed.flows.entries[0]?.healProposal?.proposalOnly, true);
    assert.equal(parsed.audit.status, "failed");
    assert.equal(parsed.audit.regressionDetected, true);
    assert.equal(parsed.explorer.status, "skipped_dry_run");

    const nothingRun = await captureConsole(() => executeVerify(server, [], {}, dir));
    assert.equal(nothingRun.result, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unified CLI dispatches verify and prints verify usage in help", async () => {
  let called = false;
  const code = await runUnifiedCli(["verify", "--help"], {
    executeVerify: async () => {
      called = true;
      return 0;
    },
  });
  assert.equal(code, 0);
  assert.equal(called, true);

  const help = await captureConsole(() => runUnifiedCli(["--help"]));
  assert.match(help.stdout, /mobile-e2e-mcp verify \[options\]/);
});

test("parseVerifyArgs supports probe-config, matrix targets, and rejects invalid/duplicate targets", () => {
  const parsed = parseVerifyArgs([
    "--probe-config", "probes.json",
    "--update-probe-baseline",
    "--target", "ipad-pro:ios:UDID-1",
    "--target", "ipad-mini:ios:UDID-2",
    "--matrix-config", "matrix.json",
  ]);
  assert.equal(parsed.probeConfig, "probes.json");
  assert.equal(parsed.updateProbeBaseline, true);
  assert.equal(parsed.targets.length, 2);
  assert.deepEqual(parsed.targets[1], { label: "ipad-mini", platform: "ios", deviceId: "UDID-2" });
  assert.equal(parsed.matrixConfig, "matrix.json");

  assert.match(parseVerifyArgs(["--target", "bad"]).error ?? "", /Invalid --target/);
  assert.match(parseVerifyArgs(["--target", "a:ios", "--target", "a:ios"]).error ?? "", /Duplicate --target/);
});

test("executeVerify evaluates probes with baseline ratchet, emits failure-packet.json, and handles multi-target matrix", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-verify-probe-matrix-"));
  try {
    const flowPath = path.join(dir, "smoke.yaml");
    const failFlowPath = path.join(dir, "fail-mini.yaml");
    const probeConfigPath = path.join(dir, "probes.json");
    const baselinePath = path.join(dir, "perf-baseline.json");
    const matrixPath = path.join(dir, "matrix.json");

    await writeFile(flowPath, "appId: com.example.verify\n---\n- launchApp\n", "utf-8");
    await writeFile(failFlowPath, "appId: com.example.verify\n---\n- launchApp\n", "utf-8");
    await writeFile(
      probeConfigPath,
      JSON.stringify({
        baselinePath: "perf-baseline.json",
        probes: [
          {
            name: "fps",
            url: "http://127.0.0.1:8091/debug/fps",
            assertions: [
              { path: "jankLast1s", op: "lte", value: 2 },
              { path: "measuredFrameP50Ms", op: "lte", value: 33.4, maxRatioOfBaseline: 1.5 },
            ],
          },
        ],
      }),
      "utf-8",
    );

    const { server } = makeVerifyServer({ failFlowName: "fail-mini.yaml" });

    // 1. Live passing probe run with --update-probe-baseline writes baseline and omits failure-packet.json
    const passOut = path.join(dir, "out-pass");
    const passRun = await captureConsole(() =>
      executeVerify(
        server,
        ["--flows", flowPath, "--probe-config", probeConfigPath, "--update-probe-baseline", "--output", passOut, "--json"],
        {
          fetchProbe: async () => ({
            ok: true,
            status: 200,
            bodyText: JSON.stringify({ jankLast1s: 0, measuredFrameP50Ms: 8.3 }),
          }),
        },
        dir,
      ),
    );
    assert.equal(passRun.result, 0);
    assert.equal(existsSync(baselinePath), true);
    assert.equal(existsSync(path.join(passOut, "failure-packet.json")), false);

    // 2. Regression exceeding maxRatioOfBaseline (8.3 * 1.5 = 12.45) fails and writes failure-packet.json
    const regOut = path.join(dir, "out-reg");
    const regRun = await captureConsole(() =>
      executeVerify(
        server,
        ["--flows", flowPath, "--probe-config", probeConfigPath, "--output", regOut, "--json"],
        {
          fetchProbe: async () => ({
            ok: true,
            status: 200,
            bodyText: JSON.stringify({ jankLast1s: 0, measuredFrameP50Ms: 20.0 }),
          }),
        },
        dir,
      ),
    );
    assert.equal(regRun.result, 1);
    assert.equal(existsSync(path.join(regOut, "failure-packet.json")), true);
    const packet = JSON.parse(await readFile(path.join(regOut, "failure-packet.json"), "utf-8")) as {
      schemaVersion: string;
      failedStages: string[];
      failedProbes: Array<{ name: string; failures: string[] }>;
    };
    assert.equal(packet.schemaVersion, "e2e-failure-packet/v1");
    assert.deepEqual(packet.failedStages, ["probes"]);
    assert.equal(packet.failedProbes[0]?.name, "fps");

    // 3. Dry-run skips HTTP probe fetches
    let fetchedInDryRun = false;
    const dryRun = await captureConsole(() =>
      executeVerify(
        server,
        ["--flows", flowPath, "--probe-config", probeConfigPath, "--dry-run", "--output", path.join(dir, "out-dry"), "--json"],
        {
          fetchProbe: async () => {
            fetchedInDryRun = true;
            return { ok: true, status: 200, bodyText: "{}" };
          },
        },
        dir,
      ),
    );
    assert.equal(dryRun.result, 0);
    assert.equal(fetchedInDryRun, false);

    // 4. Multi-target matrix config produces per-target folders and top-level summary + failure packet on failure
    await writeFile(
      matrixPath,
      JSON.stringify({
        targets: [
          { label: "ipad-pro", platform: "ios", deviceId: "UDID-PRO" },
          { label: "ipad-mini", platform: "ios", deviceId: "UDID-MINI" },
        ],
      }),
      "utf-8",
    );
    const matrixOut = path.join(dir, "out-matrix");
    const matrixRun = await captureConsole(() =>
      executeVerify(
        server,
        ["--flows", failFlowPath, "--matrix-config", matrixPath, "--output", matrixOut, "--json"],
        {},
        dir,
      ),
    );
    assert.equal(matrixRun.result, 1);
    const matrixSummary = JSON.parse(matrixRun.stdout) as {
      matrix: { enabled: boolean; total: number; failed: number; targets: Array<{ label: string; reportHtmlRelPath: string }> };
      artifacts: { failurePacketPath?: string; reportHtmlPath: string };
    };
    assert.equal(matrixSummary.matrix.enabled, true);
    assert.equal(matrixSummary.matrix.total, 2);
    assert.equal(matrixSummary.matrix.failed, 2);
    assert.equal(existsSync(path.join(matrixOut, "targets", "ipad-pro", "summary.json")), true);
    assert.equal(existsSync(path.join(matrixOut, "targets", "ipad-mini", "failure-packet.json")), true);
    assert.equal(existsSync(matrixSummary.artifacts.failurePacketPath ?? ""), true);

    // 5. Invalid probe/matrix path returns exit code 2
    const badCfgRun = await captureConsole(() =>
      executeVerify(server, ["--probe-config", "does-not-exist.json"], {}, dir),
    );
    assert.equal(badCfgRun.result, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify-probes supports port allocation, template variables, proxy bypass, phase, polling, multi-sample aggregation, and forbiddenFields", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-probes-v2-"));
  const originalHttpProxy = process.env.HTTP_PROXY;
  const originalAllProxy = process.env.ALL_PROXY;
  process.env.HTTP_PROXY = "http://127.0.0.1:9";
  process.env.ALL_PROXY = "socks5://127.0.0.1:9";

  assert.equal(isDirectLanOrLoopbackHttp("http://127.0.0.1:8091/health"), true);
  assert.equal(isDirectLanOrLoopbackHttp("http://192.168.1.55:8080/ping"), true);
  assert.equal(isDirectLanOrLoopbackHttp("http://my-mac.local:8080/ping"), true);
  assert.equal(isDirectLanOrLoopbackHttp("https://api.example.com/status"), false);
  assert.equal(resolveProbeTemplate("http://127.0.0.1:${debugPort}/seed", { debugPort: 8123 }), "http://127.0.0.1:8123/seed");

  let callIndex = 0;
  let sampleIndex = 0;
  let capturedMethod = "";
  let capturedHeader = "";
  let capturedBody = "";

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const urlPath = req.url ?? "/";
      if (urlPath === "/preflight") {
        capturedMethod = req.method ?? "";
        capturedHeader = String(req.headers["x-test-token"] ?? "");
        capturedBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ready: true }));
        return;
      }
      if (urlPath === "/poll") {
        callIndex += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ready: callIndex >= 2 }));
        return;
      }
      if (urlPath === "/metrics") {
        const latencies = [12, 95, 14];
        const latencyMs = latencies[sampleIndex] ?? 14;
        sampleIndex += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ latencyMs }));
        return;
      }
      if (urlPath === "/forbidden") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, internalError: "boom" }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
  });

  try {
    const port = await allocateFreeLocalPort(48100, 48200, "127.0.0.1");
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));

    const configPath = path.join(dir, "probes.json");
    await writeFile(
      configPath,
      JSON.stringify({
        forbiddenFields: ["internalError"],
        probes: [
          {
            name: "seed-state",
            phase: "preflight",
            method: "POST",
            url: "http://127.0.0.1:${debugPort}/preflight",
            headers: { "x-test-token": "${token}" },
            body: { mode: "${mode}" },
            assertions: [{ path: "ready", op: "eq", value: true }],
          },
          {
            name: "wait-ready",
            phase: "verify",
            url: "http://127.0.0.1:${debugPort}/poll",
            pollUntilMatch: true,
            pollTimeoutMs: 2000,
            pollIntervalMs: 10,
            assertions: [{ path: "ready", op: "eq", value: true }],
          },
          {
            name: "stable-latency",
            phase: "verify",
            url: "http://127.0.0.1:${debugPort}/metrics",
            samples: 3,
            sampleIntervalMs: 5,
            aggregate: "median",
            assertions: [{ path: "latencyMs", op: "lte", value: 20 }],
          },
          {
            name: "leak-check",
            phase: "teardown",
            url: "http://127.0.0.1:${debugPort}/forbidden",
            assertions: [{ path: "ok", op: "eq", value: true }],
          },
        ],
      }),
      "utf8",
    );

    const loaded = loadProbeConfig(configPath, dir);
    const variables = { debugPort: port, token: "abc123", mode: "fast" };

    const preflightSummary = await executeVerifyProbes({
      config: loaded,
      cwd: dir,
      outputDirAbs: path.join(dir, "out-preflight"),
      dryRun: false,
      phase: "preflight",
      variables,
    });
    assert.equal(preflightSummary.status, "passed");
    assert.equal(preflightSummary.total, 1);
    assert.equal(capturedMethod, "POST");
    assert.equal(capturedHeader, "abc123");
    assert.deepEqual(JSON.parse(capturedBody), { mode: "fast" });

    const verifySummary = await executeVerifyProbes({
      config: loaded,
      cwd: dir,
      outputDirAbs: path.join(dir, "out-verify"),
      dryRun: false,
      phase: "verify",
      variables,
    });
    assert.equal(verifySummary.status, "passed");
    assert.equal(verifySummary.total, 2);
    assert.equal(verifySummary.entries[0]?.attempts, 2);
    assert.equal(verifySummary.entries[1]?.sampleCount, 3);
    assert.equal(verifySummary.entries[1]?.aggregateMode, "median");
    assert.equal(verifySummary.entries[1]?.metrics.latencyMs, 14);

    const teardownSummary = await executeVerifyProbes({
      config: loaded,
      cwd: dir,
      outputDirAbs: path.join(dir, "out-teardown"),
      dryRun: false,
      phase: "teardown",
      variables,
    });
    assert.equal(teardownSummary.status, "failed");
    assert.match(teardownSummary.entries[0]?.failures[0] ?? "", /forbidden field present/);
  } finally {
    if (originalHttpProxy === undefined) delete process.env.HTTP_PROXY;
    else process.env.HTTP_PROXY = originalHttpProxy;
    if (originalAllProxy === undefined) delete process.env.ALL_PROXY;
    else process.env.ALL_PROXY = originalAllProxy;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeVerify wires --lock-simulator, --allocate-debug-port, --probe-var, and phased probes in order", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-verify-wiring-"));
  try {
    const flowPath = path.join(dir, "smoke.yaml");
    const probeConfigPath = path.join(dir, "phased-probes.json");
    const outDir = path.join(dir, "out");
    await writeFile(flowPath, "- launchApp: com.example.app\n", "utf8");
    await writeFile(
      probeConfigPath,
      JSON.stringify({
        probes: [
          {
            name: "pre-ping",
            phase: "preflight",
            url: "http://127.0.0.1:${debugPort}/ping?env=${mode}",
            assertions: [{ path: "ready", op: "eq", value: true }],
          },
          {
            name: "mid-fps",
            phase: "verify",
            url: "http://127.0.0.1:${debugPort}/fps",
            assertions: [{ path: "fps", op: "gte", value: 55 }],
          },
          {
            name: "post-crash",
            phase: "teardown",
            url: "http://127.0.0.1:${debugPort}/crash",
            assertions: [{ path: "crashed", op: "eq", value: false }],
          },
        ],
      }),
      "utf8",
    );

    const parsed = parseVerifyArgs([
      "--flows", flowPath,
      "--probe-config", probeConfigPath,
      "--allocate-debug-port",
      "--lock-simulator",
      "--probe-var", "mode=e2e",
      "--platform", "ios",
      "--device-id", "SIM-VERIFY-1",
    ]);
    assert.equal(parsed.allocateDebugPort, true);
    assert.equal(parsed.lockSimulator, true);
    assert.deepEqual(parsed.probeVars, { mode: "e2e" });

    const events: string[] = [];
    const seenUrls: string[] = [];
    const server = {
      invoke: async (tool: string) => {
        if (tool === "run_flow") events.push("flow");
        if (tool === "audit_ui_surface") events.push("audit");
        return result({
          dryRun: false,
          surfaceName: "Home",
          totalNodes: 5,
          issueCounts: { total: 0 },
        });
      },
    } as never;

    const captured = await captureConsole(() =>
      executeVerify(
        server,
        [
          "--platform", "ios",
          "--device-id", "SIM-VERIFY-1",
          "--app-id", "com.example.app",
          "--flows", flowPath,
          "--audit",
          "--no-explore",
          "--probe-config", probeConfigPath,
          "--allocate-debug-port",
          "--lock-simulator",
          "--probe-var", "mode=e2e",
          "--output", outDir,
          "--json",
        ],
        {
          allocateFreeLocalPort: async () => 8129,
          withSimulatorLock: async (udid, fn) => {
            events.push(`lock:acquire:${udid}`);
            try {
              return await fn({ udid, lockDir: "/tmp/mock.lock", pid: process.pid, release: async () => {} });
            } finally {
              events.push(`lock:release:${udid}`);
            }
          },
          fetchProbe: async (url) => {
            seenUrls.push(url);
            if (url.includes("/ping")) {
              events.push("probe:preflight");
              return { ok: true, status: 200, bodyText: JSON.stringify({ ready: true }) };
            }
            if (url.includes("/fps")) {
              events.push("probe:verify");
              return { ok: true, status: 200, bodyText: JSON.stringify({ fps: 60 }) };
            }
            events.push("probe:teardown");
            return { ok: true, status: 200, bodyText: JSON.stringify({ crashed: false }) };
          },
        },
        dir,
      ),
    );

    assert.equal(captured.result, 0);
    assert.deepEqual(seenUrls, [
      "http://127.0.0.1:8129/ping?env=e2e",
      "http://127.0.0.1:8129/fps",
      "http://127.0.0.1:8129/crash",
    ]);
    assert.deepEqual(events, [
      "lock:acquire:SIM-VERIFY-1",
      "probe:preflight",
      "flow",
      "audit",
      "probe:verify",
      "probe:teardown",
      "lock:release:SIM-VERIFY-1",
    ]);
    const summary = JSON.parse(captured.stdout) as {
      provenance?: { worktreeSlug: string };
      probes: { status: string; total: number; passed: number; entries: Array<{ name: string; phase?: string }> };
    };
    assert.equal(summary.probes.status, "passed");
    assert.equal(summary.probes.total, 3);
    assert.equal(summary.probes.passed, 3);
    assert.deepEqual(summary.probes.entries.map((e) => e.name), ["pre-ping", "mid-fps", "post-crash"]);
    assert.equal(typeof summary.provenance?.worktreeSlug, "string");
    const sharedOpts = parseVerifyArgs(["--shared-artifacts", "--audit"]);
    assert.equal(sharedOpts.sharedArtifacts, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verify probes support max_of dual-bound ratchets, atomic baselines with metadata, and Markdown/HTML ratchet breakdown", async () => {
  const { formatVerifyHtml, formatVerifyMarkdown } = await import("../src/cli/verify-report.ts");
  const { buildPerfBaselineDocument, evaluatePerfRatchet, loadPerfBaseline, writePerfBaselineAtomic } =
    await import("../src/cli/verify-probes.ts");
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-perf-ratchet-"));
  try {
    const baselinePath = path.join(dir, "baselines", "perf-baseline.json");
    const configPath = path.join(dir, "perf-probes.json");

    // Seed baseline with small base=2 -> max_of(2*1.8=3.6, 2+20=22) = 22
    const doc = buildPerfBaselineDocument({
      target: "ipad",
      disclaimer: "Same-host simulator ratchet only.",
      forbiddenFieldsExcluded: ["last_frame_ms", "total_jank"],
      metadata: { target: "ipad", deviceName: "iPad Pro", osVersion: "iOS 18.2" },
      metrics: { measuredFrameP50Ms: 2, p90Ms: 12 },
    });
    writePerfBaselineAtomic(baselinePath, {
      ...doc,
      probes: {
        fps: { p90Ms: 2 },
      },
    });
    const loadedDoc = loadPerfBaseline(baselinePath);
    assert.equal(loadedDoc?.schemaVersion, "e2e-perf-baseline/v1");

    const standalonePass = evaluatePerfRatchet(
      { measuredFrameP50Ms: 15 },
      { measuredFrameP50Ms: 2 },
      { measuredFrameP50Ms: { factor: 1.8, minAbsDelta: 20 } },
    );
    assert.equal(standalonePass.passed, true);
    assert.equal(standalonePass.details.measuredFrameP50Ms?.limit, 22);

    const standaloneFail = evaluatePerfRatchet(
      { measuredFrameP50Ms: 25 },
      { measuredFrameP50Ms: 2 },
      { measuredFrameP50Ms: { factor: 1.8, minAbsDelta: 20 } },
    );
    assert.equal(standaloneFail.passed, false);
    assert.equal(standaloneFail.regressions.length, 1);

    await writeFile(
      configPath,
      JSON.stringify({
        baselinePath,
        baselineMetadata: { target: "ipad", deviceName: "iPad Pro" },
        forbiddenFields: ["last_frame_ms"],
        probes: [
          {
            name: "fps",
            url: "http://127.0.0.1:8091/fps",
            assertions: [
              { path: "p90Ms", op: "lte", value: 100, maxRatioOfBaseline: 1.8, minAbsDelta: 20, ratchetMode: "max_of" },
            ],
          },
        ],
      }),
      "utf8",
    );

    const config = loadProbeConfig(configPath, dir);
    // p90Ms=15 <= limit 22 -> should pass and update baseline when updateBaseline=true
    const passSummary = await executeVerifyProbes({
      config,
      cwd: dir,
      outputDirAbs: path.join(dir, "out-pass"),
      dryRun: false,
      updateBaseline: true,
      fetchProbe: async () => ({ ok: true, status: 200, bodyText: JSON.stringify({ p90Ms: 15 }) }),
    });
    assert.equal(passSummary.status, "passed");
    assert.equal(passSummary.baselineUpdated, true);
    assert.equal(passSummary.entries[0]?.ratchetDetails?.[0]?.limit, 22);
    assert.equal(passSummary.entries[0]?.ratchetDetails?.[0]?.regressed, false);

    const updatedRaw = JSON.parse(await readFile(baselinePath, "utf8")) as {
      metadata?: { target?: string };
      forbiddenFieldsExcluded?: string[];
      probes?: Record<string, Record<string, number>>;
    };
    assert.equal(updatedRaw.metadata?.target, "ipad");
    assert.deepEqual(updatedRaw.forbiddenFieldsExcluded, ["last_frame_ms"]);
    assert.equal(updatedRaw.probes?.fps?.p90Ms, 15);

    // Next check at p90Ms=50 > max(15*1.8=27, 15+20=35) = 35 -> should fail
    const failSummary = await executeVerifyProbes({
      config,
      cwd: dir,
      outputDirAbs: path.join(dir, "out-fail"),
      dryRun: false,
      fetchProbe: async () => ({ ok: true, status: 200, bodyText: JSON.stringify({ p90Ms: 50 }) }),
    });
    assert.equal(failSummary.status, "failed");
    assert.equal(failSummary.entries[0]?.ratchetDetails?.[0]?.limit, 35);
    assert.equal(failSummary.entries[0]?.ratchetDetails?.[0]?.regressed, true);
    assert.match(failSummary.entries[0]?.failures[0] ?? "", /dual-bound ratchet/);

    const fakeSuite = {
      schemaVersion: "e2e-verify-summary/v1" as const,
      runId: "r-ratchet",
      overallStatus: "failed" as const,
      dryRun: false,
      platform: "ios" as const,
      startedAt: "2026-12-01T00:00:00.000Z",
      completedAt: "2026-12-01T00:00:01.000Z",
      durationMs: 1000,
      outputDir: dir,
      flows: { enabled: false, total: 0, passed: 0, failed: 0, entries: [] },
      audit: { enabled: false, status: "skipped" as const, nextSuggestions: [] },
      explorer: { enabled: false, status: "skipped" as const },
      probes: failSummary,
      artifacts: { summaryJsonPath: "summary.json", reportMdPath: "report.md", reportHtmlPath: "report.html" },
      nextSuggestions: [],
    };
    assert.match(formatVerifyMarkdown(fakeSuite), /ratchets: p90Ms: 50 <= 35 \(base=15, EXCEEDED\)/);
    assert.match(formatVerifyHtml(fakeSuite), /ratchets: p90Ms: 50 &lt;= 35 \(base=15, EXCEEDED\)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("executeVerify supports --device-family / --slot-prefix allocation and --clean-sandbox-path before flows", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-verify-alloc-"));
  try {
    const flowPath = path.join(dir, "smoke.yaml");
    const outDir = path.join(dir, "out");
    await writeFile(flowPath, "- launchApp: com.example.app\n", "utf8");

    const parsed = parseVerifyArgs([
      "--platform", "ios",
      "--device-family", "ipad-mini",
      "--slot-prefix", "M2E-UT-",
      "--clean-sandbox-path", "Library/Application Support/TestRuns/run-7",
      "--flows", flowPath,
    ]);
    assert.equal(parsed.deviceFamily, "ipad-mini");
    assert.equal(parsed.slotPrefix, "M2E-UT-");
    assert.deepEqual(parsed.cleanSandboxPaths, ["Library/Application Support/TestRuns/run-7"]);

    const events: string[] = [];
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
              ios: [{ id: "SIM-MINI-9", name: "iPad mini (A17 Pro)", platform: "ios", state: "Booted", available: true }],
            },
            nextSuggestions: [],
          };
        }
        if (tool === "start_session") {
          events.push(`start_session:${String(input.deviceId)}`);
          return result({ sessionId: "verify-sess-alloc", deviceId: input.deviceId });
        }
        if (tool === "run_flow") {
          events.push("flow");
        }
        return result({ dryRun: false });
      },
    } as never;

    const captured = await captureConsole(() =>
      executeVerify(
        server,
        [
          "--platform", "ios",
          "--app-id", "com.example.app",
          "--device-family", "ipad-mini",
          "--slot-prefix", "M2E-UT-",
          "--clean-sandbox-path", "Library/Application Support/TestRuns/run-7",
          "--lock-simulator",
          "--flows", flowPath,
          "--no-audit",
          "--no-explore",
          "--output", outDir,
          "--json",
        ],
        {
          selectUnlockedIosSimulator: async (devices) => ({
            selected: devices[0],
            checked: [],
            skippedLockedCount: 0,
          }),
          withSimulatorLock: async (udid, fn) => {
            events.push(`lock:${udid}`);
            return fn({ udid, lockDir: "/tmp/mock.lock", pid: process.pid, release: async () => {} });
          },
          removeIosAppSandboxPath: async ({ udid, relativePath }) => {
            events.push(`clean:${udid}:${relativePath}`);
            return { removed: true };
          },
        },
        dir,
      ),
    );
    assert.equal(captured.result, 0);
    assert.deepEqual(events, [
      "list_devices",
      "lock:SIM-MINI-9",
      "clean:SIM-MINI-9:Library/Application Support/TestRuns/run-7",
      "start_session:SIM-MINI-9",
      "flow",
    ]);
    const summary = JSON.parse(captured.stdout) as { deviceId?: string };
    assert.equal(summary.deviceId, "SIM-MINI-9");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
