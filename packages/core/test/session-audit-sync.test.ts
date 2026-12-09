import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Session } from "@mobile-e2e-mcp/contracts";
import { persistStartedSession } from "../src/index.ts";

function buildSession(sessionId: string): Session {
  return {
    sessionId,
    platform: "android",
    deviceId: "audit-sync-device",
    appId: "host.exp.exponent",
    policyProfile: "sample-harness-default",
    startedAt: new Date().toISOString(),
    artifactsRoot: "output/evidence",
    timeline: [],
    profile: "phase1",
  };
}

async function writeValidGovernanceConfigs(repoRoot: string): Promise<void> {
  await mkdir(path.join(repoRoot, "configs/policies"), { recursive: true });
  await writeFile(
    path.join(repoRoot, "configs/policies/artifact-retention.yaml"),
    "retention:\n  local-dev:\n    reports: \"30d\"\n",
    "utf8",
  );
  await writeFile(
    path.join(repoRoot, "configs/policies/session-audit-schema.yaml"),
    "session_audit:\n  required_fields:\n    - session_id\n",
    "utf8",
  );
}

async function withCapturedErrors<T>(fn: () => Promise<T>): Promise<{ result: T; errors: string[] }> {
  const originalError = console.error;
  const errors: string[] = [];
  console.error = (...args: unknown[]) => {
    errors.push(args.map((arg) => String(arg)).join(" "));
  };
  try {
    return { result: await fn(), errors };
  } finally {
    console.error = originalError;
  }
}

test("persistStartedSession surfaces auditSyncWarning on malformed governance config (no silent drop)", async () => {
  const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-sync-"));
  try {
    await mkdir(path.join(repoRoot, "configs/policies"), { recursive: true });
    await writeFile(
      path.join(repoRoot, "configs/policies/artifact-retention.yaml"),
      "not-a-retention-map: true\n",
      "utf8",
    );
    await writeFile(
      path.join(repoRoot, "configs/policies/session-audit-schema.yaml"),
      "session_audit:\n  required_fields:\n    - session_id\n",
      "utf8",
    );

    const { result, errors } = await withCapturedErrors(() =>
      persistStartedSession(repoRoot, buildSession("audit-sync-malformed")),
    );

    assert.ok(result.relativePath, "session record itself must still persist");
    assert.equal(result.auditPath, undefined);
    assert.match(result.auditSyncWarning ?? "", /\[session-audit\] sync failed for session audit-sync-malformed/);
    assert.match(result.auditSyncWarning ?? "", /Invalid artifact governance config/);

    const diagnostic = errors.find((line) => line.includes("SESSION_AUDIT_SYNC_FAILED"));
    assert.ok(diagnostic, "a structured diagnostic must be emitted to stderr");
    const parsed = JSON.parse(diagnostic) as { level: string; code: string; sessionId: string };
    assert.equal(parsed.level, "warn");
    assert.equal(parsed.code, "SESSION_AUDIT_SYNC_FAILED");
    assert.equal(parsed.sessionId, "audit-sync-malformed");
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test("persistStartedSession surfaces auditSyncWarning when the audit target is read-only", async () => {
  const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-ro-"));
  const auditDir = path.join(repoRoot, "output/evidence/audit");
  try {
    await writeValidGovernanceConfigs(repoRoot);
    await mkdir(auditDir, { recursive: true });
    await chmod(auditDir, 0o555);
    try {
      const { result, errors } = await withCapturedErrors(() =>
        persistStartedSession(repoRoot, buildSession("audit-sync-readonly")),
      );
      assert.ok(result.relativePath);
      assert.equal(result.auditPath, undefined);
      assert.match(result.auditSyncWarning ?? "", /sync failed for session audit-sync-readonly/);
      assert.ok(errors.some((line) => line.includes("SESSION_AUDIT_SYNC_FAILED")));
    } finally {
      await chmod(auditDir, 0o755);
    }
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test("persistStartedSession writes the audit record without warning on the happy path", async () => {
  const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-ok-"));
  try {
    await writeValidGovernanceConfigs(repoRoot);
    const { result, errors } = await withCapturedErrors(() =>
      persistStartedSession(repoRoot, buildSession("audit-sync-ok")),
    );
    assert.ok(result.relativePath);
    assert.ok(result.auditPath, "audit record path must be returned on success");
    assert.equal(result.auditSyncWarning, undefined);
    assert.equal(errors.some((line) => line.includes("SESSION_AUDIT_SYNC_FAILED")), false);
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});

test("persistStartedSession falls back to built-in governance defaults when configs/ is absent", async () => {
  const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-audit-defaults-"));
  try {
    // Deliberately no configs/policies directory: built-in defaults apply.
    const { result, errors } = await withCapturedErrors(() =>
      persistStartedSession(repoRoot, buildSession("audit-sync-defaults")),
    );
    assert.ok(result.relativePath);
    assert.ok(result.auditPath, "audit record must be written from built-in defaults");
    assert.equal(result.auditSyncWarning, undefined);
    assert.equal(errors.some((line) => line.includes("SESSION_AUDIT_SYNC_FAILED")), false);
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
});
