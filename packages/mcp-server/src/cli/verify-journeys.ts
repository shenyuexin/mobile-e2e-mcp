/**
 * Programmatic `.mjs` / `.js` / `.ts` journey runner for `verify`.
 *
 * YAML Maestro flows cover deterministic UI paths; journeys complement them
 * with loops, fixture seeding, conditional retries and programmatic assertions.
 * Journeys are loaded dynamically and executed with a bounded timeout while a
 * step timeline is recorded for the verify report.
 */

import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Platform } from "@mobile-e2e-mcp/contracts";
import type { VerifyStepProbeResult } from "./verify-watchdog.js";

/** All three platforms are first-class journey targets; macOS uses native_macos. */
export type VerifyJourneyPlatform = Platform;

export interface VerifyJourneyStepRecord {
  index: number;
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  error?: string;
  watchdog?: VerifyStepProbeResult;
}

export interface VerifyJourneyResult {
  name?: string;
  filePath: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  steps: VerifyJourneyStepRecord[];
  error?: string;
}

export interface VerifyJourneyRunCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface VerifyJourneyContext {
  target: string;
  platform: VerifyJourneyPlatform;
  deviceId?: string;
  appId?: string;
  sessionId: string;
  artifactsDir: string;
  dryRun: boolean;
  log: (msg: string) => void;
  step: <T>(
    name: string,
    fn: () => Promise<T>,
    options?: { settleMs?: number; watchdog?: boolean },
  ) => Promise<T>;
  assert: (condition: unknown, message: string) => void;
  runCli?: (
    args: string[],
    options?: { cwd?: string; timeoutMs?: number },
  ) => Promise<VerifyJourneyRunCliResult>;
}

export interface VerifyJourneyModule {
  name?: string;
  timeoutMs?: number;
  run: (ctx: VerifyJourneyContext) => Promise<void>;
}

export interface ExecuteVerifyJourneyInput {
  filePath: string;
  platform: VerifyJourneyPlatform;
  target: string;
  dryRun?: boolean;
  artifactsDir: string;
  sessionId?: string;
  deviceId?: string;
  appId?: string;
  timeoutMs?: number;
  log?: (msg: string) => void;
  watchdogRunner?: (context: {
    stepIndex: number;
    stepName: string;
  }) => Promise<VerifyStepProbeResult | undefined>;
}

export class VerifyJourneyAssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerifyJourneyAssertionError";
  }
}

const JOURNEY_FILE_RE = /\.journey\.(mjs|js|ts)$/;
const DEFAULT_JOURNEY_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
  const bounded = Math.max(0, Math.min(ms, 10_000));
  return bounded > 0 ? new Promise((resolve) => setTimeout(resolve, bounded)) : Promise.resolve();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Finds `*.journey.mjs/.js/.ts` files in a directory, sorted deterministically. */
export function discoverJourneyFiles(suiteDir: string): string[] {
  if (!existsSync(suiteDir)) {
    throw new Error(`Journey suite directory not found: ${suiteDir}`);
  }
  if (!statSync(suiteDir).isDirectory()) {
    throw new Error(`Journey suite path is not a directory: ${suiteDir}`);
  }
  return readdirSync(suiteDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && JOURNEY_FILE_RE.test(entry.name) && !entry.name.endsWith(".d.ts"))
    .map((entry) => path.resolve(suiteDir, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

function normalizeJourneyModule(loaded: unknown, filePath: string): VerifyJourneyModule {
  const record = loaded as Record<string, unknown> | undefined;
  if (!record || typeof record !== "object") {
    throw new Error(`Journey module '${filePath}' must export a function or a module object.`);
  }
  const candidates: unknown[] = [record.default, record];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const obj = candidate as Record<string, unknown>;
    if (typeof obj.run === "function") {
      const mod: VerifyJourneyModule = { run: obj.run as VerifyJourneyModule["run"] };
      if (typeof obj.name === "string" && obj.name.trim()) mod.name = obj.name.trim();
      if (typeof obj.timeoutMs === "number" && Number.isFinite(obj.timeoutMs) && obj.timeoutMs > 0) {
        mod.timeoutMs = Math.floor(obj.timeoutMs);
      }
      return mod;
    }
  }
  for (const candidate of candidates) {
    if (typeof candidate === "function") {
      const mod: VerifyJourneyModule = { run: candidate as VerifyJourneyModule["run"] };
      if (typeof record.name === "string" && record.name.trim()) mod.name = record.name.trim();
      if (typeof record.timeoutMs === "number" && Number.isFinite(record.timeoutMs) && record.timeoutMs > 0) {
        mod.timeoutMs = Math.floor(record.timeoutMs);
      }
      return mod;
    }
  }
  throw new Error(
    `Journey module '${filePath}' must default-export an async function or export { name?, timeoutMs?, run }.`,
  );
}

/**
 * Loads a journey module. `.mjs`/`.js` use native ESM import; `.ts` first tries
 * the host runtime (Node strip-types / tsx) and falls back to a locally
 * resolvable tsx loader. Missing loaders produce a clear structured error.
 */
export async function loadJourneyModule(filePath: string): Promise<VerifyJourneyModule> {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) {
    throw new Error(`Journey file not found: ${resolved}`);
  }
  const url = pathToFileURL(resolved).href;
  let loaded: unknown;
  try {
    loaded = await import(url);
  } catch (error) {
    if (!resolved.endsWith(".ts")) {
      throw error;
    }
    try {
      const specifier = "tsx/esm/api";
      const tsx = (await import(specifier)) as {
        tsImport?: (specifier: string, options?: { parentURL?: string }) => Promise<unknown>;
      };
      if (typeof tsx.tsImport !== "function") {
        throw new Error("tsx loader does not expose tsImport().");
      }
      loaded = await tsx.tsImport(url, { parentURL: pathToFileURL(`${process.cwd()}/`).href });
    } catch (fallbackError) {
      throw new Error(
        `Unable to load TypeScript journey '${resolved}': no TypeScript loader is available in this runtime ` +
          `(${errorMessage(fallbackError)}). Use .mjs/.js journeys or a host with TypeScript strip-types/tsx support.`,
      );
    }
  }
  return normalizeJourneyModule(loaded, resolved);
}

function defaultRunCli(
  args: string[],
  options?: { cwd?: string; timeoutMs?: number },
): Promise<VerifyJourneyRunCliResult> {
  if (!Array.isArray(args) || args.length === 0 || typeof args[0] !== "string") {
    return Promise.reject(new Error("runCli requires a non-empty command argument array."));
  }
  const [command, ...rest] = args;
  const timeoutMs = Math.max(1, Math.floor(options?.timeoutMs ?? 30_000));
  return new Promise((resolve, reject) => {
    execFile(command!, rest, { cwd: options?.cwd, timeout: timeoutMs }, (error, stdout, stderr) => {
      const exitCode = error && typeof error === "object" && "code" in error && typeof error.code === "number"
        ? error.code
        : error
          ? 1
          : 0;
      resolve({ exitCode, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

/** Executes a single journey with a bounded timeout and step timeline capture. */
export async function executeVerifyJourney(
  input: ExecuteVerifyJourneyInput,
): Promise<VerifyJourneyResult> {
  const startedAt = Date.now();
  const log = input.log ?? (() => undefined);
  const steps: VerifyJourneyStepRecord[] = [];
  const result: VerifyJourneyResult = {
    filePath: input.filePath,
    status: "failed",
    durationMs: 0,
    steps,
  };

  if (input.dryRun) {
    result.status = "skipped";
    result.durationMs = Date.now() - startedAt;
    log(`journey skipped (dry-run): ${input.filePath}`);
    return result;
  }

  let mod: VerifyJourneyModule;
  try {
    mod = await loadJourneyModule(input.filePath);
  } catch (error) {
    result.error = errorMessage(error);
    result.durationMs = Date.now() - startedAt;
    log(`journey load failed: ${result.error}`);
    return result;
  }

  result.name = mod.name;
  let stepCounter = 0;
  const ctx: VerifyJourneyContext = {
    target: input.target,
    platform: input.platform,
    ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    ...(input.appId ? { appId: input.appId } : {}),
    sessionId: input.sessionId ?? `journey-${Date.now()}`,
    artifactsDir: input.artifactsDir,
    dryRun: Boolean(input.dryRun),
    log,
    step: async (name, fn, options) => {
      const index = stepCounter;
      stepCounter += 1;
      const stepStart = Date.now();
      try {
        const value = await fn();
        if (options?.settleMs && options.settleMs > 0) await sleep(options.settleMs);
        let watchdog: VerifyStepProbeResult | undefined;
        if (options?.watchdog && input.watchdogRunner) {
          watchdog = await input.watchdogRunner({ stepIndex: index, stepName: name });
        }
        steps.push({
          index,
          name,
          status: "passed",
          durationMs: Date.now() - stepStart,
          ...(watchdog ? { watchdog } : {}),
        });
        return value;
      } catch (error) {
        steps.push({
          index,
          name,
          status: "failed",
          durationMs: Date.now() - stepStart,
          error: errorMessage(error),
        });
        throw error;
      }
    },
    assert: (condition, message) => {
      if (!condition) throw new VerifyJourneyAssertionError(message);
    },
    runCli: defaultRunCli,
  };

  const timeoutMs = Math.max(1, Math.floor(input.timeoutMs ?? mod.timeoutMs ?? DEFAULT_JOURNEY_TIMEOUT_MS));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Journey timed out after ${timeoutMs}ms.`)),
      timeoutMs,
    );
  });

  try {
    await Promise.race([Promise.resolve().then(() => mod.run(ctx)), timeout]);
    result.status = "passed";
  } catch (error) {
    result.status = "failed";
    result.error = errorMessage(error);
  } finally {
    if (timer) clearTimeout(timer);
    result.durationMs = Date.now() - startedAt;
  }
  log(`journey ${result.status}: ${input.filePath}`);
  return result;
}

/** Resolves explicit journey paths (comma-separated allowed) and suite directories. */
export function resolveJourneyInputs(
  explicitPaths: readonly string[],
  suiteDirs: readonly string[],
  cwd: string = process.cwd(),
): string[] {
  const resolved: string[] = [];
  for (const entry of explicitPaths) {
    for (const piece of entry.split(",")) {
      const trimmed = piece.trim();
      if (!trimmed) continue;
      const abs = path.resolve(cwd, trimmed);
      if (!resolved.includes(abs)) resolved.push(abs);
    }
  }
  for (const suiteDir of suiteDirs) {
    const absDir = path.resolve(cwd, suiteDir.trim());
    for (const file of discoverJourneyFiles(absDir)) {
      if (!resolved.includes(file)) resolved.push(file);
    }
  }
  return resolved;
}
