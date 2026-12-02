import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isSupportedRunnerProfile, SUPPORTED_RUNNER_PROFILES, type Platform, type RunnerProfile } from "@mobile-e2e-mcp/contracts";
import { parseCliPlatform } from "./types.js";

export interface VerifyMatrixTargetSpec {
  label: string;
  platform: Platform;
  deviceId?: string;
  appId?: string;
  runnerProfile?: RunnerProfile;
  baselinePath?: string;
  probeConfig?: string;
}

export interface VerifyMatrixConfigFile {
  targets: VerifyMatrixTargetSpec[];
}

export interface VerifyMatrixTargetSummary {
  label: string;
  platform: Platform;
  deviceId?: string;
  overallStatus: "passed" | "failed";
  durationMs: number;
  flowsPassed: number;
  flowsTotal: number;
  auditStatus: string;
  probeStatus: string;
  explorerStatus: string;
  summaryJsonRelPath: string;
  reportHtmlRelPath: string;
  failurePacketRelPath?: string;
  /** Isolated worker slot used for this target's ports and artifacts dir. */
  workerIndex?: number;
}

export interface VerifyMatrixSummary {
  enabled: boolean;
  total: number;
  passed: number;
  failed: number;
  targets: VerifyMatrixTargetSummary[];
  /** Effective concurrency used for matrix execution (1..8). */
  concurrency?: number;
}

export interface VerifyMatrixConcurrencyOptions {
  concurrency?: number;
  claimCeiling?: number;
  /** macOS targets share one WindowServer cursor, so any macOS target forces serial execution. */
  platforms?: readonly Platform[];
}

export interface VerifyMatrixPortRange {
  startPort: number;
  endPort: number;
}

const VALID_LABEL_RE = /^[A-Za-z0-9._-]+$/;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 8;
const DEFAULT_CONCURRENCY = 1;
const VALID_RUNNER_PROFILES = new Set<string>(SUPPORTED_RUNNER_PROFILES);

/** Parses `--target <label>:<platform>[:<deviceId>]`. */
export function parseInlineTargetFlag(raw: string): { target?: VerifyMatrixTargetSpec; error?: string } {
  const trimmed = raw.trim();
  const firstColon = trimmed.indexOf(":");
  if (firstColon <= 0) {
    return {
      error: `Invalid --target "${raw}". Expected "<label>:<platform>[:<deviceId>]", e.g. "ipad-mini:ios:UDID".`,
    };
  }
  const label = trimmed.slice(0, firstColon).trim();
  const rest = trimmed.slice(firstColon + 1);
  const secondColon = rest.indexOf(":");
  const platform = (secondColon >= 0 ? rest.slice(0, secondColon) : rest).trim();
  const deviceId = secondColon >= 0 ? rest.slice(secondColon + 1).trim() : undefined;

  if (!VALID_LABEL_RE.test(label)) {
    return {
      error: `Invalid target label "${label}". Expected characters [A-Za-z0-9._-].`,
    };
  }
  const parsedPlatform = parseCliPlatform(platform);
  if (!parsedPlatform) {
    return {
      error: `Invalid platform "${platform}" in --target "${raw}". Expected one of: android, ios, macos.`,
    };
  }
  if (secondColon >= 0 && !deviceId) {
    return {
      error: `Empty deviceId in --target "${raw}". Omit trailing colon or provide a deviceId.`,
    };
  }

  return {
    target: {
      label,
      platform: parsedPlatform,
      ...(deviceId ? { deviceId } : {}),
    },
  };
}

/** Loads and validates a `--matrix-config` JSON target specification file. */
export function loadMatrixConfig(configPath: string, cwd: string): VerifyMatrixConfigFile {
  const resolved = path.resolve(cwd, configPath);
  if (!existsSync(resolved)) {
    throw new Error(`Matrix config file not found: ${resolved}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(resolved, "utf-8"));
  } catch (err) {
    throw new Error(`Invalid JSON in matrix config "${resolved}": ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Matrix config "${resolved}" must be a JSON object.`);
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.targets) || obj.targets.length === 0) {
    throw new Error(`Matrix config "${resolved}" must specify a non-empty "targets" array.`);
  }

  const targets: VerifyMatrixTargetSpec[] = [];
  const seenLabels = new Set<string>();
  for (let i = 0; i < obj.targets.length; i += 1) {
    const raw = obj.targets[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Matrix entry targets[${i}] in "${resolved}" must be an object.`);
    }
    const entry = raw as Record<string, unknown>;
    const label = typeof entry.label === "string" ? entry.label.trim() : "";
    const platform = typeof entry.platform === "string" ? entry.platform.trim() : "";
    if (!label || !VALID_LABEL_RE.test(label)) {
      throw new Error(`Matrix entry targets[${i}] has invalid label "${label}".`);
    }
    if (seenLabels.has(label)) {
      throw new Error(`Duplicate target label "${label}" in "${resolved}".`);
    }
    seenLabels.add(label);
    const parsedPlatform = parseCliPlatform(platform);
    if (!parsedPlatform) {
      throw new Error(`Matrix target "${label}" has invalid platform "${platform}". Expected one of: android, ios, macos.`);
    }
    if (entry.runnerProfile !== undefined && !isSupportedRunnerProfile(entry.runnerProfile)) {
      throw new Error(`Matrix target "${label}" has invalid runnerProfile "${String(entry.runnerProfile)}".`);
    }

    targets.push({
      label,
      platform: parsedPlatform,
      ...(typeof entry.deviceId === "string" && entry.deviceId.trim().length > 0
        ? { deviceId: entry.deviceId.trim() }
        : {}),
      ...(typeof entry.appId === "string" && entry.appId.trim().length > 0
        ? { appId: entry.appId.trim() }
        : {}),
      ...(typeof entry.runnerProfile === "string"
        ? { runnerProfile: entry.runnerProfile as RunnerProfile }
        : {}),
      ...(typeof entry.baselinePath === "string" && entry.baselinePath.trim().length > 0
        ? { baselinePath: entry.baselinePath.trim() }
        : {}),
      ...(typeof entry.probeConfig === "string" && entry.probeConfig.trim().length > 0
        ? { probeConfig: entry.probeConfig.trim() }
        : {}),
    });
  }

  return { targets };
}

/** Clamps a requested concurrency to the supported `1..8` window. */
export function clampVerifyConcurrency(value: number | undefined, claimCeiling?: number): number {
  const requested = Number.isFinite(value) ? Math.floor(value as number) : DEFAULT_CONCURRENCY;
  const clamped = Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, requested));
  if (claimCeiling === undefined || !Number.isFinite(claimCeiling)) {
    return clamped;
  }
  return Math.max(MIN_CONCURRENCY, Math.min(clamped, Math.floor(claimCeiling)));
}

/**
 * Reserves a disjoint port range for one worker slot. With a fixed `stride`,
 * two workers never receive overlapping ports.
 */
export function reserveMatrixPortRange(
  workerIndex: number,
  basePort: number,
  stride: number,
): VerifyMatrixPortRange {
  if (!Number.isInteger(workerIndex) || workerIndex < 0) {
    throw new Error(`Invalid matrix workerIndex "${workerIndex}". Expected a non-negative integer.`);
  }
  if (!Number.isInteger(basePort) || basePort < 1 || basePort > 65535) {
    throw new Error(`Invalid matrix basePort "${basePort}". Expected 1..65535.`);
  }
  if (!Number.isInteger(stride) || stride < 1) {
    throw new Error(`Invalid matrix port stride "${stride}". Expected a positive integer.`);
  }
  const startPort = basePort + workerIndex * stride;
  const endPort = startPort + stride - 1;
  if (startPort > 65535 || endPort > 65535) {
    throw new Error(`Matrix port range for worker ${workerIndex} (${startPort}-${endPort}) exceeds 65535.`);
  }
  return { startPort, endPort };
}

/** Resolves an isolated artifacts/work directory for a target worker slot. */
export function resolveWorkerWorkDir(baseDir: string, targetName: string, workerIndex: number): string {
  const safeName = targetName.trim().replace(/[^A-Za-z0-9._-]+/g, "-") || "target";
  const safeIndex = Number.isInteger(workerIndex) && workerIndex >= 0 ? workerIndex : 0;
  return path.resolve(baseDir, "targets", safeName, `slot-${safeIndex}`);
}

/**
 * Runs matrix items with bounded concurrency. Results always follow the input
 * order, even when later items finish before earlier ones. Each worker gets a
 * stable isolated slot index for port/workspace allocation.
 */
export async function runConcurrentVerifyMatrix<T, R>(
  items: readonly T[],
  workerFn: (item: T, itemIndex: number, workerIndex: number) => Promise<R>,
  options: VerifyMatrixConcurrencyOptions = {},
): Promise<R[]> {
  if (items.length === 0) return [];
  const hasMacosTarget = options.platforms?.includes("macos") === true;
  const effectiveWorkers = hasMacosTarget
    ? 1
    : Math.min(
        clampVerifyConcurrency(options.concurrency, options.claimCeiling),
        items.length,
      );
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const worker = async (workerIndex: number): Promise<void> => {
    for (;;) {
      const itemIndex = nextIndex;
      nextIndex += 1;
      if (itemIndex >= items.length) break;
      results[itemIndex] = await workerFn(items[itemIndex]!, itemIndex, workerIndex);
    }
  };

  await Promise.all(Array.from({ length: effectiveWorkers }, (_, index) => worker(index)));
  return results;
}
