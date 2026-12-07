import assert from "node:assert/strict";
import test from "node:test";
import {
	IosBackendRouter,
	resetForTesting,
	setBackendForTesting,
} from "../src/ios-backend-router.js";
import type { IosExecutionBackend } from "../src/ios-backend-types.js";
import { resetExecuteRunnerForTesting, setExecuteRunnerForTesting } from "../src/runtime-shared.js";

test.beforeEach(() => {
	setExecuteRunnerForTesting(async (command) => ({
		exitCode: 0,
		stdout: `${command.join(" ")} available\n`,
		stderr: "",
	}));
});

test.afterEach(() => {
	resetForTesting();
	resetExecuteRunnerForTesting();
});

test("selectBackend selects axe for simulator UDID", () => {
	const router = new IosBackendRouter();
	// Simulator UDIDs are proper UUIDs with hex chars only (0-9, A-F)
	const backend = router.selectBackend("ABCD1234-5678-5678-5678-901234567890");
	assert.equal(backend.backendId, "axe");
});

test("selectBackend selects wda for physical device UDID", () => {
	const router = new IosBackendRouter();
	// Physical device UDIDs are not UUIDs - they're hex strings like "00008110-001234567890001E"
	const backend = router.selectBackend("00008110-001234567890001E");
	assert.equal(backend.backendId, "wda");
});

test("selectBackend uses simctl when IOS_EXECUTION_BACKEND=simctl", () => {
	const router = new IosBackendRouter();
	const backend = router.selectBackend("any-device", {
		IOS_EXECUTION_BACKEND: "simctl",
	} as NodeJS.ProcessEnv);
	assert.equal(backend.backendId, "simctl");
});

test("selectBackend uses devicectl when IOS_EXECUTION_BACKEND=devicectl", () => {
	const router = new IosBackendRouter();
	const backend = router.selectBackend("any-device", {
		IOS_EXECUTION_BACKEND: "devicectl",
	} as NodeJS.ProcessEnv);
	assert.equal(backend.backendId, "devicectl");
});

test("selectBackend uses axe when IOS_EXECUTION_BACKEND=axe", () => {
	const router = new IosBackendRouter();
	const backend = router.selectBackend("any-device", {
		IOS_EXECUTION_BACKEND: "axe",
	} as NodeJS.ProcessEnv);
	assert.equal(backend.backendId, "axe");
});

test("selectBackend uses wda when IOS_EXECUTION_BACKEND=wda", () => {
	const router = new IosBackendRouter();
	const backend = router.selectBackend("any-device", {
		IOS_EXECUTION_BACKEND: "wda",
	} as NodeJS.ProcessEnv);
	assert.equal(backend.backendId, "wda");
});

test("selectBackend supports explicit owned-runner opt-in", () => {
	const router = new IosBackendRouter();
	const backend = router.selectBackend("00008110-001234567890001E", {
		IOS_EXECUTION_BACKEND: "owned-runner",
	} as NodeJS.ProcessEnv);
	assert.equal(backend.backendId, "owned-runner");
});

test("selectBackend keeps WDA as default for physical devices", () => {
	const router = new IosBackendRouter();
	const backend = router.selectBackend(
		"00008110-001234567890001E",
		{} as NodeJS.ProcessEnv,
	);
	assert.equal(backend.backendId, "wda");
});

test("selectBackend throws for invalid IOS_EXECUTION_BACKEND", () => {
	const router = new IosBackendRouter();
	assert.throws(
		() =>
			router.selectBackend("any-device", {
				IOS_EXECUTION_BACKEND: "invalid",
			} as NodeJS.ProcessEnv),
		/Invalid IOS_EXECUTION_BACKEND/,
	);
});

test("selectBackend throws for deprecated idb backend", () => {
	const router = new IosBackendRouter();
	assert.throws(
		() =>
			router.selectBackend("any-device", {
				IOS_EXECUTION_BACKEND: "idb",
			} as NodeJS.ProcessEnv),
		/deprecated/,
	);
});

test("selectBackend throws for unimplemented maestro backend", () => {
	const router = new IosBackendRouter();
	assert.throws(
		() =>
			router.selectBackend("any-device", {
				IOS_EXECUTION_BACKEND: "maestro",
			} as NodeJS.ProcessEnv),
		/not yet implemented/,
	);
});

test("setBackendForTesting overrides selectBackend", () => {
	const mockBackend: IosExecutionBackend = {
		backendId: "simctl",
		backendName: "Mock",
		supportLevel: {
			tap: "full",
			typeText: "full",
			swipe: "full",
			hierarchy: "full",
			screenshot: "full",
		},
		probeAvailability: async () => ({ available: true, version: "mock" }),
		buildTapCommand: () => [],
		buildTypeTextCommand: () => [],
		buildSwipeCommand: () => [],
		buildHierarchyCaptureCommand: () => [],
		buildScreenshotCommand: () => [],
		buildFailureSuggestion: () => "",
	};
	setBackendForTesting(mockBackend);
	const router = new IosBackendRouter();
	const backend = router.selectBackend("any-device");
	assert.equal(backend, mockBackend);
});

test("resetForTesting clears override", () => {
	const mockBackend: IosExecutionBackend = {
		backendId: "simctl",
		backendName: "Mock",
		supportLevel: {
			tap: "full",
			typeText: "full",
			swipe: "full",
			hierarchy: "full",
			screenshot: "full",
		},
		probeAvailability: async () => ({ available: true, version: "mock" }),
		buildTapCommand: () => [],
		buildTypeTextCommand: () => [],
		buildSwipeCommand: () => [],
		buildHierarchyCaptureCommand: () => [],
		buildScreenshotCommand: () => [],
		buildFailureSuggestion: () => "",
	};
	setBackendForTesting(mockBackend);
	resetForTesting();
	const router = new IosBackendRouter();
	const backend = router.selectBackend("ABCD1234-5678-5678-5678-901234567890");
	assert.equal(backend.backendId, "axe");
});

test("probeAllBackends returns summary with axe, simctl, devicectl, and maestro", async () => {
	const router = new IosBackendRouter();
	const summary = await router.probeAllBackends(process.cwd());
	assert.ok("axe" in summary);
	assert.ok("simctl" in summary);
	assert.ok("devicectl" in summary);
	assert.ok("maestro" in summary);
	assert.ok("available" in summary.axe);
	assert.ok("available" in summary.simctl);
	assert.ok("available" in summary.devicectl);
	assert.ok("available" in summary.maestro);
});

test("probeActionRuntime and probeAllBackends cache results until clearProbeCache", async () => {
	resetExecuteRunnerForTesting();
	const router = new IosBackendRouter();
	const simctlBackend = (router as unknown as {
		simctlBackend: { probeAvailability: (repoRoot: string) => Promise<{ available: boolean; version?: string }> };
	}).simctlBackend;
	let simctlCalls = 0;
	simctlBackend.probeAvailability = async () => {
		simctlCalls += 1;
		return { available: true, version: "xcode-mock" };
	};

	const first = await router.probeActionRuntime(process.cwd());
	const second = await router.probeActionRuntime(process.cwd());
	assert.deepEqual(first, { exitCode: 0, stdout: "simctl xcode-mock", stderr: "" });
	assert.deepEqual(second, first);
	assert.equal(simctlCalls, 1);

	router.clearProbeCache();
	await router.probeActionRuntime(process.cwd());
	assert.equal(simctlCalls, 2);
});
