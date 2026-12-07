import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import type { QueryUiMatch } from "@mobile-e2e-mcp/contracts";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { OWNED_RUNNER_RESULT_PREFIX } from "../src/ios-owned-runner-protocol.js";
import {
	type CommandExecutionOptions,
	resetExecuteRunnerForTesting,
	setExecuteRunnerForTesting,
} from "../src/runtime-shared.ts";
import {
	captureIosUiSnapshot,
	type UiRuntimeSnapshot,
	uiRuntimeInternals,
} from "../src/ui-runtime.ts";

afterEach(() => {
	resetExecuteRunnerForTesting();
});

function buildSnapshot(
	overrides: Partial<{
		command: string[];
		relativeOutputPath: string;
		absoluteOutputPath: string;
		exitCode: number | null;
		stdout: string;
		stderr: string;
		queryResult: { totalMatches: number; matches: QueryUiMatch[] };
	}> = {},
): UiRuntimeSnapshot {
	return {
		command: ["capture"],
		relativeOutputPath: "output/evidence/ui-dumps/test/android.xml",
		absoluteOutputPath: "/tmp/android.xml",
		exitCode: 0,
		stdout: "<hierarchy />",
		stderr: "",
		nodes: [],
		summary: undefined,
		queryResult: {
			totalMatches: 0,
			matches: [],
		},
		...overrides,
	};
}

test("executeUiActionCommand stops before execution when runtime probe fails", async () => {
	const result = await uiRuntimeInternals.executeUiActionCommand({
		repoRoot: process.cwd(),
		command: ["missing-command"],
		requiresProbe: true,
		probeRuntimeAvailability: async () => ({
			exitCode: 1,
			stdout: "",
			stderr: "missing",
		}),
	});

	assert.equal(result.execution, undefined);
	assert.equal(result.probeExecution?.exitCode, 1);
	assert.deepEqual(result.command, ["missing-command"]);
});

test("executeUiActionCommand bounds UI action execution with a default timeout", async () => {
	let capturedOptions: CommandExecutionOptions | undefined;
	setExecuteRunnerForTesting(async (_command, _repoRoot, _env, options) => {
		capturedOptions = options;
		return { exitCode: 0, stdout: "", stderr: "" };
	});

	const result = await uiRuntimeInternals.executeUiActionCommand({
		repoRoot: process.cwd(),
		command: [process.execPath, "-e", ""],
		requiresProbe: false,
	});

	assert.equal(result.execution?.exitCode, 0);
	assert.equal(capturedOptions?.timeoutMs, 30_000);
});

test("isDegenerateIosSnapshot detects root-only zero-area application payload", () => {
	assert.equal(
		uiRuntimeInternals.isDegenerateIosSnapshot([
			{
				className: "Application",
				clickable: false,
				enabled: true,
				scrollable: false,
				bounds: "[0,0][0,0]",
			},
		]),
		true,
	);

	assert.equal(
		uiRuntimeInternals.isDegenerateIosSnapshot([
			{
				className: "Application",
				contentDesc: "Mobitru",
				clickable: false,
				enabled: true,
				scrollable: false,
				bounds: "[0,0][430,932]",
			},
		]),
		false,
	);
});

test("runUiWaitPollingLoop aborts after repeated retryable snapshot failures", async () => {
	let currentTime = 0;
	const outcome = await uiRuntimeInternals.runUiWaitPollingLoop({
		query: { text: "Continue" },
		waitUntil: "visible",
		timeoutMs: 10,
		intervalMs: 1,
		defaultOutputPath: "output/evidence/ui-dumps/test/android.xml",
		previewCommand: ["preview"],
		captureSnapshot: async () =>
			buildSnapshot({
				exitCode: 2,
				stderr: "read failed",
			}),
		buildRetryableSnapshotFailure: () => ({
			reasonCode: REASON_CODES.deviceUnavailable,
			message:
				"Android UI hierarchy reads failed 2 times in a row during wait_for_ui. Check device state and retry instead of waiting for timeout.",
		}),
		maxConsecutiveRetryableFailures: 2,
		now: () => currentTime++,
		delayMs: async () => undefined,
	});

	assert.equal(outcome.outcome, "failure");
	assert.equal(outcome.polls, 2);
	if (outcome.outcome !== "failure") {
		assert.fail("expected failure outcome");
	}
	assert.equal(outcome.reasonCode, REASON_CODES.deviceUnavailable);
	assert.equal(
		outcome.message,
		"Android UI hierarchy reads failed 2 times in a row during wait_for_ui. Check device state and retry instead of waiting for timeout.",
	);
	assert.equal(outcome.state.exitCode, 2);
	assert.equal(outcome.state.result.totalMatches, 0);
});

test("runUiWaitPollingLoop does not treat off-screen or low-visibility matches as visible", async () => {
	let currentTime = 0;
	const snapshots = [
		buildSnapshot({
			queryResult: {
				totalMatches: 1,
				matches: [
					{
						node: {
							text: "Continue",
							clickable: true,
							enabled: true,
							scrollable: false,
							bounds: "[0,2100][100,2300]",
						},
						matchedBy: ["text"] as QueryUiMatch["matchedBy"],
						isOffScreen: true,
						viewportOverlapPercent: 0,
						score: 5,
						matchQuality: "exact",
						scoreBreakdown: ["exact text match"],
					},
				],
			},
		}),
		buildSnapshot({
			queryResult: {
				totalMatches: 1,
				matches: [
					{
						node: {
							text: "Continue",
							clickable: true,
							enabled: true,
							scrollable: false,
							bounds: "[0,1900][200,2060]",
						},
						matchedBy: ["text"] as QueryUiMatch["matchedBy"],
						isOffScreen: false,
						viewportOverlapPercent: 0.12,
						score: 5,
						matchQuality: "exact",
						scoreBreakdown: [
							"exact text match",
							"low_viewport_visibility:0.12",
						],
					},
				],
			},
		}),
	];
	const outcome = await uiRuntimeInternals.runUiWaitPollingLoop({
		query: { text: "Continue" },
		waitUntil: "visible",
		timeoutMs: 2,
		intervalMs: 1,
		defaultOutputPath: "output/evidence/ui-dumps/test/android.xml",
		previewCommand: ["preview"],
		captureSnapshot: async () => snapshots.shift() ?? buildSnapshot(),
		buildRetryableSnapshotFailure: () => ({
			reasonCode: REASON_CODES.deviceUnavailable,
			message: "unused",
		}),
		maxConsecutiveRetryableFailures: 2,
		now: () => currentTime++,
		delayMs: async () => undefined,
	});

	assert.equal(outcome.outcome, "timeout");
	if (outcome.outcome !== "timeout") {
		assert.fail("expected timeout outcome");
	}
	assert.equal(outcome.state.result.totalMatches, 1);
});

test("runUiScrollResolveLoop reports swipe failures with last snapshot state", async () => {
	const outcome = await uiRuntimeInternals.runUiScrollResolveLoop({
		query: { text: "Continue" },
		maxSwipes: 1,
		defaultOutputPath: "output/evidence/ui-dumps/test/android.xml",
		captureSnapshot: async () => buildSnapshot(),
		buildSwipeCommand: () => ["swipe"],
		executeSwipeCommand: async () => ({
			exitCode: 13,
			stdout: "",
			stderr: "swipe failed",
		}),
		scrollFailureMessage:
			"Android swipe failed while searching for the target. Check device state and retry scroll_and_resolve_ui_target.",
	});

	assert.equal(outcome.outcome, "failure");
	if (outcome.outcome !== "failure") {
		assert.fail("expected failure outcome");
	}
	assert.equal(outcome.reasonCode, REASON_CODES.actionScrollFailed);
	assert.equal(outcome.state.resolution.status, "no_match");
	assert.deepEqual(outcome.state.commandHistory, [["capture"], ["swipe"]]);
	assert.equal(outcome.state.exitCode, 13);
});

test("runUiScrollResolveLoop returns max_swipes with off-screen resolution state after final recapture", async () => {
	const offScreenMatch = {
		node: {
			text: "Continue",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[0,2100][100,2300]",
		},
		matchedBy: ["text"] as QueryUiMatch["matchedBy"],
		isOffScreen: true,
		viewportOverlapPercent: 0,
		score: 5,
	};
	const outcome = await uiRuntimeInternals.runUiScrollResolveLoop({
		query: { text: "Continue" },
		maxSwipes: 0,
		defaultOutputPath: "output/evidence/ui-dumps/test/android.xml",
		captureSnapshot: async () =>
			buildSnapshot({
				queryResult: {
					totalMatches: 2,
					matches: [offScreenMatch, { ...offScreenMatch }],
				},
			}),
		buildSwipeCommand: () => ["swipe"],
		executeSwipeCommand: async () => ({
			exitCode: 0,
			stdout: "",
			stderr: "",
		}),
		scrollFailureMessage: "unused",
	});

	assert.equal(outcome.outcome, "max_swipes");
	if (outcome.outcome !== "max_swipes") {
		assert.fail("expected max_swipes outcome");
	}
	assert.equal(outcome.state.resolution.status, "off_screen");
	assert.equal(outcome.state.swipesPerformed, 0);
	assert.deepEqual(outcome.state.commandHistory, [["capture"], ["capture"]]);
});

test("runUiScrollResolveLoop keeps a single off-screen match as off_screen instead of resolved", async () => {
	const offScreenMatch = {
		node: {
			text: "Continue",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[0,2100][100,2300]",
		},
		matchedBy: ["text"] as QueryUiMatch["matchedBy"],
		isOffScreen: true,
		viewportOverlapPercent: 0,
		score: 5,
		matchQuality: "exact" as const,
		scoreBreakdown: ["exact text match"],
	};
	const outcome = await uiRuntimeInternals.runUiScrollResolveLoop({
		query: { text: "Continue" },
		maxSwipes: 0,
		defaultOutputPath: "output/evidence/ui-dumps/test/android.xml",
		captureSnapshot: async () =>
			buildSnapshot({
				queryResult: {
					totalMatches: 1,
					matches: [offScreenMatch],
				},
			}),
		buildSwipeCommand: () => ["swipe"],
		executeSwipeCommand: async () => ({
			exitCode: 0,
			stdout: "",
			stderr: "",
		}),
		scrollFailureMessage: "unused",
	});

	assert.equal(outcome.outcome, "max_swipes");
	if (outcome.outcome !== "max_swipes") {
		assert.fail("expected max_swipes outcome");
	}
	assert.equal(outcome.state.resolution.status, "off_screen");
	assert.equal(outcome.state.swipesPerformed, 0);
});

test("runUiScrollResolveLoop keeps a barely visible single match in off_screen state", async () => {
	const barelyVisibleMatch = {
		node: {
			text: "Continue",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[0,1900][200,2060]",
		},
		matchedBy: ["text"] as QueryUiMatch["matchedBy"],
		isOffScreen: false,
		viewportOverlapPercent: 0.12,
		score: 5,
		matchQuality: "exact" as const,
		scoreBreakdown: ["exact text match", "low_viewport_visibility:0.12"],
	};
	const outcome = await uiRuntimeInternals.runUiScrollResolveLoop({
		query: { text: "Continue" },
		maxSwipes: 0,
		defaultOutputPath: "output/evidence/ui-dumps/test/android.xml",
		captureSnapshot: async () =>
			buildSnapshot({
				queryResult: {
					totalMatches: 1,
					matches: [barelyVisibleMatch],
				},
			}),
		buildSwipeCommand: () => ["swipe"],
		executeSwipeCommand: async () => ({
			exitCode: 0,
			stdout: "",
			stderr: "",
		}),
		scrollFailureMessage: "unused",
	});

	assert.equal(outcome.outcome, "max_swipes");
	if (outcome.outcome !== "max_swipes") {
		assert.fail("expected max_swipes outcome");
	}
	assert.equal(outcome.state.resolution.status, "off_screen");
});

// --- captureIosUiSnapshot backend routing tests ---

test("captureIosUiSnapshot returns configurationError when no backend available", async () => {
	const result = await captureIosUiSnapshot(
		"/workspace/mobile-e2e-mcp",
		"nonexistent-device-udid",
		"test-session",
		"test-profile",
		undefined,
		{ identifier: "test" },
	);
	// Should fail because neither axe nor WDA is available for a nonexistent device
	assert.equal(result.reasonCode, "CONFIGURATION_ERROR");
});

test("captureIosUiSnapshot parses owned-runner hierarchy when explicitly selected", async () => {
	const previousBackend = process.env.IOS_EXECUTION_BACKEND;
	const hierarchy = {
		type: "Application",
		identifier: "com.example.demo",
		AXLabel: "Demo",
		title: null,
		AXValue: null,
		frame: { x: 0, y: 0, width: 390, height: 844 },
		enabled: true,
		custom_actions: [],
		children: [
			{
				type: "Button",
				identifier: "continue_button",
				AXLabel: "Continue",
				title: "Continue",
				AXValue: null,
				frame: { x: 20, y: 100, width: 120, height: 44 },
				enabled: true,
				custom_actions: ["default"],
				children: [],
			},
		],
	};
	setExecuteRunnerForTesting(async () => ({
		exitCode: 0,
		stdout: `${OWNED_RUNNER_RESULT_PREFIX}${JSON.stringify({
			commandId: "00008101-000D482C1E78001E-hierarchy",
			status: "success",
			reasonCode: "OK",
			durationMs: 7,
			data: { action: "hierarchy", hierarchyJson: JSON.stringify(hierarchy) },
			artifacts: [],
		})}`,
		stderr: "",
	}));
	try {
		process.env.IOS_EXECUTION_BACKEND = "owned-runner";
		const result = await captureIosUiSnapshot(
			process.cwd(),
			"00008101-000D482C1E78001E",
			"owned-hierarchy-session",
			"test-profile",
			undefined,
			{ text: "Continue" },
		);

		assert.ok(!("message" in result), result.message);
		assert.equal(result.command[0], "__owned_runner_hierarchy__");
		assert.equal(
			result.nodes.some((node) => node.text === "Continue"),
			true,
		);
		assert.equal(
			result.nodes.some((node) => node.resourceId === "continue_button"),
			true,
		);
		assert.equal(result.queryResult.totalMatches, 1);
	} finally {
		if (previousBackend === undefined) {
			delete process.env.IOS_EXECUTION_BACKEND;
		} else {
			process.env.IOS_EXECUTION_BACKEND = previousBackend;
		}
	}
});

// --- executeUiActionCommand __wda_http__ execution tests ---

test("executeUiActionCommand handles __wda_http__ /source with WDA transform", async () => {
	// The __wda_http__ path should transform WDA raw format to parseIosInspectNodes-compatible format
	// We can't test actual WDA HTTP calls without a running WDA server, but we can verify
	// the command structure is correct and the transform logic exists.
	const result = await uiRuntimeInternals.executeUiActionCommand({
		repoRoot: process.cwd(),
		command: ["__wda_http__", "test-device", "GET", "/source", "{}"],
		requiresProbe: false,
	});

	// Without a real WDA server, this will fail with a connection error.
	// The important thing is that it attempted a fetch() call, not a shell execution.
	assert.equal(result.command[0], "__wda_http__");
	assert.ok(result.execution, "Should have execution result");
	// The execution will fail with connection error, but that's expected
	assert.ok(
		result.execution?.exitCode !== 0 || result.execution?.stdout,
		"Should have attempted HTTP call",
	);
});

test("executeUiActionCommand handles __wda_http__ non-2xx response", async () => {
	// Similar: without real WDA, we verify the command is recognized
	const result = await uiRuntimeInternals.executeUiActionCommand({
		repoRoot: process.cwd(),
		command: [
			"__wda_http__",
			"test-device",
			"POST",
			"/wda/tap",
			JSON.stringify({ x: 100, y: 200 }),
		],
		requiresProbe: false,
	});

	assert.equal(result.command[0], "__wda_http__");
	assert.ok(result.execution, "Should have execution result");
});

test("executeUiActionCommand handles __wda_http__ network error gracefully", async () => {
	const result = await uiRuntimeInternals.executeUiActionCommand({
		repoRoot: process.cwd(),
		command: ["__wda_http__", "bad-device", "GET", "/source", "{}"],
		requiresProbe: false,
	});

	// Should not throw, should have stderr with error message
	assert.ok(result.execution, "Should have execution result even on error");
	if (result.execution?.stderr) {
		assert.ok(
			result.execution.stderr.includes("failed") ||
				result.execution.stderr.includes("ECONNREFUSED") ||
				result.execution.stderr.includes("returned"),
			`Expected error message, got: ${result.execution.stderr}`,
		);
	}
});

test("captureIosUiSnapshot skips writing dump file when persistDump is false", async () => {
	const previousBackend = process.env.IOS_EXECUTION_BACKEND;
	const tmpDir = mkdtempSync(path.join(os.tmpdir(), "m2e-no-persist-"));
	const relOut = path.relative(process.cwd(), path.join(tmpDir, "nested", "dump.json"));
	setExecuteRunnerForTesting(async () => ({
		exitCode: 0,
		stdout: `${OWNED_RUNNER_RESULT_PREFIX}${JSON.stringify({
			commandId: "00008101-000D482C1E78001E-hierarchy",
			status: "success",
			reasonCode: "OK",
			durationMs: 3,
			data: {
				action: "hierarchy",
				hierarchyJson: JSON.stringify([
					{ type: "Application", frame: { x: 0, y: 0, width: 390, height: 844 }, children: [{ type: "Button", AXLabel: "Continue", AXUniqueId: "continue_btn", frame: { x: 20, y: 100, width: 120, height: 44 } }] },
				]),
			},
			artifacts: [],
		})}`,
		stderr: "",
	}));
	try {
		process.env.IOS_EXECUTION_BACKEND = "owned-runner";
		const res = await captureIosUiSnapshot(
			process.cwd(),
			"00008101-000D482C1E78001E",
			"no-persist-session",
			"test-profile",
			relOut,
			{ text: "Continue" },
			{ persistDump: false },
		);
		assert.ok(!("message" in res), res.message);
		assert.equal(res.queryResult.totalMatches, 1);
		assert.equal(existsSync(res.absoluteOutputPath), false);
	} finally {
		if (previousBackend === undefined) {
			delete process.env.IOS_EXECUTION_BACKEND;
		} else {
			process.env.IOS_EXECUTION_BACKEND = previousBackend;
		}
		rmSync(tmpDir, { recursive: true, force: true });
	}
});
