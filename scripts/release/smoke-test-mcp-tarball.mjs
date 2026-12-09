#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const mcpPkgDir = path.join(repoRoot, "packages/mcp-server");
const pkgJson = JSON.parse(readFileSync(path.join(mcpPkgDir, "package.json"), "utf-8"));
const binBundlePath = path.join(mcpPkgDir, "bundle/bin-stdio.cjs");

const SDK_EXPORT_FUNCTIONS = [
  "createMobileE2EClient",
  "resolveCommonRepoRoot",
  "resolveWorktreeSimulatorSlot",
  "evaluatePerfRatchet",
  "exportMediaBundle",
  // Wave 1–3 programmatic helpers
  "detectHitTargetBites",
  "inspectPixelRegion",
  "composeContactSheet",
  "executeVerifyJourney",
  "runConcurrentVerifyMatrix",
  "inspectExportedArtifact",
  "auditSelectorContracts",
  "planVerificationFromDiff",
  "stageFilesIntoIosContainer",
  // M3 platform SDK exports
  "detectWrappedChips",
  "resolveWindowAwareAuditScreenBounds",
  "isAxeHidQuarantinedError",
  "resolveIsolatedSandboxDir",
  "inspectMacHostLock",
  "acquireMacHostLock",
  "releaseMacHostLock",
  "withMacHostLock",
  "collectMacosDiagnosticReports",
  // Vision 2.0 (M6)
  "VisualJudgeService",
  "VisualGroundingService",
  "OpenAiCompatibleJudgeProvider",
  "GeminiDecisionsJudgeProvider",
  "OpenAiCompatibleGroundingProvider",
  "resolveVisualJudgeProvider",
  "resolveVisualGroundingProvider",
  "createVisualFallbackPolicy",
  "shouldUseVisualGroundingFallback",
  "normalizeGroundingPoint",
  "loadVisionEnv",
  // Video Judge (M7)
  "probeVideoMetadata",
  "evaluateVideoPrecheck",
  "computeSampleTimestamps",
  "extractVideoKeyframeContactSheet",
  // Control-plane Decision Engine & optional advisors (M8)
  "DecisionService",
  "GeminiDecisionEngine",
  "OpenAiCompatibleDecisionEngine",
  "resolveDecisionEngine",
  "loadDecisionEnv",
  "createVisualJudgeFromDecisionEngine",
  "adviseInterruptionClassificationWithDecision",
  "adviseFailureAttributionWithDecision",
  "adviseExplorerPageWithDecision",
  "adviseExplorerElementsWithDecision",
];

if (!existsSync(binBundlePath)) {
  throw new Error(`Missing bundled CLI binary at ${binBundlePath}. Run "pnpm --filter @shenyuexin/mobile-e2e-mcp run bundle" first.`);
}

const PRIVACY_TEXT_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".d.ts", ".json", ".md", ".map"]);
const PERSONAL_HOME_PATTERNS = [
  /\/Users\/(?!alice|bob|dev|example|runner|user|\[REDACTED)[A-Za-z0-9._-]+\//g,
  /\/home\/(?!alice|bob|dev|example|runner|user|ubuntu|\[REDACTED)[A-Za-z0-9._-]+\//g,
  /[A-Za-z]:\\Users\\(?!alice|bob|dev|example|runner|user|\[REDACTED)[A-Za-z0-9._-]+\\/g,
];

function collectPrivacyScanFiles(rootDir) {
  const files = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectPrivacyScanFiles(fullPath));
    } else if (entry.name.endsWith(".d.ts") || PRIVACY_TEXT_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }
  return files;
}

function assertNoTarballPrivacyLeaks(pkgRoot) {
  const denylist = (process.env.M2E_RELEASE_PRIVACY_DENYLIST ?? "")
    .split(",")
    .map((term) => term.trim().toLowerCase())
    .filter((term) => term.length > 0);
  const violations = [];
  for (const filePath of collectPrivacyScanFiles(pkgRoot)) {
    const content = readFileSync(filePath, "utf-8");
    const relPath = path.relative(pkgRoot, filePath);
    for (const pattern of PERSONAL_HOME_PATTERNS) {
      const matches = content.match(pattern);
      if (matches && matches.length > 0) {
        violations.push(`${relPath}: personal path match (${matches[0]})`);
      }
    }
    if (denylist.length > 0) {
      const lower = content.toLowerCase();
      for (const term of denylist) {
        if (lower.includes(term)) {
          violations.push(`${relPath}: denylist term (${term})`);
        }
      }
    }
  }
  assert.deepEqual(violations, [], `Tarball privacy scan failed:\n${violations.join("\n")}`);
}

const MAX_TARBALL_BYTES = 4 * 1024 * 1024;
const REQUIRED_PACKAGE_FILES = [
  "bundle/bin-stdio.cjs",
  "bundle/index.cjs",
  "bundle/sdk.cjs",
  "bundle/sdk.mjs",
  "bundle/macos-ax-helper/main.swift",
  "dist/index.d.ts",
  "dist/sdk.d.ts",
];

function collectAllFiles(rootDir) {
  const files = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectAllFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

function assertTarballHygiene(tarballPath, pkgRoot) {
  const tarballBytes = statSync(tarballPath).size;
  assert.ok(
    tarballBytes < MAX_TARBALL_BYTES,
    `Packed tarball size ${tarballBytes} bytes exceeds ceiling ${MAX_TARBALL_BYTES} bytes`,
  );

  const allFiles = collectAllFiles(pkgRoot).map((filePath) =>
    path.relative(pkgRoot, filePath).replaceAll("\\", "/"),
  );
  const mapFiles = allFiles.filter((relPath) => relPath.endsWith(".map"));
  assert.deepEqual(mapFiles, [], `Tarball must not contain .map files: ${mapFiles.join(", ")}`);

  const tsbuildinfoFiles = allFiles.filter((relPath) => relPath.endsWith(".tsbuildinfo"));
  assert.deepEqual(
    tsbuildinfoFiles,
    [],
    `Tarball must not contain .tsbuildinfo files: ${tsbuildinfoFiles.join(", ")}`,
  );

  const distJsFiles = allFiles.filter(
    (relPath) => relPath.startsWith("dist/") && relPath.endsWith(".js"),
  );
  assert.deepEqual(
    distJsFiles,
    [],
    `Tarball dist/ must only ship .d.ts files, found JS: ${distJsFiles.join(", ")}`,
  );

  for (const requiredRelPath of REQUIRED_PACKAGE_FILES) {
    assert.equal(
      allFiles.includes(requiredRelPath),
      true,
      `Tarball missing required file: ${requiredRelPath}`,
    );
  }

  return { tarballBytes, fileCount: allFiles.length };
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "m2e-tarball-smoke-"));
const packDir = path.join(tmpRoot, "pack");
const installDir = path.join(tmpRoot, "consumer");
mkdirSync(packDir, { recursive: true });
mkdirSync(installDir, { recursive: true });

try {
  execFileSync(
    "pnpm",
    ["--filter", "@shenyuexin/mobile-e2e-mcp", "pack", "--pack-destination", packDir],
    { cwd: repoRoot, stdio: "inherit" },
  );

  const tarballs = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
  assert.equal(tarballs.length, 1, `Expected 1 packed tarball in ${packDir}, found ${tarballs.length}`);
  const tarballPath = path.join(packDir, tarballs[0]);

  execFileSync("npm", ["init", "-y"], { cwd: installDir, stdio: "ignore" });
  execFileSync("npm", ["install", "--no-save", tarballPath], { cwd: installDir, stdio: "inherit" });

  const binPath = path.join(installDir, "node_modules/.bin", process.platform === "win32" ? "mobile-e2e-mcp.cmd" : "mobile-e2e-mcp");
  assert.equal(existsSync(binPath), true, `Installed CLI binary missing at ${binPath}`);

  const runBin = (args) =>
    spawnSync(binPath, args, {
      cwd: installDir,
      encoding: "utf-8",
      shell: process.platform === "win32",
    });

  const versionRes = runBin(["--version"]);
  assert.equal(versionRes.status, 0, `--version failed: ${versionRes.stderr}`);
  assert.equal(versionRes.stdout.trim(), pkgJson.version);

  const helpRes = runBin(["--help"]);
  assert.equal(helpRes.status, 0, `--help failed: ${helpRes.stderr}`);
  for (const cmd of ["doctor", "init", "explore", "run", "capture", "audit", "diff", "verify", "prune", "setup-agent"]) {
    assert.match(helpRes.stdout, new RegExp(`\\b${cmd}\\b`), `--help must list ${cmd}`);
  }

  const pruneHelpRes = runBin(["prune", "--help"]);
  assert.equal(pruneHelpRes.status, 0, `prune --help failed: ${pruneHelpRes.stderr}`);
  assert.match(pruneHelpRes.stdout, /--keep-last/);

  const captureHelpRes = runBin(["capture", "--help"]);
  assert.equal(captureHelpRes.status, 0, `capture --help failed: ${captureHelpRes.stderr}`);
  assert.match(captureHelpRes.stdout, /--showcase-status-bar/);

  const sdkEsmRes = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import * as m from '@shenyuexin/mobile-e2e-mcp/sdk'; for (const fn of ${JSON.stringify(SDK_EXPORT_FUNCTIONS)}) { if (typeof m[fn] !== 'function') { console.error('Missing ESM export:', fn); process.exit(1); } }`,
    ],
    { cwd: installDir, encoding: "utf-8" },
  );
  assert.equal(sdkEsmRes.status, 0, `SDK ESM import failed: ${sdkEsmRes.stderr}`);

  const sdkCjsRes = spawnSync(
    process.execPath,
    [
      "-e",
      `const m = require('@shenyuexin/mobile-e2e-mcp/sdk'); for (const fn of ${JSON.stringify(SDK_EXPORT_FUNCTIONS)}) { if (typeof m[fn] !== 'function') { console.error('Missing CJS export:', fn); process.exit(1); } }`,
    ],
    { cwd: installDir, encoding: "utf-8" },
  );
  assert.equal(sdkCjsRes.status, 0, `SDK CJS require failed: ${sdkCjsRes.stderr}`);

  const verifyHelpRes = runBin(["verify", "--help"]);
  assert.equal(verifyHelpRes.status, 0, `verify --help failed: ${verifyHelpRes.stderr}`);
  assert.match(verifyHelpRes.stdout, /--fail-on-regression/);

  const badFlagRes = runBin(["run", "--definitely-unknown-flag"]);
  assert.equal(badFlagRes.status, 2, `Unknown run flag must exit 2, got ${badFlagRes.status}`);

  const installedPkgRoot = path.join(installDir, "node_modules", "@shenyuexin", "mobile-e2e-mcp");
  assert.equal(existsSync(installedPkgRoot), true, `Installed package root missing at ${installedPkgRoot}`);
  assertNoTarballPrivacyLeaks(installedPkgRoot);
  const { tarballBytes, fileCount } = assertTarballHygiene(tarballPath, installedPkgRoot);

  console.log(
    `Tarball CLI smoke passed for @shenyuexin/mobile-e2e-mcp@${pkgJson.version} (${(tarballBytes / (1024 * 1024)).toFixed(2)} MB, ${fileCount} files)`,
  );
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}
