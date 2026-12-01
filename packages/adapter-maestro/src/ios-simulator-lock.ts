import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DeviceInfo } from "@mobile-e2e-mcp/contracts";
import { executeRunnerWithTestHooks as executeRunner, hasExecuteRunnerTestOverride } from "./runtime-shared.js";

export const DEFAULT_IOS_SIMULATOR_LOCK_PREFIX = "mobile-e2e-sim-";
export const EXTERNAL_IOS_SIMULATOR_LOCK_PREFIXES_ENV = "M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES";
export const EXTERNAL_IOS_SIMULATOR_LOCK_PREFIXES: readonly string[] = [];

/**
 * Resolves external simulator lock prefixes from explicit options or `M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES`
 * (comma-separated) plus any configured `EXTERNAL_IOS_SIMULATOR_LOCK_PREFIXES`.
 */
export function resolveExternalSimulatorLockPrefixes(
  options?: Pick<SimulatorLockOptions, "additionalLockPrefixes">,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (options?.additionalLockPrefixes !== undefined) {
    return Array.from(
      new Set(options.additionalLockPrefixes.map((prefix) => prefix.trim()).filter((prefix) => prefix.length > 0)),
    );
  }
  const fromEnv = (env[EXTERNAL_IOS_SIMULATOR_LOCK_PREFIXES_ENV] ?? "")
    .split(",")
    .map((prefix) => prefix.trim())
    .filter((prefix) => prefix.length > 0);
  return Array.from(new Set([...EXTERNAL_IOS_SIMULATOR_LOCK_PREFIXES, ...fromEnv]));
}
const DEFAULT_LOCK_TIMEOUT_MS = 120_000;
const DEFAULT_LOCK_POLL_INTERVAL_MS = 500;
const ORPHAN_LOCK_MAX_AGE_MS = 5_000;

export type IosSimulatorDeviceFamily = "ipad" | "ipad-mini" | "iphone" | "duo" | "any";
export type IosSelectableDevice = DeviceInfo & { runtime?: string; osVersion?: string };

export interface RemoveIosAppSandboxPathParams {
  udid: string;
  bundleId: string;
  relativePath: string;
  repoRoot?: string;
  containerPathOverride?: string;
}

export interface RemoveIosAppSandboxPathResult {
  removed: boolean;
  targetPath?: string;
  reason?: string;
}

export interface SimulatorLockStatus {
  udid: string;
  busy: boolean;
  source?: "lockfile" | "xcodebuild";
  pid?: number;
  lockDir?: string;
  reason?: string;
  staleLockCleaned?: boolean;
}

export interface SimulatorLockHandle {
  udid: string;
  lockDir: string;
  pid: number;
  reason?: string;
  release: () => Promise<void>;
}

export interface SimulatorLockOptions {
  lockRootDir?: string;
  additionalLockPrefixes?: string[];
  deviceName?: string;
  reason?: string;
  holder?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  psOutputOverride?: string;
  isPidAlive?: (pid: number) => boolean;
  skipProcessScan?: boolean;
  repoRoot?: string;
}

interface SimulatorLockMetadata {
  pid?: number;
  udid?: string;
  reason?: string;
  holder?: string;
  acquiredAt?: string;
}

function resolveLockRootDir(options?: Pick<SimulatorLockOptions, "lockRootDir">): string {
  const configured = options?.lockRootDir?.trim() || process.env.M2E_SIMULATOR_LOCK_DIR?.trim();
  return configured && configured.length > 0 ? configured : "/tmp";
}

function buildOwnedLockDirPath(udid: string, lockRootDir: string): string {
  const sanitized = udid.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(lockRootDir, `${DEFAULT_IOS_SIMULATOR_LOCK_PREFIX}${sanitized}.lock`);
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

async function readLockPid(lockDir: string): Promise<number | undefined> {
  try {
    const raw = await readFile(path.join(lockDir, "pid"), "utf8");
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function readLockMetadata(lockDir: string): Promise<SimulatorLockMetadata | undefined> {
  try {
    const raw = await readFile(path.join(lockDir, "meta.json"), "utf8");
    const parsed = JSON.parse(raw) as SimulatorLockMetadata;
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function detectXcodebuildBusyProcess(
  psOutput: string,
  udid: string,
  deviceName?: string,
): { pid?: number; reason: string } | undefined {
  const lines = psOutput.split(/\r?\n/);
  const escapedUdid = udid.trim();
  const trimmedName = deviceName?.trim();
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !line.includes("xcodebuild")) {
      continue;
    }
    const match = /^(\d+)\s+(.+)$/.exec(line);
    if (!match) {
      continue;
    }
    const pid = Number.parseInt(match[1] ?? "", 10);
    const command = match[2] ?? "";
    if (!/\bxcodebuild\b/.test(command)) {
      continue;
    }
    if (escapedUdid && (command.includes(`id=${escapedUdid}`) || command.includes(escapedUdid))) {
      return {
        pid: Number.isInteger(pid) && pid > 0 ? pid : undefined,
        reason: `Active xcodebuild process targeting simulator ${escapedUdid}`,
      };
    }
    if (trimmedName && command.includes(`name=${trimmedName}`)) {
      return {
        pid: Number.isInteger(pid) && pid > 0 ? pid : undefined,
        reason: `Active xcodebuild process targeting simulator '${trimmedName}'`,
      };
    }
  }
  return undefined;
}

async function readProcessTable(options?: SimulatorLockOptions): Promise<string> {
  if (typeof options?.psOutputOverride === "string") {
    return options.psOutputOverride;
  }
  if (options?.skipProcessScan || hasExecuteRunnerTestOverride()) {
    return "";
  }
  try {
    const result = await executeRunner(
      ["ps", "-ww", "-eo", "pid,command"],
      options?.repoRoot ?? process.cwd(),
      process.env,
      { timeoutMs: 2_500 },
    );
    return result.exitCode === 0 ? result.stdout : "";
  } catch {
    return "";
  }
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error("Aborted while waiting for iOS simulator lock.");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(new Error("Aborted while waiting for iOS simulator lock."));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Inspect whether an iOS simulator is currently locked via advisory lockfiles
 * (`mobile-e2e-sim-<udid>.lock`, or external lock prefixes configured via
 * `additionalLockPrefixes` / `M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES`) or an active `xcodebuild` command.
 */
export async function inspectSimulatorLock(
  udid: string,
  options?: SimulatorLockOptions,
): Promise<SimulatorLockStatus> {
  const lockRootDir = resolveLockRootDir(options);
  const checkAlive = options?.isPidAlive ?? defaultIsPidAlive;
  const sanitized = udid.replace(/[^a-zA-Z0-9._-]/g, "_");
  const prefixes = [
    DEFAULT_IOS_SIMULATOR_LOCK_PREFIX,
    ...resolveExternalSimulatorLockPrefixes(options),
  ];

  let staleLockCleaned = false;
  for (const prefix of prefixes) {
    const lockDir = path.join(lockRootDir, `${prefix}${sanitized}.lock`);
    let exists = false;
    try {
      const dirStat = await stat(lockDir);
      exists = dirStat.isDirectory();
    } catch {
      exists = false;
    }
    if (!exists) {
      continue;
    }

    const pid = await readLockPid(lockDir);
    const meta = await readLockMetadata(lockDir);
    if (pid !== undefined && checkAlive(pid)) {
      const reason = meta?.reason
        ? `${meta.reason} (pid ${pid})`
        : prefix === DEFAULT_IOS_SIMULATOR_LOCK_PREFIX
          ? `Held by mobile-e2e-mcp lock (pid ${pid})`
          : `Held by external lock ${prefix}${sanitized}.lock (pid ${pid})`;
      return {
        udid,
        busy: true,
        source: "lockfile",
        pid,
        lockDir,
        reason,
      };
    }

    if (prefix === DEFAULT_IOS_SIMULATOR_LOCK_PREFIX) {
      const dirStat = await stat(lockDir).catch(() => undefined);
      const isOrphanTooOld =
        pid === undefined && dirStat ? Date.now() - dirStat.mtimeMs > ORPHAN_LOCK_MAX_AGE_MS : false;
      if (pid !== undefined || isOrphanTooOld) {
        await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
        staleLockCleaned = true;
      }
    }
  }

  const psOutput = await readProcessTable(options);
  const xcodebuildMatch = detectXcodebuildBusyProcess(psOutput, udid, options?.deviceName);
  if (xcodebuildMatch) {
    return {
      udid,
      busy: true,
      source: "xcodebuild",
      pid: xcodebuildMatch.pid,
      reason: xcodebuildMatch.reason,
      ...(staleLockCleaned ? { staleLockCleaned: true } : {}),
    };
  }

  return {
    udid,
    busy: false,
    ...(staleLockCleaned ? { staleLockCleaned: true } : {}),
  };
}

/**
 * Acquire an exclusive advisory lock for an iOS simulator UDID, waiting up to `timeoutMs`
 * for active `xcodebuild` builds or live lock holders (including configured external simulator locks).
 */
export async function acquireSimulatorLock(
  udid: string,
  options?: SimulatorLockOptions,
): Promise<SimulatorLockHandle> {
  const lockRootDir = resolveLockRootDir(options);
  const lockDir = buildOwnedLockDirPath(udid, lockRootDir);
  const timeoutMs = Math.max(100, options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS);
  const pollIntervalMs = Math.max(25, options?.pollIntervalMs ?? DEFAULT_LOCK_POLL_INTERVAL_MS);
  const startedAt = Date.now();
  const pid = process.pid;

  await mkdir(lockRootDir, { recursive: true });

  while (true) {
    if (options?.signal?.aborted) {
      throw new Error(`Aborted before acquiring lock for iOS simulator ${udid}.`);
    }

    const status = await inspectSimulatorLock(udid, options);
    if (!status.busy) {
      try {
        await mkdir(lockDir, { recursive: false });
        const meta: SimulatorLockMetadata = {
          pid,
          udid,
          reason: options?.reason ?? "mobile-e2e-mcp simulator session",
          holder: options?.holder ?? "mobile-e2e-mcp",
          acquiredAt: new Date().toISOString(),
        };
        await writeFile(path.join(lockDir, "pid"), `${pid}\n`, "utf8");
        await writeFile(path.join(lockDir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
        return {
          udid,
          lockDir,
          pid,
          reason: meta.reason,
          release: async () => {
            await releaseOwnedLockDir(lockDir, pid);
          },
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code !== "EEXIST") {
          throw err;
        }
      }
    }

    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= timeoutMs) {
      const detail = status.reason ?? `Timed out waiting for ${lockDir}`;
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for iOS simulator lock on ${udid}: ${detail}`,
      );
    }

    await sleepWithAbort(Math.min(pollIntervalMs, timeoutMs - elapsedMs), options?.signal);
  }
}

async function releaseOwnedLockDir(lockDir: string, expectedPid: number): Promise<void> {
  const currentPid = await readLockPid(lockDir);
  if (currentPid !== undefined && currentPid !== expectedPid) {
    return;
  }
  await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
}

/** Release a previously acquired simulator lock handle (or lock dir owned by current/given PID). */
export async function releaseSimulatorLock(
  handleOrUdid: SimulatorLockHandle | string,
  options?: { lockRootDir?: string; ownerPid?: number },
): Promise<void> {
  if (typeof handleOrUdid !== "string") {
    await handleOrUdid.release();
    return;
  }
  const lockRootDir = resolveLockRootDir(options);
  const lockDir = buildOwnedLockDirPath(handleOrUdid, lockRootDir);
  await releaseOwnedLockDir(lockDir, options?.ownerPid ?? process.pid);
}

/**
 * Execute an operation while holding an exclusive advisory simulator lock,
 * ensuring release in `finally` and on SIGINT/SIGTERM interrupts.
 */
export async function withSimulatorLock<T>(
  udid: string,
  fn: (handle: SimulatorLockHandle) => Promise<T>,
  options?: SimulatorLockOptions,
): Promise<T> {
  const handle = await acquireSimulatorLock(udid, options);
  let released = false;
  const safeRelease = async () => {
    if (released) {
      return;
    }
    released = true;
    await handle.release();
  };
  const onSignal = () => {
    void safeRelease();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    return await fn(handle);
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await safeRelease();
  }
}

/** Annotate iOS simulator `DeviceInfo` entries with current `busy` and `lockReason` status. */
export async function annotateIosSimulatorLocks(
  devices: DeviceInfo[],
  options?: SimulatorLockOptions,
): Promise<DeviceInfo[]> {
  return Promise.all(
    devices.map(async (device) => {
      if (device.platform !== "ios") {
        return device;
      }
      const status = await inspectSimulatorLock(device.id, {
        ...options,
        deviceName: device.name,
      });
      if (!status.busy) {
        return device;
      }
      return {
        ...device,
        busy: true,
        lockReason: status.reason ?? `Locked (${status.source ?? "lockfile"})`,
      };
    }),
  );
}

const POSIX_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = (i << 24) >>> 0;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 0x80000000) !== 0 ? (((c << 1) ^ 0x04c11db7) >>> 0) : ((c << 1) >>> 0);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** Computes standard POSIX 1003.2 `cksum` CRC-32 matching `/usr/bin/cksum`. */
export function posixCksum(input: string): number {
  const buf = Buffer.from(String(input), "utf8");
  let crc = 0;
  for (let i = 0; i < buf.length; i += 1) {
    crc = ((crc << 8) ^ POSIX_CRC32_TABLE[((crc >>> 24) ^ buf[i]!) & 0xff]!) >>> 0;
  }
  let len = buf.length;
  while (len > 0) {
    crc = ((crc << 8) ^ POSIX_CRC32_TABLE[((crc >>> 24) ^ (len & 0xff)) & 0xff]!) >>> 0;
    len >>>= 8;
  }
  return (~crc) >>> 0;
}

/**
 * Resolves a deterministic worktree-isolated simulator slot name (for example `M2E-UT-M` or `M2E-UT-1..5`)
 * from a repository/worktree root directory name or POSIX cksum hash fallback.
 */
export function resolveWorktreeSimulatorSlot(
  repoRoot: string = process.cwd(),
  options?: { prefix?: string; mainName?: string; slotCount?: number },
): string {
  const prefix = options?.prefix ?? "M2E-UT-";
  const slotCount = Math.max(1, Math.floor(options?.slotCount ?? 5));
  const resolved = path.resolve(repoRoot);
  const bname = path.basename(resolved);
  if (options?.mainName && bname === options.mainName) {
    return `${prefix}M`;
  }
  if (/[-_.](?:worktree|wt)1?$/i.test(bname) || /[-_.](?:worktree|wt)[-_.]1$/i.test(bname)) {
    return `${prefix}1`;
  }
  const match = bname.match(/[-_.](?:worktree|wt)[-_.]?(\d+)$/i);
  if (match) {
    const slotNum = Number(match[1]);
    if (Number.isInteger(slotNum) && slotNum >= 2 && slotNum <= slotCount) {
      return `${prefix}${slotNum}`;
    }
  }
  const slot = (posixCksum(resolved) % slotCount) + 1;
  return `${prefix}${slot}`;
}

/** Compares two iOS runtime/version strings descending (`iOS 18.4` before `iOS 17.5`). */
export function compareIosRuntimeDesc(a?: string, b?: string): number {
  const parseParts = (val?: string): number[] => {
    if (!val || typeof val !== "string") return [];
    return [...val.matchAll(/\d+/g)].map((m) => Number(m[0])).filter(Number.isFinite);
  };
  const aParts = parseParts(a);
  const bParts = parseParts(b);
  const maxLen = Math.max(aParts.length, bParts.length);
  for (let i = 0; i < maxLen; i += 1) {
    const diff = (bParts[i] ?? 0) - (aParts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Matches a simulator device name against a logical device family (`ipad`, `ipad-mini`, `iphone`, `duo`, `any`). */
export function matchesIosDeviceFamily(
  deviceName: string | undefined,
  family: IosSimulatorDeviceFamily,
  slotPrefix?: string,
): boolean {
  if (family === "any") return true;
  const name = (deviceName ?? "").trim();
  if (!name) return false;
  const escapedPrefix = slotPrefix ? slotPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : undefined;
  if (family === "ipad-mini") {
    if (/ipad\s*mini/i.test(name)) return true;
    return escapedPrefix ? new RegExp(`^${escapedPrefix}mini$`, "i").test(name) : false;
  }
  if (family === "ipad") {
    if (/^ipad/i.test(name) && !/ipad\s*mini/i.test(name)) return true;
    return escapedPrefix ? new RegExp(`^${escapedPrefix}(?:M|\\d+)$`, "i").test(name) : false;
  }
  if (family === "duo") {
    return /duo/i.test(name);
  }
  if (family === "iphone") {
    return /^iphone/i.test(name) && !/duo/i.test(name);
  }
  return false;
}

async function defaultIsIosAppInstalled(udid: string, bundleId: string, repoRoot?: string): Promise<boolean> {
  try {
    const result = await executeRunner(
      ["xcrun", "simctl", "get_app_container", udid, bundleId],
      repoRoot ?? process.cwd(),
      process.env,
      { timeoutMs: 4_000 },
    );
    return result.exitCode === 0 && result.stdout.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Removes a relative path inside an iOS simulator app's data container (`simctl get_app_container ... data`),
 * validating against empty paths, absolute paths, and `..` directory traversal.
 */
export async function removeIosAppSandboxPath(
  params: RemoveIosAppSandboxPathParams,
): Promise<RemoveIosAppSandboxPathResult> {
  const rel = String(params.relativePath ?? "").trim();
  if (
    !rel ||
    rel.startsWith("/") ||
    rel.startsWith("\\") ||
    /^[A-Za-z]:/.test(rel) ||
    rel.split(/[\\/]+/).some((seg) => seg === "..")
  ) {
    return { removed: false, reason: "invalid_relative_path" };
  }

  let containerRoot = params.containerPathOverride?.trim();
  if (!containerRoot) {
    try {
      const result = await executeRunner(
        ["xcrun", "simctl", "get_app_container", params.udid, params.bundleId, "data"],
        params.repoRoot ?? process.cwd(),
        process.env,
        { timeoutMs: 5_000 },
      );
      if (result.exitCode !== 0 || !result.stdout.trim()) {
        return { removed: false, reason: "missing_container" };
      }
      containerRoot = result.stdout.trim();
    } catch (err) {
      return { removed: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  const resolvedContainer = path.resolve(containerRoot);
  const resolvedTarget = path.resolve(resolvedContainer, rel);
  if (
    resolvedTarget === resolvedContainer ||
    !resolvedTarget.startsWith(`${resolvedContainer}${path.sep}`)
  ) {
    return { removed: false, reason: "invalid_relative_path" };
  }
  if (!existsSync(resolvedTarget)) {
    return { removed: false, targetPath: resolvedTarget, reason: "not_found" };
  }
  try {
    await rm(resolvedTarget, { recursive: true, force: true });
    return { removed: true, targetPath: resolvedTarget };
  } catch (err) {
    return { removed: false, targetPath: resolvedTarget, reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Pick the highest-priority unlocked iOS simulator from a discovered device list:
 * 1) non-busy device matching preferred ID/name/worktree slot
 * 2) non-busy booted device
 * 3) app-installed / preferred runtime / newest runtime descending
 */
export async function selectUnlockedIosSimulator(
  devices: IosSelectableDevice[],
  options?: SimulatorLockOptions & {
    preferredIds?: string[];
    preferredNames?: string[];
    deviceFamily?: IosSimulatorDeviceFamily;
    namePattern?: RegExp | string;
    preferredRuntime?: string;
    installedBundleId?: string;
    isAppInstalledFn?: (udid: string, bundleId: string) => Promise<boolean>;
    worktreeSlotPrefix?: string;
    worktreeMainName?: string;
  },
): Promise<{
  selected?: IosSelectableDevice;
  checked: Array<{ device: IosSelectableDevice; lock: SimulatorLockStatus }>;
  skippedLockedCount: number;
  resolvedWorktreeSlot?: string;
}> {
  const iosCandidates = devices.filter((device) => device.platform === "ios" && device.available);
  const checked = await Promise.all(
    iosCandidates.map(async (device) => ({
      device,
      lock: await inspectSimulatorLock(device.id, {
        ...options,
        deviceName: device.name,
      }),
    })),
  );
  const unlockedAll = checked.filter((entry) => !entry.lock.busy);
  const skippedLockedCount = checked.length - unlockedAll.length;

  const resolvedWorktreeSlot = options?.worktreeSlotPrefix
    ? resolveWorktreeSimulatorSlot(options.repoRoot ?? process.cwd(), {
        prefix: options.worktreeSlotPrefix,
        mainName: options.worktreeMainName,
      })
    : undefined;

  const nameRegex = options?.namePattern
    ? options.namePattern instanceof RegExp
      ? options.namePattern
      : new RegExp(options.namePattern, "i")
    : undefined;

  const filtered = unlockedAll.filter(({ device }) => {
    if (options?.deviceFamily && !matchesIosDeviceFamily(device.name, options.deviceFamily, options.worktreeSlotPrefix)) {
      return false;
    }
    if (nameRegex && !nameRegex.test(device.name ?? "")) {
      return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    return {
      selected: undefined,
      checked,
      skippedLockedCount,
      ...(resolvedWorktreeSlot ? { resolvedWorktreeSlot } : {}),
    };
  }

  const preferredIds = new Set((options?.preferredIds ?? []).map((id) => id.trim()).filter(Boolean));
  const preferredNames = new Set((options?.preferredNames ?? []).map((name) => name.trim()).filter(Boolean));
  if (resolvedWorktreeSlot) {
    preferredNames.add(resolvedWorktreeSlot);
  }

  const installedMap = new Map<string, boolean>();
  if (options?.installedBundleId) {
    const checkInstalled =
      options.isAppInstalledFn ??
      ((udid: string, bundleId: string) => defaultIsIosAppInstalled(udid, bundleId, options.repoRoot));
    await Promise.all(
      filtered.map(async ({ device }) => {
        installedMap.set(device.id, await checkInstalled(device.id, options.installedBundleId!));
      }),
    );
  }

  const ranked = [...filtered].sort((a, b) => {
    const aPreferred =
      (preferredIds.has(a.device.id) || (a.device.name !== undefined && preferredNames.has(a.device.name))) ? 1 : 0;
    const bPreferred =
      (preferredIds.has(b.device.id) || (b.device.name !== undefined && preferredNames.has(b.device.name))) ? 1 : 0;
    if (aPreferred !== bPreferred) return bPreferred - aPreferred;

    const aBooted = a.device.state === "Booted" ? 1 : 0;
    const bBooted = b.device.state === "Booted" ? 1 : 0;
    if (aBooted !== bBooted) return bBooted - aBooted;

    if (options?.installedBundleId) {
      const aInst = installedMap.get(a.device.id) ? 1 : 0;
      const bInst = installedMap.get(b.device.id) ? 1 : 0;
      if (aInst !== bInst) return bInst - aInst;
    }

    if (options?.preferredRuntime) {
      const targetRt = options.preferredRuntime.toLowerCase();
      const aMatch = (a.device.runtime ?? a.device.osVersion ?? "").toLowerCase().includes(targetRt) ? 1 : 0;
      const bMatch = (b.device.runtime ?? b.device.osVersion ?? "").toLowerCase().includes(targetRt) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }

    const rtDiff = compareIosRuntimeDesc(a.device.runtime ?? a.device.osVersion, b.device.runtime ?? b.device.osVersion);
    if (rtDiff !== 0) return rtDiff;

    return (a.device.name ?? a.device.id).localeCompare(b.device.name ?? b.device.id);
  });

  return {
    selected: ranked[0]?.device,
    checked,
    skippedLockedCount,
    ...(resolvedWorktreeSlot ? { resolvedWorktreeSlot } : {}),
  };
}
