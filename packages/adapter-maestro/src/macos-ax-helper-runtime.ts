import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CommandExecution,
  executeRunnerWithTestHooks,
  hasExecuteRunnerTestOverride,
} from "./runtime-shared.js";

/** Source and cache locations for the precompiled native macOS driver. */
export const MACOS_AX_HELPER_SOURCE_RELATIVE_PATH =
  "packages/adapter-maestro/runner/macos-ax-helper/main.swift";
export const MACOS_AX_HELPER_CACHE_RELATIVE_PATH = ".cache/macos-ax-helper";
/** Stable label used for dry-run commands (never executed). */
export const MACOS_AX_HELPER_DRY_RUN_LABEL = "macos-ax-helper";
const HELPER_COMPILE_TIMEOUT_MS = 120_000;
const HELPER_RUN_TIMEOUT_MS = 15_000;

export class MacosAxHelperError extends Error {
  constructor(
    readonly errorCode: string,
    message: string,
    readonly exitCode: number | null,
    readonly command: string[],
  ) {
    super(message);
    this.name = "MacosAxHelperError";
  }
}

export interface MacosAxHelperInvocation<T> {
  data: T;
  command: string[];
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface MacosDoctorInfo {
  axTrusted: boolean;
  screenCaptureTrusted: boolean;
  guiSession: boolean;
  macosVersion: string;
}

export interface MacosWindowFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MacosWindowInfo {
  windowId: number;
  title: string;
  frame: MacosWindowFrame;
  layer: number;
  backingScaleFactor: number;
  isMain: boolean;
}

export interface MacosWindowList {
  running: boolean;
  pid: number | null;
  frontmost: boolean;
  windows: MacosWindowInfo[];
}

export interface MacosAxActionResult {
  performed: boolean;
  fallbackRecommended: boolean;
  frame?: MacosWindowFrame;
}

export interface MacosClickResult {
  performed: boolean;
  clickCount: number;
  button: string;
}

export interface MacosTypeTextResult {
  performed: boolean;
  utf16Length: number;
}

export interface MacosPressKeyResult {
  performed: boolean;
  key: string;
  repeat: number;
}

export interface MacosScrollResult {
  performed: boolean;
  dx: number;
  dy: number;
}

export interface MacosTerminateResult {
  terminatedCount: number;
  requestedCount: number;
}

export interface MacosDragResult {
  performed: boolean;
  steps: number;
}

export interface MacosPolylineResult {
  performed: boolean;
  pointCount: number;
}

export interface MacosDescribeUiOptions {
  windowId?: number;
  maxDepth?: number;
  maxNodes?: number;
}

let testBinaryPath: string | null = null;

/** Override the compiled helper path so unit tests never require swiftc or TCC. */
export function setMacosAxHelperBinaryPathForTesting(binaryPath: string | null): void {
  testBinaryPath = binaryPath;
}

export function resetMacosAxHelperBinaryPathForTesting(): void {
  testBinaryPath = null;
}

/** Resolves the directory of this module in both ESM and CJS bundle shapes. */
export function resolveModuleDir(): string {
  if (typeof import.meta !== "undefined" && typeof import.meta.url === "string" && import.meta.url.length > 0) {
    return path.dirname(fileURLToPath(import.meta.url));
  }
  if (typeof __dirname === "string" && __dirname.length > 0) {
    return __dirname;
  }
  return process.cwd();
}

/** Locates main.swift in a repo checkout or a published bundle without touching external workspaces. */
export function resolveHelperSourceLocation(repoRoot: string): { sourcePath: string; isRepoLocal: boolean } {
  const repoLocalSource = path.resolve(repoRoot, MACOS_AX_HELPER_SOURCE_RELATIVE_PATH);
  if (existsSync(repoLocalSource)) {
    return { sourcePath: repoLocalSource, isRepoLocal: true };
  }

  const moduleDir = resolveModuleDir();
  const candidates = [
    path.resolve(moduleDir, "macos-ax-helper", "main.swift"),
    path.resolve(moduleDir, "..", "runner", "macos-ax-helper", "main.swift"),
  ];
  let ancestor = moduleDir;
  for (let level = 0; level < 6; level += 1) {
    candidates.push(path.join(ancestor, MACOS_AX_HELPER_SOURCE_RELATIVE_PATH));
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { sourcePath: candidate, isRepoLocal: false };
    }
  }
  return { sourcePath: repoLocalSource, isRepoLocal: false };
}

function cacheDirectory(repoRoot: string, isRepoLocal: boolean): string {
  if (isRepoLocal) {
    return path.resolve(repoRoot, MACOS_AX_HELPER_CACHE_RELATIVE_PATH);
  }
  return (
    process.env.M2E_MACOS_AX_HELPER_CACHE_DIR?.trim() ||
    path.join(os.tmpdir(), "mobile-e2e-mcp-macos-ax-helper")
  );
}

function helperCacheKey(source: string): string {
  return createHash("sha256").update(source).update(process.arch).digest("hex").slice(0, 24);
}

/** Resolve (and, on Darwin, compile-once) the native helper binary. */
export async function resolveMacosAxHelperBinary(repoRoot: string): Promise<string> {
  if (testBinaryPath) {
    return testBinaryPath;
  }
  const envBinary = process.env.M2E_MACOS_AX_HELPER_BINARY?.trim();
  if (envBinary) {
    return envBinary;
  }

  const { sourcePath, isRepoLocal } = resolveHelperSourceLocation(repoRoot);
  const sourceAvailable = existsSync(sourcePath);
  if (!sourceAvailable && !hasExecuteRunnerTestOverride()) {
    throw new MacosAxHelperError("HELPER_SOURCE_MISSING", `macOS AX helper source is missing: ${sourcePath}`, null, []);
  }
  const source = sourceAvailable ? await readFile(sourcePath, "utf8") : "";
  const cacheDir = cacheDirectory(repoRoot, isRepoLocal);
  const binaryPath = path.join(cacheDir, `macos-ax-helper-${helperCacheKey(source)}`);
  if (existsSync(binaryPath)) {
    return binaryPath;
  }
  // Unit tests inject an execution hook; do not attempt a real swiftc compile.
  if (hasExecuteRunnerTestOverride()) {
    return path.join(cacheDir, "macos-ax-helper-test-stub");
  }
  if (process.platform !== "darwin") {
    throw new MacosAxHelperError(
      "HELPER_HOST_UNSUPPORTED",
      "macOS AX helper can only be compiled and executed on a Darwin host.",
      null,
      [],
    );
  }

  await mkdir(cacheDir, { recursive: true });
  const temporaryPath = `${binaryPath}.tmp-${process.pid}`;
  await rm(temporaryPath, { force: true });
  const command = ["xcrun", "swiftc", "-O", "-o", temporaryPath, sourcePath];
  const execution: CommandExecution = await executeRunnerWithTestHooks(
    command,
    repoRoot,
    process.env,
    { timeoutMs: HELPER_COMPILE_TIMEOUT_MS },
  );
  if (execution.exitCode !== 0) {
    await rm(temporaryPath, { force: true });
    throw new MacosAxHelperError(
      "HELPER_COMPILE_FAILED",
      `macOS AX helper compilation failed: ${execution.stderr.trim()}`,
      execution.exitCode,
      command,
    );
  }
  try {
    await rename(temporaryPath, binaryPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    if (!existsSync(binaryPath)) {
      throw error;
    }
  }
  return binaryPath;
}

/** Build the stable dry-run command label for a helper invocation. */
export function buildMacosAxHelperDryRunCommand(args: string[]): string[] {
  return [MACOS_AX_HELPER_DRY_RUN_LABEL, ...args];
}

function parseHelperOutput(command: string[], execution: CommandExecution): unknown {
  const trimmed = execution.stdout.trim();
  if (!trimmed) {
    throw new MacosAxHelperError(
      "HELPER_OUTPUT_INVALID",
      `macOS AX helper returned no JSON output: ${execution.stderr.trim()}`,
      execution.exitCode,
      command,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new MacosAxHelperError(
      "HELPER_OUTPUT_INVALID",
      "macOS AX helper returned malformed JSON.",
      execution.exitCode,
      command,
    );
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const envelope = parsed as Record<string, unknown>;
    if (typeof envelope.errorCode === "string") {
      throw new MacosAxHelperError(
        envelope.errorCode,
        typeof envelope.message === "string" ? envelope.message : "macOS AX helper reported an error.",
        execution.exitCode,
        command,
      );
    }
  }
  return parsed;
}

/** Execute a helper subcommand through the shared test-hook execution path. */
export async function runMacosAxHelper<T>(
  repoRoot: string,
  args: string[],
): Promise<MacosAxHelperInvocation<T>> {
  const binaryPath = await resolveMacosAxHelperBinary(repoRoot);
  const command = [binaryPath, ...args];
  const execution = await executeRunnerWithTestHooks(
    command,
    repoRoot,
    process.env,
    { timeoutMs: HELPER_RUN_TIMEOUT_MS },
  );
  const data = parseHelperOutput(command, execution) as T;
  return {
    data,
    command,
    exitCode: execution.exitCode,
    stdout: execution.stdout,
    stderr: execution.stderr,
  };
}

export async function macosDoctor(repoRoot: string): Promise<MacosAxHelperInvocation<MacosDoctorInfo>> {
  return runMacosAxHelper<MacosDoctorInfo>(repoRoot, ["doctor"]);
}

export async function macosListWindows(
  repoRoot: string,
  bundleId: string,
): Promise<MacosAxHelperInvocation<MacosWindowList>> {
  return runMacosAxHelper<MacosWindowList>(repoRoot, ["list-windows", "--bundle-id", bundleId]);
}

export async function macosDescribeUi(
  repoRoot: string,
  bundleId: string,
  options: MacosDescribeUiOptions = {},
): Promise<MacosAxHelperInvocation<unknown[]>> {
  const args = ["describe-ui", "--bundle-id", bundleId];
  if (options.windowId !== undefined) {
    args.push("--window-id", String(options.windowId));
  }
  if (options.maxDepth !== undefined) {
    args.push("--max-depth", String(options.maxDepth));
  }
  if (options.maxNodes !== undefined) {
    args.push("--max-nodes", String(options.maxNodes));
  }
  return runMacosAxHelper<unknown[]>(repoRoot, args);
}

export async function macosAxAction(
  repoRoot: string,
  bundleId: string,
  action: "press" | "show-menu" | "focus" | "set-value",
  options: { axPath?: string; identifier?: string; value?: string } = {},
): Promise<MacosAxHelperInvocation<MacosAxActionResult>> {
  const args = ["ax-action", "--bundle-id", bundleId, "--action", action];
  if (options.axPath) args.push("--ax-path", options.axPath);
  if (options.identifier) args.push("--identifier", options.identifier);
  if (options.value !== undefined) args.push("--value", options.value);
  return runMacosAxHelper<MacosAxActionResult>(repoRoot, args);
}

export async function macosClick(
  repoRoot: string,
  options: {
    bundleId: string;
    x: number;
    y: number;
    button?: "left" | "right" | "middle";
    clickCount?: number;
    modifiers?: string[];
  },
): Promise<MacosAxHelperInvocation<MacosClickResult>> {
  const args = [
    "click",
    "--bundle-id", options.bundleId,
    "--x", String(options.x),
    "--y", String(options.y),
  ];
  if (options.button) args.push("--button", options.button);
  if (options.clickCount !== undefined) args.push("--count", String(options.clickCount));
  if (options.modifiers?.length) args.push("--modifiers", options.modifiers.join(","));
  return runMacosAxHelper<MacosClickResult>(repoRoot, args);
}

export async function macosTypeText(
  repoRoot: string,
  bundleId: string,
  text: string,
): Promise<MacosAxHelperInvocation<MacosTypeTextResult>> {
  return runMacosAxHelper<MacosTypeTextResult>(repoRoot, [
    "type-text", "--bundle-id", bundleId, "--text", text,
  ]);
}

export async function macosPressKey(
  repoRoot: string,
  options: {
    bundleId: string;
    key: string;
    modifiers?: string[];
    repeat?: number;
  },
): Promise<MacosAxHelperInvocation<MacosPressKeyResult>> {
  const args = ["press-key", "--bundle-id", options.bundleId, "--key", options.key];
  if (options.modifiers?.length) args.push("--modifiers", options.modifiers.join(","));
  if (options.repeat !== undefined) args.push("--repeat", String(options.repeat));
  return runMacosAxHelper<MacosPressKeyResult>(repoRoot, args);
}

export async function macosScroll(
  repoRoot: string,
  options: { bundleId: string; x: number; y: number; dx: number; dy: number },
): Promise<MacosAxHelperInvocation<MacosScrollResult>> {
  return runMacosAxHelper<MacosScrollResult>(repoRoot, [
    "scroll",
    "--bundle-id", options.bundleId,
    "--x", String(options.x),
    "--y", String(options.y),
    "--dx", String(options.dx),
    "--dy", String(options.dy),
  ]);
}

export async function macosDrag(
  repoRoot: string,
  options: {
    bundleId: string;
    start: { x: number; y: number };
    end: { x: number; y: number };
    durationMs?: number;
    steps?: number;
    holdMs?: number;
  },
): Promise<MacosAxHelperInvocation<MacosDragResult>> {
  const args = [
    "drag",
    "--bundle-id", options.bundleId,
    "--start-x", String(options.start.x),
    "--start-y", String(options.start.y),
    "--end-x", String(options.end.x),
    "--end-y", String(options.end.y),
  ];
  if (options.durationMs !== undefined) args.push("--duration-ms", String(options.durationMs));
  if (options.steps !== undefined) args.push("--steps", String(options.steps));
  if (options.holdMs !== undefined) args.push("--hold-ms", String(options.holdMs));
  return runMacosAxHelper<MacosDragResult>(repoRoot, args);
}

export async function macosPolyline(
  repoRoot: string,
  options: { bundleId: string; points: Array<{ x: number; y: number }>; durationMs?: number },
): Promise<MacosAxHelperInvocation<MacosPolylineResult>> {
  const args = [
    "polyline",
    "--bundle-id", options.bundleId,
    "--points", options.points.map((point) => `${point.x},${point.y}`).join(";"),
  ];
  if (options.durationMs !== undefined) args.push("--duration-ms", String(options.durationMs));
  return runMacosAxHelper<MacosPolylineResult>(repoRoot, args);
}

export async function macosTerminate(
  repoRoot: string,
  bundleId: string,
): Promise<MacosAxHelperInvocation<MacosTerminateResult>> {
  return runMacosAxHelper<MacosTerminateResult>(repoRoot, [
    "terminate", "--bundle-id", bundleId,
  ]);
}
