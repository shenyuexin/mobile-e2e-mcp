import assert from "node:assert/strict";
import test from "node:test";
import { isDoctorCriticalFailure, runDoctorWithMaestro } from "../src/doctor-runtime.js";
import { resetExecuteRunnerForTesting, setExecuteRunnerForTesting } from "../src/runtime-shared.js";

test.beforeEach(() => {
  setExecuteRunnerForTesting(async (command) => ({
    exitCode: 0,
    stdout: `${command.join(" ")} available\n`,
    stderr: "",
  }));
});

test.afterEach(() => {
  resetExecuteRunnerForTesting();
});

test("runDoctorWithMaestro returns structured result with checks array", async () => {
  const result = await runDoctorWithMaestro({});
  assert.ok(Array.isArray(result.data.checks));
  assert.ok(result.data.checks.length > 0);
});

test("runDoctorWithMaestro each check has valid status enum value and non-empty detail", async () => {
  const result = await runDoctorWithMaestro({});
  const validStatuses = new Set(["pass", "fail", "warn", "skip"]);
  for (const check of result.data.checks) {
    assert.ok(validStatuses.has(check.status), `Check "${check.name}" has invalid status: ${check.status}`);
    assert.ok(typeof check.detail === "string", `Check "${check.name}" detail is not a string`);
    assert.ok(check.detail.length > 0, `Check "${check.name}" has empty detail`);
  }
});

test("runDoctorWithMaestro each check has non-empty name string", async () => {
  const result = await runDoctorWithMaestro({});
  for (const check of result.data.checks) {
    assert.ok(typeof check.name === "string", `Check name is not a string: ${typeof check.name}`);
    assert.ok(check.name.length > 0, "Check has empty name");
  }
});

test("runDoctorWithMaestro result has expected top-level fields", async () => {
  const result = await runDoctorWithMaestro({});
  // Status varies by environment: "success" (all tools available), "partial" (some missing), or "failed" (most missing, e.g. CI)
  assert.ok(["success", "partial", "failed"].includes(result.status), `Unexpected status: ${result.status}`);
  assert.ok(result.data);
  assert.ok(Array.isArray(result.data.checks));
  // platform field may be undefined in some environments
  assert.ok(result.data.platform === undefined || typeof result.data.platform === "string");
});

test("runDoctorWithMaestro data.devices has android and ios arrays", async () => {
  const result = await runDoctorWithMaestro({});
  assert.ok(result.data.devices, "data.devices is missing");
  assert.ok(Array.isArray(result.data.devices.android), "data.devices.android is not an array");
  assert.ok(Array.isArray(result.data.devices.ios), "data.devices.ios is not an array");
});

test("runDoctorWithMaestro data.guidance is an array", async () => {
  const result = await runDoctorWithMaestro({});
  assert.ok(result.data.guidance !== undefined, "data.guidance is missing");
  assert.ok(Array.isArray(result.data.guidance), "data.guidance is not an array");
});

test("runDoctorWithMaestro({ platform: 'macos' }) scopes checks and advertises macos-local", async () => {
  const result = await runDoctorWithMaestro({ platform: "macos" });
  const names = result.data.checks.map((check) => check.name);
  assert.equal(result.data.platform, "macos");
  assert.ok(names.includes("node"));
  assert.ok(names.includes("pnpm"));
  assert.ok(names.includes("xcrun swiftc"));
  assert.ok(names.includes("macos desktop host"));
  assert.ok(names.includes("macos_ax_trust"));
  assert.ok(names.includes("macos_screen_capture_trust"));
  assert.equal(names.includes("adb"), false);
  assert.equal(names.includes("xcrun simctl"), false);
  assert.equal(names.includes("maestro"), false);
  assert.equal(names.some((name) => name.startsWith("idb")), false);
  if (process.platform === "darwin") {
    assert.deepEqual(
      result.data.devices.macos?.map((device) => device.id),
      ["macos-local"],
    );
    assert.equal(result.data.devices.macos?.[0]?.platform, "macos");
  } else {
    assert.deepEqual(result.data.devices.macos, []);
    const withUnavailable = await runDoctorWithMaestro({
      platform: "macos",
      includeUnavailable: true,
    });
    assert.deepEqual(
      withUnavailable.data.devices.macos?.map((device) => device.id),
      ["macos-local"],
    );
    assert.equal(withUnavailable.data.devices.macos?.[0]?.available, false);
    assert.equal(withUnavailable.data.devices.macos?.[0]?.state, "unavailable");
  }
  assert.deepEqual(result.data.devices.android, []);
  assert.deepEqual(result.data.devices.ios, []);
});

test("runDoctorWithMaestro scopes ios and android probes and critical failures", async () => {
  const ios = await runDoctorWithMaestro({ platform: "ios" });
  const iosNames = ios.data.checks.map((check) => check.name);
  assert.equal(ios.data.platform, "ios");
  assert.ok(iosNames.includes("xcrun simctl"));
  assert.ok(iosNames.includes("ios simulators"));
  assert.equal(iosNames.includes("adb"), false);
  assert.equal(iosNames.includes("macos desktop host"), false);
  assert.deepEqual(ios.data.devices.android, []);
  assert.deepEqual(ios.data.devices.macos, []);

  const android = await runDoctorWithMaestro({ platform: "android" });
  const androidNames = android.data.checks.map((check) => check.name);
  assert.equal(android.data.platform, "android");
  assert.ok(androidNames.includes("adb"));
  assert.ok(androidNames.includes("android devices"));
  assert.equal(androidNames.includes("xcrun simctl"), false);
  assert.equal(androidNames.includes("macos desktop host"), false);
  assert.deepEqual(android.data.devices.ios, []);
  assert.deepEqual(android.data.devices.macos, []);

  const failed = (name: string) => ({ name, status: "fail" as const, detail: "unavailable" });
  assert.equal(isDoctorCriticalFailure(failed("adb")), true);
  assert.equal(isDoctorCriticalFailure(failed("adb"), "macos"), false);
  assert.equal(isDoctorCriticalFailure(failed("xcrun simctl"), "android"), false);
  assert.equal(isDoctorCriticalFailure(failed("xcrun swiftc"), "macos"), true);
  assert.equal(isDoctorCriticalFailure(failed("macos desktop host"), "macos"), true);
  assert.equal(isDoctorCriticalFailure(failed("maestro"), "ios"), true);
});
