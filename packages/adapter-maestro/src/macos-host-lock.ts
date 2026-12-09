import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Single-host macOS lock for unattended desktop E2E runs. The lock is a
 * JSON file created with exclusive-write semantics inside a lock directory;
 * contention is resolved by failing fast, waiting (bounded), or reclaiming
 * a stale lock whose owner pid is dead or older than `staleAfterMs`.
 */

export interface MacHostLockStatus {
  locked: boolean;
  lockDir: string;
  lockPath: string;
  pid?: number;
  token?: string;
  acquiredAt?: string;
  stale: boolean;
}

export interface MacHostLockHandle {
  lockDir: string;
  lockPath: string;
  token: string;
  pid: number;
  acquiredAt: string;
  release(): Promise<boolean>;
}

export interface AcquireMacHostLockOptions {
  lockDir?: string;
  staleAfterMs?: number;
  timeoutMs?: number;
}

const LOCK_FILE_NAME = ".macos-host.lock";
const DEFAULT_STALE_AFTER_MS = 30 * 60 * 1000;

export function defaultMacHostLockDir(): string {
  return path.join(os.tmpdir(), "mobile-e2e-mcp-host-locks");
}

interface LockRecord {
  pid: number;
  token: string;
  acquiredAt: string;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === "EPERM";
  }
}

async function readLockRecord(lockPath: string): Promise<LockRecord | undefined> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf8")) as Partial<LockRecord>;
    if (
      typeof parsed.pid === "number" &&
      typeof parsed.token === "string" &&
      typeof parsed.acquiredAt === "string"
    ) {
      return parsed as LockRecord;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isStale(record: LockRecord, staleAfterMs: number): boolean {
  if (!isPidAlive(record.pid)) {
    return true;
  }
  const acquiredMs = Date.parse(record.acquiredAt);
  return Number.isFinite(acquiredMs) && Date.now() - acquiredMs > staleAfterMs;
}

/** Inspect the current macOS host lock without mutating it. */
export async function inspectMacHostLock(
  lockDir: string = defaultMacHostLockDir(),
  options: { staleAfterMs?: number } = {},
): Promise<MacHostLockStatus> {
  const lockPath = path.join(lockDir, LOCK_FILE_NAME);
  const record = await readLockRecord(lockPath);
  if (!record) {
    return { locked: false, lockDir, lockPath, stale: false };
  }
  return {
    locked: true,
    lockDir,
    lockPath,
    pid: record.pid,
    token: record.token,
    acquiredAt: record.acquiredAt,
    stale: isStale(record, options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS),
  };
}

async function tryCreateLock(
  lockDir: string,
  lockPath: string,
): Promise<MacHostLockHandle | undefined> {
  const record: LockRecord = {
    pid: process.pid,
    token: randomUUID(),
    acquiredAt: new Date().toISOString(),
  };
  try {
    await writeFile(lockPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", flag: "wx" });
  } catch {
    return undefined;
  }
  const handle: MacHostLockHandle = {
    lockDir,
    lockPath,
    token: record.token,
    pid: record.pid,
    acquiredAt: record.acquiredAt,
    release: () => releaseMacHostLock(handle),
  };
  return handle;
}

/**
 * Acquire the macOS host lock. Fails fast when held (unless `timeoutMs > 0`,
 * in which case it polls until the deadline). Stale locks (dead pid or
 * older than `staleAfterMs`) are reclaimed.
 */
export async function acquireMacHostLock(
  options: AcquireMacHostLockOptions = {},
): Promise<MacHostLockHandle> {
  const lockDir = options.lockDir ?? defaultMacHostLockDir();
  const lockPath = path.join(lockDir, LOCK_FILE_NAME);
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const deadline = Date.now() + Math.max(0, options.timeoutMs ?? 0);
  await mkdir(lockDir, { recursive: true });

  for (;;) {
    const created = await tryCreateLock(lockDir, lockPath);
    if (created) {
      return created;
    }
    const status = await inspectMacHostLock(lockDir, { staleAfterMs });
    if (!status.locked) {
      continue;
    }
    if (status.stale) {
      await rm(lockPath, { force: true });
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `macOS host lock is held by pid ${status.pid ?? "unknown"} (acquired ${status.acquiredAt ?? "unknown"}); refusing concurrent desktop run.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Release a lock only when the handle token still owns it. */
export async function releaseMacHostLock(handle: MacHostLockHandle): Promise<boolean> {
  const record = await readLockRecord(handle.lockPath);
  if (!record || record.token !== handle.token) {
    return false;
  }
  await rm(handle.lockPath, { force: true });
  return true;
}

/** Run `fn` while holding the macOS host lock; always releases afterwards. */
export async function withMacHostLock<T>(
  fn: (handle: MacHostLockHandle) => Promise<T>,
  options: AcquireMacHostLockOptions = {},
): Promise<T> {
  const handle = await acquireMacHostLock(options);
  try {
    return await fn(handle);
  } finally {
    await releaseMacHostLock(handle);
  }
}
