import process from "node:process";
import {
  TOOL_NAMES,
  type AuditUiSurfaceData,
  type AuditUiSurfaceInput,
  type Platform,
  type StartSessionInput,
  type ToolResult,
  type UiAuditBaselineMode,
  type UiAuditContainmentRule,
} from "@mobile-e2e-mcp/contracts";
import type { MobileE2EMcpServer } from "../server.js";
import { requireCliFlagValue } from "./cli-args.js";
import { parseCliPlatform } from "./types.js";
import { loadProjectConfig, type ProjectE2EConfig } from "./project-config.js";

export interface AuditCommandOptions {
  platform?: Platform;
  deviceId?: string;
  deviceName?: string;
  appearance?: "light" | "dark";
  appId?: string;
  baselinePath?: string;
  baselineMode?: UiAuditBaselineMode;
  ignoreBaselineMismatch: boolean;
  minCenterDistancePt?: number;
  floatingChromeIds: string[];
  containmentRules: UiAuditContainmentRule[];
  checkTextTruncation: boolean;
  checkWrappedChips: boolean;
  output?: string;
  configPath?: string;
  dryRun: boolean;
  json: boolean;
  failOnRegression: boolean;
  help: boolean;
  error?: string;
}

function printAuditHelp(): void {
  console.log(`Usage: mobile-e2e-mcp audit [options]

Run audit_ui_surface inside a governed session and report UI/accessibility issues.
Reads defaults from .e2e/config.yaml when present (including an \`audit\` section).

Options:
  --platform <ios|android|macos>  Target platform
  --device-id <id>              Target device ID or simulator UDID
  --device-name <name>          Device name recorded into baseline metadata
  --appearance <light|dark>     Appearance recorded into baseline metadata
  --app-id <id>                 Target app bundle ID / package name
  --baseline-path <path>        UI audit baseline JSON path
  --baseline-mode <compare|update>  Baseline behavior (default: compare)
  --ignore-baseline-mismatch    Compare even if baseline metadata mismatches current device/appearance
  --min-center-distance <pt>    Flag adjacent interactive controls whose centers are closer than <pt>
  --floating-chrome-id <id>     Detect cross-subtree occlusion from floating chrome ID/prefix (repeatable)
  --contain <pref:cont[:tol]>   Require matching target prefix IDs to stay inside containerId bounds (repeatable)
  --check-truncation            Flag visible ellipsis-truncated or overflowing control labels
  --check-wrapped-chips         Flag wrapped-height chip/pill controls (see audit_ui_surface checkWrappedChips)
  --output <path>               Output path for audit artifacts
  --config <path>               Project config path (default: .e2e/config.yaml)
  --dry-run                     Validate and build the audit command without device side effects
  --json                        Print full structured JSON payload
  --fail-on-regression          Exit non-zero when a UI audit regression is detected
  --help, -h                    Show this help message`);
}

export function parseAuditArgs(argv: string[]): AuditCommandOptions {
  const options: AuditCommandOptions = {
    ignoreBaselineMismatch: false,
    floatingChromeIds: [],
    containmentRules: [],
    checkTextTruncation: false,
    checkWrappedChips: false,
    dryRun: false,
    json: false,
    failOnRegression: false,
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
    } else if (arg === "--fail-on-regression") {
      options.failOnRegression = true;
    } else if (arg === "--ignore-baseline-mismatch") {
      options.ignoreBaselineMismatch = true;
    } else if (arg === "--check-truncation") {
      options.checkTextTruncation = true;
    } else if (arg === "--check-wrapped-chips") {
      options.checkWrappedChips = true;
    } else if (arg === "--min-center-distance") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        options.error = `Invalid --min-center-distance "${next}". Expected a positive number.`;
        return options;
      }
      options.minCenterDistancePt = parsed;
      i += 1;
    } else if (arg === "--floating-chrome-id") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.floatingChromeIds.push(next!);
      i += 1;
    } else if (arg === "--contain") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const parts = next!.split(":");
      const targetIdPrefix = parts[0]?.trim() ?? "";
      const containerId = parts[1]?.trim() ?? "";
      const toleranceRaw = parts[2]?.trim();
      if (!targetIdPrefix || !containerId) {
        options.error = `Invalid --contain "${next}". Expected <targetIdPrefix>:<containerId>[:tolerancePt].`;
        return options;
      }
      const tolerancePt = toleranceRaw ? Number(toleranceRaw) : undefined;
      if (toleranceRaw && (!Number.isFinite(tolerancePt) || (tolerancePt ?? 0) < 0)) {
        options.error = `Invalid tolerance in --contain "${next}". Expected non-negative number.`;
        return options;
      }
      options.containmentRules.push({
        targetIdPrefix,
        containerId,
        ...(tolerancePt !== undefined ? { tolerancePt } : {}),
      });
      i += 1;
    } else if (arg === "--appearance") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (next !== "light" && next !== "dark") {
        options.error = `Invalid --appearance "${next}". Expected "light" or "dark".`;
        return options;
      }
      options.appearance = next;
      i += 1;
    } else if (arg === "--device-name") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.deviceName = next;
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
    } else if (arg === "--device-id") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.deviceId = next;
      i += 1;
    } else if (arg === "--app-id") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.appId = next;
      i += 1;
    } else if (arg === "--baseline-path") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.baselinePath = next;
      i += 1;
    } else if (arg === "--output") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.output = next;
      i += 1;
    } else if (arg === "--config") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.configPath = next;
      i += 1;
    } else if (arg.startsWith("-")) {
      options.error = `Unknown option "${arg}". Run "mobile-e2e-mcp audit --help" for usage.`;
      return options;
    } else {
      options.error = `Unexpected argument "${arg}". Run "mobile-e2e-mcp audit --help" for usage.`;
      return options;
    }
  }

  return options;
}

/** Determine whether an audit result represents a baseline/UI regression. */
export function hasUiAuditRegression(result: ToolResult<AuditUiSurfaceData>): boolean {
  if (result.status === "failed") return true;
  const diff = result.data?.baselineDiff;
  if (!diff) return false;
  return diff.baselineFound
    ? (diff.newRegressions?.length ?? 0) > 0 || (diff.newIssueCounts?.total ?? 0) > 0
    : (result.data?.issueCounts?.total ?? 0) > 0;
}

function formatAuditReport(result: ToolResult<AuditUiSurfaceData>, regressionDetected: boolean): string {
  const data = result.data;
  const lines: string[] = [
    `mobile-e2e-mcp audit — status: ${result.status} (${result.reasonCode})`,
    `  sessionId: ${result.sessionId}`,
    `  surface:   ${data?.surfaceName ?? "—"}`,
    `  dryRun:    ${data?.dryRun === true ? "yes" : "no"}`,
    `  nodes:     ${data?.totalNodes ?? 0}`,
    `  issues:    ${data?.issueCounts?.total ?? 0}`,
  ];
  const diff = data?.baselineDiff;
  if (diff) {
    lines.push(
      `  baseline:  ${diff.baselineFound ? "found" : "not found"} (mode=${diff.mode})`,
      `  new regressions: ${diff.newRegressions?.length ?? 0}`,
      `  new issues:      ${diff.newIssueCounts?.total ?? 0}`,
    );
    if (diff.skippedReason) {
      lines.push(`  skipped:   ${diff.skippedReason}`);
    }
  }
  lines.push(`  regression gate: ${regressionDetected ? "FAILED" : "passed"}`);
  for (const suggestion of result.nextSuggestions ?? []) {
    lines.push(`  - ${suggestion}`);
  }
  return lines.join("\n");
}

export async function executeAudit(
  server: MobileE2EMcpServer,
  argv: string[],
  cwd: string = process.cwd(),
): Promise<number> {
  const options = parseAuditArgs(argv);
  if (options.help) {
    printAuditHelp();
    return 0;
  }
  if (options.error) {
    console.error(options.error);
    return 2;
  }

  let projectConfig: ProjectE2EConfig | undefined;
  try {
    projectConfig = (await loadProjectConfig(cwd, options.configPath))?.config;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  const platform: Platform = options.platform ?? projectConfig?.platform ?? "android";
  const deviceId = options.deviceId ?? projectConfig?.deviceId;
  const appId = options.appId ?? projectConfig?.appId;
  const baselinePath = options.baselinePath ?? projectConfig?.audit?.baselinePath;
  const baselineMode: UiAuditBaselineMode | undefined =
    options.baselineMode ?? projectConfig?.audit?.baselineMode;
  const output = options.output ?? projectConfig?.audit?.output;
  const failOnRegression = options.failOnRegression || projectConfig?.audit?.failOnRegression === true;
  const minCenterDistancePt = options.minCenterDistancePt ?? projectConfig?.audit?.minCenterDistancePt;
  const floatingChromeIds =
    options.floatingChromeIds.length > 0
      ? options.floatingChromeIds
      : (projectConfig?.audit?.floatingChromeIds ?? []);
  const containmentRules =
    options.containmentRules.length > 0
      ? options.containmentRules
      : (projectConfig?.audit?.containmentRules ?? []);
  const checkTextTruncation =
    options.checkTextTruncation || projectConfig?.audit?.checkTextTruncation === true;
  const checkWrappedChips =
    options.checkWrappedChips || projectConfig?.audit?.checkWrappedChips === true;

  const startInput: StartSessionInput = {
    platform,
    profile: projectConfig?.runnerProfile ?? null,
    policyProfile: projectConfig?.policyProfile,
    harnessConfigPath: projectConfig?.harnessConfigPath,
    ...(deviceId ? { deviceId } : {}),
    ...(appId ? { appId } : {}),
  };

  const startResult = await server.invoke(TOOL_NAMES.startSession, startInput);
  if (startResult.status !== "success") {
    if (options.json) {
      console.log(JSON.stringify({ startResult }, null, 2));
    } else {
      console.error(`Failed to start session (${startResult.reasonCode}): ${startResult.nextSuggestions.join(" | ")}`);
    }
    return 1;
  }

  const sessionId = startResult.data.sessionId;
  const baselineMetadata =
    options.deviceName || options.appearance || deviceId
      ? {
          ...(options.deviceName ? { deviceName: options.deviceName } : {}),
          ...(options.appearance ? { appearance: options.appearance } : {}),
          ...(deviceId ? { deviceId } : {}),
        }
      : undefined;

  const auditInput: AuditUiSurfaceInput = {
    sessionId,
    platform,
    ...(deviceId ? { deviceId } : {}),
    ...(appId ? { appId } : {}),
    ...(output ? { outputPath: output } : {}),
    ...(baselinePath
      ? { baselinePath, baselineMode: baselineMode ?? "compare" }
      : {}),
    ...(baselineMetadata ? { baselineMetadata } : {}),
    ...(options.ignoreBaselineMismatch ? { ignoreBaselineMetadataMismatch: true } : {}),
    ...(minCenterDistancePt !== undefined ? { minCenterDistancePt } : {}),
    ...(floatingChromeIds.length > 0 ? { floatingChromeIds } : {}),
    ...(containmentRules.length > 0 ? { containmentRules } : {}),
    ...(checkTextTruncation ? { checkTextTruncation: true } : {}),
    ...(checkWrappedChips ? { checkWrappedChips: true } : {}),
    dryRun: options.dryRun,
  };

  const auditResult = await server.invoke(TOOL_NAMES.auditUiSurface, auditInput);
  const endResult = await server.invoke(TOOL_NAMES.endSession, {
    sessionId,
    artifacts: auditResult.artifacts,
  });

  const regressionDetected = hasUiAuditRegression(auditResult);
  const exitCode =
    auditResult.status === "failed" || endResult.status === "failed"
      ? 1
      : failOnRegression && regressionDetected
        ? 1
        : 0;

  if (options.json) {
    console.log(JSON.stringify({ startResult, auditResult, endResult, regressionDetected, exitCode }, null, 2));
  } else {
    console.log(formatAuditReport(auditResult, regressionDetected));
  }

  return exitCode;
}
