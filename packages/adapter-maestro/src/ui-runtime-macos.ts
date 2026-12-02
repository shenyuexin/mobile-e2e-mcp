import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { QueryUiInput, ReasonCode } from "@mobile-e2e-mcp/contracts";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { loadSessionRecord } from "@mobile-e2e-mcp/core";
import { evidencePaths } from "./artifact-paths.js";
import type { UiRuntimePlatformHooks } from "./ui-runtime-platform.js";
import { buildInspectUiSummary, parseUiHierarchyByFormat, queryUiNodes } from "./ui-model.js";
import type { CommandExecution } from "./runtime-shared.js";
import { MACOS_PHASE0_UNSUPPORTED_NOTE } from "./macos-phase0.js";
import {
  buildMacosAxHelperDryRunCommand,
  macosDescribeUi,
} from "./macos-ax-helper-runtime.js";
import type { InspectUiMatch, InspectUiNode, InspectUiSummary } from "@mobile-e2e-mcp/contracts";

export interface MacosUiSnapshot {
  command: string[];
  relativeOutputPath: string;
  absoluteOutputPath: string;
  execution: CommandExecution;
  nodes: InspectUiNode[];
  summary?: InspectUiSummary;
  queryResult: { totalMatches: number; matches: InspectUiMatch[] };
}

export interface MacosUiSnapshotFailure {
  reasonCode: ReasonCode;
  exitCode: number | null;
  outputPath: string;
  command: string[];
  message: string;
}

export function isMacosUiSnapshotFailure(
  snapshot: MacosUiSnapshot | MacosUiSnapshotFailure,
): snapshot is MacosUiSnapshotFailure {
  return "message" in snapshot;
}

/** Resolve the desktop target from explicit input, then the active session. */
export async function resolveMacosAppId(
  repoRoot: string,
  sessionId: string,
  explicitAppId?: string,
): Promise<string | undefined> {
  if (explicitAppId && explicitAppId !== "macos-local") {
    return explicitAppId;
  }
  const record = await loadSessionRecord(repoRoot, sessionId);
  const sessionAppId = (record?.session as { appId?: string } | undefined)?.appId;
  if (sessionAppId && sessionAppId !== "macos-local") {
    return sessionAppId;
  }
  return undefined;
}

export function buildMacosDescribeUiDryRunCommand(appId?: string): string[] {
  return buildMacosAxHelperDryRunCommand([
    "describe-ui",
    "--bundle-id",
    appId ?? "<bundleId>",
  ]);
}

/** Capture the native AX tree into an artifact compatible with apple_ax_json parsing. */
export async function captureMacosUiSnapshot(
  repoRoot: string,
  options: {
    appId: string;
    sessionId: string;
    runnerProfile: string;
    outputPath?: string;
    query: QueryUiInput;
  },
): Promise<MacosUiSnapshot | MacosUiSnapshotFailure> {
  const relativeOutputPath = options.outputPath
    ?? path.posix.join(evidencePaths.uiDumps(), options.sessionId, `macos-${options.runnerProfile}.json`);
  const absoluteOutputPath = path.resolve(repoRoot, relativeOutputPath);
  try {
    const invocation = await macosDescribeUi(repoRoot, options.appId, {
      maxDepth: 30,
      maxNodes: 2500,
    });
    const content = JSON.stringify(invocation.data, null, 2);
    await mkdir(path.dirname(absoluteOutputPath), { recursive: true });
    await writeFile(absoluteOutputPath, content, "utf8");
    const nodes = parseUiHierarchyByFormat("apple_ax_json", content);
    if (nodes.length === 0) {
      return {
        reasonCode: REASON_CODES.deviceUnavailable,
        exitCode: invocation.exitCode,
        outputPath: relativeOutputPath,
        command: invocation.command,
        message: `describe-ui returned no inspectable nodes for ${options.appId}. Verify TCC Accessibility and app readiness.`,
      };
    }
    return {
      command: invocation.command,
      relativeOutputPath,
      absoluteOutputPath,
      execution: {
        exitCode: invocation.exitCode,
        stdout: content,
        stderr: invocation.stderr,
      },
      nodes,
      summary: buildInspectUiSummary(nodes),
      queryResult: queryUiNodes(nodes, options.query),
    };
  } catch (error) {
    const helperError = error as { errorCode?: string; message?: string; command?: string[]; exitCode?: number | null };
    const permissionDenied = helperError.errorCode === "AX_PERMISSION_DENIED";
    return {
      reasonCode: REASON_CODES.configurationError,
      exitCode: helperError.exitCode ?? null,
      outputPath: relativeOutputPath,
      command: helperError.command ?? buildMacosDescribeUiDryRunCommand(options.appId),
      message: permissionDenied
        ? "macOS Accessibility permission is denied. Grant it in System Settings > Privacy & Security > Accessibility."
        : (helperError.message ?? "macOS describe-ui capture failed."),
    };
  }
}

/** Normalized snapshot for the shared wait polling loop. */
export async function captureMacosUiRuntimeSnapshot(
  repoRoot: string,
  options: {
    appId: string;
    sessionId: string;
    runnerProfile: string;
    outputPath?: string;
    query: QueryUiInput;
  },
): Promise<
  | {
      command: string[];
      relativeOutputPath: string;
      absoluteOutputPath: string;
      exitCode: number | null;
      stdout: string;
      stderr: string;
      nodes: InspectUiNode[];
      summary?: InspectUiSummary;
      queryResult: { totalMatches: number; matches: InspectUiMatch[] };
    }
  | MacosUiSnapshotFailure
> {
  const snapshot = await captureMacosUiSnapshot(repoRoot, options);
  if (isMacosUiSnapshotFailure(snapshot)) {
    return snapshot;
  }
  return {
    command: snapshot.command,
    relativeOutputPath: snapshot.relativeOutputPath,
    absoluteOutputPath: snapshot.absoluteOutputPath,
    exitCode: snapshot.execution.exitCode,
    stdout: snapshot.execution.stdout,
    stderr: snapshot.execution.stderr,
    nodes: snapshot.nodes,
    summary: snapshot.summary,
    queryResult: snapshot.queryResult,
  };
}

/** Phase 0 compatibility hooks retained for the platform registry. */
export function createMacosUiRuntimeHooks(): UiRuntimePlatformHooks {
  return {
    platform: "macos",
    requiresProbe: true,
    probeFailureReasonCode: REASON_CODES.configurationError,
    buildTapCommand: () => [],
    buildBackPressedCommand: () => [],
    buildTypeTextCommand: () => [],
    buildSwipeCommand: () => [],
    buildHierarchyCapturePreviewCommand: () => buildMacosDescribeUiDryRunCommand(),
    probeUnavailableSuggestion: () => MACOS_PHASE0_UNSUPPORTED_NOTE,
    tapDryRunSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    tapFailureSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    typeTextDryRunSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
    typeTextFailureSuggestion: MACOS_PHASE0_UNSUPPORTED_NOTE,
  };
}
