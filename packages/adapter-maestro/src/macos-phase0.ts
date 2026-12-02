import {
  REASON_CODES,
  type InspectUiQuery,
  type Platform,
  type RunnerProfile,
  type ScrollAndResolveUiTargetData,
  type ToolResult,
  type UiTargetResolution,
} from "@mobile-e2e-mcp/contracts";

/** Shared support-boundary note for every macOS Phase 0 unsupported response. */
export const MACOS_PHASE0_UNSUPPORTED_NOTE =
  "macOS execution backend is planned in Phase 1; Phase 0 only provides contract and registry decoupling.";

/** Every fail-closed macOS tool reports the same explicit runner profile. */
export const MACOS_PHASE0_RUNNER_PROFILE: RunnerProfile = "native_macos";

type CommandEnvelope<K extends string> = {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  exitCode: number | null;
} & Record<K, string[]>;

type CommandsEnvelope<K extends string> = {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  exitCode: number | null;
} & Record<K, string[][]>;

/**
 * Minimal real execution fields for a fail-closed result. The command array is
 * always empty: no adb / simctl / axe / wda command is ever constructed here.
 */
export function buildMacosUnsupportedCommandEnvelope<K extends string>(
  dryRun: boolean | undefined,
  commandKey: K,
): CommandEnvelope<K> {
  return {
    dryRun: Boolean(dryRun),
    runnerProfile: MACOS_PHASE0_RUNNER_PROFILE,
    [commandKey]: [],
    exitCode: null,
  } as CommandEnvelope<K>;
}

/** Batched-command variant of {@link buildMacosUnsupportedCommandEnvelope}. */
export function buildMacosUnsupportedCommandsEnvelope<K extends string>(
  dryRun: boolean | undefined,
  commandKey: K,
): CommandsEnvelope<K> {
  return {
    dryRun: Boolean(dryRun),
    runnerProfile: MACOS_PHASE0_RUNNER_PROFILE,
    [commandKey]: [],
    exitCode: null,
  } as CommandsEnvelope<K>;
}

/** Explicit not-executed target resolution, with no implicit matches. */
export function buildMacosUnsupportedUiTargetResolution(query: InspectUiQuery): UiTargetResolution {
  return { status: "not_executed", matchCount: 0, query, matches: [] };
}

/** Shared minimal payload for the scroll-assisted UI tools on macOS. */
export function buildMacosUnsupportedScrollResolveData(
  query: InspectUiQuery,
  dryRun?: boolean,
): ScrollAndResolveUiTargetData {
  return {
    ...buildMacosUnsupportedCommandsEnvelope(dryRun, "commandHistory"),
    outputPath: "",
    query,
    maxSwipes: 0,
    swipeDirection: "up",
    swipeDurationMs: 0,
    swipesPerformed: 0,
    result: { query, totalMatches: 0, matches: [] },
    resolution: buildMacosUnsupportedUiTargetResolution(query),
    supportLevel: "partial",
  };
}

export function isMacosPhase0Platform(platform: Platform | undefined): boolean {
  return platform === "macos";
}

/**
 * Build a structured, fail-closed ToolResult for macOS execution tools.
 * No command is constructed or executed when this path is taken.
 */
export function buildMacosUnsupportedResult<TData>(
  sessionId: string,
  startTime: number,
  data: TData,
  nextSuggestions: string[] = [MACOS_PHASE0_UNSUPPORTED_NOTE],
): ToolResult<TData> {
  return {
    status: "failed",
    reasonCode: REASON_CODES.unsupportedOperation,
    sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: [],
    data,
    nextSuggestions,
  };
}
