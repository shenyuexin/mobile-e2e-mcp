import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  CollectDiagnosticsData,
  CollectDiagnosticsInput,
  DebugSignalSummary,
  GetCrashSignalsData,
  GetCrashSignalsInput,
  GetLogsData,
  GetLogsInput,
  LogSummary,
  Platform,
  RunnerProfile,
  ToolResult,
} from "@mobile-e2e-mcp/contracts";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { buildCrashAttribution } from "./crash-attribution.js";
import {
  buildMacosLogCommand,
  collectMacosDiagnosticReports,
  collectMacosLogs,
} from "./device-runtime-macos.js";
import { resolveMacosAppId } from "./ui-runtime-macos.js";
import {
  buildMacosUnsupportedCommandEnvelope,
  buildMacosUnsupportedCommandsEnvelope,
  buildMacosUnsupportedResult,
} from "./macos-phase0.js";
import { describeCapturePlatform, shouldCaptureLogLines } from "./platform-value-model.js";
import { evidencePaths } from "./artifact-paths.js";
import {
  buildDefaultDeviceId,
  DEFAULT_HARNESS_CONFIG_PATH,
  DEFAULT_RUNNER_PROFILE,
  loadHarnessSelection,
  resolveRepoPath,
} from "./harness-config.js";
import {
  type CollectDiagnosticsCapturePlan,
  type GetCrashSignalsCapturePlan,
  type GetLogsCapturePlan,
  resolveDeviceRuntimePlatformHooks,
} from "./device-runtime-platform.js";
import {
  buildExecutionEvidence,
  buildFailureReason,
  countNonEmptyLines,
  executeRunnerWithTestHooks as executeRunner,
  normalizePositiveInteger,
  toRelativePath,
} from "./runtime-shared.js";
import { classifyDebugSignal } from "./js-debug.js";

export type GetLogsCapture = GetLogsCapturePlan;
export type GetCrashSignalsCapture = GetCrashSignalsCapturePlan;
export type CollectDiagnosticsCapture = CollectDiagnosticsCapturePlan;

const DEFAULT_GET_LOGS_LINES = 200;
const DEFAULT_GET_LOGS_SINCE_SECONDS = 60;
const DEFAULT_GET_CRASH_LINES = 120;
const DEFAULT_DEVICE_COMMAND_TIMEOUT_MS = 5000;

function isInterestingDebugLine(line: string): boolean {
  const normalized = line.toLowerCase();
  if (
    line.startsWith("#")
    || normalized.includes("<no crash entries found>")
    || normalized.includes("<no crash snippets collected>")
    || normalized.includes("/library/logs/crashreporter")
    || normalized.endsWith("crashreporter")
  ) {
    return false;
  }
  return normalized.includes("fatal")
    || normalized.includes("exception")
    || normalized.includes("error")
    || normalized.includes("crash")
    || normalized.includes("anr")
    || normalized.includes("timeout")
    || normalized.includes("failed")
    || normalized.includes("unable to");
}

function buildLogSummary(content: string, query?: string): LogSummary {
  const lines = content.replaceAll(String.fromCharCode(13), "").split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean);
  const queryText = query?.trim();
  const queryLower = queryText?.toLowerCase();
  const matchedLines = queryLower ? lines.filter((line) => line.toLowerCase().includes(queryLower)) : lines;
  const interestingLines = matchedLines.filter(isInterestingDebugLine);
  const bucket = new Map<string, DebugSignalSummary>();

  for (const line of interestingLines) {
    const category = classifyDebugSignal(line);
    const key = `${category}:${line}`;
    const current = bucket.get(key);
    if (current) {
      current.count += 1;
    } else {
      bucket.set(key, { category, count: 1, sample: line });
    }
  }

  const topSignals = [...bucket.values()]
    .sort((left, right) => right.count - left.count || left.category.localeCompare(right.category))
    .slice(0, 8);
  const sampleLines = interestingLines.slice(0, 8);

  return {
    totalLines: lines.length,
    matchedLines: matchedLines.length,
    query: queryText,
    topSignals,
    sampleLines,
  };
}

export function buildGetLogsCapture(repoRoot: string, input: GetLogsInput, runnerProfile: RunnerProfile, deviceId: string, appId?: string, appFilterApplied = false): GetLogsCapture {
  const platform = input.platform ?? "android";
  const sinceSeconds = normalizePositiveInteger(input.sinceSeconds, DEFAULT_GET_LOGS_SINCE_SECONDS);
  const linesRequested = shouldCaptureLogLines(platform) ? normalizePositiveInteger(input.lines, DEFAULT_GET_LOGS_LINES) : undefined;
  const hooks = resolveDeviceRuntimePlatformHooks(platform);
  return hooks.buildGetLogsCapturePlan({
    repoRoot,
    sessionId: input.sessionId,
    outputPath: input.outputPath,
    runnerProfile,
    deviceId,
    sinceSeconds,
    linesRequested,
    appId,
    appFilterApplied,
    minLogLevel: input.minLogLevel,
  });
}

export function buildGetCrashSignalsCapture(repoRoot: string, input: GetCrashSignalsInput, runnerProfile: RunnerProfile, deviceId: string): GetCrashSignalsCapture {
  const platform = input.platform ?? "android";
  const linesRequested = normalizePositiveInteger(input.lines, DEFAULT_GET_CRASH_LINES);
  const hooks = resolveDeviceRuntimePlatformHooks(platform);
  return hooks.buildGetCrashSignalsCapturePlan({
    repoRoot,
    sessionId: input.sessionId,
    outputPath: input.outputPath,
    runnerProfile,
    deviceId,
    linesRequested,
  });
}

export function buildCollectDiagnosticsCapture(repoRoot: string, input: CollectDiagnosticsInput, runnerProfile: RunnerProfile, deviceId: string): CollectDiagnosticsCapture {
  const hooks = resolveDeviceRuntimePlatformHooks(input.platform ?? "android");
  return hooks.buildCollectDiagnosticsCapturePlan({
    repoRoot,
    sessionId: input.sessionId,
    outputPath: input.outputPath,
    runnerProfile,
    deviceId,
  });
}

export async function getLogsWithRuntime(input: GetLogsInput): Promise<ToolResult<GetLogsData>> {
  const startTime = Date.now();
  if (input.platform === "macos") {
    const repoRoot = resolveRepoPath();
    const runnerProfile = input.runnerProfile ?? "native_macos";
    const appId = await resolveMacosAppId(repoRoot, input.sessionId, input.appId);
    const sinceSeconds = normalizePositiveInteger(input.sinceSeconds, 300);
    const lines = normalizePositiveInteger(input.lines, 200);
    const relativeOutputPath = input.outputPath
      ?? path.posix.join(evidencePaths.logs(), input.sessionId, `macos-${runnerProfile}.log`);
    const emptyData: GetLogsData = {
      dryRun: Boolean(input.dryRun),
      runnerProfile,
      outputPath: relativeOutputPath,
      command: [],
      exitCode: null,
      supportLevel: "partial",
      lineCount: 0,
      linesRequested: lines,
      sinceSeconds,
      appId,
      appFilterApplied: false,
      query: input.query,
    };
    if (!appId) {
      return {
        status: "failed",
        reasonCode: REASON_CODES.configurationError,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: emptyData,
        nextSuggestions: ["Pass an explicit appId (bundle id) to filter native macOS logs."],
      };
    }
    const command = buildMacosLogCommand(appId, sinceSeconds);
    if (input.dryRun) {
      return {
        status: "success",
        reasonCode: REASON_CODES.ok,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: { ...emptyData, dryRun: true, command, exitCode: 0, appFilterApplied: true },
        nextSuggestions: ["Run without dryRun to capture native log show output."],
      };
    }
    const capture = await collectMacosLogs(repoRoot, {
      appId,
      sinceSeconds,
      lines,
      absoluteOutputPath: path.resolve(repoRoot, relativeOutputPath),
    });
    return {
      status: capture.exitCode === 0 ? "success" : "partial",
      reasonCode: capture.exitCode === 0 ? REASON_CODES.ok : REASON_CODES.adapterError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: capture.exitCode === 0 ? [relativeOutputPath] : [],
      data: {
        ...emptyData,
        dryRun: false,
        command: capture.command,
        exitCode: capture.exitCode,
        lineCount: countNonEmptyLines(capture.content),
        appFilterApplied: true,
        content: capture.content,
        summary: buildLogSummary(capture.content, input.query),
      },
      nextSuggestions: capture.exitCode === 0 ? [] : [capture.stderr.trim() || "log show did not return successfully."],
    };
  }
  if (!input.platform) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
        outputPath: input.outputPath ?? path.posix.join(evidencePaths.logs(), input.sessionId, "unknown.log"),
        command: [],
        exitCode: null,
        supportLevel: "partial",
        lineCount: 0,
        linesRequested: input.lines,
        sinceSeconds: input.sinceSeconds ?? 0,
        appId: input.appId,
        appFilterApplied: false,
        query: input.query,
      },
      nextSuggestions: ["Provide platform explicitly, or call get_logs with an active sessionId so MCP can resolve platform from session context."],
    };
  }
  const repoRoot = resolveRepoPath();
  const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
  const hooks = resolveDeviceRuntimePlatformHooks(input.platform);
  const selection = await loadHarnessSelection(repoRoot, input.platform, runnerProfile, input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH);
  const deviceId = input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(input.platform);
  const appId = input.appId ?? selection.appId;
  let capture = buildGetLogsCapture(repoRoot, input, runnerProfile, deviceId, appId, false);

  if (appId && hooks.applyGetLogsAppFilter) {
    capture = await hooks.applyGetLogsAppFilter({ repoRoot, capture, deviceId, appId, dryRun: input.dryRun });
  }

  await mkdir(path.dirname(capture.absoluteOutputPath), { recursive: true });

  if (input.dryRun) {
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: true,
        runnerProfile,
        outputPath: capture.relativeOutputPath,
        command: capture.command,
        exitCode: 0,
        supportLevel: capture.supportLevel,
        lineCount: 0,
        linesRequested: capture.linesRequested,
        sinceSeconds: capture.sinceSeconds,
        appId,
        appFilterApplied: capture.appFilterApplied,
        evidence: [buildExecutionEvidence("log", capture.relativeOutputPath, capture.supportLevel, "Planned log capture artifact path.")],
        query: input.query,
        summary: buildLogSummary("", input.query),
        actualLevelFilterApplied: capture.actualLevelFilterApplied,
        platformLevelNote: capture.platformLevelNote,
      },
      nextSuggestions: ["Run get_logs without dryRun to capture live device or simulator logs."],
    };
  }

  const execution = await executeRunner(capture.command, repoRoot, process.env, { timeoutMs: DEFAULT_DEVICE_COMMAND_TIMEOUT_MS });
  if (execution.exitCode === 0) {
    await writeFile(capture.absoluteOutputPath, execution.stdout, "utf8");
  }

  return {
    status: execution.exitCode === 0 ? "success" : "failed",
    reasonCode: execution.exitCode === 0 ? REASON_CODES.ok : buildFailureReason(execution.stderr, execution.exitCode),
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: execution.exitCode === 0 ? [toRelativePath(repoRoot, capture.absoluteOutputPath)] : [],
    data: {
      dryRun: false,
      runnerProfile,
      outputPath: capture.relativeOutputPath,
      command: capture.command,
      exitCode: execution.exitCode,
      supportLevel: capture.supportLevel,
      lineCount: execution.exitCode === 0 ? countNonEmptyLines(execution.stdout) : 0,
      linesRequested: capture.linesRequested,
      sinceSeconds: capture.sinceSeconds,
      appId,
      appFilterApplied: capture.appFilterApplied,
      evidence: execution.exitCode === 0 ? [buildExecutionEvidence("log", capture.relativeOutputPath, capture.supportLevel, "Captured log artifact.")] : undefined,
      query: input.query,
      content: execution.exitCode === 0 ? execution.stdout : undefined,
      summary: execution.exitCode === 0 ? buildLogSummary(execution.stdout, input.query) : undefined,
      actualLevelFilterApplied: capture.actualLevelFilterApplied,
      platformLevelNote: capture.platformLevelNote,
    },
    nextSuggestions: execution.exitCode === 0
      ? []
      : [input.platform === "android"
        ? "Check adb connectivity and the selected Android device before retrying get_logs."
        : "Check simulator boot state and log access permissions before retrying get_logs."],
  };
}

export async function getCrashSignalsWithRuntime(input: GetCrashSignalsInput): Promise<ToolResult<GetCrashSignalsData>> {
  const startTime = Date.now();
  if (input.platform === "macos") {
    const repoRoot = resolveRepoPath();
    const runnerProfile = input.runnerProfile ?? "native_macos";
    const appId = await resolveMacosAppId(repoRoot, input.sessionId, input.appId);
    const lines = normalizePositiveInteger(input.lines, 200);
    const relativeOutputPath = input.outputPath
      ?? path.posix.join(evidencePaths.crashSignals(), input.sessionId, `macos-${runnerProfile}.log`);
    const emptyData: GetCrashSignalsData = {
      dryRun: Boolean(input.dryRun),
      runnerProfile,
      outputPath: relativeOutputPath,
      commands: [],
      exitCode: null,
      supportLevel: "partial",
      signalCount: 0,
      linesRequested: lines,
      appId,
      entries: [],
    };
    if (!appId) {
      return {
        status: "failed",
        reasonCode: REASON_CODES.configurationError,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: emptyData,
        nextSuggestions: ["Pass an explicit appId (bundle id) to scan native macOS crash reports."],
      };
    }
    if (input.dryRun) {
      return {
        status: "success",
        reasonCode: REASON_CODES.ok,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: emptyData,
        nextSuggestions: ["Run without dryRun to scan ~/Library/Logs/DiagnosticReports read-only."],
      };
    }
    const reports = await collectMacosDiagnosticReports({ appName: path.basename(appId) });
    const entries = reports.map((report) => `${report.name} (${report.modifiedAt}, ${String(report.sizeBytes)} bytes)`);
    const content = reports.map((report) => `${report.name}: ${report.path}`).join("\n");
    await mkdir(path.dirname(path.resolve(repoRoot, relativeOutputPath)), { recursive: true });
    await writeFile(path.resolve(repoRoot, relativeOutputPath), content, "utf8");
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: reports.length > 0 ? [relativeOutputPath] : [],
      data: {
        ...emptyData,
        dryRun: false,
        exitCode: 0,
        signalCount: reports.length,
        entries,
        content,
        summary: buildLogSummary(content),
      },
      nextSuggestions: [],
    };
  }
  if (!input.platform) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
        outputPath: input.outputPath ?? path.posix.join(evidencePaths.crashSignals(), input.sessionId, "unknown.log"),
        commands: [],
        exitCode: null,
        supportLevel: "partial",
        signalCount: 0,
        linesRequested: input.lines,
        appId: input.appId,
        entries: [],
        content: undefined,
        summary: undefined,
        crashAttribution: undefined,
      },
      nextSuggestions: ["Provide platform explicitly, or call get_crash_signals with an active sessionId so MCP can resolve platform from session context."],
    };
  }
  const repoRoot = resolveRepoPath();
  const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
  const hooks = resolveDeviceRuntimePlatformHooks(input.platform);
  const selection = await loadHarnessSelection(repoRoot, input.platform, runnerProfile, input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH);
  const deviceId = input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(input.platform);
  const appId = input.appId ?? selection.appId;
  const capture = buildGetCrashSignalsCapture(repoRoot, input, runnerProfile, deviceId);

  await mkdir(path.dirname(capture.absoluteOutputPath), { recursive: true });

  if (input.dryRun) {
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: true,
        runnerProfile,
        outputPath: capture.relativeOutputPath,
        commands: capture.commands,
        exitCode: 0,
        supportLevel: capture.supportLevel,
        signalCount: 0,
        linesRequested: capture.linesRequested,
        appId,
        entries: [],
        evidence: [buildExecutionEvidence("crash_signal", capture.relativeOutputPath, capture.supportLevel, "Planned crash-signal artifact path.")],
        summary: buildLogSummary(""),
      },
      nextSuggestions: ["Run get_crash_signals without dryRun to capture live crash and ANR evidence."],
    };
  }

  const execution = await hooks.executeCrashSignalsCapture({ repoRoot, capture, deviceId, appId });
  return {
    status: execution.exitCode === 0 ? "success" : "failed",
    reasonCode: execution.exitCode === 0 ? REASON_CODES.ok : buildFailureReason(execution.stderr, execution.exitCode),
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: execution.exitCode === 0 ? [toRelativePath(repoRoot, capture.absoluteOutputPath)] : [],
    data: {
      dryRun: false,
      runnerProfile,
      outputPath: capture.relativeOutputPath,
      commands: execution.commands,
      exitCode: execution.exitCode,
      supportLevel: capture.supportLevel,
      signalCount: execution.signalCount,
      linesRequested: capture.linesRequested,
      appId,
      entries: execution.entries,
      evidence: execution.exitCode === 0 ? [buildExecutionEvidence("crash_signal", capture.relativeOutputPath, capture.supportLevel, "Captured crash-signal artifact.")] : undefined,
      content: execution.content,
      summary: execution.exitCode === 0 ? buildLogSummary(execution.content ?? "") : undefined,
      crashAttribution: execution.exitCode === 0 && execution.content ? buildCrashAttribution(execution.content, input.platform ?? "android") : undefined,
    },
    nextSuggestions: execution.exitCode === 0
      ? (input.platform === "ios" && execution.signalCount === 0
        ? ["No simulator crash reporter files were found for the current scope. Re-run after reproducing a crash or broaden the app filter."]
        : [])
      : [input.platform === "android"
        ? "Check adb connectivity and the selected Android device before retrying get_crash_signals."
        : "Check simulator boot state before retrying get_crash_signals."],
  };
}

export async function collectDiagnosticsWithRuntime(input: CollectDiagnosticsInput): Promise<ToolResult<CollectDiagnosticsData>> {
  const startTime = Date.now();
  if (input.platform === "macos") {
    return buildMacosUnsupportedResult(input.sessionId, startTime, {
      ...buildMacosUnsupportedCommandsEnvelope(input.dryRun, "commands"),
      outputPath: input.outputPath ?? "",
      supportLevel: "partial",
      artifactCount: 0,
      artifacts: [],
    } satisfies CollectDiagnosticsData);
  }
  if (!input.platform) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
        outputPath: input.outputPath ?? path.posix.join(evidencePaths.diagnostics(), input.sessionId, "unknown"),
        commands: [],
        exitCode: null,
        supportLevel: "partial",
        artifactCount: 0,
        artifacts: [],
      },
      nextSuggestions: ["Provide platform explicitly, or call collect_diagnostics with an active sessionId so MCP can resolve platform from session context."],
    };
  }
  const repoRoot = resolveRepoPath();
  const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
  const hooks = resolveDeviceRuntimePlatformHooks(input.platform);
  const selection = await loadHarnessSelection(repoRoot, input.platform, runnerProfile, input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH);
  const deviceId = input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(input.platform);
  const capture = buildCollectDiagnosticsCapture(repoRoot, input, runnerProfile, deviceId);

  await mkdir(path.dirname(capture.absoluteOutputPath), { recursive: true });
  if (hooks.prepareDiagnosticsOutputPath) {
    await hooks.prepareDiagnosticsOutputPath(capture.absoluteOutputPath);
  }

  if (input.dryRun) {
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: true,
        runnerProfile,
        outputPath: capture.relativeOutputPath,
        commands: capture.commands,
        exitCode: 0,
        supportLevel: capture.supportLevel,
        artifactCount: 0,
        artifacts: [],
        evidence: [buildExecutionEvidence("diagnostics_bundle", capture.relativeOutputPath, capture.supportLevel, "Planned diagnostics bundle output path.")],
      },
      nextSuggestions: ["Run collect_diagnostics without dryRun to capture a real Android bugreport or iOS simulator diagnostics bundle."],
    };
  }

  const execution = await executeRunner(capture.commands[0], repoRoot, process.env);
  if (execution.exitCode !== 0) {
    return {
      status: "failed",
      reasonCode: buildFailureReason(execution.stderr, execution.exitCode),
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: false,
        runnerProfile,
        outputPath: capture.relativeOutputPath,
        commands: capture.commands,
        exitCode: execution.exitCode,
        supportLevel: capture.supportLevel,
        artifactCount: 0,
        artifacts: [],
        evidence: undefined,
      },
      nextSuggestions: [input.platform === "android"
        ? "Check adb connectivity and available device storage before retrying collect_diagnostics."
        : "Check simulator boot state before retrying collect_diagnostics."],
    };
  }

  const collectedArtifacts = await hooks.collectDiagnosticsArtifacts({ repoRoot, capture });
  const artifacts = [capture.relativeOutputPath];

  return {
    status: "success",
    reasonCode: REASON_CODES.ok,
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts,
    data: {
      dryRun: false,
      runnerProfile,
      outputPath: capture.relativeOutputPath,
      commands: capture.commands,
      exitCode: execution.exitCode,
      supportLevel: capture.supportLevel,
      artifactCount: collectedArtifacts.length,
      artifacts,
      evidence: artifacts.map((artifactPath) => buildExecutionEvidence("diagnostics_bundle", artifactPath, capture.supportLevel, "Captured diagnostics bundle or diagnostics root artifact.")),
    },
    nextSuggestions: [],
  };
}
