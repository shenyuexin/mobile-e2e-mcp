/**
 * Explorer runner — orchestrates the full exploration pipeline.
 *
 * Flow: create session -> load config -> pre-flight auth -> create MCP adapter -> run explore engine -> generate report -> cleanup
 */

import { resolve } from "node:path";
import type { Platform, RunnerProfile } from "@mobile-e2e-mcp/contracts";
import { checkAuth } from "./auth-preflight.js";
import { ConfigStore } from "./config-store.js";
import { buildDefaultConfig } from "./config.js";
import { explore } from "./engine.js";
import type { InvokableServer } from "./mcp-adapter.js";
import { createMcpAdapter, type SessionContext } from "./mcp-adapter.js";
import { generateReport, type GeneratedReportPaths } from "./report.js";
import { exportFlows } from "./report/flow-exporter.js";
import type {
  AuthConfig,
  DestructiveActionPolicy,
  ExplorerConfig,
  ExplorerPlatform,
  ExplorationMode,
  ExplorerScopeBounds,
  FailureStrategy,
} from "./types.js";

/** Map ExplorerPlatform to MCP Platform */
function toMcpPlatform(platform: ExplorerPlatform): Platform {
  if (platform.startsWith("ios")) return "ios";
  return "android";
}

/** Map ExplorerPlatform to MCP RunnerProfile */
function toRunnerProfile(platform: ExplorerPlatform): RunnerProfile {
  if (platform.startsWith("ios")) return "native_ios";
  if (platform.startsWith("android")) return "native_android";
  return "native_ios";
}

/** Input for the runner, can come from CLI args, config file, or defaults. */
export interface RunnerInput {
  mode?: ExplorationMode;
  appId?: string;
  platform?: ExplorerPlatform;
  failureStrategy?: FailureStrategy;
  destructiveActionPolicy?: DestructiveActionPolicy;
  maxDepth?: number;
  maxPages?: number;
  timeoutMs?: number;
  reportDir?: string;
  compareWith?: string | null;
  auth?: AuthConfig;
  configPath?: string;
  skipInterview?: boolean;
  deviceId?: string;
  launchEnv?: Record<string, string>;
  /** Export deterministic Maestro smoke flows to this directory. */
  exportFlows?: string;
  /** Flow path executed once after launch to reach a seeded subtree. */
  seedFlow?: string;
  /** Deep link passed to launch_app before exploration. */
  seedUrl?: string;
  /** Resource ids tapped in order after launch. */
  seedTapIds?: string[];
  /** Restrict clickable elements to the matching UI container. */
  scopeContainerId?: string;
  /** Restrict clickable elements to those inside the bounds. */
  scopeBounds?: ExplorerScopeBounds;
  /** Optional deterministic single-segment run directory name. */
  runId?: string;
  /** Opt-in redaction configuration applied to generated report files. */
  redaction?: ExplorerConfig["redaction"];
  /** Route runner progress logs to stderr so stdout stays clean JSON. */
  quiet?: boolean;
}

function parseLaunchEnvFromProcessEnv(): Record<string, string> | undefined {
  const raw = process.env.M2E_LAUNCH_ENV_JSON?.trim();
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const entries = Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  } catch {
    return undefined;
  }
}

/** Result returned by the runner. */
export interface ExplorerResult {
  success: boolean;
  exitCode: number;
  visitedPages: number;
  failedCount: number;
  durationMs: number;
  reportPath: string | null;
  runId?: string;
  runDir?: string;
  reportHtmlPath?: string;
  reportMdPath?: string;
  summaryJsonPath?: string;
  latestJsonPath?: string;
  stage: string;
  error?: string;
  /** Paths of exported deterministic smoke flows, when --export-flows was used. */
  exportedFlows?: string[];
}

/**
 * Run a full exploration session.
 *
 * @param server — the MCP server instance to bind to
 * @param input — configuration overrides
 * @returns ExplorerResult with outcome summary
 */
export async function runExplore(
  server: InvokableServer,
  input: RunnerInput = {},
): Promise<ExplorerResult> {
  const startTime = Date.now();
  const logRunner = (message: string): void => {
    if (input.quiet) {
      console.error(message);
    } else {
      console.log(message);
    }
  };

  // --- Stage 1: Load config ---
  logRunner("[RUNNER] Stage 1/6: Loading configuration...");
  let config: ExplorerConfig;
  try {
    const store = new ConfigStore(input.configPath);
    const saved = store.load();
    const defaults = buildDefaultConfig(input);
    config = saved ? { ...defaults, ...saved, ...input } : defaults;
    logRunner(`[RUNNER]   mode=${config.mode}, appId=${config.appId}, platform=${config.platform}`);
  } catch (err) {
    return failResult("config-load", startTime, err);
  }

  // --- Stage 2: Create session context ---
  logRunner("[RUNNER] Stage 2/6: Creating session context...");
  const sessionId = `explorer-${Date.now()}`;
  const platform = toMcpPlatform(config.platform ?? "ios-simulator");
  const runnerProfile = toRunnerProfile(config.platform ?? "ios-simulator");
  const deviceId = input.deviceId ?? config.deviceId ?? process.env.M2E_DEVICE_ID?.trim() ?? process.env.MCP_IOS_UDID?.trim() ?? undefined;
  const mergedLaunchEnv = {
    ...(parseLaunchEnvFromProcessEnv() ?? {}),
    ...(config.launchEnv ?? {}),
    ...(input.launchEnv ?? {}),
  };
  const launchEnv = Object.keys(mergedLaunchEnv).length > 0 ? mergedLaunchEnv : undefined;

  const sessionCtx: SessionContext = {
    sessionId,
    platform,
    runnerProfile,
    deviceId,
  };

  logRunner(`[RUNNER]   sessionId=${sessionId}, platform=${platform}, runnerProfile=${runnerProfile}`);

  // --- Stage 3: Pre-flight auth ---
  logRunner("[RUNNER] Stage 3/6: Auth pre-flight...");
  const mcp = createMcpAdapter(server, sessionCtx);
  try {
    const authResult = await checkAuth(
      { auth: config.auth, appId: config.appId, platform: config.platform, launchEnv, seedUrl: config.seedUrl },
      mcp,
    );
    if (!authResult.success) {
      console.error(`[RUNNER] Auth pre-flight failed: ${authResult.reason}`);
      return failResult("auth", startTime, authResult.reason);
    }
  } catch (err) {
    return failResult("auth", startTime, err);
  }

  // --- Stage 4: Run explore engine (report written once in Stage 5) ---
  logRunner("[RUNNER] Stage 4/6: Running exploration engine...");
  let explorationResult: Awaited<ReturnType<typeof explore>>;
  try {
    explorationResult = await explore(config, mcp, { skipReport: true });
    logRunner(`[RUNNER]   Visited ${explorationResult.visited.count} pages, ${explorationResult.failed.getEntries().length} failures`);
  } catch (err) {
    return failResult("engine", startTime, err);
  }

  // --- Stage 5: Generate report ---
  logRunner("[RUNNER] Stage 5/6: Generating report...");
  const entries = explorationResult.visited.getEntries();
  const failures = explorationResult.failed.getEntries();
  let reportPaths: GeneratedReportPaths | undefined;
  try {
    const durationMs = Date.now() - startTime;
    reportPaths = await generateReport(entries, failures, config, {
      partial: explorationResult.aborted ?? false,
      abortReason: explorationResult.abortReason,
      durationMs,
      startedAt: new Date(startTime).toISOString(),
      sampling: explorationResult.sampling,
      transitionLifecycle: explorationResult.transitionLifecycle,
      stateGraph: explorationResult.stateGraph,
      runId: input.runId ?? process.env.EXPLORER_RUN_ID,
    });
    logRunner(`[RUNNER]   Report written to ${reportPaths.runDir}/`);
  } catch (err) {
    console.error(`[RUNNER] Report generation failed: ${err}`);
    // Non-fatal — exploration data is still valid
  }

  let exportedFlows: string[] | undefined;
  if (input.exportFlows) {
    try {
      const flows = exportFlows(entries, config.appId, resolve(process.cwd(), input.exportFlows));
      exportedFlows = flows.map((flow) => flow.filePath);
      logRunner(`[RUNNER]   Exported ${flows.length} deterministic flow(s) to ${input.exportFlows}`);
    } catch (err) {
      console.error(`[RUNNER] Flow export failed: ${err}`);
      // Non-fatal — exploration data is still valid
    }
  }

  // --- Stage 6: Cleanup ---
  logRunner("[RUNNER] Stage 6/6: Cleanup...");
  if (config.platform.startsWith("ios") && launchEnv && Object.keys(launchEnv).length > 0) {
    try {
      await mcp.terminateApp?.({ appId: config.appId });
    } catch {
      // Best-effort cleanup for isolated UITesting launches
    }
  }
  if (typeof server?.invoke === "function") {
    try {
      await server.invoke("end_session", { sessionId });
    } catch {
      // Best-effort cleanup of session leases/recordings/pool handles
    }
  }

  const durationMs = Date.now() - startTime;
  const visitedCount = explorationResult.visited.count;
  const failedCount = explorationResult.failed.getEntries().length;
  const aborted = explorationResult.aborted ?? false;

  return {
    success: !aborted,
    exitCode: aborted ? 2 : 0,
    visitedPages: visitedCount,
    failedCount,
    durationMs,
    reportPath: reportPaths?.indexJsonPath ?? `${config.reportDir}/index.json`,
    ...(reportPaths
      ? {
          runId: reportPaths.runId,
          runDir: reportPaths.runDir,
          reportHtmlPath: reportPaths.reportHtmlPath,
          reportMdPath: reportPaths.reportMdPath,
          summaryJsonPath: reportPaths.summaryJsonPath,
          latestJsonPath: reportPaths.latestJsonPath,
        }
      : {}),
    stage: "complete",
    ...(exportedFlows ? { exportedFlows } : {}),
  };
}

function failResult(stage: string, startTime: number, error: unknown): ExplorerResult {
  const msg = error instanceof Error ? error.message : String(error);
  return {
    success: false,
    exitCode: 1,
    visitedPages: 0,
    failedCount: 0,
    durationMs: Date.now() - startTime,
    reportPath: null,
    stage,
    error: msg,
  };
}
