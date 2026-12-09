import type {
  NavigateBackData,
  NavigateBackInput,
  PerformGestureData,
  PerformGestureInput,
  ReasonCode,
  ScrollOnlyData,
  ScrollOnlyInput,
  TapData,
  TapElementData,
  TapElementInput,
  TapInput,
  ToolResult,
  TypeIntoElementData,
  TypeIntoElementInput,
  TypeTextData,
  TypeTextInput,
  UiBounds,
  UiPoint,
  QueryUiSelector,
  InspectUiMatch,
  InspectUiNode,
} from "@mobile-e2e-mcp/contracts";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import {
  buildMacosAxHelperDryRunCommand,
  macosAxAction,
  macosClick,
  macosDrag,
  macosPolyline,
  macosPressKey,
  macosScroll,
  macosTypeText,
} from "./macos-ax-helper-runtime.js";
import {
  extractFallbackGestureKind,
  gestureRequiresViewportBounds,
  normalizePerformGesture,
  resolveGestureCoordinates,
  type NormalizedAtomicGesture,
  type NormalizedPerformGesture,
  type NormalizedSequenceStep,
} from "./ui-gesture-model.js";
import { resolveRepoPath } from "./harness-config.js";
import {
  buildMacosDescribeUiDryRunCommand,
  captureMacosUiSnapshot,
  resolveMacosAppId,
} from "./ui-runtime-macos.js";
import { macosListWindows } from "./macos-ax-helper-runtime.js";
import { buildUiQuery } from "./ui-tool-shared.js";
import { buildUiTargetResolution, parseUiBounds, queryUiNodes } from "./ui-model.js";

const NATIVE_MACOS_PROFILE = "native_macos" as const;

export class MacosActionError extends Error {
  constructor(readonly reasonCode: ReasonCode, message: string) {
    super(message);
    this.name = "MacosActionError";
  }
}

function result<T>(
  sessionId: string,
  startTime: number,
  status: "success" | "failed" | "partial",
  reasonCode: ReasonCode,
  data: T,
  nextSuggestions: string[] = [],
): ToolResult<T> {
  return {
    status,
    reasonCode,
    sessionId,
    durationMs: Date.now() - startTime,
    attempts: 1,
    artifacts: [],
    data,
    nextSuggestions,
  };
}

function failureResult<T>(
  sessionId: string,
  startTime: number,
  error: unknown,
  data: T,
): ToolResult<T> {
  const actionError = error instanceof MacosActionError
    ? error
    : new MacosActionError(REASON_CODES.adapterError, error instanceof Error ? error.message : String(error));
  return result(sessionId, startTime, "failed", actionError.reasonCode, data, [actionError.message]);
}

async function requireMacosAppId(sessionId: string, explicit?: string): Promise<string> {
  const appId = await resolveMacosAppId(resolveRepoPath(), sessionId, explicit);
  if (!appId) {
    throw new MacosActionError(
      REASON_CODES.configurationError,
      "Pass an explicit appId (bundle id) so the macOS action can verify the target app is frontmost.",
    );
  }
  return appId;
}

interface LocatedNode {
  appId: string;
  command: string[];
  matchedNode: InspectUiNode;
  matches: InspectUiMatch[];
  totalMatches: number;
  axPath?: string;
  bounds: UiBounds;
  center: { x: number; y: number };
  nodeCount: number;
}

async function locateMacosNode(
  sessionId: string,
  explicitAppId: string | undefined,
  query: QueryUiSelector,
): Promise<LocatedNode> {
  const appId = await requireMacosAppId(sessionId, explicitAppId);
  const snapshot = await captureMacosUiSnapshot(resolveRepoPath(), {
    appId,
    sessionId,
    runnerProfile: NATIVE_MACOS_PROFILE,
    query: { sessionId, platform: "macos", ...query },
  });
  if ("message" in snapshot) {
    throw new MacosActionError(snapshot.reasonCode, snapshot.message);
  }
  const { totalMatches, matches } = queryUiNodes(snapshot.nodes, query);
  const node = matches[0]?.node;
  const bounds = node ? parseUiBounds(node.bounds) : undefined;
  if (!node || !bounds) {
    throw new MacosActionError(REASON_CODES.noMatch, "No macOS AX node matched the selector.");
  }
  return {
    appId,
    command: snapshot.command,
    matchedNode: node,
    matches,
    totalMatches,
    axPath: node.axPath,
    bounds,
    center: { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 },
    nodeCount: snapshot.nodes.length,
  };
}

export async function runMacosTap(input: TapInput, startTime: number): Promise<ToolResult<TapData>> {
  const data: TapData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile: NATIVE_MACOS_PROFILE,
    x: input.x,
    y: input.y,
    command: [],
    exitCode: null,
  };
  if (input.dryRun) {
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: true,
      exitCode: 0,
      command: buildMacosAxHelperDryRunCommand([
        "click",
        "--x", String(input.x),
        "--y", String(input.y),
        ...(input.button ? ["--button", input.button] : []),
        ...(input.clickCount ? ["--count", String(input.clickCount)] : []),
        ...(input.modifiers?.length ? ["--modifiers", input.modifiers.join(",")] : []),
      ]),
    }, ["Run without dryRun to dispatch a native click CGEvent."]);
  }
  try {
    const appId = await requireMacosAppId(input.sessionId, input.appId);
    const invocation = await macosClick(resolveRepoPath(), {
      bundleId: appId,
      x: input.x,
      y: input.y,
      button: input.button,
      clickCount: input.clickCount,
      modifiers: input.modifiers,
    });
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: false,
      command: invocation.command,
      exitCode: invocation.exitCode,
    });
  } catch (error) {
    const actionError = error instanceof MacosActionError
      ? error
      : new MacosActionError(
          (error as { errorCode?: string }).errorCode === "FOCUS_MISMATCH"
            ? REASON_CODES.actionFocusFailed
            : REASON_CODES.deviceUnavailable,
          error instanceof Error ? error.message : String(error),
        );
    return result(input.sessionId, startTime, "failed", actionError.reasonCode, data, [actionError.message]);
  }
}

export async function runMacosTypeText(
  input: TypeTextInput,
  startTime: number,
): Promise<ToolResult<TypeTextData>> {
  const data: TypeTextData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile: NATIVE_MACOS_PROFILE,
    text: input.text,
    command: [],
    exitCode: null,
  };
  if (input.dryRun) {
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      exitCode: 0,
      command: buildMacosAxHelperDryRunCommand(["type-text", "--text", input.text]),
    }, ["Run without dryRun to dispatch native Unicode key events."]);
  }
  try {
    const appId = await requireMacosAppId(input.sessionId, input.appId);
    const invocation = await macosTypeText(resolveRepoPath(), appId, input.text);
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: false,
      command: invocation.command,
      exitCode: invocation.exitCode,
    });
  } catch (error) {
    return failureResult(input.sessionId, startTime, error, data);
  }
}

export async function runMacosTapElement(
  input: TapElementInput,
  startTime: number,
): Promise<ToolResult<TapElementData>> {
  const query = buildUiQuery(input);
  const data: TapElementData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile: NATIVE_MACOS_PROFILE,
    query,
    command: [],
    exitCode: null,
    supportLevel: "partial",
  };
  if (input.dryRun) {
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      exitCode: 0,
      command: buildMacosDescribeUiDryRunCommand(input.appId),
    }, ["Run without dryRun to resolve the AX node and perform the native action."]);
  }
  try {
    const located = await locateMacosNode(input.sessionId, input.appId, query);
    const { matchedNode: node, matches, totalMatches } = located;
    const defaultPrimaryClick = (input.button ?? "left") === "left"
      && (input.clickCount ?? 1) === 1
      && !(input.modifiers && input.modifiers.length > 0);
    const wantShowMenu = input.button === "right" && !(input.modifiers && input.modifiers.length > 0);
    let command: string[] = located.command;
    let exitCode: number | null = 0;
    let fallbackUsed = false;
    let fallbackReason: string | undefined;

    if (node?.axPath && (defaultPrimaryClick || wantShowMenu)) {
      const action = wantShowMenu ? "show-menu" : "press";
      try {
        const axResult = await macosAxAction(resolveRepoPath(), located.appId, action, { axPath: node.axPath });
        command = axResult.command;
        exitCode = axResult.exitCode;
        if (!axResult.data.fallbackRecommended && axResult.data.performed) {
          return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
            ...data,
            dryRun: false,
            matchCount: matches.length,
            matchedNode: node,
            resolvedBounds: located.bounds,
            resolvedX: located.center.x,
            resolvedY: located.center.y,
            resolution: buildUiTargetResolution(query, { totalMatches, matches, query }, "partial"),
            command,
            exitCode,
            fallbackUsed: false,
          });
        }
        fallbackUsed = true;
        fallbackReason = axResult.data.fallbackRecommended
          ? "ax_action_fallback_recommended"
          : "ax_action_not_performed";
      } catch (error) {
        // Fall through to coordinate click when the semantic AX action is unavailable.
        fallbackUsed = true;
        fallbackReason = error instanceof Error ? error.message : String(error);
      }
    } else if (node && !node.axPath && (defaultPrimaryClick || wantShowMenu)) {
      fallbackUsed = true;
      fallbackReason = "ax_path_unavailable";
    }

    const click = await macosClick(resolveRepoPath(), {
      bundleId: located.appId,
      x: located.center.x,
      y: located.center.y,
      button: input.button,
      clickCount: input.clickCount,
      modifiers: input.modifiers,
    });
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: false,
      matchCount: matches.length,
      matchedNode: node,
      resolvedBounds: located.bounds,
      resolvedX: located.center.x,
      resolvedY: located.center.y,
      resolution: buildUiTargetResolution(query, { totalMatches, matches, query }, "partial"),
      command: click.command,
      exitCode: click.exitCode,
      ...(fallbackUsed
        ? { fallbackUsed: true, fallbackStrategy: "cg_event_click" as const, fallbackReason }
        : { fallbackUsed: false }),
    });
  } catch (error) {
    return failureResult(input.sessionId, startTime, error, data);
  }
}

export async function runMacosTypeIntoElement(
  input: TypeIntoElementInput,
  startTime: number,
): Promise<ToolResult<TypeIntoElementData>> {
  const query = buildUiQuery(input);
  const data: TypeIntoElementData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile: NATIVE_MACOS_PROFILE,
    query,
    value: input.value,
    resolution: { status: "not_executed", matchCount: 0, query, matches: [] },
    commands: [],
    exitCode: null,
    supportLevel: "partial",
  };
  if (input.dryRun) {
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      exitCode: 0,
      commands: [buildMacosDescribeUiDryRunCommand(input.appId), buildMacosAxHelperDryRunCommand(["type-text"])],
    }, ["Run without dryRun to focus the AX element and type text."]);
  }
  try {
    const located = await locateMacosNode(input.sessionId, input.appId, query);
    const commands: string[][] = [];
    if (located.axPath) {
      const focus = await macosAxAction(resolveRepoPath(), located.appId, "focus", { axPath: located.axPath });
      commands.push(focus.command);
    } else {
      const click = await macosClick(resolveRepoPath(), {
        bundleId: located.appId,
        x: located.center.x,
        y: located.center.y,
      });
      commands.push(click.command);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    const typed = await macosTypeText(resolveRepoPath(), located.appId, input.value);
    commands.push(typed.command);
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: false,
      resolution: buildUiTargetResolution(
        query,
        { query, totalMatches: located.totalMatches, matches: located.matches },
        "partial",
      ),
      commands,
      exitCode: typed.exitCode,
      typingStrategy: "default",
      fallbackUsed: !located.axPath,
    });
  } catch (error) {
    return failureResult(input.sessionId, startTime, error, data);
  }
}

export async function runMacosScrollOnly(
  input: ScrollOnlyInput,
  startTime: number,
): Promise<ToolResult<ScrollOnlyData>> {
  const direction = input.gesture.direction;
  const swipeDurationMs = input.swipeDurationMs ?? 300;
  const countRequested = input.count ?? 1;
  const data: ScrollOnlyData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile: NATIVE_MACOS_PROFILE,
    swipeDurationMs,
    countRequested,
    swipesPerformed: 0,
    commandHistory: [],
    exitCode: null,
    supportLevel: "partial",
    gestureApplied: { direction, mode: "default", coordinateScope: "viewport" },
  };
  if (input.dryRun) {
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      exitCode: 0,
      commandHistory: [buildMacosAxHelperDryRunCommand(["scroll", "--dx", "0", "--dy", "0"])],
    }, ["Run without dryRun to dispatch native pixel scroll events."]);
  }
  try {
    const appId = await requireMacosAppId(input.sessionId, (input as ScrollOnlyInput & { appId?: string }).appId);
    const windows = await macosListWindows(resolveRepoPath(), appId);
    const window = windows.data.windows.find((candidate) => candidate.isMain) ?? windows.data.windows[0];
    if (!window) {
      throw new MacosActionError(REASON_CODES.deviceUnavailable, "No visible macOS window for scroll target.");
    }
    const x = window.frame.x + window.frame.width / 2;
    const y = window.frame.y + window.frame.height / 2;
    const deltaX = direction === "left" ? 400 : direction === "right" ? -400 : 0;
    const deltaY = direction === "up" ? 400 : direction === "down" ? -400 : 0;
    const commandHistory: string[][] = [];
    let exitCode: number | null = 0;
    for (let index = 0; index < countRequested; index += 1) {
      const invocation = await macosScroll(resolveRepoPath(), { bundleId: appId, x, y, dx: deltaX, dy: deltaY });
      commandHistory.push(invocation.command);
      exitCode = invocation.exitCode;
      if (index < countRequested - 1) {
        await new Promise((resolve) => setTimeout(resolve, input.settleDelayMs ?? 2000));
      }
    }
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: false,
      swipesPerformed: countRequested,
      commandHistory,
      exitCode,
    });
  } catch (error) {
    return failureResult(input.sessionId, startTime, error, data);
  }
}

export async function runMacosNavigateBack(
  input: NavigateBackInput,
  startTime: number,
): Promise<ToolResult<NavigateBackData>> {
  const data: NavigateBackData = {
    dryRun: Boolean(input.dryRun),
    target: input.target ?? "app",
    executedStrategy: "unsupported",
    supportLevel: "partial",
    fallbackUsed: false,
  };
  if (input.dryRun) {
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      executedStrategy: "macos_escape",
      command: buildMacosAxHelperDryRunCommand(["press-key", "--key", "escape"]).join(" "),
    }, ["Run without dryRun to dismiss the frontmost sheet/popover or navigate app-back."]);
  }
  try {
    const appId = await requireMacosAppId(input.sessionId, input.appId);
    const snapshot = await captureMacosUiSnapshot(resolveRepoPath(), {
      appId,
      sessionId: input.sessionId,
      runnerProfile: NATIVE_MACOS_PROFILE,
      query: { sessionId: input.sessionId, platform: "macos" },
    });
    if ("message" in snapshot) {
      throw new MacosActionError(snapshot.reasonCode, snapshot.message);
    }
    const modalPresent = snapshot.nodes.some((node) =>
      /sheet|popover|dialog/i.test(node.className ?? ""));
    const key = modalPresent ? "escape" : "[";
    const modifiers = modalPresent ? [] : ["cmd"];
    const invocation = await macosPressKey(resolveRepoPath(), { bundleId: appId, key, modifiers });
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      executedStrategy: modalPresent ? "macos_escape" : "macos_cmd_bracket",
      command: invocation.command.join(" "),
      commandHistory: invocation.command,
      exitCode: invocation.exitCode,
      capabilityNote: modalPresent
        ? "Dismissed a frontmost sheet/popover/dialog with Escape."
        : "App-level back uses cmd+[; macOS has no universal system-back primitive.",
    });
  } catch (error) {
    return failureResult(input.sessionId, startTime, error, data);
  }
}

/** Multi-touch primitives stay explicitly unsupported on a single desktop cursor. */
function containsMacosMultiTouch(gesture: NormalizedPerformGesture): boolean {
  if (gesture.type === "pinch" || gesture.type === "two_finger_tap") return true;
  if (gesture.type === "sequence") {
    return gesture.steps.some(
      (step) => step.type !== "sleep" && containsMacosMultiTouch(step),
    );
  }
  return false;
}

function formatMacosPoint(point: UiPoint): string {
  return `${point.x},${point.y}`;
}

function dryRunAtomicPreview(step: NormalizedAtomicGesture, appId: string | undefined): string[] {
  const bundleId = appId ?? "<bundle-id>";
  switch (step.type) {
    case "drag":
      return buildMacosAxHelperDryRunCommand([
        "drag", "--bundle-id", bundleId,
        "--start-x", String(step.start.x), "--start-y", String(step.start.y),
        "--end-x", String(step.end.x), "--end-y", String(step.end.y),
        "--duration-ms", String(step.durationMs),
        ...(step.steps !== undefined ? ["--steps", String(step.steps)] : []),
        ...(step.holdMs !== undefined ? ["--hold-ms", String(step.holdMs)] : []),
      ]);
    case "draw":
      return buildMacosAxHelperDryRunCommand([
        "polyline", "--bundle-id", bundleId,
        "--points", step.points.map(formatMacosPoint).join(";"),
        "--duration-ms", String(step.durationMs),
      ]);
    case "double_tap":
      return buildMacosAxHelperDryRunCommand([
        "click", "--bundle-id", bundleId,
        "--x", String(step.point.x), "--y", String(step.point.y), "--count", "2",
      ]);
    case "pinch":
    case "two_finger_tap":
      return buildMacosAxHelperDryRunCommand([`unsupported-${step.type}`]);
  }
}

async function executeMacosAtomicGesture(
  repoRoot: string,
  step: NormalizedAtomicGesture,
  appId: string,
): Promise<{ command: string[]; exitCode: number | null }> {
  switch (step.type) {
    case "drag": {
      const invocation = await macosDrag(repoRoot, {
        bundleId: appId,
        start: step.start,
        end: step.end,
        durationMs: step.durationMs,
        steps: step.steps,
        holdMs: step.holdMs,
      });
      return { command: invocation.command, exitCode: invocation.exitCode };
    }
    case "draw": {
      const invocation = await macosPolyline(repoRoot, {
        bundleId: appId,
        points: step.points,
        durationMs: step.durationMs,
      });
      return { command: invocation.command, exitCode: invocation.exitCode };
    }
    case "double_tap": {
      const invocation = await macosClick(repoRoot, {
        bundleId: appId,
        x: step.point.x,
        y: step.point.y,
        clickCount: 2,
      });
      return { command: invocation.command, exitCode: invocation.exitCode };
    }
    case "pinch":
    case "two_finger_tap":
      throw new MacosActionError(
        REASON_CODES.unsupportedOperation,
        `${step.type} is not supported on macOS; use drag/draw/scroll or press_key (cmd+/-).`,
      );
  }
}

/** Native macOS canvas gesture executor: drag, draw (polyline), double_tap, sequence. */
export async function runMacosPerformGesture(
  input: PerformGestureInput,
  startTime: number,
  preNormalized?: NormalizedPerformGesture | string,
): Promise<ToolResult<PerformGestureData>> {
  const runnerProfile = input.runnerProfile ?? NATIVE_MACOS_PROFILE;
  const fallbackKind = extractFallbackGestureKind(input);
  const baseData: PerformGestureData = {
    dryRun: Boolean(input.dryRun),
    runnerProfile,
    gestureType: fallbackKind,
    coordinateMode: input.gesture?.coordinateMode ?? "absolute",
    coordinateScope: "viewport",
    commandHistory: [],
    exitCode: null,
    supportLevel: "partial",
    backendId: "native_macos_ax",
  };

  const normalized = preNormalized !== undefined ? preNormalized : normalizePerformGesture(input.gesture);
  if (typeof normalized === "string") {
    return result(input.sessionId, startTime, "failed", REASON_CODES.configurationError, baseData, [normalized]);
  }
  if (containsMacosMultiTouch(normalized)) {
    return result(input.sessionId, startTime, "failed", REASON_CODES.unsupportedOperation, {
      ...baseData,
      gestureType: normalized.type,
    }, [
      "Multi-touch gestures (pinch / two_finger_tap) are not supported on macOS; use drag, draw, scroll or press_key (cmd++ / cmd+-).",
    ]);
  }

  const repoRoot = resolveRepoPath();
  let appId: string | undefined;
  let containerBounds: { x: number; y: number; width: number; height: number } | undefined;
  if (gestureRequiresViewportBounds(normalized)) {
    if (input.dryRun) {
      containerBounds = { x: 0, y: 0, width: 1280, height: 800 };
    } else {
      try {
        appId = await requireMacosAppId(input.sessionId, input.appId);
        const windows = await macosListWindows(repoRoot, appId);
        const window = windows.data.windows.find((candidate) => candidate.isMain) ?? windows.data.windows[0];
        if (!window) {
          throw new MacosActionError(REASON_CODES.deviceUnavailable, "No visible macOS window to resolve gesture coordinates.");
        }
        containerBounds = window.frame;
      } catch (error) {
        return failureResult(
          input.sessionId,
          startTime,
          error,
          { ...baseData, gestureType: normalized.type },
        );
      }
    }
  }

  const effective: NormalizedPerformGesture = containerBounds
    ? { ...normalized, containerBounds }
    : normalized;
  const { resolved, resolvedPoints, coordinateScope } = resolveGestureCoordinates(effective);
  const durationMsField = "durationMs" in resolved ? resolved.durationMs : undefined;
  const data: PerformGestureData = {
    ...baseData,
    gestureType: resolved.type,
    coordinateMode: resolved.coordinateMode,
    coordinateScope,
    ...(resolved.containerBounds ? { containerBoundsApplied: resolved.containerBounds } : {}),
    resolvedPoints,
    ...(durationMsField !== undefined ? { durationMs: durationMsField } : {}),
    ...(resolved.type === "draw" ? { segmentDurationsMs: resolved.segmentDurationsMs } : {}),
    ...(resolved.type === "sequence" ? { stepCount: resolved.steps.length } : {}),
  };

  if (input.dryRun) {
    const commandHistory: string[][] = [];
    const steps: NormalizedSequenceStep[] = resolved.type === "sequence"
      ? resolved.steps
      : [resolved as NormalizedAtomicGesture];
    for (const step of steps) {
      if (step.type === "sleep") {
        commandHistory.push(buildMacosAxHelperDryRunCommand(["sleep", `${String(step.durationMs)}ms`]));
      } else {
        commandHistory.push(dryRunAtomicPreview(step, appId));
      }
    }
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: true,
      exitCode: 0,
      commandHistory,
    }, ["Dry-run preview for native macOS canvas gesture; no CGEvent was posted."]);
  }

  try {
    if (!appId) {
      appId = await requireMacosAppId(input.sessionId, input.appId);
    }
    const commandHistory: string[][] = [];
    let exitCode: number | null = 0;
    const atomicSteps: NormalizedAtomicGesture[] = resolved.type === "sequence"
      ? resolved.steps.filter((step): step is NormalizedAtomicGesture => step.type !== "sleep")
      : [resolved as NormalizedAtomicGesture];
    let atomicIndex = 0;
    const steps: NormalizedSequenceStep[] = resolved.type === "sequence"
      ? resolved.steps
      : [resolved as NormalizedAtomicGesture];
    for (const step of steps) {
      if (step.type === "sleep") {
        await new Promise((resolve) => setTimeout(resolve, step.durationMs));
        continue;
      }
      const execution = await executeMacosAtomicGesture(repoRoot, step, appId);
      commandHistory.push(execution.command);
      exitCode = execution.exitCode;
      if (exitCode !== 0) {
        return result(input.sessionId, startTime, "failed", REASON_CODES.actionScrollFailed, {
          ...data,
          dryRun: false,
          commandHistory,
          exitCode,
          failedCommandIndex: atomicIndex,
        }, [`Native macOS gesture step ${String(atomicIndex + 1)} failed.`]);
      }
      atomicIndex += 1;
    }
    return result(input.sessionId, startTime, "success", REASON_CODES.ok, {
      ...data,
      dryRun: false,
      commandHistory,
      exitCode,
    }, ["Native macOS canvas gesture completed. Inspect the app UI to verify the state change."]);
  } catch (error) {
    return failureResult(input.sessionId, startTime, error, { ...data, dryRun: false });
  }
}
