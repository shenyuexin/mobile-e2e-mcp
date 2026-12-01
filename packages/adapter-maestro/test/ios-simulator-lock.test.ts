import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { DeviceInfo } from "@mobile-e2e-mcp/contracts";
import {
  acquireSimulatorLock,
  annotateIosSimulatorLocks,
  compareIosRuntimeDesc,
  inspectSimulatorLock,
  posixCksum,
  releaseSimulatorLock,
  removeIosAppSandboxPath,
  resolveWorktreeSimulatorSlot,
  selectUnlockedIosSimulator,
  withSimulatorLock,
} from "../src/ios-simulator-lock.ts";

test("inspectSimulatorLock detects owned locks, configured external locks, dead stale locks, and xcodebuild processes", async () => {
  const lockRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-sim-lock-"));
  const previousExternalPrefixes = process.env.M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES;
  delete process.env.M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES;
  try {
    const udid = "SIM-1111-2222";
    const idle = await inspectSimulatorLock(udid, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
    });
    assert.equal(idle.busy, false);

    // Unconfigured external lock prefix is ignored by default, but detected when configured via options or env
    const extLockDir = path.join(lockRoot, `external-sim-${udid}.lock`);
    await mkdir(extLockDir, { recursive: true });
    await writeFile(path.join(extLockDir, "pid"), `${process.pid}\n`, "utf8");
    const extIgnoredByDefault = await inspectSimulatorLock(udid, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
      isPidAlive: (pid) => pid === process.pid,
    });
    assert.equal(extIgnoredByDefault.busy, false);

    const extBusy = await inspectSimulatorLock(udid, {
      lockRootDir: lockRoot,
      additionalLockPrefixes: ["external-sim-"],
      skipProcessScan: true,
      isPidAlive: (pid) => pid === process.pid,
    });
    assert.equal(extBusy.busy, true);
    assert.equal(extBusy.source, "lockfile");
    assert.match(extBusy.reason ?? "", /external-sim-/);

    process.env.M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES = "external-sim-";
    const extBusyFromEnv = await inspectSimulatorLock(udid, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
      isPidAlive: (pid) => pid === process.pid,
    });
    assert.equal(extBusyFromEnv.busy, true);
    assert.equal(extBusyFromEnv.source, "lockfile");
    assert.match(extBusyFromEnv.reason ?? "", /external-sim-/);
    delete process.env.M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES;
    await rm(extLockDir, { recursive: true, force: true });

    // Stale owned lockfile with dead PID is cleaned automatically
    const staleLockDir = path.join(lockRoot, `mobile-e2e-sim-${udid}.lock`);
    await mkdir(staleLockDir, { recursive: true });
    await writeFile(path.join(staleLockDir, "pid"), "999999\n", "utf8");
    const staleChecked = await inspectSimulatorLock(udid, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
      isPidAlive: () => false,
    });
    assert.equal(staleChecked.busy, false);
    assert.equal(staleChecked.staleLockCleaned, true);
    assert.equal(existsSync(staleLockDir), false);

    // Active xcodebuild matching UDID or simulator name
    const psSample = [
      "  501 /usr/libexec/logd",
      `4242 xcodebuild test -scheme DemoApp -destination platform=iOS Simulator,id=${udid}`,
    ].join("\n");
    const xcBusy = await inspectSimulatorLock(udid, {
      lockRootDir: lockRoot,
      psOutputOverride: psSample,
    });
    assert.equal(xcBusy.busy, true);
    assert.equal(xcBusy.source, "xcodebuild");
    assert.equal(xcBusy.pid, 4242);

    const xcByName = await inspectSimulatorLock("OTHER-UDID", {
      lockRootDir: lockRoot,
      deviceName: "iPhone 16 Pro",
      psOutputOverride: "5150 xcodebuild build -destination platform=iOS Simulator,name=iPhone 16 Pro",
    });
    assert.equal(xcByName.busy, true);
    assert.equal(xcByName.source, "xcodebuild");
  } finally {
    if (previousExternalPrefixes === undefined) {
      delete process.env.M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES;
    } else {
      process.env.M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES = previousExternalPrefixes;
    }
    await rm(lockRoot, { recursive: true, force: true });
  }
});

test("acquireSimulatorLock, withSimulatorLock, and selectUnlockedIosSimulator enforce mutual exclusion", async () => {
  const lockRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-sim-acquire-"));
  try {
    const busyUdid = "UDID-BUSY";
    const freeUdid = "UDID-FREE";

    const handle = await acquireSimulatorLock(busyUdid, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
      reason: "capture regression suite",
    });
    assert.equal(existsSync(handle.lockDir), true);
    assert.equal((await stat(path.join(handle.lockDir, "pid"))).isFile(), true);

    await assert.rejects(
      acquireSimulatorLock(busyUdid, {
        lockRootDir: lockRoot,
        skipProcessScan: true,
        timeoutMs: 120,
        pollIntervalMs: 30,
      }),
      /Timed out after 120ms waiting for iOS simulator lock/,
    );

    const devices: DeviceInfo[] = [
      { id: busyUdid, name: "iPhone 16 Pro", platform: "ios", state: "Booted", available: true },
      { id: freeUdid, name: "iPhone 16", platform: "ios", state: "Booted", available: true },
    ];
    const annotated = await annotateIosSimulatorLocks(devices, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
    });
    assert.equal(annotated[0]?.busy, true);
    assert.match(annotated[0]?.lockReason ?? "", /capture regression suite/);
    assert.equal(annotated[1]?.busy, undefined);

    const selection = await selectUnlockedIosSimulator(devices, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
      preferredIds: [busyUdid],
    });
    assert.equal(selection.selected?.id, freeUdid);

    await releaseSimulatorLock(handle);
    assert.equal(existsSync(handle.lockDir), false);

    // withSimulatorLock always releases even when callback throws
    await assert.rejects(
      withSimulatorLock(
        freeUdid,
        async (scopedHandle) => {
          assert.equal(existsSync(scopedHandle.lockDir), true);
          throw new Error("boom inside lock");
        },
        { lockRootDir: lockRoot, skipProcessScan: true },
      ),
      /boom inside lock/,
    );
    const postErrorStatus = await inspectSimulatorLock(freeUdid, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
    });
    assert.equal(postErrorStatus.busy, false);
  } finally {
    await rm(lockRoot, { recursive: true, force: true });
  }
});

test("selectUnlockedIosSimulator ranks by family, worktree slot, installed app, and runtime; removeIosAppSandboxPath enforces safe relative paths", async () => {
  const lockRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-sim-select-"));
  const sandboxRoot = await mkdtemp(path.join(os.tmpdir(), "m2e-sim-sandbox-"));
  try {
    assert.equal(posixCksum("test") > 0, true);
    assert.equal(resolveWorktreeSimulatorSlot("/tmp/MyRepo", { prefix: "UT-", mainName: "MyRepo" }), "UT-M");
    assert.equal(resolveWorktreeSimulatorSlot("/tmp/MyRepo-wt3", { prefix: "UT-", mainName: "MyRepo" }), "UT-3");
    assert.equal(compareIosRuntimeDesc("iOS 18.4", "iOS 17.5") < 0, true);

    const busyLock = await acquireSimulatorLock("UDID-IPAD-WT1", { lockRootDir: lockRoot, skipProcessScan: true });
    const devices = [
      { id: "UDID-IPHONE", name: "iPhone 16 Pro", platform: "ios" as const, state: "Booted", available: true, runtime: "iOS 18.4" },
      { id: "UDID-IPAD-WT1", name: "M2E-UT-1", platform: "ios" as const, state: "Booted", available: true, runtime: "iOS 18.2" },
      { id: "UDID-IPAD-OLD", name: "iPad Pro", platform: "ios" as const, state: "Shutdown", available: true, runtime: "iOS 17.5" },
      { id: "UDID-IPAD-NEW", name: "iPad Air", platform: "ios" as const, state: "Shutdown", available: true, runtime: "iOS 18.4" },
    ];

    const pickedIpad = await selectUnlockedIosSimulator(devices, {
      lockRootDir: lockRoot,
      skipProcessScan: true,
      deviceFamily: "ipad",
      worktreeSlotPrefix: "M2E-UT-",
      repoRoot: "/tmp/App-wt1",
      installedBundleId: "com.example.app",
      isAppInstalledFn: async (udid) => udid === "UDID-IPAD-NEW",
    });
    assert.equal(pickedIpad.resolvedWorktreeSlot, "M2E-UT-1");
    assert.equal(pickedIpad.skippedLockedCount, 1);
    assert.equal(pickedIpad.selected?.id, "UDID-IPAD-NEW");
    await releaseSimulatorLock(busyLock);

    // Sandbox cleanup validates relative path and deletes nested run dir cleanly
    const runDir = path.join(sandboxRoot, "Library/Application Support/TestRuns/run-42");
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, "state.json"), "{}", "utf8");

    const escaped = await removeIosAppSandboxPath({
      udid: "SIM-1",
      bundleId: "com.example.app",
      relativePath: "../outside",
      containerPathOverride: sandboxRoot,
    });
    assert.equal(escaped.removed, false);
    assert.equal(escaped.reason, "invalid_relative_path");

    const removed = await removeIosAppSandboxPath({
      udid: "SIM-1",
      bundleId: "com.example.app",
      relativePath: "Library/Application Support/TestRuns/run-42",
      containerPathOverride: sandboxRoot,
    });
    assert.equal(removed.removed, true);
    assert.equal(existsSync(runDir), false);

    const missing = await removeIosAppSandboxPath({
      udid: "SIM-1",
      bundleId: "com.example.app",
      relativePath: "Library/Application Support/TestRuns/run-42",
      containerPathOverride: sandboxRoot,
    });
    assert.equal(missing.removed, false);
    assert.equal(missing.reason, "not_found");
  } finally {
    await rm(lockRoot, { recursive: true, force: true });
    await rm(sandboxRoot, { recursive: true, force: true });
  }
});
