import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import path, { resolve } from "node:path";
import {
  removeIosAppSandboxPath,
  selectUnlockedIosSimulator,
  withSimulatorLock,
  type IosSimulatorDeviceFamily,
} from "@mobile-e2e-mcp/adapter-maestro";
import {
  assertNever,
  isSupportedRunnerProfile,
  SUPPORTED_RUNNER_PROFILES,
  TOOL_NAMES,
  type AuditUiSurfaceData,
  type AuditUiSurfaceInput,
  type Platform,
  type RunnerProfile,
  type StartSessionInput,
  type ToolResult,
  type UiAuditBaselineMode,
} from "@mobile-e2e-mcp/contracts";
import {
  MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE,
  type ExplorerResult,
  type InvokableServer,
  type RunnerInput,
} from "@mobile-e2e-mcp/explorer";
import {
  guardMacosIsolatedDataRoot,
  resetMacosIsolatedDataRoot,
} from "@mobile-e2e-mcp/adapter-maestro";
import type { MobileE2EMcpServer } from "../server.js";
import { defaultRecordingExtensionForPlatform } from "./run-command.js";
import { hasUiAuditRegression } from "./audit-command.js";

function defaultVerifyRunnerProfile(platform: Platform): RunnerProfile | undefined {
  switch (platform) {
    case "macos":
      return "native_macos";
    case "android":
    case "ios":
      return undefined;
    default:
      return assertNever(platform, "defaultVerifyRunnerProfile");
  }
}

function toExplorerMobilePlatform(platform: Platform): "ios-simulator" | "android-emulator" {
  switch (platform) {
    case "ios":
      return "ios-simulator";
    case "android":
      return "android-emulator";
    case "macos":
      throw new Error(MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE);
    default:
      return assertNever(platform, "toExplorerMobilePlatform");
  }
}
import { requireCliFlagValue } from "./cli-args.js";
import { parseCliPlatform } from "./types.js";
import {
  collectChangedFilesFromGit,
  planVerificationFromDiff,
  type DiffPlanResult,
} from "./diff-impact-planner.js";
import {
  loadProjectConfig,
  type ProjectE2EAuditConfig,
  type ProjectE2EExplorerConfig,
} from "./project-config.js";
import { collectGitProvenance, resolveArtifactBaseDir, type GitProvenance } from "./provenance.js";
import { discoverFlowFiles, executeSingleFlow } from "./run-command.js";
import {
  buildVerifyFailurePacket,
  formatVerifyHtml,
  formatVerifyMarkdown,
  type VerifyAuditSummary,
  type VerifyExplorerSummary,
  type VerifyFlowEntry,
  type VerifySuiteSummary,
} from "./verify-report.js";
import {
  executeVerifyJourney,
  resolveJourneyInputs,
  type VerifyJourneyResult,
} from "./verify-journeys.js";
import {
  clampVerifyConcurrency,
  loadMatrixConfig,
  parseInlineTargetFlag,
  reserveMatrixPortRange,
  resolveWorkerWorkDir,
  runConcurrentVerifyMatrix,
  type VerifyMatrixTargetSpec,
  type VerifyMatrixTargetSummary,
} from "./verify-matrix.js";
import {
  allocateFreeLocalPort,
  executeVerifyProbes,
  loadProbeConfig,
  type FetchProbeFn,
  type VerifyProbeConfigFile,
  type VerifyProbesSummary,
} from "./verify-probes.js";
import {
  aggregateStepWatchdogResults,
  runConfiguredStepWatchdogs,
  type VerifyStepProbeResult,
  type VerifyStepWatchdogDeps,
} from "./verify-watchdog.js";

export interface VerifyCommandOptions {
  configPath?: string;
  platform?: Platform;
  deviceId?: string;
  deviceFamily?: IosSimulatorDeviceFamily;
  slotPrefix?: string;
  cleanSandboxPaths: string[];
  appId?: string;
  runnerProfile?: RunnerProfile;
  policyProfile?: string;
  harnessConfigPath?: string;
  flows: string[];
  journeys: string[];
  journeySuite?: string;
  concurrency?: number;
  claimCeiling?: number;
  audit?: boolean;
  explore?: boolean;
  exploreTimeoutMs?: number;
  baselinePath?: string;
  baselineMode?: UiAuditBaselineMode;
  probeConfig?: string;
  updateProbeBaseline?: boolean;
  probeVars: Record<string, string>;
  allocateDebugPort: boolean;
  lockSimulator: boolean;
  sharedArtifacts: boolean;
  targets: VerifyMatrixTargetSpec[];
  matrixConfig?: string;
  planFromDiff?: string;
  recordOnFailure?: boolean;
  suggestHeal?: boolean;
  failFast: boolean;
  failOnRegression: boolean;
  output?: string;
  dryRun: boolean;
  json: boolean;
  help: boolean;
  error?: string;
}

export interface VerifyCommandDependencies {
  runExplore: (server: InvokableServer, input: RunnerInput) => Promise<ExplorerResult>;
  fetchProbe?: FetchProbeFn;
  withSimulatorLock?: typeof withSimulatorLock;
  allocateFreeLocalPort?: typeof allocateFreeLocalPort;
  selectUnlockedIosSimulator?: typeof selectUnlockedIosSimulator;
  removeIosAppSandboxPath?: typeof removeIosAppSandboxPath;
  stepWatchdogDeps?: VerifyStepWatchdogDeps;
}

const VALID_RUNNER_PROFILES = SUPPORTED_RUNNER_PROFILES;

function printVerifyHelp(): void {
  console.log(`Usage: mobile-e2e-mcp verify [options]

Run an end-to-end project acceptance suite:
  1. Deterministic Maestro flows (files or directories)
  2. Governed UI surface & accessibility audit
  3. Bounded Explorer traversal (skipped under --dry-run)
  4. Unified summary.json, report.md, and self-contained report.html

Reads defaults from .e2e/config.yaml (verify, audit, explorer sections).

Options:
  --config <path>               Project config path (default: .e2e/config.yaml)
  --platform <ios|android|macos> Target platform override
  --device-id <id>              Target device or simulator UDID
  --device-family <family>      Auto-select idle iOS simulator (ipad|ipad-mini|iphone|duo|any)
  --slot-prefix <prefix>        Worktree simulator slot prefix (e.g. App-UT-)
  --clean-sandbox-path <path>   Remove relative path in iOS app data container before run (repeatable)
  --app-id <id>                 Target app bundle ID / package name
  --runner-profile <profile>    phase1 | native_android | native_ios | native_macos | flutter_android
  --policy-profile <profile>    Policy profile override
  --flows <path>                Flow YAML file or directory (repeatable)
  --journeys <paths>            Programmatic journey .mjs/.js/.ts files (comma-separated or repeatable)
  --journey-suite <dir>         Directory scanned for *.journey.mjs/.js/.ts files
  --concurrency <n>             Concurrent matrix workers, clamped to 1..8 (default: 1)
  --claim-ceiling <n>           Cap on simultaneously claimed targets/devices
  --audit / --no-audit          Enable or disable audit_ui_surface stage
  --explore / --no-explore      Enable or disable bounded Explorer stage
  --explore-timeout-ms <ms>     Explorer timeout override in ms (>= 1000)
  --baseline-path <path>        UI audit baseline JSON path override
  --baseline-mode <compare|update>  UI audit baseline mode override
  --probe-config <path>         Custom HTTP telemetry probe & ratchet JSON path
  --update-probe-baseline       Write/refresh probe baseline when all probes pass
  --probe-var <KEY=VALUE>       Template variable passed to probe URL/headers/body (repeatable)
  --allocate-debug-port         Allocate an ephemeral local port and inject DEBUG_HTTP_PORT / \${debugPort}
  --lock-simulator              Acquire exclusive iOS simulator lock for target execution
  --shared-artifacts            Store relative outputs in main git common root across worktrees
  --target <label:plat[:udid]>  Multi-device matrix target override (repeatable)
  --matrix-config <path>        Multi-device matrix JSON config path
  --plan-from-diff [gitRef]     Select flows/journeys impacted by changed files (default: HEAD)
  --record-on-failure           Record failure-only video per flow (default from config)
  --no-record-on-failure        Disable per-flow video recording
  --suggest-heal                Emit proposal-only heal diffs when a flow fails
  --no-suggest-heal             Disable selector heal proposals
  --fail-fast                   Stop remaining flows on first failure
  --fail-on-regression          Fail acceptance if UI audit reports a regression
  --output <dir>                Output directory (default: ./output/e2e-verify/<runId>)
  --dry-run                     Validate flows & audit without device mutations; skip Explorer & live probes
  --json                        Print full structured VerifySuiteSummary JSON
  --help, -h                    Show this help message`);
}

export function parseVerifyArgs(argv: string[]): VerifyCommandOptions {
  const options: VerifyCommandOptions = {
    flows: [],
    journeys: [],
    cleanSandboxPaths: [],
    probeVars: {},
    allocateDebugPort: false,
    lockSimulator: false,
    sharedArtifacts: false,
    targets: [],
    failFast: false,
    failOnRegression: false,
    dryRun: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const next = argv[i + 1];

    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--fail-fast") {
      options.failFast = true;
    } else if (arg === "--fail-on-regression") {
      options.failOnRegression = true;
    } else if (arg === "--audit") {
      options.audit = true;
    } else if (arg === "--no-audit") {
      options.audit = false;
    } else if (arg === "--explore") {
      options.explore = true;
    } else if (arg === "--no-explore") {
      options.explore = false;
    } else if (arg === "--record-on-failure") {
      options.recordOnFailure = true;
    } else if (arg === "--no-record-on-failure") {
      options.recordOnFailure = false;
    } else if (arg === "--suggest-heal") {
      options.suggestHeal = true;
    } else if (arg === "--no-suggest-heal") {
      options.suggestHeal = false;
    } else if (arg === "--config") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.configPath = next;
      i += 1;
    } else if (arg === "--platform") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const parsedPlatform = parseCliPlatform(next);
      if (!parsedPlatform) {
        options.error = `Invalid --platform "${next}". Expected one of: android, ios, macos.`;
        return options;
      }
      options.platform = parsedPlatform;
      i += 1;
    } else if (arg === "--device-id") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.deviceId = next;
      i += 1;
    } else if (arg === "--device-family") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (next !== "ipad" && next !== "ipad-mini" && next !== "iphone" && next !== "duo" && next !== "any") {
        options.error = `Invalid --device-family "${next}". Expected ipad, ipad-mini, iphone, duo, or any.`;
        return options;
      }
      options.deviceFamily = next;
      i += 1;
    } else if (arg === "--slot-prefix") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.slotPrefix = next;
      i += 1;
    } else if (arg === "--clean-sandbox-path") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.cleanSandboxPaths.push(next!);
      i += 1;
    } else if (arg === "--app-id") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.appId = next;
      i += 1;
    } else if (arg === "--runner-profile") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (!isSupportedRunnerProfile(next)) {
        options.error = `Invalid --runner-profile "${next}". Expected one of: ${VALID_RUNNER_PROFILES.join(", ")}.`;
        return options;
      }
      options.runnerProfile = next as RunnerProfile;
      i += 1;
    } else if (arg === "--policy-profile") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.policyProfile = next;
      i += 1;
    } else if (arg === "--flows") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.flows.push(next!);
      i += 1;
    } else if (arg === "--journeys") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.journeys.push(next!);
      i += 1;
    } else if (arg === "--journey-suite") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.journeySuite = next;
      i += 1;
    } else if (arg === "--concurrency" || arg === "--claim-ceiling") {
      const missing = requireCliFlagValue(arg, next, true);
      if (missing) {
        options.error = missing;
        return options;
      }
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8) {
        options.error = `Invalid ${arg} "${next}". Expected an integer between 1 and 8.`;
        return options;
      }
      if (arg === "--concurrency") options.concurrency = parsed;
      else options.claimCeiling = parsed;
      i += 1;
    } else if (arg === "--plan-from-diff") {
      const value = argv[i + 1];
      options.planFromDiff = value && !value.startsWith("-") ? value : "HEAD";
      if (value && !value.startsWith("-")) i += 1;
    } else if (arg === "--explore-timeout-ms") {
      const missing = requireCliFlagValue(arg, next, true);
      if (missing) {
        options.error = missing;
        return options;
      }
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed < 1000) {
        options.error = `Invalid --explore-timeout-ms "${next}". Expected >= 1000.`;
        return options;
      }
      options.exploreTimeoutMs = Math.floor(parsed);
      i += 1;
    } else if (arg === "--baseline-path") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.baselinePath = next;
      i += 1;
    } else if (arg === "--baseline-mode") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (next !== "compare" && next !== "update") {
        options.error = `Invalid --baseline-mode "${next}". Expected "compare" or "update".`;
        return options;
      }
      options.baselineMode = next;
      i += 1;
    } else if (arg === "--probe-config") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.probeConfig = next;
      i += 1;
    } else if (arg === "--update-probe-baseline") {
      options.updateProbeBaseline = true;
    } else if (arg === "--allocate-debug-port") {
      options.allocateDebugPort = true;
    } else if (arg === "--lock-simulator") {
      options.lockSimulator = true;
    } else if (arg === "--shared-artifacts") {
      options.sharedArtifacts = true;
    } else if (arg === "--probe-var") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const eqIdx = next!.indexOf("=");
      if (eqIdx <= 0) {
        options.error = `Invalid --probe-var "${next}". Expected KEY=VALUE.`;
        return options;
      }
      options.probeVars[next!.slice(0, eqIdx)] = next!.slice(eqIdx + 1);
      i += 1;
    } else if (arg === "--target") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const parsedTarget = parseInlineTargetFlag(next!);
      if (parsedTarget.error || !parsedTarget.target) {
        options.error = parsedTarget.error ?? `Invalid --target "${next}".`;
        return options;
      }
      if (options.targets.some((t) => t.label === parsedTarget.target!.label)) {
        options.error = `Duplicate --target label "${parsedTarget.target.label}".`;
        return options;
      }
      options.targets.push(parsedTarget.target);
      i += 1;
    } else if (arg === "--matrix-config") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.matrixConfig = next;
      i += 1;
    } else if (arg === "--output") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.output = next;
      i += 1;
    } else if (arg.startsWith("-")) {
      options.error = `Unknown option "${arg}". Run "mobile-e2e-mcp verify --help" for usage.`;
      return options;
    } else {
      options.error = `Unexpected argument "${arg}". Use --flows <path> to specify flows.`;
      return options;
    }
  }

  return options;
}

const defaultDeps: VerifyCommandDependencies = {
  runExplore: async (server, input) => {
    const { runExplore } = await import("@mobile-e2e-mcp/explorer");
    return runExplore(server, input);
  },
};

function defaultVerifyRunId(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function slugifyPath(p: string): string {
  return path.basename(p).replace(/\.ya?ml$/i, "").replace(/[^A-Za-z0-9._-]+/g, "-") || "flow";
}

function toRelOrPosix(baseDir: string, targetPath: string): string {
  return path.relative(baseDir, targetPath).split(path.sep).join("/");
}

function mergeVerifyProbeSummaries(
  parts: VerifyProbesSummary[],
  baselinePath?: string,
): VerifyProbesSummary {
  const entries = parts.flatMap((part) => part.entries);
  const total = entries.length;
  const passed = entries.filter((e) => e.status === "passed").length;
  const failed = entries.filter((e) => e.status === "failed").length;
  const allDryRun = total > 0 && entries.every((e) => e.status === "skipped_dry_run");
  const baselineUpdated = parts.some((part) => part.baselineUpdated === true);
  return {
    enabled: true,
    status: allDryRun ? "skipped_dry_run" : failed === 0 ? "passed" : "failed",
    total,
    passed,
    failed,
    ...(baselinePath ? { baselinePath } : {}),
    ...(baselineUpdated ? { baselineUpdated } : {}),
    entries,
  };
}

async function executeSingleTargetVerify(params: {
  server: MobileE2EMcpServer;
  cwd: string;
  runId: string;
  startedAt: string;
  startedAtMs: number;
  outputDirAbs: string;
  platform: Platform;
  deviceId?: string;
  appId?: string;
  runnerProfile?: RunnerProfile;
  policyProfile?: string;
  harnessConfigPath?: string;
  expandedFlows: string[];
  journeys?: string[];
  auditEnabled: boolean;
  exploreEnabled: boolean;
  exploreMode?: "smoke" | "scoped" | "full";
  exploreMaxDepth?: number;
  exploreTimeoutMs?: number;
  launchEnv?: Record<string, string>;
  auditConfig?: ProjectE2EAuditConfig;
  explorerConfig?: ProjectE2EExplorerConfig;
  baselinePath?: string;
  baselineMode?: UiAuditBaselineMode;
  probeConfig?: VerifyProbeConfigFile;
  updateProbeBaseline?: boolean;
  probeVars?: Record<string, string>;
  allocateDebugPort?: boolean;
  lockSimulator?: boolean;
  cleanSandboxPaths?: string[];
  provenance?: GitProvenance;
  recordOnFailure: boolean;
  suggestHeal: boolean;
  failFast: boolean;
  failOnRegression: boolean;
  dryRun: boolean;
  deps: VerifyCommandDependencies;
}): Promise<VerifySuiteSummary> {
  const {
    server,
    cwd,
    runId,
    startedAt,
    startedAtMs,
    outputDirAbs,
    platform,
    deviceId,
    appId,
    runnerProfile,
    policyProfile,
    harnessConfigPath,
    expandedFlows,
    auditEnabled,
    exploreEnabled,
    baselinePath,
    baselineMode,
    probeConfig,
    updateProbeBaseline,
    recordOnFailure,
    suggestHeal,
    failFast,
    failOnRegression,
    dryRun,
    deps,
  } = params;

  if (platform === "macos" && exploreEnabled) {
    throw new Error(MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE);
  }

  const runTargetBody = async (): Promise<VerifySuiteSummary> => {
  mkdirSync(outputDirAbs, { recursive: true });

  if (platform === "ios" && deviceId && appId && !dryRun && (params.cleanSandboxPaths?.length ?? 0) > 0) {
    const removeFn = deps.removeIosAppSandboxPath ?? removeIosAppSandboxPath;
    for (const relativePath of params.cleanSandboxPaths ?? []) {
      await removeFn({ udid: deviceId, bundleId: appId, relativePath, repoRoot: cwd });
    }
  }

  let allocatedPort: number | undefined;
  if (params.allocateDebugPort && !dryRun) {
    allocatedPort = await (deps.allocateFreeLocalPort ?? allocateFreeLocalPort)();
  }
  const effectiveLaunchEnv =
    allocatedPort !== undefined
      ? { ...(params.launchEnv ?? {}), DEBUG_HTTP_PORT: String(allocatedPort) }
      : params.launchEnv;
  const effectiveProbeVars: Record<string, string> = {
    ...(params.probeVars ?? {}),
    ...(allocatedPort !== undefined
      ? { debugPort: String(allocatedPort), DEBUG_PORT: String(allocatedPort) }
      : {}),
    ...(deviceId ? { deviceId } : {}),
  };

  const hasPreflightProbes = Boolean(probeConfig?.probes.some((p) => p.phase === "preflight"));
  const hasTeardownProbes = Boolean(probeConfig?.probes.some((p) => p.phase === "teardown"));
  const usesPhasedProbes = hasPreflightProbes || hasTeardownProbes;
  const probeStageSummaries: VerifyProbesSummary[] = [];

  if (probeConfig && hasPreflightProbes) {
    probeStageSummaries.push(
      await executeVerifyProbes({
        config: probeConfig,
        cwd,
        outputDirAbs,
        dryRun,
        updateBaseline: false,
        fetchProbe: deps.fetchProbe,
        phase: "preflight",
        variables: effectiveProbeVars,
      }),
    );
  }

  // Stage 1: Flows
  const flowEntries: VerifyFlowEntry[] = [];
  for (let idx = 0; idx < expandedFlows.length; idx += 1) {
    const flowPath = expandedFlows[idx]!;
    const videoAbsPath = path.join(
      outputDirAbs,
      "videos",
      `${String(idx + 1).padStart(2, "0")}-${slugifyPath(flowPath)}${defaultRecordingExtensionForPlatform(platform)}`,
    );
    const outcome = await executeSingleFlow(server, {
      cwd,
      flowPath,
      platform,
      deviceId,
      appId,
      runnerProfile,
      policyProfile,
      harnessConfigPath,
      runCount: 1,
      dryRun,
      recordOnFailure,
      recordOutput: videoAbsPath,
      suggestHeal,
    });

    const reasonCode = outcome.runResult?.reasonCode ?? outcome.startResult.reasonCode;
    const durationMs = outcome.runResult?.durationMs ?? outcome.startResult.durationMs ?? 0;
    const nextSuggestions = outcome.runResult?.nextSuggestions?.length
      ? outcome.runResult.nextSuggestions
      : outcome.startResult.nextSuggestions ?? [];
    const relRecording = outcome.recording.outputPath
      ? toRelOrPosix(outputDirAbs, resolve(cwd, outcome.recording.outputPath))
      : null;

    flowEntries.push({
      flowPath,
      status: outcome.passed ? "passed" : "failed",
      reasonCode,
      durationMs,
      sessionId: outcome.sessionId,
      recordingPath: relRecording,
      recordingDiscarded: outcome.recording.discarded,
      healProposal: outcome.healProposal,
      nextSuggestions,
    });

    if (!outcome.passed && failFast) {
      break;
    }
  }

  // Stage 2: Programmatic Journeys
  const journeyResults: VerifyJourneyResult[] = [];
  for (const journeyPath of params.journeys ?? []) {
    const journey = await executeVerifyJourney({
      filePath: journeyPath,
      platform,
      target: runId,
      dryRun,
      artifactsDir: outputDirAbs,
      ...(deviceId ? { deviceId } : {}),
      ...(appId ? { appId } : {}),
      ...(probeConfig?.stepProbes && probeConfig.stepProbes.length > 0
        ? {
            watchdogRunner: async ({ stepIndex, stepName }) => {
              const res = await runConfiguredStepWatchdogs({
                specs: probeConfig.stepProbes!,
                steps: [{ stepIndex, stepName, stepAction: journeyPath }],
                dryRun,
                hasDevice: Boolean(deviceId) || platform === "android",
                deps: deps.stepWatchdogDeps,
              });
              return res[0];
            },
          }
        : {}),
      log: (msg) => console.log(`  [journey] ${msg}`),
    });
    journeyResults.push(journey);
    if (!dryRun && journey.status === "failed" && failFast) {
      break;
    }
  }

  // Stage 3: Step-phase watchdog probes (flow + journey step boundaries)
  let stepWatchdogs: VerifyStepProbeResult[] | undefined;
  if (probeConfig?.stepProbes && probeConfig.stepProbes.length > 0) {
    const inFlightWatchdogs = journeyResults.flatMap((journey) =>
      journey.steps.flatMap((step) => (step.watchdog ? [step.watchdog] : [])),
    );
    const remainingContexts = [
      ...expandedFlows.map((flowPath, index) => ({ stepIndex: index, stepName: flowPath })),
      ...journeyResults.flatMap((journey) =>
        journey.steps
          .filter((step) => !step.watchdog)
          .map((step) => ({
            stepIndex: step.index,
            stepName: step.name,
            stepAction: journey.filePath,
          })),
      ),
    ];
    const postWatchdogs =
      remainingContexts.length > 0
        ? await runConfiguredStepWatchdogs({
            specs: probeConfig.stepProbes,
            steps: remainingContexts,
            dryRun,
            hasDevice: Boolean(deviceId) || platform === "android",
            deps: deps.stepWatchdogDeps,
          })
        : [];
    stepWatchdogs = [...inFlightWatchdogs, ...postWatchdogs];
  }

  // Stage 4: UI Surface Audit
  let auditSummary: VerifyAuditSummary = {
    enabled: auditEnabled,
    status: "skipped",
    nextSuggestions: [],
  };
  let auditJsonPath: string | undefined;
  if (auditEnabled) {
    const startInput: StartSessionInput = {
      platform,
      profile: runnerProfile ?? null,
      policyProfile,
      harnessConfigPath,
      ...(deviceId ? { deviceId } : {}),
      ...(appId ? { appId } : {}),
    };
    const auditStart = await server.invoke(TOOL_NAMES.startSession, startInput);
    if (auditStart.status !== "success") {
      auditSummary = {
        enabled: true,
        status: "failed",
        reasonCode: auditStart.reasonCode,
        nextSuggestions: auditStart.nextSuggestions,
      };
    } else {
      const sessionId = auditStart.data.sessionId;
      auditJsonPath = path.join(outputDirAbs, "audit.json");
      const auditInput: AuditUiSurfaceInput = {
        sessionId,
        platform,
        ...(deviceId ? { deviceId } : {}),
        ...(appId ? { appId } : {}),
        outputPath: auditJsonPath,
        ...(baselinePath ? { baselinePath, baselineMode: baselineMode ?? "compare" } : {}),
        ...(params.auditConfig?.minCenterDistancePt !== undefined
          ? { minCenterDistancePt: params.auditConfig.minCenterDistancePt }
          : {}),
        ...(params.auditConfig?.floatingChromeIds?.length
          ? { floatingChromeIds: params.auditConfig.floatingChromeIds }
          : {}),
        ...(params.auditConfig?.containmentRules?.length
          ? { containmentRules: params.auditConfig.containmentRules }
          : {}),
        ...(params.auditConfig?.checkTextTruncation ? { checkTextTruncation: true } : {}),
        dryRun,
      };
      const auditResult = (await server.invoke(
        TOOL_NAMES.auditUiSurface,
        auditInput,
      )) as ToolResult<AuditUiSurfaceData>;
      await server.invoke(TOOL_NAMES.endSession, {
        sessionId,
        artifacts: auditResult.artifacts,
      });

      const regressionDetected = hasUiAuditRegression(auditResult);
      const failed = auditResult.status === "failed" || (failOnRegression && regressionDetected);
      auditSummary = {
        enabled: true,
        status: failed ? "failed" : "passed",
        reasonCode: auditResult.reasonCode,
        surfaceName: auditResult.data?.surfaceName,
        totalNodes: auditResult.data?.totalNodes,
        totalIssues: auditResult.data?.issueCounts?.total,
        regressionDetected,
        outputPath: toRelOrPosix(outputDirAbs, auditJsonPath),
        nextSuggestions: auditResult.nextSuggestions ?? [],
      };
    }
  }

  // Stage 5: Bounded Explorer
  let explorerSummary: VerifyExplorerSummary = {
    enabled: exploreEnabled,
    status: "skipped",
  };
  let explorerHtmlAbsPath: string | undefined;
  if (exploreEnabled) {
    if (dryRun) {
      explorerSummary = {
        enabled: true,
        status: "skipped_dry_run",
      };
    } else if (!appId) {
      explorerSummary = {
        enabled: true,
        status: "failed",
        error: "Explorer requires --app-id or appId in .e2e/config.yaml.",
      };
    } else {
      const exploreReportDir = path.join(outputDirAbs, "explore");
      const expResult = await deps.runExplore(server as unknown as InvokableServer, {
        appId,
        platform: toExplorerMobilePlatform(platform),
        deviceId,
        mode: params.exploreMode ?? "smoke",
        maxDepth: params.exploreMaxDepth,
        timeoutMs: params.exploreTimeoutMs,
        launchEnv: effectiveLaunchEnv,
        ...(params.explorerConfig?.seedFlow ? { seedFlow: params.explorerConfig.seedFlow } : {}),
        ...(params.explorerConfig?.seedUrl ? { seedUrl: params.explorerConfig.seedUrl } : {}),
        ...(params.explorerConfig?.seedTapIds?.length ? { seedTapIds: params.explorerConfig.seedTapIds } : {}),
        ...(params.explorerConfig?.scopeContainerId ? { scopeContainerId: params.explorerConfig.scopeContainerId } : {}),
        ...(params.explorerConfig?.scopeBounds ? { scopeBounds: params.explorerConfig.scopeBounds } : {}),
        reportDir: exploreReportDir,
        runId,
        skipInterview: true,
        quiet: true,
      });
      explorerHtmlAbsPath = expResult.reportHtmlPath;
      explorerSummary = {
        enabled: true,
        status: expResult.success && expResult.failedCount === 0 ? "passed" : "failed",
        runId: expResult.runId ?? runId,
        visitedPages: expResult.visitedPages,
        failedCount: expResult.failedCount,
        durationMs: expResult.durationMs,
        ...(expResult.reportHtmlPath
          ? { htmlReportRelPath: toRelOrPosix(outputDirAbs, expResult.reportHtmlPath) }
          : {}),
        ...(expResult.summaryJsonPath
          ? { summaryJsonRelPath: toRelOrPosix(outputDirAbs, expResult.summaryJsonPath) }
          : {}),
        ...(expResult.error ? { error: expResult.error } : {}),
      };
    }
  }

  // Stage 6: Custom HTTP Telemetry Probes & Performance Ratchets
  let probesSummary: VerifyProbesSummary | undefined;
  if (probeConfig && probeConfig.probes.length > 0) {
    if (!usesPhasedProbes) {
      probesSummary = await executeVerifyProbes({
        config: probeConfig,
        cwd,
        outputDirAbs,
        dryRun,
        updateBaseline: updateProbeBaseline,
        fetchProbe: deps.fetchProbe,
        variables: effectiveProbeVars,
      });
    } else {
      const hasVerifyProbes = probeConfig.probes.some(
        (p) => !p.phase || p.phase === "verify" || p.phase === "all",
      );
      if (hasVerifyProbes) {
        probeStageSummaries.push(
          await executeVerifyProbes({
            config: probeConfig,
            cwd,
            outputDirAbs,
            dryRun,
            updateBaseline: updateProbeBaseline,
            fetchProbe: deps.fetchProbe,
            phase: "verify",
            variables: effectiveProbeVars,
          }),
        );
      }
      if (hasTeardownProbes) {
        probeStageSummaries.push(
          await executeVerifyProbes({
            config: probeConfig,
            cwd,
            outputDirAbs,
            dryRun,
            updateBaseline: false,
            fetchProbe: deps.fetchProbe,
            phase: "teardown",
            variables: effectiveProbeVars,
          }),
        );
      }
      probesSummary = mergeVerifyProbeSummaries(probeStageSummaries, probeConfig.baselinePath);
    }
  }

  const completedAtMs = Date.now();
  const passedFlows = flowEntries.filter((e) => e.status === "passed").length;
  const failedFlows = flowEntries.length - passedFlows;
  const anyFlowFailed = failedFlows > 0;
  const anyAuditFailed = auditSummary.status === "failed";
  const anyExplorerFailed = explorerSummary.status === "failed";
  const anyProbeFailed = probesSummary?.status === "failed";
  const anyJourneyFailed = journeyResults.some((journey) => journey.status === "failed");
  const anyWatchdogFailed = stepWatchdogs?.some((watchdog) => watchdog.status === "fail") ?? false;
  const overallStatus =
    anyFlowFailed || anyAuditFailed || anyExplorerFailed || anyProbeFailed || anyJourneyFailed || anyWatchdogFailed
      ? "failed"
      : "passed";

  const watchdogAggregate = stepWatchdogs ? aggregateStepWatchdogResults(stepWatchdogs) : undefined;
  const nextSuggestions = Array.from(
    new Set([
      ...flowEntries.flatMap((e) => e.nextSuggestions),
      ...auditSummary.nextSuggestions,
      ...(explorerSummary.error ? [explorerSummary.error] : []),
      ...(probesSummary?.entries.flatMap((e) => e.failures) ?? []),
      ...journeyResults.flatMap((journey) =>
        journey.error ? [`Journey '${journey.filePath}' failed: ${journey.error}`] : [],
      ),
      ...(watchdogAggregate && watchdogAggregate.failedSteps > 0
        ? [`${watchdogAggregate.failedSteps} step watchdog probe(s) failed (crashes=${watchdogAggregate.crashCount}, hangs=${watchdogAggregate.hangCount}).`]
        : []),
    ]),
  );

  const summaryJsonPath = path.join(outputDirAbs, "summary.json");
  const reportMdPath = path.join(outputDirAbs, "report.md");
  const reportHtmlPath = path.join(outputDirAbs, "report.html");
  const failurePacketPath = overallStatus === "failed" ? path.join(outputDirAbs, "failure-packet.json") : undefined;

  const summary: VerifySuiteSummary = {
    schemaVersion: "e2e-verify-summary/v1",
    runId,
    overallStatus,
    dryRun,
    platform,
    ...(appId ? { appId } : {}),
    ...(deviceId ? { deviceId } : {}),
    startedAt,
    completedAt: new Date(completedAtMs).toISOString(),
    durationMs: completedAtMs - startedAtMs,
    outputDir: outputDirAbs,
    ...(params.provenance ? { provenance: params.provenance } : {}),
    flows: {
      enabled: expandedFlows.length > 0,
      total: flowEntries.length,
      passed: passedFlows,
      failed: failedFlows,
      entries: flowEntries,
    },
    audit: auditSummary,
    explorer: explorerSummary,
    ...(probesSummary ? { probes: probesSummary } : {}),
    ...(stepWatchdogs ? { stepWatchdogs } : {}),
    ...(journeyResults.length > 0 ? { journeys: journeyResults } : {}),
    artifacts: {
      summaryJsonPath,
      reportMdPath,
      reportHtmlPath,
      ...(auditJsonPath ? { auditJsonPath } : {}),
      ...(explorerHtmlAbsPath ? { explorerHtmlReportPath: explorerHtmlAbsPath } : {}),
      ...(failurePacketPath ? { failurePacketPath } : {}),
    },
    nextSuggestions,
  };

  if (failurePacketPath) {
    writeFileSync(failurePacketPath, JSON.stringify(buildVerifyFailurePacket(summary), null, 2), "utf-8");
  }
  writeFileSync(summaryJsonPath, JSON.stringify(summary, null, 2), "utf-8");
  writeFileSync(reportMdPath, formatVerifyMarkdown(summary), "utf-8");
  writeFileSync(reportHtmlPath, formatVerifyHtml(summary), "utf-8");

  return summary;
  };

  if (platform === "ios" && deviceId && params.lockSimulator === true && !dryRun) {
    return (deps.withSimulatorLock ?? withSimulatorLock)(deviceId, runTargetBody, {
      reason: `verify:${runId}`,
      repoRoot: cwd,
    });
  }
  return runTargetBody();
}

export async function executeVerify(
  server: MobileE2EMcpServer,
  argv: string[],
  deps: Partial<VerifyCommandDependencies> = {},
  cwd: string = process.cwd(),
): Promise<number> {
  const options = parseVerifyArgs(argv);
  if (options.help) {
    printVerifyHelp();
    return 0;
  }
  if (options.error) {
    console.error(options.error);
    return 2;
  }

  let projectConfig;
  try {
    projectConfig = (await loadProjectConfig(cwd, options.configPath))?.config;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  const verifyCfg = projectConfig?.verify;
  const platform: Platform = options.platform ?? projectConfig?.platform ?? "android";
  if (platform === "macos" && (options.explore || verifyCfg?.explore)) {
    console.error(MACOS_PHASE0_EXPLORER_UNSUPPORTED_NOTE);
    return 2;
  }
  if (platform === "macos" && (options.cleanSandboxPaths?.length ?? 0) > 0) {
    const sandboxPaths = options.cleanSandboxPaths ?? [];
    for (const sandboxPath of sandboxPaths) {
      const guard = guardMacosIsolatedDataRoot(cwd, "clear_data", sandboxPath);
      if (!guard.allowed) {
        console.error(`Refusing macOS --clean-sandbox path '${sandboxPath}': ${guard.message}`);
        return 2;
      }
      await resetMacosIsolatedDataRoot(guard.resolvedRoot, options.dryRun);
    }
  }
  let deviceId = options.deviceId ?? projectConfig?.deviceId;
  const appId = options.appId ?? projectConfig?.appId;
  const runnerProfile = options.runnerProfile
    ?? projectConfig?.runnerProfile
    ?? defaultVerifyRunnerProfile(platform);
  const policyProfile = options.policyProfile ?? projectConfig?.policyProfile;
  const harnessConfigPath = options.harnessConfigPath ?? projectConfig?.harnessConfigPath;

  const configuredFlowInputs = options.flows.length > 0
    ? options.flows
    : verifyCfg?.flows && verifyCfg.flows.length > 0
      ? verifyCfg.flows
      : projectConfig?.flowPath
        ? [projectConfig.flowPath]
        : [];

  let expandedJourneys: string[] = [];
  try {
    expandedJourneys = resolveJourneyInputs(
      options.journeys.length > 0 ? options.journeys : (verifyCfg?.journeys ?? []),
      options.journeySuite ? [options.journeySuite] : (verifyCfg?.journeySuite ? [verifyCfg.journeySuite] : []),
      cwd,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  const concurrency = options.concurrency ?? verifyCfg?.concurrency ?? 1;
  const claimCeiling = options.claimCeiling ?? verifyCfg?.claimCeiling;
  let effectiveConcurrency = clampVerifyConcurrency(concurrency, claimCeiling);
  const portBasePort = 9100;
  const portStride = 50;

  const auditEnabled = options.audit ?? verifyCfg?.audit ?? Boolean(projectConfig?.audit);
  const exploreEnabled = options.explore ?? verifyCfg?.explore ?? false;
  const recordOnFailure = options.recordOnFailure ?? verifyCfg?.recordOnFailure ?? true;
  const suggestHeal = options.suggestHeal ?? verifyCfg?.suggestHeal ?? true;
  const failFast = options.failFast || verifyCfg?.failFast === true;
  const failOnRegression = options.failOnRegression || projectConfig?.audit?.failOnRegression === true;

  const defaultProbeConfigPath = options.probeConfig ?? verifyCfg?.probeConfig;
  let defaultProbeConfig: VerifyProbeConfigFile | undefined;
  if (defaultProbeConfigPath) {
    try {
      defaultProbeConfig = loadProbeConfig(defaultProbeConfigPath, cwd);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
  }

  let matrixTargets: VerifyMatrixTargetSpec[] = [];
  const matrixConfigPath = options.matrixConfig ?? verifyCfg?.matrixConfig;
  if (options.targets.length > 0) {
    matrixTargets = options.targets;
  } else if (matrixConfigPath) {
    try {
      matrixTargets = loadMatrixConfig(matrixConfigPath, cwd).targets;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
  }

  // macOS targets share one WindowServer cursor: serialize the whole matrix.
  if (matrixTargets.some((target) => target.platform === "macos")) {
    effectiveConcurrency = 1;
  }

  // Preload & validate per-target probe configs upfront so errors fail fast with exit code 2
  const probeConfigByTarget = new Map<string, VerifyProbeConfigFile | undefined>();
  for (const target of matrixTargets) {
    if (target.probeConfig) {
      try {
        probeConfigByTarget.set(target.label, loadProbeConfig(target.probeConfig, cwd));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 2;
      }
    } else {
      probeConfigByTarget.set(target.label, defaultProbeConfig);
    }
  }

  const hasAnyProbe = Boolean(defaultProbeConfig) || Array.from(probeConfigByTarget.values()).some(Boolean);
  if (configuredFlowInputs.length === 0 && expandedJourneys.length === 0 && !auditEnabled && !exploreEnabled && !hasAnyProbe) {
    console.error("Nothing enabled for verify: configure verify.flows / --flows, --journeys, --audit, --explore, or --probe-config.");
    return 2;
  }

  const expandedFlows: string[] = [];
  for (const flowItem of configuredFlowInputs) {
    const discovered = discoverFlowFiles(flowItem, cwd);
    if (discovered.isDirectory && discovered.files.length === 0) {
      console.error(`No .yaml or .yml flow files found in directory "${flowItem}".`);
      return 2;
    }
    for (const file of discovered.files) {
      if (file && !expandedFlows.includes(file)) {
        expandedFlows.push(file);
      }
    }
  }

  let diffPlan: DiffPlanResult | undefined;
  if (options.planFromDiff !== undefined) {
    diffPlan = planVerificationFromDiff({
      changedFiles: collectChangedFilesFromGit(cwd, options.planFromDiff),
      availableFlows: expandedFlows,
      availableJourneys: expandedJourneys,
      ...(verifyCfg?.impactMap ? { impactMap: verifyCfg.impactMap } : {}),
    });
    if (!diffPlan.fullSuiteFallback) {
      for (let i = expandedFlows.length - 1; i >= 0; i -= 1) {
        if (!diffPlan.flows.includes(expandedFlows[i]!)) expandedFlows.splice(i, 1);
      }
      for (let i = expandedJourneys.length - 1; i >= 0; i -= 1) {
        if (!diffPlan.journeys.includes(expandedJourneys[i]!)) expandedJourneys.splice(i, 1);
      }
    }
  }

  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const provenance = collectGitProvenance(cwd);
  const runId = defaultVerifyRunId();
  const outputRelOrRaw = options.output ?? verifyCfg?.output ?? path.join("output", "e2e-verify", runId);
  const outputBaseDir = resolveArtifactBaseDir(cwd, options.sharedArtifacts);
  const outputDirAbs = path.isAbsolute(outputRelOrRaw)
    ? outputRelOrRaw
    : resolve(outputBaseDir, outputRelOrRaw);
  const resolvedDeps: VerifyCommandDependencies = { ...defaultDeps, ...deps };

  if (
    matrixTargets.length === 0 &&
    platform === "ios" &&
    !deviceId &&
    !options.dryRun &&
    (options.deviceFamily || options.slotPrefix)
  ) {
    const devRes = await server.invoke(TOOL_NAMES.listDevices, { includeUnavailable: false });
    const iosDevices = devRes.status === "success" ? (devRes.data?.ios ?? []) : [];
    const pick = await (resolvedDeps.selectUnlockedIosSimulator ?? selectUnlockedIosSimulator)(iosDevices, {
      deviceFamily: options.deviceFamily,
      worktreeSlotPrefix: options.slotPrefix,
      installedBundleId: appId,
      repoRoot: cwd,
    });
    if (!pick.selected) {
      console.error(
        `No unlocked iOS simulator matched selection criteria (family=${options.deviceFamily ?? "any"}, skippedLocked=${pick.skippedLockedCount}).`,
      );
      return 1;
    }
    deviceId = pick.selected.id;
  }

  let summary: VerifySuiteSummary;
  if (matrixTargets.length === 0) {
    summary = await executeSingleTargetVerify({
      server,
      cwd,
      runId,
      startedAt,
      startedAtMs,
      outputDirAbs,
      platform,
      deviceId,
      appId,
      runnerProfile,
      policyProfile,
      harnessConfigPath,
      expandedFlows,
      journeys: expandedJourneys,
      auditEnabled,
      exploreEnabled,
      exploreMode: projectConfig?.explorer?.mode,
      exploreMaxDepth: projectConfig?.explorer?.maxDepth,
      exploreTimeoutMs: options.exploreTimeoutMs,
      launchEnv: projectConfig?.launchEnv,
      auditConfig: projectConfig?.audit,
      explorerConfig: projectConfig?.explorer,
      baselinePath: options.baselinePath ?? projectConfig?.audit?.baselinePath,
      baselineMode: options.baselineMode ?? projectConfig?.audit?.baselineMode,
      probeConfig: defaultProbeConfig,
      updateProbeBaseline: options.updateProbeBaseline,
      probeVars: options.probeVars,
      allocateDebugPort: options.allocateDebugPort,
      lockSimulator: options.lockSimulator,
      cleanSandboxPaths: options.cleanSandboxPaths,
      provenance,
      recordOnFailure,
      suggestHeal,
      failFast,
      failOnRegression,
      dryRun: options.dryRun,
      deps: resolvedDeps,
    });
  } else {
    mkdirSync(outputDirAbs, { recursive: true });
    const matrixResults = await runConcurrentVerifyMatrix(
      matrixTargets,
      async (target, _itemIndex, workerIndex) => {
        const targetStartMs = Date.now();
        const portRange = reserveMatrixPortRange(workerIndex, portBasePort, portStride);
        // Isolated per-worker artifacts dir and reserved port range. No global
        // process.chdir happens across async workers. Single-worker runs keep
        // the legacy `targets/<label>` layout for backwards compatibility.
        const targetOutAbs =
          effectiveConcurrency > 1
            ? resolveWorkerWorkDir(outputDirAbs, target.label, workerIndex)
            : path.join(outputDirAbs, "targets", target.label);
        const targetSuite = await executeSingleTargetVerify({
          server,
          cwd,
          runId: `${runId}-${target.label}`,
          startedAt: new Date(targetStartMs).toISOString(),
          startedAtMs: targetStartMs,
          outputDirAbs: targetOutAbs,
          platform: target.platform,
          deviceId: target.deviceId ?? deviceId,
          appId: target.appId ?? appId,
          runnerProfile: target.runnerProfile ?? runnerProfile,
          policyProfile,
          harnessConfigPath,
          expandedFlows,
          journeys: expandedJourneys,
          auditEnabled,
          exploreEnabled,
          exploreMode: projectConfig?.explorer?.mode,
          exploreMaxDepth: projectConfig?.explorer?.maxDepth,
          exploreTimeoutMs: options.exploreTimeoutMs,
          launchEnv: projectConfig?.launchEnv,
          auditConfig: projectConfig?.audit,
          explorerConfig: projectConfig?.explorer,
          baselinePath: target.baselinePath ?? options.baselinePath ?? projectConfig?.audit?.baselinePath,
          baselineMode: options.baselineMode ?? projectConfig?.audit?.baselineMode,
          probeConfig: probeConfigByTarget.get(target.label),
          updateProbeBaseline: options.updateProbeBaseline,
          probeVars: {
            ...options.probeVars,
            matrixPortBase: String(portRange.startPort),
            matrixPortEnd: String(portRange.endPort),
          },
          allocateDebugPort: options.allocateDebugPort,
          lockSimulator: options.lockSimulator,
          cleanSandboxPaths: options.cleanSandboxPaths,
          provenance,
          recordOnFailure,
          suggestHeal,
          failFast,
          failOnRegression,
          dryRun: options.dryRun,
          deps: resolvedDeps,
        });
        return { target, targetSuite, workerIndex };
      },
      {
        concurrency: effectiveConcurrency,
        claimCeiling,
        platforms: matrixTargets.map((target) => target.platform),
      },
    );
    const targetSuiteResults = matrixResults.map((result) => result.targetSuite);
    const targetSummaries: VerifyMatrixTargetSummary[] = matrixResults.map(
      ({ target, targetSuite, workerIndex }) => ({
        label: target.label,
        platform: target.platform,
        ...(targetSuite.deviceId ? { deviceId: targetSuite.deviceId } : {}),
        overallStatus: targetSuite.overallStatus,
        durationMs: targetSuite.durationMs,
        flowsPassed: targetSuite.flows.passed,
        flowsTotal: targetSuite.flows.total,
        auditStatus: targetSuite.audit.status,
        probeStatus: targetSuite.probes?.enabled ? targetSuite.probes.status : "skipped",
        explorerStatus: targetSuite.explorer.status,
        summaryJsonRelPath: toRelOrPosix(outputDirAbs, targetSuite.artifacts.summaryJsonPath),
        reportHtmlRelPath: toRelOrPosix(outputDirAbs, targetSuite.artifacts.reportHtmlPath),
        ...(targetSuite.artifacts.failurePacketPath
          ? { failurePacketRelPath: toRelOrPosix(outputDirAbs, targetSuite.artifacts.failurePacketPath) }
          : {}),
        workerIndex,
      }),
    );

    const completedAtMs = Date.now();
    const totalFlows = targetSuiteResults.reduce((acc, s) => acc + s.flows.total, 0);
    const passedFlows = targetSuiteResults.reduce((acc, s) => acc + s.flows.passed, 0);
    const failedFlows = totalFlows - passedFlows;
    const anyTargetFailed = targetSummaries.some((t) => t.overallStatus === "failed");
    const passedTargets = targetSummaries.filter((t) => t.overallStatus === "passed").length;
    const allFlowEntries = targetSuiteResults.flatMap((s) => s.flows.entries);
    const allJourneys = targetSuiteResults.flatMap((s) => s.journeys ?? []);
    const allStepWatchdogs = targetSuiteResults.flatMap((s) => s.stepWatchdogs ?? []);
    const summaryJsonPath = path.join(outputDirAbs, "summary.json");
    const reportMdPath = path.join(outputDirAbs, "report.md");
    const reportHtmlPath = path.join(outputDirAbs, "report.html");
    const failurePacketPath = anyTargetFailed ? path.join(outputDirAbs, "failure-packet.json") : undefined;

    const aggregatedAuditFailed = targetSuiteResults.some((s) => s.audit.status === "failed");
    const aggregatedExplorerFailed = targetSuiteResults.some((s) => s.explorer.status === "failed");
    const nextSuggestions = Array.from(new Set(targetSuiteResults.flatMap((s) => s.nextSuggestions)));

    summary = {
      schemaVersion: "e2e-verify-summary/v1",
      runId,
      overallStatus: anyTargetFailed ? "failed" : "passed",
      dryRun: options.dryRun,
      platform: matrixTargets[0]!.platform,
      ...(appId ? { appId } : {}),
      startedAt,
      completedAt: new Date(completedAtMs).toISOString(),
      durationMs: completedAtMs - startedAtMs,
      outputDir: outputDirAbs,
      provenance,
      flows: {
        enabled: expandedFlows.length > 0,
        total: totalFlows,
        passed: passedFlows,
        failed: failedFlows,
        entries: allFlowEntries,
      },
      audit: {
        enabled: auditEnabled,
        status: !auditEnabled ? "skipped" : aggregatedAuditFailed ? "failed" : "passed",
        nextSuggestions: [],
      },
      explorer: {
        enabled: exploreEnabled,
        status: !exploreEnabled
          ? "skipped"
          : options.dryRun
            ? "skipped_dry_run"
            : aggregatedExplorerFailed
              ? "failed"
              : "passed",
      },
      ...(allStepWatchdogs.length > 0 ? { stepWatchdogs: allStepWatchdogs } : {}),
      ...(allJourneys.length > 0 ? { journeys: allJourneys } : {}),
      matrix: {
        enabled: true,
        total: targetSummaries.length,
        passed: passedTargets,
        failed: targetSummaries.length - passedTargets,
        targets: targetSummaries,
        concurrency: effectiveConcurrency,
      },
      artifacts: {
        summaryJsonPath,
        reportMdPath,
        reportHtmlPath,
        ...(failurePacketPath ? { failurePacketPath } : {}),
      },
      nextSuggestions,
    };

    if (failurePacketPath) {
      writeFileSync(failurePacketPath, JSON.stringify(buildVerifyFailurePacket(summary), null, 2), "utf-8");
    }
    writeFileSync(summaryJsonPath, JSON.stringify(summary, null, 2), "utf-8");
    writeFileSync(reportMdPath, formatVerifyMarkdown(summary), "utf-8");
    writeFileSync(reportHtmlPath, formatVerifyHtml(summary), "utf-8");
  }

  if (diffPlan) (summary as VerifySuiteSummary & { diffPlan?: DiffPlanResult }).diffPlan = diffPlan;

  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`mobile-e2e-mcp verify — overall: ${summary.overallStatus.toUpperCase()} (${runId})`);
    if (summary.flows.enabled) {
      console.log(`  flows:    ${summary.flows.passed}/${summary.flows.total} passed`);
    }
    if (summary.audit.enabled) {
      console.log(`  audit:    ${summary.audit.status} (issues=${summary.audit.totalIssues ?? 0})`);
    }
    if (summary.explorer.enabled) {
      console.log(`  explorer: ${summary.explorer.status}${summary.explorer.visitedPages !== undefined ? ` (pages=${summary.explorer.visitedPages}, failures=${summary.explorer.failedCount ?? 0})` : ""}`);
    }
    if (summary.probes?.enabled) {
      console.log(`  probes:   ${summary.probes.passed}/${summary.probes.total} passed (${summary.probes.status})`);
    }
    if (summary.stepWatchdogs && summary.stepWatchdogs.length > 0) {
      const aggregate = aggregateStepWatchdogResults(summary.stepWatchdogs);
      console.log(`  watchdog: ${aggregate.totalStepsProbed} step(s) probed, ${aggregate.failedSteps} failed`);
    }
    if (summary.journeys && summary.journeys.length > 0) {
      const passed = summary.journeys.filter((journey) => journey.status === "passed").length;
      console.log(`  journeys: ${passed}/${summary.journeys.length} passed`);
    }
    if (summary.matrix?.enabled) {
      console.log(`  matrix:   ${summary.matrix.passed}/${summary.matrix.total} targets passed (concurrency=${summary.matrix.concurrency ?? 1})`);
    }
    if (summary.artifacts.failurePacketPath) {
      console.log(`  failure:  ${summary.artifacts.failurePacketPath}`);
    }
    console.log(`  summary:  ${summary.artifacts.summaryJsonPath}`);
    console.log(`  markdown: ${summary.artifacts.reportMdPath}`);
    console.log(`  html:     ${summary.artifacts.reportHtmlPath}`);
  }

  return summary.overallStatus === "passed" ? 0 : 1;
}
