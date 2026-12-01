import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkBundleFreshnessWarning } from "../src/cli/bundle-freshness.ts";
import {
  collectGitProvenance,
  resolveArtifactBaseDir,
  resolveCommonRepoRoot,
  resolveWorktreeSlug,
} from "../src/cli/provenance.ts";
import {
  executePrune,
  freezeReleaseBaseline,
  listArtifactInventory,
  normalizeReleaseVersionTag,
  parsePruneArgs,
  runPruneArtifacts,
} from "../src/cli/prune-command.ts";
import { runUnifiedCli } from "../src/cli/unified-cli.ts";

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

test("prune CLI prunes old artifacts safely while preserving keep-last and protected baselines", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-prune-"));
  const artifactsDir = path.join(dir, "artifacts");
  await mkdir(artifactsDir, { recursive: true });
  try {
    const runOld = path.join(artifactsDir, "run-01-old");
    const runMid = path.join(artifactsDir, "run-02-mid");
    const runNew = path.join(artifactsDir, "run-03-new");
    const baseline = path.join(artifactsDir, "ui-baseline.json");
    const configFile = path.join(artifactsDir, "config.yaml");

    for (const d of [runOld, runMid, runNew]) {
      await mkdir(d, { recursive: true });
      await writeFile(path.join(d, "summary.json"), "{\"ok\":true}", "utf8");
    }
    await writeFile(baseline, "{\"schemaVersion\":1}", "utf8");
    await writeFile(configFile, "platform: ios\n", "utf8");

    const nowMs = Date.now();
    await utimes(runOld, new Date(nowMs - 30 * 86_400_000), new Date(nowMs - 30 * 86_400_000));
    await utimes(runMid, new Date(nowMs - 5 * 86_400_000), new Date(nowMs - 5 * 86_400_000));
    await utimes(runNew, new Date(nowMs - 60_000), new Date(nowMs - 60_000));

    const parsed = parsePruneArgs(["--artifacts-dir", "artifacts", "--keep-last", "1", "--dry-run", "--json"]);
    assert.equal(parsed.error, undefined);
    assert.equal(parsed.keepLast, 1);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.json, true);

    // Dry run reports without deleting
    const dryReport = runPruneArtifacts({
      cwd: dir,
      artifactsDirs: ["artifacts"],
      keepLast: 1,
      dryRun: true,
      nowMs,
    });
    assert.equal(dryReport.kept, 1);
    assert.equal(dryReport.pruned, 2);
    assert.ok(dryReport.reclaimedBytes > 0);
    assert.equal(existsSync(runOld), true);

    // Real prune with maxAgeDays=14 prunes only 30d run while preserving runMid, runNew, baseline, config
    const ageReport = runPruneArtifacts({
      cwd: dir,
      artifactsDirs: ["artifacts"],
      keepLast: 1,
      maxAgeDays: 14,
      dryRun: false,
      nowMs,
    });
    assert.equal(ageReport.pruned, 1);
    assert.equal(existsSync(runOld), false);
    assert.equal(existsSync(runMid), true);
    assert.equal(existsSync(runNew), true);
    assert.equal(existsSync(baseline), true);
    assert.equal(existsSync(configFile), true);

    // Unified CLI dispatch supports `prune --json`
    const cliRun = await captureConsole(() =>
      runUnifiedCli(["prune", "--artifacts-dir", "artifacts", "--keep-last", "1", "--json"], {}, dir),
    );
    assert.equal(cliRun.result, 0);
    const jsonOut = JSON.parse(cliRun.stdout) as { pruned: number; kept: number };
    assert.equal(jsonOut.kept, 1);
    assert.equal(jsonOut.pruned, 1);
    assert.equal(existsSync(runMid), false);
    assert.equal(existsSync(runNew), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkBundleFreshnessWarning detects stale bundles and stays silent under JSON or opt-out", async () => {
  const repo = await mkdtemp(path.join(os.tmpdir(), "m2e-freshness-"));
  try {
    const bundleDir = path.join(repo, "packages/mcp-server/bundle");
    const srcDir = path.join(repo, "packages/mcp-server/src");
    const bundleFile = path.join(bundleDir, "index.cjs");
    const srcFile = path.join(srcDir, "index.ts");
    await mkdir(bundleDir, { recursive: true });
    await mkdir(srcDir, { recursive: true });
    await writeFile(bundleFile, "// bundle\n", "utf8");
    await writeFile(srcFile, "export {};\n", "utf8");

    const nowMs = Date.now();
    // Newer bundle -> clean
    await utimes(srcFile, new Date(nowMs - 10_000), new Date(nowMs - 10_000));
    await utimes(bundleFile, new Date(nowMs), new Date(nowMs));
    assert.equal(checkBundleFreshnessWarning({ repoRoot: repo, env: {} }), null);

    // Older bundle -> warning
    await utimes(bundleFile, new Date(nowMs - 20_000), new Date(nowMs - 20_000));
    await utimes(srcFile, new Date(nowMs), new Date(nowMs));
    const warn = checkBundleFreshnessWarning({ repoRoot: repo, env: {} });
    assert.match(warn ?? "", /bundle\/index\.cjs is older than workspace src/);

    // Env opt-out suppresses warning
    assert.equal(
      checkBundleFreshnessWarning({ repoRoot: repo, env: { MOBILE_E2E_SKIP_FRESHNESS_CHECK: "1" } }),
      null,
    );

    // CLI emits warning for normal commands but never pollutes --json stdout/stderr
    const warnedCli = await captureConsole(() =>
      runUnifiedCli(
        ["prune", "--artifacts-dir", "nonexistent"],
        { checkBundleFreshness: () => warn },
        repo,
      ),
    );
    assert.equal(warnedCli.result, 0);
    assert.match(warnedCli.stderr, /bundle\/index\.cjs is older/);

    const jsonCli = await captureConsole(() =>
      runUnifiedCli(
        ["prune", "--artifacts-dir", "nonexistent", "--json"],
        { checkBundleFreshness: () => warn },
        repo,
      ),
    );
    assert.equal(jsonCli.result, 0);
    assert.equal(jsonCli.stderr, "");
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("prune supports --list inventory, disk warnings, protected dirs, and --freeze release baselines", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-prune-lifecycle-"));
  try {
    const artifactsDir = path.join(dir, "artifacts");
    const passedRun = path.join(artifactsDir, "run-pass");
    const failedRun = path.join(artifactsDir, "run-fail");
    const curatedDir = path.join(artifactsDir, "e2e-curated");
    await mkdir(passedRun, { recursive: true });
    await mkdir(failedRun, { recursive: true });
    await mkdir(curatedDir, { recursive: true });

    await writeFile(
      path.join(passedRun, "summary.json"),
      JSON.stringify({
        overallStatus: "passed",
        platform: "ios",
        provenance: { worktree: "main", worktreeSlug: "main", branch: "main", commitSha: "abc1234", dirty: false },
      }),
      "utf8",
    );
    await writeFile(path.join(passedRun, "payload.bin"), Buffer.alloc(16 * 1024, 1));
    await writeFile(
      path.join(failedRun, "summary.json"),
      JSON.stringify({ overallStatus: "failed", platform: "ios" }),
      "utf8",
    );
    await writeFile(path.join(curatedDir, "keep.txt"), "keep", "utf8");

    // Curated directory is protected even with keepLast=0
    const pruneCurated = runPruneArtifacts({
      cwd: dir,
      artifactsDirs: ["artifacts"],
      keepLast: 0,
      dryRun: false,
    });
    assert.equal(existsSync(curatedDir), true);
    assert.equal(pruneCurated.entries.some((e) => e.name === "e2e-curated"), false);

    // Re-create passed run for inventory & freeze tests
    await mkdir(passedRun, { recursive: true });
    await writeFile(
      path.join(passedRun, "summary.json"),
      JSON.stringify({
        overallStatus: "passed",
        platform: "ios",
        provenance: { worktree: "main", worktreeSlug: "main", branch: "main", commitSha: "abc1234", dirty: false },
      }),
      "utf8",
    );
    await writeFile(path.join(passedRun, "payload.bin"), Buffer.alloc(16 * 1024, 1));

    const inventory = listArtifactInventory({
      cwd: dir,
      artifactsDirs: ["artifacts"],
      warnOverMb: 0.001,
    });
    assert.ok(inventory.diskWarning && inventory.diskWarning.includes("exceeded threshold"));
    const passEntry = inventory.entries.find((e) => e.name === "run-pass");
    assert.equal(passEntry?.overallStatus, "passed");
    assert.equal(passEntry?.provenance?.commitSha, "abc1234");

    assert.equal(normalizeReleaseVersionTag("1.2.3"), "v1.2.3");
    assert.equal(normalizeReleaseVersionTag("v1.2.3-rc.1"), "v1.2.3-rc.1");

    const frozen = freezeReleaseBaseline({
      cwd: dir,
      sourceRunDir: "artifacts/run-pass",
      version: "1.2.3",
    });
    assert.equal(frozen.version, "v1.2.3");
    assert.equal(existsSync(path.join(frozen.destDir, "release-baseline.json")), true);
    const meta = JSON.parse(await readFile(path.join(frozen.destDir, "release-baseline.json"), "utf8")) as {
      version: string;
      passed: boolean;
      targets: string[];
    };
    assert.equal(meta.version, "v1.2.3");
    assert.equal(meta.passed, true);
    assert.deepEqual(meta.targets, ["ios"]);

    // Duplicate freeze refuses without --force
    assert.throws(() =>
      freezeReleaseBaseline({ cwd: dir, sourceRunDir: "artifacts/run-pass", version: "1.2.3" }),
    );
    const forced = freezeReleaseBaseline({
      cwd: dir,
      sourceRunDir: "artifacts/run-pass",
      version: "1.2.3",
      force: true,
    });
    assert.equal(forced.version, "v1.2.3");

    // Failed run refuses without --allow-failed
    await mkdir(failedRun, { recursive: true });
    await writeFile(
      path.join(failedRun, "summary.json"),
      JSON.stringify({ overallStatus: "failed", platform: "ios" }),
      "utf8",
    );
    assert.equal(
      await executePrune(["--freeze", "artifacts/run-fail", "--version", "1.2.4"], dir),
      2,
    );
    assert.equal(
      await executePrune(["--freeze", "artifacts/run-fail", "--version", "1.2.4", "--allow-failed", "--json"], dir),
      0,
    );

    const parsedFlags = parsePruneArgs(["--list", "--warn-over-mb", "512", "--shared-artifacts"]);
    assert.equal(parsedFlags.list, true);
    assert.equal(parsedFlags.warnOverMb, 512);
    assert.equal(parsedFlags.sharedArtifacts, true);

    // Git provenance helpers return valid shape inside this workspace and degrade gracefully outside git
    const repoProv = collectGitProvenance(process.cwd());
    assert.equal(typeof repoProv.worktreeSlug, "string");
    assert.equal(resolveCommonRepoRoot(dir), path.resolve(dir));
    assert.equal(resolveWorktreeSlug(dir), "main");
    assert.equal(resolveArtifactBaseDir(dir, false), path.resolve(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
