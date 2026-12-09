import { type Dirent, lstatSync, readlinkSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { DeviceRuntimePlatformHooks } from "./device-runtime-platform.js";
import { executeRunnerWithTestHooks } from "./runtime-shared.js";
import {
  buildMacosAxHelperDryRunCommand,
  macosDoctor,
  macosListWindows,
  macosTerminate,
  type MacosWindowFrame,
} from "./macos-ax-helper-runtime.js";
import { resolveMacosAppId } from "./ui-runtime-macos.js";

/** No mobile command (adb / simctl / devicectl / axe / wda / idb) is ever built here. */
const MACOS_LAUNCH_BINARY = "/usr/bin/open";
const MACOS_SCREENCAPTURE_BINARY = "/usr/sbin/screencapture";
const MACOS_LOG_BINARY = "/usr/bin/log";
const MACOS_CRASH_REPORTS_DIR = path.join(os.homedir(), "Library", "Logs", "DiagnosticReports");

export class MacosWindowUnavailableError extends Error {
  constructor(readonly errorCode: string, message: string) {
    super(message);
    this.name = "MacosWindowUnavailableError";
  }
}

export interface MacosLaunchParams {
  appId: string;
  appBundlePath?: string;
  launchEnv?: Record<string, string>;
  launchUrl?: string;
  launchArgs?: string[];
  terminateRunning?: boolean;
}

export interface MacosLaunchOutcome {
  command: string[];
  exitCode: number | null;
  stderr: string;
  windowReady: boolean;
  terminateCommand?: string[];
}

export function buildMacosLaunchCommand(params: MacosLaunchParams): string[] {
  const command = [MACOS_LAUNCH_BINARY, "-n"];
  if (params.appBundlePath) {
    command.push("-a", params.appBundlePath);
  } else {
    command.push("-b", params.appId);
  }
  for (const [key, value] of Object.entries(params.launchEnv ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    command.push("--env", `${key}=${value}`);
  }
  if (params.launchUrl) {
    command.push(params.launchUrl);
  }
  if (params.launchArgs && params.launchArgs.length > 0) {
    command.push("--args", ...params.launchArgs);
  }
  return command;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function launchMacosApp(
  repoRoot: string,
  params: MacosLaunchParams,
  dryRun = false,
): Promise<MacosLaunchOutcome> {
  const command = buildMacosLaunchCommand(params);
  if (dryRun) {
    return { command, exitCode: 0, stderr: "", windowReady: false };
  }

  let terminateCommand: string[] | undefined;
  if (params.terminateRunning) {
    try {
      const termination = await macosTerminate(repoRoot, params.appId);
      terminateCommand = termination.command;
    } catch {
      // Termination of a previous instance is best effort; the launch still proceeds.
    }
  }

  const execution = await executeRunnerWithTestHooks(
    command,
    repoRoot,
    { ...process.env, ...(params.launchEnv ?? {}) },
  );
  if (execution.exitCode !== 0) {
    return { command, exitCode: execution.exitCode, stderr: execution.stderr, windowReady: false, terminateCommand };
  }

  let windowReady = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const list = await macosListWindows(repoRoot, params.appId);
      if (list.data.running && list.data.windows.length > 0) {
        windowReady = true;
        break;
      }
    } catch {
      // WindowServer enumeration can briefly lag behind a cold launch.
    }
    await sleep(100);
  }
  return { command, exitCode: execution.exitCode, stderr: execution.stderr, windowReady, terminateCommand };
}

export function buildMacosTerminateDryRunCommand(appId: string): string[] {
  return buildMacosAxHelperDryRunCommand(["terminate", "--bundle-id", appId]);
}

export type MacosResetTargetGuard =
  | { allowed: true; resolvedRoot: string }
  | { allowed: false; reasonCode: "policyDenied" | "unsupportedOperation"; message: string; suggestions: string[] };

function isWithin(child: string, parent: string): boolean {
  const normalizedChild = path.resolve(child);
  const normalizedParent = path.resolve(parent);
  return normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}${path.sep}`);
}

function isStrictDescendant(child: string, parent: string): boolean {
  const normalizedParent = path.resolve(parent);
  return path.resolve(child) !== normalizedParent && isWithin(child, parent);
}

/**
 * Canonicalize a path through the deepest existing ancestor so symlinked
 * prefixes (e.g. a link under os.tmpdir() pointing at a protected root)
 * cannot smuggle a forbidden target past the lexical checks below.
 * Non-existent trailing segments are re-attached verbatim.
 */
function canonicalizePath(input: string, depth = 0): string {
  if (depth > 40) {
    return path.resolve(input);
  }
  const absolute = path.resolve(input);
  let existing = absolute;
  const suffix: string[] = [];
  while (true) {
    try {
      const real = realpathSync(existing);
      return suffix.length > 0 ? path.join(real, ...suffix.reverse()) : real;
    } catch {
      // Follow dangling symlinks so a symlink pointing to a non-existent protected root
      // (e.g. ~/Documents on Linux CI) still resolves to that protected target.
      try {
        if (lstatSync(existing).isSymbolicLink()) {
          const linkTarget = readlinkSync(existing);
          const resolvedTarget = path.resolve(path.dirname(existing), linkTarget);
          const recombined = suffix.length > 0
            ? path.join(resolvedTarget, ...suffix.reverse())
            : resolvedTarget;
          return canonicalizePath(recombined, depth + 1);
        }
      } catch {
        // `existing` genuinely does not exist; continue climbing to parent.
      }
      const parent = path.dirname(existing);
      if (parent === existing) {
        return absolute;
      }
      suffix.push(path.basename(existing));
      existing = parent;
    }
  }
}

/** A named sandbox directory may live anywhere (including under $HOME/Developer). */
function isInsideNamedSandbox(resolvedRoot: string): boolean {
  let current = resolvedRoot;
  const stop = path.parse(resolvedRoot).root;
  while (current !== stop && current !== path.dirname(current)) {
    const leaf = path.basename(current);
    if (leaf === ".e2e-sandbox" || leaf === ".e2e-isolated") {
      return true;
    }
    current = path.dirname(current);
  }
  return false;
}

/** Canonicalized system/top-level roots that must never be cleared or used as sandbox bases. */
function canonicalProtectedSystemRoots(home: string): string[] {
  return ["/", "/Users", home, "/Applications", "/System", "/Library"].map((root) =>
    canonicalizePath(root),
  );
}

/** Canonicalized per-user data roots (Library, Documents, ...) that sandboxes must never touch. */
function canonicalProtectedUserRoots(home: string): string[] {
  return [
    path.join(home, "Library"),
    path.join(home, "Documents"),
    path.join(home, "Desktop"),
    path.join(home, "Downloads"),
    path.join(home, "Pictures"),
    path.join(home, "Movies"),
    path.join(home, "Music"),
  ].map((root) => canonicalizePath(root));
}

/** User-data red line (vendor-neutral): only ephemeral sandbox roots may be cleared. */
export function guardMacosIsolatedDataRoot(
  repoRoot: string,
  strategy: string,
  isolatedDataRoot: string | undefined,
): MacosResetTargetGuard {
  if (strategy === "uninstall_reinstall" || strategy === "keychain_reset") {
    return {
      allowed: false,
      reasonCode: "unsupportedOperation",
      message: `reset_app_state strategy '${strategy}' is not implemented for macOS.`,
      suggestions: ["Use strategy 'clear_data' with an explicit isolatedDataRoot sandbox."],
    };
  }
  if (!isolatedDataRoot || isolatedDataRoot.trim().length === 0) {
    return {
      allowed: false,
      reasonCode: "policyDenied",
      message: "macOS reset_app_state requires an explicit isolatedDataRoot; refusing to touch real user data.",
      suggestions: [
        "Pass isolatedDataRoot under os.tmpdir(), /tmp, /private/tmp, /private/var/folders, <repoRoot>/.tmp, or a directory named .e2e-sandbox / .e2e-isolated.",
      ],
    };
  }

  // Canonicalize through the deepest existing ancestor first so a symlink
  // under an approved root cannot escape into a protected/top-level root.
  const resolvedRoot = canonicalizePath(isolatedDataRoot);
  const home = canonicalizePath(os.homedir());
  const topLevelRoots = [
    ...canonicalProtectedSystemRoots(home),
    "/tmp",
    "/private/tmp",
    "/private/var/folders",
    os.tmpdir(),
  ].map((root) => canonicalizePath(root));
  if (topLevelRoots.some((root) => resolvedRoot === path.resolve(root))) {
    return {
      allowed: false,
      reasonCode: "policyDenied",
      message: `Refusing to clear top-level root ${resolvedRoot}; only a dedicated sandbox subdirectory may be cleared.`,
      suggestions: ["Use a strict subdirectory of os.tmpdir(), <repoRoot>/.tmp, or a .e2e-sandbox/.e2e-isolated directory."],
    };
  }

  const protectedUserRoots = canonicalProtectedUserRoots(home);
  const forbidden = protectedUserRoots.find((root) => isWithin(resolvedRoot, root));
  if (forbidden) {
    return {
      allowed: false,
      reasonCode: "policyDenied",
      message: `Refusing to clear ${resolvedRoot}: it is inside protected user data root ${forbidden}.`,
      suggestions: ["Real user data (application databases and containers) must never be cleared; use a named .e2e-sandbox outside protected directories."],
    };
  }

  const ephemeralRoots = [
    os.tmpdir(),
    "/tmp",
    "/private/tmp",
    "/private/var/folders",
  ].map((root) => canonicalizePath(root));
  const inEphemeralSubdir = ephemeralRoots.some((root) => isStrictDescendant(resolvedRoot, root));
  const inRepoRuntimeTmp = isWithin(resolvedRoot, canonicalizePath(path.resolve(repoRoot, ".tmp")));
  if (!inEphemeralSubdir && !inRepoRuntimeTmp && !isInsideNamedSandbox(resolvedRoot)) {
    return {
      allowed: false,
      reasonCode: "policyDenied",
      message: `Refusing to clear ${resolvedRoot}: not located in an approved ephemeral sandbox root.`,
      suggestions: ["Use a strict subdirectory of os.tmpdir(), <repoRoot>/.tmp, or a .e2e-sandbox/.e2e-isolated directory."],
    };
  }
  return { allowed: true, resolvedRoot };
}

/**
 * Resolve `<baseDir>/<runId>` as a symlink-safe isolated sandbox directory.
 * Both the base and the joined candidate are canonicalized through the
 * deepest existing ancestor, so a symlinked run segment escaping the base
 * is rejected instead of silently targeting the link destination.
 */
export function resolveIsolatedSandboxDir(baseDir: string, runId: string): string {
  const segment = runId.trim();
  if (
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.includes("/") ||
    segment.includes("\\") ||
    segment.includes("\0")
  ) {
    throw new Error(`Invalid runId "${runId}": must be a single non-empty path segment.`);
  }
  const canonicalBase = canonicalizePath(baseDir);
  const candidate = canonicalizePath(path.join(baseDir, segment));
  const home = canonicalizePath(os.homedir());
  const systemRoots = canonicalProtectedSystemRoots(home);
  const userRoots = canonicalProtectedUserRoots(home);
  if (
    systemRoots.includes(canonicalBase) ||
    userRoots.some((root) => isWithin(canonicalBase, root))
  ) {
    throw new Error(
      `Refusing isolated sandbox base ${canonicalBase}: it is a protected system/home root.`,
    );
  }
  if (
    systemRoots.includes(candidate) ||
    userRoots.some((root) => isWithin(candidate, root))
  ) {
    throw new Error(
      `Refusing isolated sandbox ${candidate}: it is, or lies within, a protected root.`,
    );
  }
  if (!isStrictDescendant(candidate, canonicalBase)) {
    throw new Error(
      `Refusing isolated sandbox ${candidate}: it escapes base directory ${canonicalBase}.`,
    );
  }
  return candidate;
}

export interface MacosResetOutcome {
  commandLabels: string[];
  commands: string[][];
  exitCode: number | null;
  isolatedDataRoot: string;
}

export async function resetMacosIsolatedDataRoot(
  resolvedRoot: string,
  dryRun: boolean,
): Promise<MacosResetOutcome> {
  const outcome: MacosResetOutcome = {
    commandLabels: ["clear-isolated-data-root", "recreate-isolated-data-root"],
    commands: [],
    exitCode: dryRun ? 0 : null,
    isolatedDataRoot: resolvedRoot,
  };
  if (dryRun) {
    return outcome;
  }
  await rm(resolvedRoot, { recursive: true, force: true });
  await mkdir(resolvedRoot, { recursive: true });
  outcome.exitCode = 0;
  return outcome;
}

// --- Window-scoped capture (WP3) ---

export interface MacosWindowScreenshotOutcome {
  command: string[];
  exitCode: number | null;
  stderr: string;
  windowId: number;
}

/**
 * Resolves the target application's own on-screen window before capture. When no
 * window exists the caller must fail closed instead of capturing the whole desktop.
 */
export async function captureMacosWindowScreenshot(
  repoRoot: string,
  options: { appId: string; windowId?: number; absoluteOutputPath: string },
): Promise<MacosWindowScreenshotOutcome> {
  const list = await macosListWindows(repoRoot, options.appId);
  if (!list.data.running) {
    throw new MacosWindowUnavailableError("APPLICATION_NOT_RUNNING", `Application ${options.appId} is not running.`);
  }
  const windows = list.data.windows;
  const selected = options.windowId !== undefined
    ? windows.find((window) => window.windowId === options.windowId)
    : windows.find((window) => window.isMain) ?? windows[0];
  if (!selected) {
    throw new MacosWindowUnavailableError("NO_VISIBLE_WINDOW", `Application ${options.appId} has no visible window to capture.`);
  }
  await mkdir(path.dirname(options.absoluteOutputPath), { recursive: true });
  const command = [
    MACOS_SCREENCAPTURE_BINARY,
    "-x",
    "-o",
    "-l",
    String(selected.windowId),
    options.absoluteOutputPath,
  ];
  const execution = await executeRunnerWithTestHooks(command, repoRoot, process.env);
  return {
    command,
    exitCode: execution.exitCode,
    stderr: execution.stderr,
    windowId: selected.windowId,
  };
}

export function buildMacosScreenshotDryRunCommand(): string[] {
  return [MACOS_SCREENCAPTURE_BINARY, "-x", "-o", "-l", "<CGWindowID>", "<outputPath>"];
}

// --- Native logs / crash evidence (WP3) ---

export function buildMacosLogCommand(appId: string, sinceSeconds: number): string[] {
  const escaped = appId.replaceAll("'", "\\'");
  const predicate = `processImagePath CONTAINS[c] '${escaped}' OR eventMessage CONTAINS[c] '${escaped}'`;
  return [
    MACOS_LOG_BINARY,
    "show",
    "--style",
    "compact",
    "--last",
    `${String(Math.max(1, sinceSeconds))}s`,
    "--predicate",
    predicate,
  ];
}

export async function collectMacosLogs(
  repoRoot: string,
  options: { appId: string; sinceSeconds: number; lines: number; absoluteOutputPath: string },
): Promise<{ command: string[]; exitCode: number | null; stderr: string; content: string }> {
  const command = buildMacosLogCommand(options.appId, options.sinceSeconds);
  const execution = await executeRunnerWithTestHooks(command, repoRoot, process.env);
  const lines = execution.stdout
    .replaceAll("\r", "")
    .split("\n")
    .filter((line) => line.length > 0)
    .slice(-options.lines);
  const content = lines.join("\n");
  await mkdir(path.dirname(options.absoluteOutputPath), { recursive: true });
  await writeFile(options.absoluteOutputPath, content, "utf8");
  return { command, exitCode: execution.exitCode, stderr: execution.stderr, content };
}

export interface MacosCrashReportEntry {
  name: string;
  path: string;
  modifiedAt: string;
  sizeBytes: number;
}

export interface CollectMacosDiagnosticReportsOptions {
  appName: string;
  sinceMs?: number;
  crashDir?: string;
}

/**
 * Read-only scanner for native macOS diagnostic reports
 * (`DiagnosticReports/*.ips|*.crash`). Never mutates the report directory.
 */
export async function collectMacosDiagnosticReports(
  options: CollectMacosDiagnosticReportsOptions,
): Promise<MacosCrashReportEntry[]> {
  const crashDir = options.crashDir ?? MACOS_CRASH_REPORTS_DIR;
  const appName = options.appName.trim();
  const cutoff =
    options.sinceMs && options.sinceMs > 0 ? Date.now() - options.sinceMs : undefined;
  let dirEntries: Dirent[];
  try {
    dirEntries = await readdir(crashDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const matched: MacosCrashReportEntry[] = [];
  for (const entry of dirEntries) {
    if (!entry.isFile() || !/\.(ips|crash)$/.test(entry.name)) {
      continue;
    }
    if (appName && !entry.name.includes(appName)) {
      continue;
    }
    const reportPath = path.join(crashDir, entry.name);
    try {
      const info = await stat(reportPath);
      if (cutoff !== undefined && info.mtimeMs < cutoff) {
        continue;
      }
      matched.push({
        name: entry.name,
        path: reportPath,
        modifiedAt: info.mtime.toISOString(),
        sizeBytes: info.size,
      });
    } catch {
      continue;
    }
  }
  matched.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return matched;
}

export async function collectMacosCrashReports(
  options: { appId: string; lines: number; sinceSeconds?: number },
): Promise<MacosCrashReportEntry[]> {
  const reports = await collectMacosDiagnosticReports({
    appName: path.basename(options.appId),
    sinceMs: options.sinceSeconds && options.sinceSeconds > 0 ? options.sinceSeconds * 1000 : undefined,
  });
  if (!(options.lines > 0)) {
    return reports;
  }
  const readable: MacosCrashReportEntry[] = [];
  for (const report of reports) {
    try {
      // Read-only tail probe: never mutate real DiagnosticReports.
      await readFile(report.path, "utf8");
      readable.push(report);
    } catch {
      continue;
    }
  }
  return readable;
}

/** Phase 0 compatibility hooks; tool entrypoints no longer route macOS through them. */
export function createMacosDeviceRuntimeHooks(): DeviceRuntimePlatformHooks {
  return {
    platform: "macos",
    buildLaunchCommand: () => [],
    buildLaunchProcessEnv: ({ baseEnv }) => ({ env: { ...(baseEnv ?? process.env) }, appliedKeys: [] }),
    buildInstallCommand: () => [],
    buildResetPlan: ({ strategy }) => ({
      commandLabels: [],
      commands: [],
      supportLevel: "partial",
      unsupportedReason: `macOS reset must use an isolatedDataRoot sandbox; strategy '${strategy}' is not dispatched through mobile hooks.`,
    }),
    buildTerminateCommand: () => [],
    buildScreenshotCommand: () => [],
    screenshotUsesStdoutCapture: false,
    screenshotSupportLevel: "partial",
    screenshotDryRunSuggestion: "Use window-scoped screencapture -x -o -l <CGWindowID> on macOS.",
    screenshotFailureSuggestion: "Verify TCC Screen Recording permission and that the target app has a visible window.",
    buildRecordScreenPlan: () => ({
      commandLabels: [],
      commands: [],
      supportLevel: "partial",
      dryRunSuggestion: "macOS screen recording remains unsupported in Phase 1.",
      failureSuggestion: "macOS screen recording remains unsupported in Phase 1.",
    }),
    buildGetLogsCapturePlan: (params) => ({
      relativeOutputPath: params.outputPath ?? "",
      absoluteOutputPath: "",
      command: [],
      supportLevel: "partial",
      sinceSeconds: params.sinceSeconds,
      appFilterApplied: false,
      actualLevelFilterApplied: false,
      platformLevelNote: "Use the macOS native log show path.",
    }),
    buildGetCrashSignalsCapturePlan: (params) => ({
      relativeOutputPath: params.outputPath ?? "",
      absoluteOutputPath: "",
      commands: [],
      supportLevel: "partial",
      linesRequested: params.linesRequested,
    }),
    executeCrashSignalsCapture: async ({ capture }) => ({
      exitCode: null,
      stderr: "",
      commands: capture.commands,
      entries: [],
      signalCount: 0,
    }),
    buildCollectDiagnosticsCapturePlan: (params) => ({
      relativeOutputPath: params.outputPath ?? "",
      absoluteOutputPath: "",
      commands: [],
      supportLevel: "partial",
    }),
    collectDiagnosticsArtifacts: async () => [],
  };
}

// --- Window-scoped recording (WP3) ---

/** Preflight failure reason codes map directly onto MCP tool reason codes. */
export class MacosRecordPreflightError extends Error {
  constructor(readonly reasonCode: "configurationError" | "noMatch", message: string) {
    super(message);
    this.name = "MacosRecordPreflightError";
  }
}

export interface MacosRecordingWindow {
  appId: string;
  windowId: number;
  frame: MacosWindowFrame;
}

export function buildMacosRecordScreenCommand(
  frame: MacosWindowFrame | null,
  durationSeconds: number | undefined,
  absoluteOutputPath: string,
): string[] {
  const rect = frame
    ? `${String(Math.round(frame.x))},${String(Math.round(frame.y))},${String(Math.round(frame.width))},${String(Math.round(frame.height))}`
    : "<x,y,width,height>";
  const command = [MACOS_SCREENCAPTURE_BINARY, "-v", "-x", `-R${rect}`];
  if (durationSeconds !== undefined) {
    command.push(`-V${String(durationSeconds)}`);
  }
  command.push(absoluteOutputPath);
  return command;
}

/**
 * Double preflight: TCC Screen Recording must be granted and the target app must
 * own a visible window. Never falls back to a whole-screen capture.
 */
export async function prepareMacosWindowRecording(
  repoRoot: string,
  options: { sessionId: string; explicitAppId?: string; windowId?: number },
): Promise<MacosRecordingWindow> {
  const doctor = await macosDoctor(repoRoot);
  if (!doctor.data.screenCaptureTrusted) {
    throw new MacosRecordPreflightError(
      "configurationError",
      "macOS Screen Recording permission is not granted. Enable it for the host terminal/Node process in System Settings > Privacy & Security > Screen Recording.",
    );
  }
  const appId = await resolveMacosAppId(repoRoot, options.sessionId, options.explicitAppId);
  if (!appId) {
    throw new MacosRecordPreflightError(
      "configurationError",
      "Pass an explicit appId (bundle id) to record a macOS application window.",
    );
  }
  const windows = await macosListWindows(repoRoot, appId);
  const window = options.windowId !== undefined
    ? windows.data.windows.find((candidate) => candidate.windowId === options.windowId)
    : windows.data.windows.find((candidate) => candidate.isMain) ?? windows.data.windows[0];
  if (!window) {
    throw new MacosRecordPreflightError(
      "noMatch",
      `Application ${appId} has no visible window; refusing to record the whole desktop.`,
    );
  }
  return { appId, windowId: window.windowId, frame: window.frame };
}

export async function captureMacosWindowRecording(
  repoRoot: string,
  options: { sessionId: string; explicitAppId?: string; durationMs: number; absoluteOutputPath: string },
): Promise<{ command: string[]; exitCode: number | null; stderr: string; window: MacosRecordingWindow }> {
  const window = await prepareMacosWindowRecording(repoRoot, {
    sessionId: options.sessionId,
    explicitAppId: options.explicitAppId,
  });
  await mkdir(path.dirname(options.absoluteOutputPath), { recursive: true });
  const durationSeconds = Math.max(1, Math.min(180, Math.round(options.durationMs / 1000)));
  const command = buildMacosRecordScreenCommand(window.frame, durationSeconds, options.absoluteOutputPath);
  const execution = await executeRunnerWithTestHooks(command, repoRoot, process.env);
  return { command, exitCode: execution.exitCode, stderr: execution.stderr, window };
}
