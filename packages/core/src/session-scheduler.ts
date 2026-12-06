import path from "node:path";
import type { Platform } from "@mobile-e2e-mcp/contracts";
import { markBusy, markIdle, refreshHeartbeat } from "./execution-coordinator.js";
import { assertSafePathSegment, withLockDirectory } from "./fs-utils.js";
import { coreEvidencePaths } from "./output-paths.js";
import { appendSessionTimelineEvent } from "./session-record-store.js";

function buildSessionLockDirectory(repoRoot: string, sessionId: string): string {
  assertSafePathSegment(sessionId, "sessionId for session scheduler lock");
  return path.resolve(repoRoot, coreEvidencePaths.scheduler(), ".locks", `${sessionId}.lock`);
}

export interface RunExclusiveInput {
  repoRoot: string;
  sessionId: string;
  platform: Platform;
  deviceId: string;
  toolName: string;
}

export interface RunExclusiveResult<T> {
  value: T;
  queueWaitMs: number;
}

export async function runExclusive<T>(input: RunExclusiveInput, task: () => Promise<T>): Promise<RunExclusiveResult<T>> {
  const queuedAt = new Date().toISOString();
  await appendSessionTimelineEvent(input.repoRoot, input.sessionId, {
    timestamp: queuedAt,
    type: "queue_wait_started",
    detail: `Queued tool ${input.toolName} for exclusive session execution.`,
  });

  const lockPath = buildSessionLockDirectory(input.repoRoot, input.sessionId);
  let queueWaitMs = 0;
  const { value, waitedMs } = await withLockDirectory(
    lockPath,
    `session scheduler lock for ${input.sessionId}`,
    async () => {
      const startedAt = new Date().toISOString();
      await appendSessionTimelineEvent(input.repoRoot, input.sessionId, {
        timestamp: startedAt,
        type: "queue_wait_ended",
        detail: `Dequeued tool ${input.toolName}.`,
      });

      await markBusy(input.repoRoot, {
        sessionId: input.sessionId,
        platform: input.platform,
        deviceId: input.deviceId,
      });

      try {
        await refreshHeartbeat(input.repoRoot, {
          sessionId: input.sessionId,
          platform: input.platform,
          deviceId: input.deviceId,
        });
        return await task();
      } finally {
        await markIdle(input.repoRoot, {
          sessionId: input.sessionId,
          platform: input.platform,
          deviceId: input.deviceId,
        }).catch(() => undefined);
      }
    },
    { maxAttempts: 300, pollMs: 10 },
  );
  queueWaitMs = waitedMs;
  return {
    value,
    queueWaitMs,
  };
}
