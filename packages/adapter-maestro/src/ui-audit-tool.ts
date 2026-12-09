import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  AuditUiSurfaceData,
  AuditUiSurfaceInput,
  Platform,
  ToolResult,
  UiAuditBaselineDiff,
  UiAuditBaselineFile,
} from "@mobile-e2e-mcp/contracts";
import { getPlatformDescriptor, REASON_CODES } from "@mobile-e2e-mcp/contracts";
import {
  buildDefaultDeviceId,
  DEFAULT_HARNESS_CONFIG_PATH,
  DEFAULT_RUNNER_PROFILE,
  loadHarnessSelection,
  resolveRepoPath,
} from "./harness-config.js";
import { inspectUiWithMaestroTool } from "./ui-inspection-tools.js";
import { parseUiHierarchyByFormat } from "./ui-model.js";
import { resolveUiRuntimePlatformHooks } from "./ui-runtime-platform.js";
import {
  buildUiAuditBaselineSurface,
  diffUiAuditAgainstBaseline,
  mergeUiAuditBaselineFile,
  parseUiAuditBaselineFile,
} from "./ui-audit-baseline.js";
import {
  auditUiNodes,
  buildUiAuditNextSuggestions,
  type AuditUiNodesOptions,
  type UiNodesAuditCoreResult,
} from "./ui-audit-model.js";
import { buildMissingPlatformSuggestion } from "./ui-tool-shared.js";

export interface AuditUiSurfaceToolDeps {
  inspectUi?: typeof inspectUiWithMaestroTool;
}

/**
 * Single source of truth for the options forwarded to `auditUiNodes` at every
 * call site. Keeps Geometry 2.0 fields (center-distance / floating chrome /
 * containment / truncation) in sync across the early-return, inline-nodes,
 * dry-run, capture-failure, and live-capture branches.
 */
function buildAuditOptions(
  input: AuditUiSurfaceInput,
  platform: Platform,
  surfaceName: string,
): AuditUiNodesOptions {
  return {
    platform,
    surfaceName,
    screenWidth: input.screenWidth,
    screenHeight: input.screenHeight,
    minTouchTargetPt: input.minTouchTargetPt,
    severeTouchTargetPt: input.severeTouchTargetPt,
    maxOverlapRatio: input.maxOverlapRatio,
    minVisibleRatio: input.minVisibleRatio,
    minCenterDistancePt: input.minCenterDistancePt,
    floatingChromeIds: input.floatingChromeIds,
    containmentRules: input.containmentRules,
    checkTextTruncation: input.checkTextTruncation,
    checkWrappedChips: input.checkWrappedChips,
    flagOversizedWidth: input.flagOversizedWidth,
    chipKeywords: input.chipKeywords,
    maxChipHeightPt: input.maxChipHeightPt,
    maxChipWidthPt: input.maxChipWidthPt,
    i18nKeyPrefixes: input.i18nKeyPrefixes,
  };
}

async function applyUiAuditBaseline(
  audit: UiNodesAuditCoreResult,
  input: AuditUiSurfaceInput,
): Promise<{ baselineDiff?: UiAuditBaselineDiff; configError?: string }> {
  const baselinePathRaw = input.baselinePath?.trim();
  if (!baselinePathRaw) {
    return {};
  }
  const absPath = path.isAbsolute(baselinePathRaw)
    ? baselinePathRaw
    : path.resolve(resolveRepoPath(), baselinePathRaw);
  const mode = input.baselineMode ?? "compare";

  let existingFile: UiAuditBaselineFile | null = null;
  try {
    const raw = await readFile(absPath, "utf8");
    const parsed = parseUiAuditBaselineFile(raw);
    if (!parsed) {
      return {
        configError: `Invalid UI audit baseline file at '${absPath}'. Expected schemaVersion=1 JSON.`,
      };
    }
    existingFile = parsed;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      return {
        configError: `Unable to read UI audit baseline file at '${absPath}': ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const currentMetadata = {
    ...(input.platform ? { platform: input.platform } : {}),
    ...(audit.screenBounds.width > 0 ? { screenWidth: audit.screenBounds.width } : {}),
    ...(audit.screenBounds.height > 0 ? { screenHeight: audit.screenBounds.height } : {}),
    ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    ...(input.baselineMetadata ?? {}),
  };

  const baselineUpdated = mode === "update" && !input.dryRun;
  const baselineDiff = diffUiAuditAgainstBaseline(audit, existingFile, {
    baselinePath: baselinePathRaw,
    mode,
    baselineUpdated,
    currentMetadata,
    ignoreMetadataMismatch: input.ignoreBaselineMetadataMismatch,
  });

  if (baselineUpdated) {
    const entry = buildUiAuditBaselineSurface(audit, currentMetadata);
    const merged = mergeUiAuditBaselineFile(existingFile, audit.surfaceName, entry);
    await mkdir(path.dirname(absPath), { recursive: true });
    const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      await writeFile(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
      await rename(tmpPath, absPath);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  return { baselineDiff };
}

export async function auditUiSurfaceWithMaestroTool(
  input: AuditUiSurfaceInput,
  deps: AuditUiSurfaceToolDeps = {},
): Promise<ToolResult<AuditUiSurfaceData>> {
  const startTime = Date.now();
  const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
  const surfaceName = input.surfaceName ?? "current_surface";

  if (!input.platform) {
    const emptyAudit = auditUiNodes(
      input.nodes ?? [],
      buildAuditOptions(input, "ios", surfaceName),
    );
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile,
        outputPath: input.outputPath,
        command: [],
        exitCode: null,
        supportLevel: "partial",
        ...emptyAudit,
      },
      nextSuggestions: [buildMissingPlatformSuggestion("audit_ui_surface")],
    };
  }

  const platform = input.platform;

  if (input.nodes) {
    const audit = auditUiNodes(input.nodes, buildAuditOptions(input, platform, surfaceName));
    const baselineResult = await applyUiAuditBaseline(audit, input);
    if (baselineResult.configError) {
      return {
        status: "failed",
        reasonCode: REASON_CODES.configurationError,
        sessionId: input.sessionId,
        durationMs: Date.now() - startTime,
        attempts: 1,
        artifacts: [],
        data: {
          dryRun: Boolean(input.dryRun),
          runnerProfile,
          outputPath: input.outputPath,
          command: [],
          exitCode: 0,
          supportLevel: "full",
          ...audit,
        },
        nextSuggestions: [baselineResult.configError],
      };
    }
    return {
      status: "success",
      reasonCode: REASON_CODES.ok,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile,
        outputPath: input.outputPath,
        command: [],
        exitCode: 0,
        supportLevel: "full",
        ...audit,
        ...(baselineResult.baselineDiff ? { baselineDiff: baselineResult.baselineDiff } : {}),
      },
      nextSuggestions: buildUiAuditNextSuggestions(audit, baselineResult.baselineDiff),
    };
  }

  if (input.dryRun) {
    const repoRoot = resolveRepoPath();
    const selection = await loadHarnessSelection(
      repoRoot,
      platform,
      runnerProfile,
      input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
    );
    const deviceId = input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(platform);
    const previewCommand = resolveUiRuntimePlatformHooks(platform).buildHierarchyCapturePreviewCommand(deviceId);
    const emptyAudit = auditUiNodes([], buildAuditOptions(input, platform, surfaceName));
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
        outputPath: input.outputPath,
        command: previewCommand,
        exitCode: 0,
        supportLevel: "full",
        ...emptyAudit,
      },
      nextSuggestions: ["Run audit_ui_surface without dryRun (or pass nodes) to evaluate touch targets, overlaps, and accessibility IDs."],
    };
  }

  const runInspect = deps.inspectUi ?? inspectUiWithMaestroTool;
  const inspectResult = await runInspect({
    sessionId: input.sessionId,
    platform,
    runnerProfile,
    harnessConfigPath: input.harnessConfigPath,
    deviceId: input.deviceId,
    outputPath: input.outputPath,
  });

  if (inspectResult.status !== "success" || !inspectResult.data.content) {
    const emptyAudit = auditUiNodes([], buildAuditOptions(input, platform, surfaceName));
    return {
      status: inspectResult.status === "success" ? "partial" : inspectResult.status,
      reasonCode: inspectResult.status === "success" ? REASON_CODES.noMatch : inspectResult.reasonCode,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: inspectResult.attempts,
      artifacts: inspectResult.artifacts,
      data: {
        dryRun: false,
        runnerProfile: inspectResult.data.runnerProfile,
        outputPath: inspectResult.data.outputPath,
        command: inspectResult.data.command,
        exitCode: inspectResult.data.exitCode,
        supportLevel: inspectResult.data.supportLevel,
        ...emptyAudit,
      },
      nextSuggestions: inspectResult.nextSuggestions,
    };
  }

  const parsedNodes = parseUiHierarchyByFormat(
    getPlatformDescriptor(platform).uiTreeFormat,
    inspectResult.data.content,
  );

  const audit = auditUiNodes(parsedNodes, buildAuditOptions(input, platform, surfaceName));

  const baselineResult = await applyUiAuditBaseline(audit, input);
  if (baselineResult.configError) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.configurationError,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: inspectResult.attempts,
      artifacts: inspectResult.artifacts,
      data: {
        dryRun: false,
        runnerProfile: inspectResult.data.runnerProfile,
        outputPath: inspectResult.data.outputPath,
        command: inspectResult.data.command,
        exitCode: inspectResult.data.exitCode,
        supportLevel: "full",
        ...audit,
      },
      nextSuggestions: [baselineResult.configError],
    };
  }

  return {
    status: "success",
    reasonCode: REASON_CODES.ok,
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: inspectResult.attempts,
    artifacts: inspectResult.artifacts,
    data: {
      dryRun: false,
      runnerProfile: inspectResult.data.runnerProfile,
      outputPath: inspectResult.data.outputPath,
      command: inspectResult.data.command,
      exitCode: inspectResult.data.exitCode,
      supportLevel: "full",
      ...audit,
      ...(baselineResult.baselineDiff ? { baselineDiff: baselineResult.baselineDiff } : {}),
    },
    nextSuggestions: buildUiAuditNextSuggestions(audit, baselineResult.baselineDiff),
  };
}
