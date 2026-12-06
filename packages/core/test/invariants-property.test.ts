import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { InterruptionPolicyRuleV2, InterruptionSignal, Session } from "@mobile-e2e-mcp/contracts";
import {
  assertAsyncProperty,
  assertProperty,
  genArray,
  genBool,
  genInt,
  genOneOf,
  genShuffled,
  genString,
  genSubset,
} from "../../../tests/lib/property-test.mts";
import {
  acquireLease,
  buildDeviceLeaseRecordRelativePath,
  coreEvidencePaths,
  isReplayAllowedByPolicy,
  isToolAllowedByProfile,
  legacyCoreEvidencePaths,
  listActionRecordsForSession,
  loadLeaseByDevice,
  persistLease,
  persistStartedSession,
  recoverStaleLeases,
  releaseLease,
  removeLease,
  resolveInterruptionPlan,
  runExclusive,
} from "../src/index.ts";
import { listLeases } from "../src/device-lease-store.ts";
import { assertSafePathSegment } from "../src/fs-utils.ts";

const ALL_SCOPES = ["inspect", "screenshot", "logs", "performance", "tap", "type", "swipe", "install", "uninstall", "clear-data", "interrupt", "interrupt-high-risk"] as const;
const GOVERNED_TOOLS = [
  "inspect_ui",
  "query_ui",
  "take_screenshot",
  "get_logs",
  "measure_android_performance",
  "tap_element",
  "type_into_element",
  "scroll_only",
  "install_app",
  "reset_app_state",
  "run_flow",
  "detect_interruption",
] as const;

function makeSession(sessionId: string, deviceId: string, platform: "android" | "ios" | "macos" = "android"): Session {
  return {
    sessionId,
    platform,
    deviceId,
    appId: "com.example.app",
    policyProfile: "sample-harness-default",
    startedAt: new Date().toISOString(),
    artifactsRoot: "output/evidence",
    timeline: [],
    profile: "phase1",
    phase: "phase2",
    sampleName: "prop",
  };
}

test("I-1: assertSafePathSegment rejects traversal and unsafe inputs and contains resolved paths", () => {
  const unsafeGen = genOneOf([
    "",
    ".",
    "..",
    "...",
    "a..b",
    "../secret",
    "foo/bar",
    "foo\\bar",
    "a b",
    "id$1",
    "id;rm",
  ]);
  assertProperty({
    name: "I-1 unsafe path segments throw",
    runs: 100,
    gen: unsafeGen,
    predicate: (seg) => {
      assert.throws(() => assertSafePathSegment(seg, "testId"));
    },
  });

  const safeGen = genString({
    minLen: 1,
    maxLen: 20,
    alphabet: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-",
  });
  assertProperty({
    name: "I-1 safe segments stay contained within root",
    runs: 200,
    gen: safeGen,
    predicate: (seg) => {
      assertSafePathSegment(seg, "deviceId");
      const rel = buildDeviceLeaseRecordRelativePath("android", seg);
      const base = path.resolve("/tmp/repo-root", coreEvidencePaths.leases());
      const resolved = path.resolve("/tmp/repo-root", rel);
      assert.equal(path.dirname(resolved), base);
    },
  });
});

test("I-2 / I-3 / I-4: lease mutual exclusion, legacy cleanup, and macOS host lock safety", async () => {
  await assertAsyncProperty({
    name: "I-2/I-3/I-4 lease invariants across random devices and platforms",
    runs: 25,
    gen: (rng) => ({
      platform: genOneOf(["android", "ios", "macos"] as const)(rng),
      deviceId: genOneOf(["dev-1", "emulator-5554", "__macos_desktop_host__", "sim-A"] as const)(rng),
      seedLegacy: genBool()(rng),
    }),
    predicate: async ({ platform, deviceId, seedLegacy }) => {
      const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-prop-lease-"));
      try {
        const sA = `sA-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const sB = `sB-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        await persistStartedSession(repoRoot, makeSession(sA, deviceId, platform));
        await persistStartedSession(repoRoot, makeSession(sB, deviceId, platform));

        if (seedLegacy) {
          const legacyPath = path.resolve(repoRoot, legacyCoreEvidencePaths.leases(), `${platform}-${deviceId}.json`);
          await mkdir(path.dirname(legacyPath), { recursive: true });
          await writeFile(
            legacyPath,
            JSON.stringify({
              leaseId: "legacy-1",
              sessionId: sA,
              platform,
              deviceId,
              state: "leased",
              ownerPid: process.pid,
              acquiredAt: new Date().toISOString(),
              heartbeatAt: new Date().toISOString(),
            }),
            "utf8",
          );
          await removeLease(repoRoot, platform, deviceId);
          assert.equal(await loadLeaseByDevice(repoRoot, platform, deviceId), undefined, "I-3 legacy orphan remained");
        }

        // Concurrent acquire on same (platform, deviceId), including __macos_desktop_host__ (I-4)
        const [acqA, acqB] = await Promise.all([
          acquireLease(repoRoot, { sessionId: sA, platform, deviceId }),
          acquireLease(repoRoot, { sessionId: sB, platform, deviceId }),
        ]);
        const winners = [acqA, acqB].filter((r) => r.acquired);
        assert.equal(winners.length, 1, "Mutual exclusion violated");

        const winnerId = acqA.acquired ? sA : sB;
        const loserId = acqA.acquired ? sB : sA;

        // Wrong owner cannot release
        const badRelease = await releaseLease(repoRoot, { sessionId: loserId, platform, deviceId });
        assert.equal(badRelease.released, false);
        assert.equal(badRelease.reason, "owned_by_another");

        // Owner release clears lease cleanly
        const okRelease = await releaseLease(repoRoot, { sessionId: winnerId, platform, deviceId });
        assert.equal(okRelease.released, true);
        assert.equal(await loadLeaseByDevice(repoRoot, platform, deviceId), undefined);
      } finally {
        await rm(repoRoot, { recursive: true, force: true });
      }
    },
  });
});

test("I-5: recoverStaleLeases reclaims stale and NaN-heartbeat leases while preserving fresh leases", async () => {
  await assertAsyncProperty({
    name: "I-5 stale & NaN heartbeat recovery",
    runs: 25,
    gen: (rng) => ({
      kind: genOneOf(["fresh", "stale", "nan_corrupt"] as const)(rng),
      ageOffsetMs: genInt(100, 60_000)(rng),
    }),
    predicate: async ({ kind, ageOffsetMs }) => {
      const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-prop-stale-"));
      try {
        const staleAfterMs = 10_000;
        const now = Date.now();
        const heartbeatAt =
          kind === "fresh"
            ? new Date(now - 500).toISOString()
            : kind === "stale"
              ? new Date(now - staleAfterMs - ageOffsetMs).toISOString()
              : "not-a-valid-iso-date";
        await persistLease(repoRoot, {
          leaseId: "lease-prop",
          sessionId: "sess-prop",
          platform: "android",
          deviceId: "dev-prop",
          state: "leased",
          ownerPid: process.pid,
          acquiredAt: new Date(now - 60_000).toISOString(),
          heartbeatAt,
        });

        const res = await recoverStaleLeases(repoRoot, staleAfterMs);
        const remaining = await loadLeaseByDevice(repoRoot, "android", "dev-prop");
        if (kind === "fresh") {
          assert.equal(res.recovered.length, 0);
          assert.ok(remaining);
        } else {
          assert.equal(res.recovered.length, 1);
          assert.equal(remaining, undefined);
        }
      } finally {
        await rm(repoRoot, { recursive: true, force: true });
      }
    },
  });
});

test("I-6: runExclusive never leaks lock directories under arbitrary success or error outcomes", async () => {
  await assertAsyncProperty({
    name: "I-6 runExclusive lock-leak freedom",
    runs: 20,
    gen: (rng) => ({
      shouldThrow: genBool()(rng),
      parallelCount: genInt(1, 3)(rng),
    }),
    predicate: async ({ shouldThrow, parallelCount }) => {
      const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-prop-sched-"));
      try {
        const sessionId = "sched-prop";
        await persistStartedSession(repoRoot, makeSession(sessionId, "dev-1"));
        const tasks = Array.from({ length: parallelCount }, (_, idx) =>
          runExclusive(
            { repoRoot, sessionId, platform: "android", deviceId: "dev-1", toolName: `tool_${idx}` },
            async () => {
              if (shouldThrow && idx === 0) {
                throw new Error("boom");
              }
              return idx;
            },
          ).catch((e: Error) => e),
        );
        await Promise.all(tasks);
        const locksDir = path.resolve(repoRoot, coreEvidencePaths.scheduler(), ".locks");
        const entries = await readdir(locksDir).catch(() => []);
        assert.deepEqual(entries, [], "Lock directory leaked after runExclusive");
      } finally {
        await rm(repoRoot, { recursive: true, force: true });
      }
    },
  });
});

test("I-7 / 30fc893: policy deny always overrides allow for tools and replay", () => {
  assertProperty({
    name: "I-7 deny overrides allow in tool and replay policy checks",
    runs: 250,
    gen: (rng) => ({
      allow: genSubset(ALL_SCOPES)(rng),
      deny: genSubset(ALL_SCOPES)(rng),
      toolName: genOneOf(GOVERNED_TOOLS)(rng),
      highRisk: genBool()(rng),
    }),
    predicate: ({ allow, deny, toolName, highRisk }) => {
      const profile = { allow, deny };
      // Tool check: if profile allows tool, none of its required scopes may be in deny
      // Wait: check explicitly via intersection with replay too
      const allowed = isToolAllowedByProfile(profile, toolName);
      if (deny.includes("tap") && toolName === "tap_element") {
        assert.equal(allowed, false);
      }
      if (deny.includes("tap") && deny.includes("swipe")) {
        assert.equal(isReplayAllowedByPolicy(profile, highRisk), false);
      }
      if (highRisk) {
        assert.equal(isReplayAllowedByPolicy(profile, true), false);
      }
      // Monotonicity: adding a scope to deny can never flip allowed false -> true
      const stricter = { allow, deny: [...deny, "tap"] };
      if (!allowed) {
        assert.equal(isToolAllowedByProfile(stricter, toolName), false);
      }
    },
  });
});

test("I-8: interruption rule matching rejects empty signatures and preserves priority tier order", () => {
  const signalGen = genArray((rng) => ({
    source: "ui_tree" as const,
    key: genOneOf(["permission_prompt", "visible_text", "owner_package", "dialog_actions"] as const)(rng),
    value: genOneOf(["Allow", "Dismiss", "com.android.permissioncontroller", "Settings"] as const)(rng),
    confidence: 0.8,
  }), { minLen: 0, maxLen: 5 });

  assertProperty({
    name: "I-8 empty signature never vacuously matches",
    runs: 200,
    gen: signalGen,
    predicate: (signals: InterruptionSignal[]) => {
      const emptyRule: InterruptionPolicyRuleV2 = {
        id: "empty-sig",
        platform: "android",
        type: "overlay",
        priority: "high",
        auto: true,
        signature: {},
        action: { strategy: "tap_selector", tapText: "Allow" },
      };
      const plan = resolveInterruptionPlan(signals, [emptyRule]);
      assert.equal(plan.denied, true);
      assert.equal(plan.matchedRule, undefined);
    },
  });

  const baseRules: InterruptionPolicyRuleV2[] = [
    {
      id: "low-rule",
      platform: "android",
      type: "overlay",
      priority: "low",
      auto: true,
      signature: { requiredSignals: ["permission_prompt"] },
      action: { strategy: "tap_selector", tapText: "Allow" },
    },
    {
      id: "med-rule",
      platform: "android",
      type: "overlay",
      priority: "medium",
      auto: true,
      signature: { requiredSignals: ["permission_prompt"] },
      action: { strategy: "tap_selector", tapText: "Allow" },
    },
    {
      id: "high-rule",
      platform: "android",
      type: "overlay",
      priority: "high",
      auto: true,
      signature: { requiredSignals: ["permission_prompt"] },
      action: { strategy: "tap_selector", tapText: "Allow" },
    },
  ];
  assertProperty({
    name: "I-8 highest priority rule always wins regardless of rule array permutation",
    runs: 200,
    gen: genShuffled(baseRules),
    predicate: (rules) => {
      const signals: InterruptionSignal[] = [
        { source: "state_summary", key: "permission_prompt", value: "permission_prompt", confidence: 0.9 },
      ];
      const plan = resolveInterruptionPlan(signals, rules);
      assert.equal(plan.denied, false);
      assert.equal(plan.matchedRule?.id, "high-rule");
    },
  });
});

test("I-9 / c3a7974: malformed JSON files never crash lease or action scans", async () => {
  await assertAsyncProperty({
    name: "I-9 fault-tolerant scans over corrupt JSON payloads",
    runs: 30,
    gen: genOneOf(["", "{bad json", "null", "[]", "{\"unexpected\":123}", "{\"leaseId\":123}"] as const),
    predicate: async (corruptPayload) => {
      const repoRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-prop-corrupt-"));
      try {
        const leaseDir = path.resolve(repoRoot, coreEvidencePaths.leases());
        const actionDir = path.resolve(repoRoot, coreEvidencePaths.actions());
        await mkdir(leaseDir, { recursive: true });
        await mkdir(actionDir, { recursive: true });
        await writeFile(path.join(leaseDir, "android-bad.json"), corruptPayload, "utf8");
        await writeFile(path.join(actionDir, "act-bad.json"), corruptPayload, "utf8");

        const leases = await listLeases(repoRoot);
        assert.deepEqual(leases, []);
        const single = await loadLeaseByDevice(repoRoot, "android", "bad");
        assert.equal(single, undefined);
        const actions = await listActionRecordsForSession(repoRoot, "sess-any");
        assert.deepEqual(actions, []);
      } finally {
        await rm(repoRoot, { recursive: true, force: true });
      }
    },
  });
});
