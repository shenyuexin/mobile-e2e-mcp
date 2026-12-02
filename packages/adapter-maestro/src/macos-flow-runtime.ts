import type {
  ReasonCode,
  ReplayProgressSummary,
  ReplayStepOutcome,
  RunFlowData,
  RunFlowInput,
  ToolResult,
} from "@mobile-e2e-mcp/contracts";
import { assertNever, REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { MacVisionOcrProvider } from "@mobile-e2e-mcp/adapter-vision";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseAllDocuments } from "yaml";
import { launchAppWithRuntime, resetAppStateWithRuntime } from "./app-lifecycle-tools.js";
import { takeScreenshotWithRuntime, terminateAppWithRuntime } from "./device-runtime.js";
import {
  buildArtifactsDir,
  DEFAULT_HARNESS_CONFIG_PATH,
  resolveRepoPath,
} from "./harness-config.js";
import { hasExecuteRunnerTestOverride } from "./runtime-shared.js";
import { parseDesktopKeyPress, pressKeyWithMaestroTool } from "./ui-action-key.js";
import { navigateBackWithMaestroTool } from "./ui-action-back.js";
import { performGestureWithMaestroTool } from "./ui-action-gesture.js";
import {
  scrollOnlyWithMaestroTool,
  tapElementWithMaestroTool,
  tapWithMaestroTool,
  typeIntoElementWithMaestroTool,
  typeTextWithMaestroTool,
  waitForUiWithMaestroTool,
} from "./ui-tools.js";

/** No bash harness / Maestro CLI is ever constructed for a macOS flow. */
const MACOS_FLOW_SETTLE_DELAY_MS = 250;
const MAX_RUN_FLOW_NESTING_DEPTH = 5;

const MACOS_FLOW_COMMANDS = [
  "launchApp",
  "stopApp",
  "killApp",
  "tapOn",
  "doubleTapOn",
  "rightClickOn",
  "inputText",
  "pressKey",
  "hotkey",
  "assertVisible",
  "assertNotVisible",
  "extendedWaitUntil",
  "assertOcrVisible",
  "scroll",
  "swipe",
  "back",
  "takeScreenshot",
  "runFlow",
] as const;
type MacosFlowCommand = (typeof MACOS_FLOW_COMMANDS)[number];

function isMacosFlowCommand(value: string): value is MacosFlowCommand {
  return (MACOS_FLOW_COMMANDS as readonly string[]).includes(value);
}

/** Only steps that actually mutate UI state deserve a settle delay. */
const UI_MUTATING_FLOW_COMMANDS = new Set<MacosFlowCommand>([
  "launchApp", "tapOn", "doubleTapOn", "rightClickOn", "inputText",
  "pressKey", "hotkey", "scroll", "swipe", "back",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

/** Canonical key aliases used by Maestro-style YAML flows. */
const KEY_ALIASES: Record<string, string> = {
  esc: "escape",
  escape: "escape",
  enter: "return",
  keypad_enter: "enter",
  backspace: "delete",
  del: "delete",
  spacebar: "space",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
};

function canonicalKey(key: string): string {
  const lower = key.trim().toLowerCase();
  return KEY_ALIASES[lower] ?? lower;
}

/**
 * Canonicalize a Maestro YAML combo such as `cmd+Backspace` while preserving a
 * literal trailing `+` (`cmd++`, `alt++`). Modifiers are passed through to
 * parseDesktopKeyPress; only the main key token is alias-normalized here.
 */
function canonicalFlowCombo(combo: string): string {
  const tokens = combo.trim().toLowerCase().split("+");
  let last = tokens.pop() ?? "";
  if (last === "" && tokens.length > 0) {
    last = "+";
    tokens.pop();
  }
  return [...tokens, canonicalKey(last)].join("+");
}

interface MacosFlowMetadata {
  appId?: string;
  appBundlePath?: string;
  env: Record<string, string>;
}

interface MacosFlowStep {
  stepNumber: number;
  command: MacosFlowCommand;
  raw: unknown;
  sourcePath: string;
}

interface ParsedMacosFlow {
  metadata: MacosFlowMetadata;
  steps: MacosFlowStep[];
}

class MacosFlowError extends Error {
  constructor(readonly reasonCode: ReasonCode, message: string, readonly actionability?: string) {
    super(message);
    this.name = "MacosFlowError";
  }
}

function parseYamlFlow(content: string, sourcePath: string): { metadata: MacosFlowMetadata; rawSteps: unknown[] } {
  const documents = parseAllDocuments(content);
  const parseError = documents.find((doc) => doc.errors.length > 0);
  if (parseError) {
    throw new MacosFlowError(
      REASON_CODES.configurationError,
      `Invalid YAML in ${sourcePath}: ${parseError.errors[0]?.message ?? "parse error"}`,
    );
  }
  const values = documents.map((doc) => doc.toJSON());
  const metadata: MacosFlowMetadata = {
    env: {},
  };
  for (const value of values) {
    if (!isRecord(value) || Array.isArray(value)) continue;
    const appId = asString(value.appId);
    const appBundlePath = asString(value.appBundlePath);
    const env = asStringRecord(value.env);
    if (appId) metadata.appId = appId;
    if (appBundlePath) metadata.appBundlePath = appBundlePath;
    if (env) metadata.env = { ...metadata.env, ...env };
  }
  const stepsValue = values.find((value) => Array.isArray(value));
  if (!stepsValue) {
    throw new MacosFlowError(REASON_CODES.configurationError, `No step array found in ${sourcePath}.`);
  }
  return { metadata, rawSteps: stepsValue as unknown[] };
}

/** Load a macOS flow and inline `runFlow` children with depth/cycle guards. */
async function loadMacosFlowSteps(
  flowPath: string,
  visited: Set<string>,
  depth: number,
): Promise<ParsedMacosFlow> {
  if (depth > MAX_RUN_FLOW_NESTING_DEPTH) {
    throw new MacosFlowError(
      REASON_CODES.configurationError,
      `runFlow nesting exceeded ${MAX_RUN_FLOW_NESTING_DEPTH} levels.`,
    );
  }
  const absolutePath = path.resolve(flowPath);
  if (visited.has(absolutePath)) {
    throw new MacosFlowError(REASON_CODES.configurationError, `runFlow cycle detected at ${absolutePath}.`);
  }
  const nextVisited = new Set(visited).add(absolutePath);
  let content: string;
  try {
    content = await readFile(absolutePath, "utf8");
  } catch (error) {
    throw new MacosFlowError(
      REASON_CODES.configurationError,
      `Cannot read macOS flow ${absolutePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = parseYamlFlow(content, absolutePath);
  const steps: MacosFlowStep[] = [];
  let stepNumber = 0;
  for (const item of parsed.rawSteps) {
    if (!isRecord(item)) {
      stepNumber += 1;
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed === "runFlow") {
          // A bare `runFlow` has no child path and must fail closed at execution time.
          steps.push({ stepNumber, command: "runFlow", raw: item, sourcePath: absolutePath });
        } else if (isMacosFlowCommand(trimmed)) {
          steps.push({ stepNumber, command: trimmed, raw: { [trimmed]: {} }, sourcePath: absolutePath });
        } else {
          steps.push({ stepNumber, command: trimmed as MacosFlowCommand, raw: item, sourcePath: absolutePath });
        }
      } else {
        steps.push({ stepNumber, command: String(item) as MacosFlowCommand, raw: item, sourcePath: absolutePath });
      }
      continue;
    }
    const names = Object.keys(item).filter((key) => isMacosFlowCommand(key));
    const rawName = Object.keys(item)[0] ?? "unknown";
    if (names.length !== 1) {
      stepNumber += 1;
      steps.push({ stepNumber, command: rawName as MacosFlowCommand, raw: item, sourcePath: absolutePath });
      continue;
    }
    const command = names[0] as MacosFlowCommand;
    if (command === "runFlow") {
      const childPath = isRecord(item.runFlow)
        ? asString(item.runFlow.file)
        : asString(item.runFlow);
      if (!childPath) {
        stepNumber += 1;
        steps.push({ stepNumber, command, raw: item, sourcePath: absolutePath });
        continue;
      }
      const child = await loadMacosFlowSteps(
        path.resolve(path.dirname(absolutePath), childPath),
        nextVisited,
        depth + 1,
      );
      for (const childStep of child.steps) {
        stepNumber += 1;
        steps.push({ ...childStep, stepNumber });
      }
      continue;
    }
    stepNumber += 1;
    steps.push({ stepNumber, command, raw: item, sourcePath: absolutePath });
  }
  return { metadata: parsed.metadata, steps };
}

interface StepOutcomeSuccess {
  ok: boolean;
  reasonCode: ReasonCode;
  artifacts?: string[];
}

function stepBase(
  run: RunFlowInput,
  step: MacosFlowStep,
  status: ReplayStepOutcome["status"],
  reasonCode: ReasonCode,
  extras: Partial<ReplayStepOutcome> = {},
): ReplayStepOutcome {
  return {
    replayStepId: `macos-flow-step-${step.stepNumber}`,
    stepNumber: step.stepNumber,
    status,
    reasonCode,
    attempts: 1,
    boundedRecoveryAttempted: false,
    selectedRecovery: "none",
    artifacts: [],
    ...extras,
  };
}

function parsePoint(value: unknown, label: string): { x: number; y: number } {
  const raw = asString(value);
  if (!raw) throw new MacosFlowError(REASON_CODES.configurationError, `${label} must be "x,y".`);
  const [xRaw, yRaw, ...rest] = raw.split(",").map((part) => part.trim());
  const x = Number(xRaw);
  const y = Number(yRaw);
  if (rest.length > 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new MacosFlowError(REASON_CODES.configurationError, `${label} must be "x,y".`);
  }
  return { x, y };
}

function parseSelector(raw: unknown): { text?: string; resourceId?: string } {
  if (typeof raw === "string") {
    return raw.length > 0 ? { text: raw } : {};
  }
  if (!isRecord(raw)) return {};
  const text = asString(raw.text);
  const id = asString(raw.id) ?? asString(raw.identifier);
  return { ...(text ? { text } : {}), ...(id ? { resourceId: id } : {}) };
}

function parseTimeout(raw: unknown): number | undefined {
  const value = asNumber(raw) ?? (asString(raw) ? Number(asString(raw)) : undefined);
  if (value === undefined || !Number.isFinite(value) || value < 0) return undefined;
  return Math.max(1, Math.min(120_000, Math.round(value)));
}

function commandPayload(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : {};
}

/** Execute one desktop YAML step by orchestrating Phase 1/2 native tools directly. */
async function executeMacosFlowStep(params: {
  input: RunFlowInput;
  step: MacosFlowStep;
  meta: MacosFlowMetadata;
  repoRoot: string;
  artifactsDirRelative: string;
  artifactsDirAbsolute: string;
}): Promise<StepOutcomeSuccess> {
  const { input, step, meta, repoRoot, artifactsDirRelative, artifactsDirAbsolute } = params;
  const appId = input.appId ?? meta.appId;
  // `step.raw` is the YAML mapping (`tapOn: ...`); unwrap the command value.
  const rawValue = isRecord(step.raw) ? step.raw[step.command] : step.raw;
  const common = {
    sessionId: input.sessionId,
    appId,
    platform: "macos" as const,
    runnerProfile: input.runnerProfile ?? "native_macos" as const,
    harnessConfigPath: input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
    deviceId: input.deviceId,
    dryRun: Boolean(input.dryRun),
  };

  switch (step.command) {
    case "launchApp": {
      const payload = commandPayload(rawValue);
      const clearState = payload.clearState;
      if (clearState === true) {
        throw new MacosFlowError(
          REASON_CODES.policyDenied,
          "launchApp.clearState: true is forbidden on macOS; real user data must never be cleared.",
          "unsupported_flow_command:clearState_without_isolatedDataRoot; use clearState: { isolatedDataRoot: '<sandbox>' }",
        );
      }
      if (isRecord(clearState)) {
        const isolatedDataRoot = asString(clearState.isolatedDataRoot);
        const reset = await resetAppStateWithRuntime({
          ...common,
          appId: asString(payload.appId) ?? appId,
          strategy: "clear_data",
          isolatedDataRoot,
        });
        if (reset.status === "failed") {
          throw new MacosFlowError(reset.reasonCode, reset.nextSuggestions.join(" ") || "macOS clearState failed.");
        }
      }
      // Maestro YAML uses `arguments` (array or key/value map); `launchArgs` is also accepted.
      const launchArgs = Array.isArray(payload.launchArgs)
        ? payload.launchArgs.filter((item): item is string => typeof item === "string")
        : Array.isArray(payload.arguments)
          ? payload.arguments.filter((item): item is string => typeof item === "string")
          : undefined;
      const launchEnv = {
        ...meta.env,
        ...asStringRecord(payload.arguments),
        ...asStringRecord(payload.launchEnv),
      };
      const launched = await launchAppWithRuntime({
        ...common,
        appId: asString(payload.appId) ?? appId,
        appBundlePath: asString(payload.appBundlePath) ?? meta.appBundlePath,
        launchArgs,
        launchEnv,
        terminateRunning: asBoolean(payload.stopApp),
      });
      return { ok: launched.status !== "failed", reasonCode: launched.reasonCode };
    }
    case "stopApp":
    case "killApp": {
      const payload = commandPayload(rawValue);
      const stopped = await terminateAppWithRuntime({
        ...common,
        appId: asString(payload.appId) ?? asString(rawValue) ?? appId,
      });
      return { ok: stopped.status !== "failed", reasonCode: stopped.reasonCode };
    }
    case "tapOn":
    case "doubleTapOn":
    case "rightClickOn": {
      const payload = commandPayload(rawValue);
      const clickCount = step.command === "doubleTapOn" ? 2 : asNumber(payload.clickCount);
      const button = step.command === "rightClickOn"
        ? "right" as const
        : (["left", "right", "middle"].includes(String(payload.button)) ? payload.button as "left" | "right" | "middle" : undefined);
      const modifiers = Array.isArray(payload.modifiers)
        ? payload.modifiers.filter((item): item is "cmd" | "shift" | "alt" | "ctrl" =>
            ["cmd", "shift", "alt", "ctrl"].includes(String(item)))
        : undefined;
      const pointValue = payload.point;
      if (pointValue !== undefined) {
        const point = parsePoint(pointValue, `${step.command}.point`);
        const result = await tapWithMaestroTool({
          ...common,
          x: point.x,
          y: point.y,
          button,
          clickCount,
          modifiers,
        });
        return { ok: result.status !== "failed", reasonCode: result.reasonCode };
      }
      const selector = parseSelector(rawValue);
      if (!selector.text && !selector.resourceId) {
        throw new MacosFlowError(
          REASON_CODES.configurationError,
          `${step.command} requires a text/id selector or a point.`,
        );
      }
      const result = await tapElementWithMaestroTool({
        ...common,
        ...selector,
        button,
        clickCount,
        modifiers,
      });
      return { ok: result.status !== "failed", reasonCode: result.reasonCode };
    }
    case "inputText": {
      const payload = commandPayload(rawValue);
      const text = asString(payload.text) ?? (typeof rawValue === "string" ? rawValue : undefined);
      if (!text) {
        throw new MacosFlowError(REASON_CODES.configurationError, "inputText requires a text value.");
      }
      // Only an explicit target id means "type into this element"; the input text
      // itself is never a selector.
      const targetId = asString(payload.id) ?? asString(payload.identifier);
      if (targetId) {
        const result = await typeIntoElementWithMaestroTool({
          ...common,
          resourceId: targetId,
          value: text,
        });
        return { ok: result.status !== "failed", reasonCode: result.reasonCode };
      }
      const result = await typeTextWithMaestroTool({ ...common, appId, text });
      return { ok: result.status !== "failed", reasonCode: result.reasonCode };
    }
    case "pressKey":
    case "hotkey": {
      const payload = commandPayload(rawValue);
      let key: string | undefined;
      let combo: string | undefined;
      if (typeof rawValue === "string") {
        // Never pass both: parseDesktopKeyPress gives combo precedence over key,
        // which would undo the alias normalization below.
        if (rawValue.includes("+") && rawValue.trim() !== "+") {
          combo = canonicalFlowCombo(rawValue);
        } else {
          key = canonicalKey(rawValue);
        }
      } else {
        const rawKey = asString(payload.key);
        const rawCombo = asString(payload.combo);
        key = rawKey ? canonicalKey(rawKey) : undefined;
        combo = rawCombo ? canonicalFlowCombo(rawCombo) : undefined;
      }
      if (!key && !combo) {
        throw new MacosFlowError(REASON_CODES.configurationError, `${step.command} requires key or combo.`);
      }
      const parsed = parseDesktopKeyPress({
        key,
        combo,
        modifiers: Array.isArray(payload.modifiers)
          ? payload.modifiers.filter((item): item is "cmd" | "shift" | "alt" | "ctrl" =>
              ["cmd", "shift", "alt", "ctrl"].includes(String(item)))
          : undefined,
        repeat: asNumber(payload.repeat),
      });
      if (!parsed.ok) {
        throw new MacosFlowError(REASON_CODES.configurationError, parsed.error);
      }
      const result = await pressKeyWithMaestroTool({
        ...common,
        appId,
        key: parsed.value.key,
        modifiers: parsed.value.modifiers,
        repeat: parsed.value.repeat,
      });
      return { ok: result.status !== "failed", reasonCode: result.reasonCode };
    }
    case "assertVisible":
    case "assertNotVisible":
    case "extendedWaitUntil": {
      const payload = commandPayload(rawValue);
      let waitUntil: "visible" | "gone";
      if (step.command === "assertNotVisible") {
        waitUntil = "gone";
      } else if (step.command === "extendedWaitUntil") {
        const hasVisible = payload.visible !== undefined;
        const hasNotVisible = payload.notVisible !== undefined;
        if (hasVisible === hasNotVisible) {
          throw new MacosFlowError(
            REASON_CODES.configurationError,
            "extendedWaitUntil requires exactly one of visible or notVisible.",
          );
        }
        waitUntil = hasNotVisible ? "gone" : "visible";
      } else {
        waitUntil = "visible";
      }
      // extendedWaitUntil nests the selector under `visible` / `notVisible`.
      const selectorSource = step.command === "extendedWaitUntil"
        ? (payload.notVisible !== undefined ? payload.notVisible : payload.visible)
        : rawValue;
      const selector = parseSelector(selectorSource);
      if (!selector.text && !selector.resourceId) {
        throw new MacosFlowError(
          REASON_CODES.configurationError,
          `${step.command} requires a non-empty text or id selector.`,
        );
      }
      const result = await waitForUiWithMaestroTool({
        ...common,
        ...selector,
        waitUntil,
        timeoutMs: parseTimeout(payload.timeout) ?? 5000,
      });
      return { ok: result.status !== "failed", reasonCode: result.reasonCode };
    }
    case "assertOcrVisible": {
      const payload = commandPayload(rawValue);
      const text = asString(payload.text) ?? (typeof rawValue === "string" ? rawValue : undefined);
      if (!text) {
        throw new MacosFlowError(REASON_CODES.configurationError, "assertOcrVisible requires text.");
      }
      if (input.dryRun) {
        return { ok: true, reasonCode: REASON_CODES.ok };
      }
      const screenshot = await takeScreenshotWithRuntime({ ...common, appId });
      if (screenshot.status === "failed") {
        return { ok: false, reasonCode: screenshot.reasonCode };
      }
      const ocr = await new MacVisionOcrProvider().extractTextRegions({
        screenshotPath: path.resolve(repoRoot, screenshot.data.outputPath),
        platform: "macos",
        ...(isRecord(payload.crop) ? { crop: payload.crop as never } : {}),
      });
      const caseSensitive = asBoolean(payload.caseSensitive) === true;
      const needle = caseSensitive ? text : text.toLowerCase();
      const found = ocr.blocks.some((block) =>
        (caseSensitive ? block.text : block.text.toLowerCase()).includes(needle));
      return {
        ok: found,
        reasonCode: found ? REASON_CODES.ok : REASON_CODES.noMatch,
      };
    }
    case "scroll":
    case "swipe": {
      const payload = commandPayload(rawValue);
      const start = asString(payload.start);
      const end = asString(payload.end);
      if (start || end) {
        if (!start || !end) {
          throw new MacosFlowError(
            REASON_CODES.configurationError,
            `${step.command} with start/end requires both points.`,
          );
        }
        const from = parsePoint(start, `${step.command}.start`);
        const to = parsePoint(end, `${step.command}.end`);
        const result = await performGestureWithMaestroTool({
          ...common,
          gesture: {
            type: "drag",
            start: from,
            end: to,
            durationMs: parseTimeout(payload.duration) ?? 600,
          },
        });
        return { ok: result.status !== "failed", reasonCode: result.reasonCode };
      }
      const rawDirection = asString(payload.direction) ?? "down";
      const direction = ["up", "down", "left", "right"].includes(rawDirection)
        ? rawDirection as "up" | "down" | "left" | "right"
        : "down";
      const result = await scrollOnlyWithMaestroTool({
        ...common,
        count: asNumber(payload.count) ?? 1,
        gesture: { direction },
      });
      return { ok: result.status !== "failed", reasonCode: result.reasonCode };
    }
    case "back": {
      const result = await navigateBackWithMaestroTool({ ...common, appId });
      return { ok: result.status !== "failed", reasonCode: result.reasonCode };
    }
    case "takeScreenshot": {
      const payload = commandPayload(rawValue);
      const name = (asString(payload.path) ?? (typeof rawValue === "string" ? rawValue : undefined) ?? "screenshot")
        .replace(/\.png$/i, "")
        .replace(/[^\w.-]/g, "_");
      const outputPath = path.posix.join(artifactsDirRelative, "screenshots", `${name}.png`);
      await mkdir(path.join(artifactsDirAbsolute, "screenshots"), { recursive: true });
      const result = await takeScreenshotWithRuntime({ ...common, appId, outputPath });
      return {
        ok: result.status !== "failed",
        reasonCode: result.reasonCode,
        ...(result.status !== "failed" ? { artifacts: [outputPath] } : {}),
      };
    }
    case "runFlow": {
      // Nested flows are inlined at parse time; a surviving runFlow step is invalid.
      throw new MacosFlowError(
        REASON_CODES.configurationError,
        `runFlow step could not be inlined in ${step.sourcePath}.`,
        "unsupported_flow_command:runFlow",
      );
    }
    default:
      return assertNever(step.command, "executeMacosFlowStep");
  }
}

function buildReplayProgress(
  totalSteps: number,
  outcomes: ReplayStepOutcome[],
): ReplayProgressSummary {
  const completedSteps = outcomes.filter((outcome) => outcome.status === "success").map((outcome) => outcome.stepNumber);
  const partialSteps = outcomes.filter((outcome) => outcome.status === "partial").map((outcome) => outcome.stepNumber);
  const failedSteps = outcomes.filter((outcome) => outcome.status === "failed").map((outcome) => outcome.stepNumber);
  const skippedSteps = outcomes.filter((outcome) => outcome.status === "skipped").map((outcome) => outcome.stepNumber);
  const handled = new Set([...completedSteps, ...partialSteps, ...failedSteps, ...skippedSteps]);
  return {
    totalSteps,
    completedSteps,
    partialSteps,
    failedSteps,
    skippedSteps,
    remainingSteps: Array.from({ length: totalSteps }, (_, index) => index + 1).filter((n) => !handled.has(n)),
    ...(completedSteps.length > 0 ? { lastSuccessfulStepNumber: Math.max(...completedSteps) } : {}),
    ...(failedSteps.length > 0 ? { firstFailedStepNumber: Math.min(...failedSteps) } : {}),
  };
}

/** macOS declarative YAML flow executor. Never constructs a bash or Maestro CLI command. */
export async function runMacosFlowWithRuntime(input: RunFlowInput): Promise<ToolResult<RunFlowData>> {
  const startTime = Date.now();
  const repoRoot = resolveRepoPath();
  const harnessConfigPath = input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH;
  const runnerProfile = input.runnerProfile ?? "native_macos";
  const flowPath = input.flowPath ?? "";
  const runCount = Math.max(1, Math.floor(input.runCount ?? 1));
  const artifactsDir = buildArtifactsDir(repoRoot, input.sessionId, "macos", runnerProfile, input.artifactRoot);
  const artifactsDirRelative = artifactsDir.relativePath;
  const artifactsDirAbsolute = artifactsDir.absolutePath;
  await mkdir(artifactsDir.absolutePath, { recursive: true });

  const emptyData: RunFlowData = {
    dryRun: Boolean(input.dryRun),
    harnessConfigPath,
    runnerProfile,
    runnerScript: "",
    flowPath,
    requestedFlowPath: flowPath,
    configuredFlows: [],
    artifactsDir: artifactsDir.relativePath,
    totalRuns: runCount,
    passedRuns: 0,
    failedRuns: 0,
    command: [],
    exitCode: null,
    executionMode: "step_orchestrated",
    replayProgress: buildReplayProgress(0, []),
    stepOutcomes: [],
  };

  let parsed: ParsedMacosFlow;
  try {
    if (!flowPath) {
      throw new MacosFlowError(REASON_CODES.configurationError, "run_flow on macOS requires flowPath.");
    }
    parsed = await loadMacosFlowSteps(path.resolve(repoRoot, flowPath), new Set(), 0);
  } catch (error) {
    const failure = error instanceof MacosFlowError
      ? error
      : new MacosFlowError(REASON_CODES.configurationError, error instanceof Error ? error.message : String(error));
    return {
      status: "failed",
      reasonCode: failure.reasonCode,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: emptyData,
      nextSuggestions: [failure.message, ...(failure.actionability ? [failure.actionability] : [])],
    };
  }

  const settleDelayMs = Boolean(input.dryRun) || hasExecuteRunnerTestOverride()
    ? 0
    : MACOS_FLOW_SETTLE_DELAY_MS;
  const artifacts: string[] = [];
  const allOutcomes: ReplayStepOutcome[] = [];
  let passedRuns = 0;
  let failedRuns = 0;

  for (let runIndex = 1; runIndex <= runCount; runIndex += 1) {
    const runDirRelative = path.posix.join(artifactsDir.relativePath, `run-${String(runIndex)}`);
    const runDirAbsolute = path.join(artifactsDir.absolutePath, `run-${String(runIndex)}`);
    await mkdir(runDirAbsolute, { recursive: true });
    const runOutcomes: ReplayStepOutcome[] = [];
    let runPassed = true;

    for (const step of parsed.steps) {
      if (!isMacosFlowCommand(step.command)) {
        const unknown = step.command;
        runOutcomes.push(stepBase(input, step, "failed", REASON_CODES.unsupportedOperation, {
          actionabilityReview: [`unsupported_flow_command:${unknown}`],
          stopReason: `unsupported_flow_command:${unknown}`,
        }));
        runPassed = false;
        break;
      }
      try {
        const outcome = await executeMacosFlowStep({
          input,
          step,
          meta: parsed.metadata,
          repoRoot,
          artifactsDirRelative,
          artifactsDirAbsolute,
        });
        runOutcomes.push(stepBase(input, step, outcome.ok ? "success" : "failed", outcome.reasonCode, {
          artifacts: outcome.artifacts ?? [],
          ...(outcome.ok ? {} : { stopReason: `step_${String(step.stepNumber)}_failed` }),
        }));
        if (!outcome.ok) {
          runPassed = false;
          break;
        }
      } catch (error) {
        const failure = error instanceof MacosFlowError
          ? error
          : new MacosFlowError(REASON_CODES.adapterError, error instanceof Error ? error.message : String(error));
        runOutcomes.push(stepBase(input, step, "failed", failure.reasonCode, {
          actionabilityReview: failure.actionability ? [failure.actionability] : [],
          stopReason: failure.message,
        }));
        runPassed = false;
        break;
      }
      if (settleDelayMs > 0 && UI_MUTATING_FLOW_COMMANDS.has(step.command)) {
        await new Promise((resolve) => setTimeout(resolve, settleDelayMs));
      }
    }

    const resultRelative = path.posix.join(runDirRelative, "result.txt");
    await writeFile(path.join(runDirAbsolute, "result.txt"), runPassed ? "PASS\n" : "FAIL\n", "utf8");
    artifacts.push(resultRelative);
    if (runPassed) {
      passedRuns += 1;
    } else {
      failedRuns += 1;
    }
    for (const outcome of runOutcomes) {
      allOutcomes.push({ ...outcome, artifacts: [...outcome.artifacts, resultRelative] });
    }
  }

  const progress = buildReplayProgress(parsed.steps.length, allOutcomes);
  const replaySummaryRelative = path.posix.join(artifactsDir.relativePath, "replay-summary.json");
  await writeFile(
    path.join(artifactsDir.absolutePath, "replay-summary.json"),
    `${JSON.stringify({ sessionId: input.sessionId, replayProgress: progress, stepOutcomes: allOutcomes }, null, 2)}\n`,
    "utf8",
  );
  artifacts.push(replaySummaryRelative);

  const finalFailed = allOutcomes.find((outcome) => outcome.status === "failed");
  const finalPartial = allOutcomes.find((outcome) => outcome.status === "partial");
  const reasonCode = finalFailed?.reasonCode ?? finalPartial?.reasonCode ?? REASON_CODES.ok;
  const status = finalFailed ? "failed" : finalPartial ? "partial" : "success";

  return {
    status,
    reasonCode,
    sessionId: input.sessionId,
    durationMs: Date.now() - startTime,
    attempts: runCount,
    artifacts,
    data: {
      ...emptyData,
      passedRuns,
      failedRuns,
      exitCode: status === "failed" ? 1 : 0,
      summaryLine: `macOS native YAML flow: ${String(passedRuns)}/${String(runCount)} runs passed.`,
      replayProgress: progress,
      stepOutcomes: allOutcomes,
      finalReplayState: status === "failed" ? "terminal_stop" : "ready_to_execute",
    },
    nextSuggestions: status === "failed"
      ? [
          finalFailed?.stopReason ?? "macOS flow failed; inspect replay-summary.json.",
          ...(finalFailed?.actionabilityReview ?? []),
        ]
      : ["macOS native flow completed without any mobile or Maestro CLI command."],
  };
}
