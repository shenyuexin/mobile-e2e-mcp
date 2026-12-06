import path from "node:path";
import type { Platform } from "@mobile-e2e-mcp/contracts";
import { buildDeviceLeaseRecordRelativePath, type DeviceLease, listLeases, loadLeaseByDevice, persistLease, removeLease } from "./device-lease-store.js";
import { assertSafePathSegment, withLockDirectory } from "./fs-utils.js";
import { coreEvidencePaths } from "./output-paths.js";
import { loadSessionRecord } from "./session-record-store.js";

export interface AcquireLeaseInput {
  sessionId: string;
  platform: Platform;
  deviceId: string;
}

export interface ReleaseLeaseInput {
  sessionId: string;
  platform: Platform;
  deviceId: string;
}

export type AcquireLeaseResult =
  | { acquired: true; lease: DeviceLease; relativePath: string }
  | { acquired: false; reason: "busy" | "unavailable"; lease?: DeviceLease };

export interface ReleaseLeaseResult {
  released: boolean;
  relativePath: string;
  reason?: "not_found" | "owned_by_another";
}

export interface MarkLeaseResult {
  updated: boolean;
  lease?: DeviceLease;
}

export interface RecoverStaleLeasesResult {
  recovered: DeviceLease[];
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildLeaseLockDirectory(repoRoot: string, platform: Platform, deviceId: string): string {
  assertSafePathSegment(platform, "platform for lease lock");
  assertSafePathSegment(deviceId, "deviceId for lease lock");
  return path.resolve(repoRoot, coreEvidencePaths.leases(), ".locks", `${platform}-${deviceId}.lock`);
}

function buildMacosDesktopHostLockDirectory(repoRoot: string): string {
  return path.resolve(repoRoot, coreEvidencePaths.leases(), ".locks", "__host__macos_desktop.lock");
}

async function withDeviceLeaseLock<T>(repoRoot: string, platform: Platform, deviceId: string, task: () => Promise<T>): Promise<T> {
  const lockPath = buildLeaseLockDirectory(repoRoot, platform, deviceId);
  const { value } = await withLockDirectory(lockPath, `device lease lock for ${platform}/${deviceId}`, task, { maxAttempts: 50, pollMs: 10 });
  return value;
}

/**
 * All macOS sessions share one WindowServer cursor and frontmost focus, so a
 * lease on any macOS deviceId must conflict with every other macOS session.
 * Sessions whose record is missing or closed are released as stale leases.
 *
 * Uses a host-level lock directory in a distinct namespace from per-device locks
 * so no deviceId (including synthetic IDs) can self-deadlock with it.
 */
async function findActiveMacosDesktopLease(
  repoRoot: string,
  sessionId: string,
): Promise<DeviceLease | undefined> {
  for (const lease of await listLeases(repoRoot)) {
    if (lease.platform !== "macos" || lease.sessionId === sessionId) {
      continue;
    }
    const session = await loadSessionRecord(repoRoot, lease.sessionId);
    if (!session || session.closed) {
      await removeLease(repoRoot, lease.platform, lease.deviceId);
      continue;
    }
    return lease;
  }
  return undefined;
}

export async function acquireLease(repoRoot: string, input: AcquireLeaseInput): Promise<AcquireLeaseResult> {
  const acquireDeviceLease = (): Promise<AcquireLeaseResult> => withDeviceLeaseLock(repoRoot, input.platform, input.deviceId, async () => {
    const existing = await loadLeaseByDevice(repoRoot, input.platform, input.deviceId);
    if (existing && existing.sessionId !== input.sessionId) {
      const existingSession = await loadSessionRecord(repoRoot, existing.sessionId);
      if (!existingSession || existingSession.closed) {
        await removeLease(repoRoot, input.platform, input.deviceId);
      } else {
        return {
          acquired: false,
          reason: "busy",
          lease: existing,
        };
      }
    }

    const current = await loadLeaseByDevice(repoRoot, input.platform, input.deviceId);
    if (current && current.sessionId !== input.sessionId) {
      return {
        acquired: false,
        reason: "busy",
        lease: current,
      };
    }

    const timestamp = nowIso();
    const lease: DeviceLease = current
      ? {
        ...current,
        state: "leased",
        heartbeatAt: timestamp,
        ownerPid: process.pid,
      }
      : {
        leaseId: `${input.sessionId}-${Date.now()}`,
        sessionId: input.sessionId,
        platform: input.platform,
        deviceId: input.deviceId,
        state: "leased",
        ownerPid: process.pid,
        acquiredAt: timestamp,
        heartbeatAt: timestamp,
      };

    const relativePath = await persistLease(repoRoot, lease);
    return {
      acquired: true,
      lease,
      relativePath,
    };
  });

  if (input.platform !== "macos") {
    return acquireDeviceLease();
  }
  const { value } = await withLockDirectory(
    buildMacosDesktopHostLockDirectory(repoRoot),
    "macOS desktop host lease lock",
    async () => {
      const existingMacosLease = await findActiveMacosDesktopLease(repoRoot, input.sessionId);
      if (existingMacosLease) {
        return { acquired: false, reason: "busy", lease: existingMacosLease } as AcquireLeaseResult;
      }
      return acquireDeviceLease();
    },
    { maxAttempts: 50, pollMs: 10 },
  );
  return value;
}

export async function releaseLease(repoRoot: string, input: ReleaseLeaseInput): Promise<ReleaseLeaseResult> {
  return withDeviceLeaseLock(repoRoot, input.platform, input.deviceId, async () => {
    const existing = await loadLeaseByDevice(repoRoot, input.platform, input.deviceId);
    if (!existing) {
      const removed = await removeLease(repoRoot, input.platform, input.deviceId);
      return {
        released: false,
        reason: "not_found",
        relativePath: removed.relativePath,
      };
    }

    if (existing.sessionId !== input.sessionId) {
      return {
        released: false,
        reason: "owned_by_another",
        relativePath: buildDeviceLeaseRecordRelativePath(input.platform, input.deviceId),
      };
    }

    const removed = await removeLease(repoRoot, input.platform, input.deviceId);
    return {
      released: removed.removed,
      reason: removed.removed ? undefined : "not_found",
      relativePath: removed.relativePath,
    };
  });
}

async function updateLeaseState(
  repoRoot: string,
  input: { sessionId: string; platform: Platform; deviceId: string; state: DeviceLease["state"] },
): Promise<MarkLeaseResult> {
  return withDeviceLeaseLock(repoRoot, input.platform, input.deviceId, async () => {
    const existing = await loadLeaseByDevice(repoRoot, input.platform, input.deviceId);
    if (!existing || existing.sessionId !== input.sessionId) {
      return { updated: false };
    }

    const nextLease: DeviceLease = {
      ...existing,
      state: input.state,
      heartbeatAt: nowIso(),
      ownerPid: process.pid,
    };
    await persistLease(repoRoot, nextLease);
    return {
      updated: true,
      lease: nextLease,
    };
  });
}

export async function markBusy(
  repoRoot: string,
  input: { sessionId: string; platform: Platform; deviceId: string },
): Promise<MarkLeaseResult> {
  return updateLeaseState(repoRoot, { ...input, state: "busy" });
}

export async function markIdle(
  repoRoot: string,
  input: { sessionId: string; platform: Platform; deviceId: string },
): Promise<MarkLeaseResult> {
  return updateLeaseState(repoRoot, { ...input, state: "leased" });
}

export async function refreshHeartbeat(
  repoRoot: string,
  input: { sessionId: string; platform: Platform; deviceId: string },
): Promise<MarkLeaseResult> {
  return withDeviceLeaseLock(repoRoot, input.platform, input.deviceId, async () => {
    const existing = await loadLeaseByDevice(repoRoot, input.platform, input.deviceId);
    if (!existing || existing.sessionId !== input.sessionId) {
      return { updated: false };
    }
    const nextLease: DeviceLease = {
      ...existing,
      heartbeatAt: nowIso(),
      ownerPid: process.pid,
    };
    await persistLease(repoRoot, nextLease);
    return {
      updated: true,
      lease: nextLease,
    };
  });
}

export async function recoverStaleLeases(repoRoot: string, staleAfterMs: number): Promise<RecoverStaleLeasesResult> {
  const now = Date.now();
  const recovered: DeviceLease[] = [];
  const leases = await listLeases(repoRoot);
  for (const lease of leases) {
    const heartbeatAt = Date.parse(lease.heartbeatAt);
    if (!Number.isNaN(heartbeatAt) && now - heartbeatAt <= staleAfterMs) {
      continue;
    }

    await withDeviceLeaseLock(repoRoot, lease.platform, lease.deviceId, async () => {
      const current = await loadLeaseByDevice(repoRoot, lease.platform, lease.deviceId);
      if (!current) {
        return;
      }
      const currentHeartbeat = Date.parse(current.heartbeatAt);
      if (!Number.isNaN(currentHeartbeat) && now - currentHeartbeat <= staleAfterMs) {
        return;
      }
      await removeLease(repoRoot, lease.platform, lease.deviceId);
      recovered.push(current);
    });
  }

  return {
    recovered,
  };
}
