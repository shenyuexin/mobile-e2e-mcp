import type { ToolResult } from "@mobile-e2e-mcp/contracts";
import { isIosSimulatorUdid, parseAxeDisplaysOutput } from "./ios-simulator-env.js";
import {
  type CommandExecution,
  type CommandExecutionOptions,
  executeRunnerWithTestHooks,
  hasExecuteRunnerTestOverride,
} from "./runtime-shared.js";

/** Active screen identity metadata required by AXe `--input-mode selected`. */
export interface AxeSelectedScreen {
  screenId: string;
  screenUuid: string;
  width?: number;
  height?: number;
}

/** Discrete USB HID key-sequence or modified key-combo step for `axe`. */
export type AxeHidStep =
  | { type: "sequence"; keycodes: number[] }
  | { type: "combo"; modifiers: number[]; key: number };

export const DEFAULT_AXE_INPUT_STOPPED_RETRY_DELAY_MS = 250;
export const DEFAULT_AXE_INPUT_STOPPED_RETRY_DELAYS_MS = [250, 400] as const;
export const AXE_SAFE_DRAG_MIN_DURATION_MS = 160;
export const AXE_SAFE_DRAG_MAX_DURATION_MS = 240;
export const AXE_SAFE_DRAW_MAX_DURATION_MS = 220;
export const AXE_SAFE_DRAG_MAX_STEPS = 24;
export const MAX_AXE_HID_KEY_SEQUENCE_LENGTH = 80;
const AXE_SELECTED_SCREEN_TTL_MS = 30_000;

/** Clamps iOS simulator AXe drag/draw gesture duration (ms) to avoid HID quarantine (>0.5s stalls). */
export function clampAxeSafeGestureDuration(kind: "drag" | "draw", durationMs: number): number {
  const maxMs = kind === "draw" ? AXE_SAFE_DRAW_MAX_DURATION_MS : AXE_SAFE_DRAG_MAX_DURATION_MS;
  const numeric = Number.isFinite(durationMs) ? durationMs : maxMs;
  return Math.max(AXE_SAFE_DRAG_MIN_DURATION_MS, Math.min(maxMs, Math.round(numeric)));
}
const AXE_DISPLAYS_TIMEOUT_MS = 2_500;
const AXE_SELECTED_SCREEN_SUBCOMMANDS = new Set([
  "tap",
  "swipe",
  "drag",
  "draw",
  "gesture",
  "batch",
]);

const selectedScreenCache = new Map<string, { screen: AxeSelectedScreen; expiresAt: number }>();
let selectedScreenUnsupported = false;

/** Returns true when `M2E_DISABLE_AXE_SELECTED_SCREEN` explicitly disables selected-screen routing. */
export function isAxeSelectedScreenDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.M2E_DISABLE_AXE_SELECTED_SCREEN?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

/** Builds `--input-mode selected --screen-id <id> --screen-uuid <uuid>` flags. */
export function buildAxeSelectedScreenArgs(screen: AxeSelectedScreen): string[] {
  return [
    "--input-mode",
    "selected",
    "--screen-id",
    screen.screenId,
    "--screen-uuid",
    screen.screenUuid,
  ];
}

/**
 * Checks whether an `axe` command is eligible for `--input-mode selected` injection.
 * Note: `axe type` requires `--focus-id` whenever `--input-mode selected` is supplied.
 */
export function isAxeSelectedScreenEligibleCommand(command: string[]): boolean {
  if (command[0] !== "axe" || command.length < 2) {
    return false;
  }
  if (command.includes("--input-mode")) {
    return false;
  }
  const subcommand = command[1];
  if (!subcommand) {
    return false;
  }
  if (subcommand === "type") {
    return command.includes("--focus-id");
  }
  if (subcommand === "batch") {
    // Pure HID keyboard batches (at least one --step, all key / key-sequence / key-combo / sleep)
    // must not inject --input-mode selected.
    let stepCount = 0;
    for (let i = 2; i < command.length; i += 1) {
      if (command[i] === "--step" && i + 1 < command.length) {
        stepCount += 1;
        const step = command[i + 1] ?? "";
        const stepVerb = step.trimStart().split(/\s+/, 1)[0];
        if (stepVerb !== "key" && stepVerb !== "key-sequence" && stepVerb !== "key-combo" && stepVerb !== "sleep") {
          return true;
        }
        i += 1;
      }
    }
    return stepCount === 0;
  }
  return AXE_SELECTED_SCREEN_SUBCOMMANDS.has(subcommand);
}

/** Extracts `--udid <id>` or `--udid=<id>` from an `axe` command token array. */
export function extractAxeCommandUdid(command: string[]): string | undefined {
  for (let i = 0; i < command.length; i += 1) {
    const token = command[i];
    if (token === "--udid") {
      return command[i + 1];
    }
    if (token?.startsWith("--udid=")) {
      return token.slice("--udid=".length);
    }
  }
  return undefined;
}

/** Appends `--input-mode selected` args when the command is eligible and screen metadata is available. */
export function appendAxeSelectedScreenArgs(
  command: string[],
  screen?: AxeSelectedScreen,
): string[] {
  if (!screen || !isAxeSelectedScreenEligibleCommand(command)) {
    return command;
  }
  return [...command, ...buildAxeSelectedScreenArgs(screen)];
}

/** Detects older AXe CLI builds that reject `--input-mode`. */
export function isAxeSelectedScreenUnsupportedError(output: string): boolean {
  return /unknown option.*--input-mode|unexpected argument.*--input-mode|unrecognized.*--input-mode/i.test(
    output,
  );
}

/** Detects stale `--screen-id`/`--screen-uuid` errors after orientation changes or foldable screen switches. */
export function isAxeSelectedScreenMismatchError(output: string): boolean {
  return /active screen.*mismatch|screen.*not active|screen-uuid.*mismatch|selected screen.*does not match|screen.*does not match/i.test(
    output,
  );
}

/** Clears cached screen identity for one simulator or all simulators. */
export function clearAxeSelectedScreenCache(deviceId?: string): void {
  if (deviceId) {
    selectedScreenCache.delete(deviceId);
    return;
  }
  selectedScreenCache.clear();
}

/** Marks `--input-mode selected` as unsupported by the host AXe binary. */
export function markAxeSelectedScreenUnsupported(): void {
  selectedScreenUnsupported = true;
}

/** Resets cached screen identity and capability flags (for unit tests). */
export function resetAxeSelectedScreenStateForTesting(): void {
  selectedScreenCache.clear();
  selectedScreenUnsupported = false;
}

/** Resolves and caches the active screen ID/UUID for a booted iOS simulator via `axe displays`. */
export async function resolveAxeSelectedScreen(
  deviceId: string,
  repoRoot: string,
  deps?: {
    execute?: (
      command: string[],
      repoRoot: string,
      env?: NodeJS.ProcessEnv,
      options?: CommandExecutionOptions,
    ) => Promise<CommandExecution>;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    allowWithTestOverride?: boolean;
  },
): Promise<AxeSelectedScreen | undefined> {
  const env = deps?.env ?? process.env;
  if (!isIosSimulatorUdid(deviceId) || selectedScreenUnsupported || isAxeSelectedScreenDisabledByEnv(env)) {
    return undefined;
  }
  if (hasExecuteRunnerTestOverride() && !deps?.allowWithTestOverride && !deps?.execute) {
    return undefined;
  }

  const now = deps?.now ?? (() => Date.now());
  const cached = selectedScreenCache.get(deviceId);
  if (cached && now() < cached.expiresAt) {
    return cached.screen;
  }

  const exec = deps?.execute ?? executeRunnerWithTestHooks;
  try {
    const res = await exec(
      ["axe", "--output", "json", "displays", "--udid", deviceId],
      repoRoot,
      env,
      { timeoutMs: AXE_DISPLAYS_TIMEOUT_MS },
    );
    if (res.exitCode !== 0) {
      return undefined;
    }
    const parsed = parseAxeDisplaysOutput(res.stdout);
    const active = parsed?.activeScreen;
    if (active?.id === undefined || !active.uuid) {
      return undefined;
    }
    const screen: AxeSelectedScreen = {
      screenId: String(active.id),
      screenUuid: active.uuid,
      width: active.width,
      height: active.height,
    };
    selectedScreenCache.set(deviceId, {
      screen,
      expiresAt: now() + AXE_SELECTED_SCREEN_TTL_MS,
    });
    return screen;
  } catch {
    return undefined;
  }
}

/** Returns true when AXe quarantined the input stream (non-retryable). */
export function isAxeQuarantinedError(
  execution?: { stderr?: string; stdout?: string },
): boolean {
  if (!execution) {
    return false;
  }
  return /quarantined/i.test(`${execution.stderr ?? ""}\n${execution.stdout ?? ""}`);
}

/** Recovery hint for a quarantined AXe HID stream: restart the simulator guest. */
export function axeHidQuarantineRecoveryHint(deviceId?: string): string {
  const udid = deviceId?.trim() ? deviceId.trim() : "<udid>";
  return `AXe HID stream quarantined; recover with: xcrun simctl shutdown ${udid} && xcrun simctl boot ${udid}`;
}

function hidQuarantineSubjectText(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const parts = [record.stderr, record.stdout, record.message, record.detail, record.error]
      .filter((value): value is string => typeof value === "string");
    if (parts.length > 0) {
      return parts.join("\n");
    }
    try {
      return JSON.stringify(error);
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * True when an AXe/simulator HID failure is the DTUHID guest-barrier
 * quarantine (`DTUHID initial guest barrier timed out` / quarantined
 * stream). Accepts strings, Errors, command executions, and results.
 */
export function isAxeHidQuarantinedError(error: unknown): boolean {
  const text = hidQuarantineSubjectText(error);
  if (!text) {
    return false;
  }
  if (/DTUHID/i.test(text) && (/initial guest barrier timed out/i.test(text) || /quarantin/i.test(text))) {
    return true;
  }
  return /quarantined stream/i.test(text) || /simulator HID (?:stream )?quarantined/i.test(text);
}

/**
 * Elevate a DTUHID quarantine failure to structured ToolResult fields
 * (`quarantined` + `recoveryHint`) when the result payload/evidence
 * matches the HID quarantine detector. No-op otherwise.
 */
export function withAxeHidQuarantineFields<TData>(
  result: ToolResult<TData>,
  deviceId?: string,
): ToolResult<TData> {
  if (result.quarantined || result.status !== "failed") {
    return result;
  }
  if (!isAxeHidQuarantinedError(result)) {
    return result;
  }
  return {
    ...result,
    quarantined: true,
    recoveryHint: axeHidQuarantineRecoveryHint(deviceId),
  };
}

/** Returns true when AXe rejected input before delivery (e.g. `AXTextArea` rejecting `--focus-id`). */
export function isAxeRejectedBeforeInputError(
  execution?: { stderr?: string; stdout?: string },
): boolean {
  if (!execution) {
    return false;
  }
  return /rejectedBeforeInput/i.test(`${execution.stderr ?? ""}\n${execution.stdout ?? ""}`);
}

/** Returns true for transient AXe `Input stopped` failures that are safe for a bounded single retry. */
export function isTransientAxeInputStopped(
  command: string[],
  execution?: { exitCode: number | null; stderr?: string; stdout?: string },
): boolean {
  if (command[0] !== "axe" || !execution || execution.exitCode === 0) {
    return false;
  }
  if (isAxeQuarantinedError(execution) || isAxeRejectedBeforeInputError(execution)) {
    return false;
  }
  return /input stopped/i.test(`${execution.stderr ?? ""}\n${execution.stdout ?? ""}`);
}

/** Runs an action executor with bounded backoff retries on transient AXe `Input stopped`. */
export async function executeWithAxeInputStoppedRetry<T extends { execution?: CommandExecution }>(
  command: string[],
  runOnce: () => Promise<T>,
  retryDelays: number | readonly number[] = process.env.M2E_TEST_FAST_RETRY === "1"
    ? [0, 0]
    : DEFAULT_AXE_INPUT_STOPPED_RETRY_DELAYS_MS,
): Promise<{ result: T; retried: boolean; retryCount: number }> {
  const delays = typeof retryDelays === "number" ? [retryDelays] : retryDelays;
  let retryCount = 0;
  let current = await runOnce();
  while (retryCount < delays.length && isTransientAxeInputStopped(command, current.execution)) {
    const delayMs = delays[retryCount] ?? 0;
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    retryCount += 1;
    current = await runOnce();
  }
  return { result: current, retried: retryCount > 0, retryCount };
}

const ASCII_HID_KEYMAP = (() => {
  const map = new Map<string, { key: number; shift: boolean }>();
  for (let i = 0; i < 26; i += 1) {
    map.set(String.fromCharCode(97 + i), { key: 4 + i, shift: false });
    map.set(String.fromCharCode(65 + i), { key: 4 + i, shift: true });
  }
  const digits: Array<[string, string, number]> = [
    ["1", "!", 30],
    ["2", "@", 31],
    ["3", "#", 32],
    ["4", "$", 33],
    ["5", "%", 34],
    ["6", "^", 35],
    ["7", "&", 36],
    ["8", "*", 37],
    ["9", "(", 38],
    ["0", ")", 39],
  ];
  for (const [plain, shifted, key] of digits) {
    map.set(plain, { key, shift: false });
    map.set(shifted, { key, shift: true });
  }
  const punctuation: Array<[string, string, number]> = [
    ["-", "_", 45],
    ["=", "+", 46],
    ["[", "{", 47],
    ["]", "}", 48],
    ["\\", "|", 49],
    [";", ":", 51],
    ["'", '"', 52],
    ["`", "~", 53],
    [",", "<", 54],
    [".", ">", 55],
    ["/", "?", 56],
  ];
  for (const [plain, shifted, key] of punctuation) {
    map.set(plain, { key, shift: false });
    map.set(shifted, { key, shift: true });
  }
  map.set("\n", { key: 40, shift: false });
  map.set("\r", { key: 40, shift: false });
  map.set("\t", { key: 43, shift: false });
  map.set(" ", { key: 44, shift: false });
  return map;
})();

/**
 * Encodes printable ASCII text into coalesced USB HID `key-sequence` and Shift `key-combo` steps.
 * Returns `null` when empty or containing any non-ASCII / unmapped character.
 */
export function encodeAsciiToAxeHidSteps(text: string): AxeHidStep[] | null {
  if (!text) {
    return null;
  }
  const steps: AxeHidStep[] = [];
  let pendingSeq: number[] = [];
  for (const ch of text) {
    const entry = ASCII_HID_KEYMAP.get(ch);
    if (!entry) {
      return null;
    }
    if (entry.shift) {
      if (pendingSeq.length > 0) {
        steps.push({ type: "sequence", keycodes: pendingSeq });
        pendingSeq = [];
      }
      steps.push({ type: "combo", modifiers: [225], key: entry.key });
    } else {
      pendingSeq.push(entry.key);
      if (pendingSeq.length >= MAX_AXE_HID_KEY_SEQUENCE_LENGTH) {
        steps.push({ type: "sequence", keycodes: pendingSeq });
        pendingSeq = [];
      }
    }
  }
  if (pendingSeq.length > 0) {
    steps.push({ type: "sequence", keycodes: pendingSeq });
  }
  return steps;
}

/** Converts printable ASCII text into executable `axe key-sequence` / `axe key-combo` CLI commands. */
export function encodeAsciiToAxeHidCommands(deviceId: string, text: string): string[][] | null {
  const steps = encodeAsciiToAxeHidSteps(text);
  if (!steps) {
    return null;
  }
  return steps.map((step) =>
    step.type === "sequence"
      ? ["axe", "key-sequence", "--keycodes", step.keycodes.join(","), "--udid", deviceId]
      : ["axe", "key-combo", "--modifiers", step.modifiers.join(","), "--key", String(step.key), "--udid", deviceId],
  );
}

/** Builds `Cmd+A` + `Backspace` AXe HID commands to clear an active iOS simulator input field. */
export function buildAxeClearFieldCommands(deviceId: string): string[][] {
  return [
    ["axe", "key-combo", "--modifiers", "227", "--key", "4", "--udid", deviceId],
    ["axe", "key", "42", "--udid", deviceId],
  ];
}

/** Builds a single `axe batch` command for Cmd+A + Backspace field clearing. */
export function buildAxeBatchClearFieldCommand(deviceId: string): string[] {
  return [
    "axe",
    "batch",
    "--udid",
    deviceId,
    "--step",
    "key-combo --modifiers 227 --key 4",
    "--step",
    "key 42",
  ];
}

/** Coalesces printable ASCII USB HID steps into one `axe batch` CLI invocation. */
export function buildAxeBatchHidCommand(deviceId: string, text: string): string[] | null {
  const steps = encodeAsciiToAxeHidSteps(text);
  if (!steps || steps.length === 0) {
    return null;
  }
  const command = ["axe", "batch", "--udid", deviceId];
  for (const step of steps) {
    command.push(
      "--step",
      step.type === "sequence"
        ? `key-sequence --keycodes ${step.keycodes.join(",")}`
        : `key-combo --modifiers ${step.modifiers.join(",")} --key ${String(step.key)}`,
    );
  }
  return command;
}

/** Builds an enhanced `axe type` command with optional `--layout` and `--focus-id` + selected-screen args. */
export function buildAxeEnhancedTypeCommand(
  deviceId: string,
  text: string,
  opts?: {
    layout?: string;
    focusId?: string;
    selectedScreen?: AxeSelectedScreen;
  },
): string[] {
  const safeText = text.startsWith("-") ? `--${text}` : text;
  const command = ["axe", "type", safeText];
  if (opts?.layout) {
    command.push("--layout", opts.layout);
  }
  if (opts?.focusId && opts?.selectedScreen) {
    command.push(...buildAxeSelectedScreenArgs(opts.selectedScreen), "--focus-id", opts.focusId);
  }
  command.push("--udid", deviceId);
  return command;
}
