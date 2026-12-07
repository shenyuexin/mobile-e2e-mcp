import assert from "node:assert/strict";
import test from "node:test";
import {
	REASON_CODES,
	type ScrollAndResolveUiTargetData,
	type ToolResult,
} from "@mobile-e2e-mcp/contracts";
import { OWNED_RUNNER_RESULT_PREFIX } from "../src/ios-owned-runner-protocol.js";
import {
	resetExecuteRunnerForTesting,
	setExecuteRunnerForTesting,
} from "../src/runtime-shared.js";
import {
	tapWithMaestroTool,
	typeIntoElementWithMaestroTool,
	typeTextWithMaestroTool,
	uiActionToolInternals,
} from "../src/ui-action-tools.ts";
import {
	buildIosPhysicalExecutionEvidencePaths,
	buildOwnedRunnerActionEnv,
} from "../src/ui-action-tools-ios-physical.ts";
import {
	buildIosPhysicalActionExecutionPlan,
	classifyIosKeyboardStateFromNodes,
	detectIosImeInputMismatch,
	findVisibleIosSoftwareKeyboard,
	isIosSimulatorOnlyIdbActionError,
	probeIosKeyboardState,
	verifyTypedIosPostconditionWithHooks,
} from "../src/ui-runtime-ios.ts";

test.afterEach(() => {
	resetExecuteRunnerForTesting();
});

test("tapResolvedTarget reuses resolved coordinates from scroll result", async () => {
	const resolveResult: ToolResult<ScrollAndResolveUiTargetData> = {
		status: "success",
		reasonCode: REASON_CODES.ok,
		sessionId: "scroll-tap",
		durationMs: 1,
		attempts: 1,
		artifacts: ["output/evidence/ui-dumps/test/android.xml"],
		data: {
			dryRun: true,
			runnerProfile: "phase1",
			outputPath: "output/evidence/ui-dumps/test/android.xml",
			query: { text: "Continue" },
			maxSwipes: 1,
			swipeDirection: "up",
			swipeDurationMs: 250,
			swipesPerformed: 1,
			commandHistory: [["capture"], ["swipe"]],
			exitCode: 0,
			result: { query: { text: "Continue" }, totalMatches: 1, matches: [] },
			resolution: {
				status: "resolved",
				matchCount: 1,
				query: { text: "Continue" },
				matches: [],
				matchedNode: {
					text: "Continue",
					clickable: true,
					enabled: true,
					scrollable: false,
					bounds: "[240,620][360,680]",
				},
				resolvedBounds: {
					left: 240,
					top: 620,
					right: 360,
					bottom: 680,
					width: 120,
					height: 60,
					center: { x: 300, y: 650 },
				},
				resolvedPoint: { x: 300, y: 650 },
			},
			supportLevel: "full",
		},
		nextSuggestions: [],
	};

	const tapResult = await uiActionToolInternals.tapResolvedTarget(
		{
			sessionId: "scroll-tap",
			platform: "android",
			text: "Continue",
			dryRun: true,
		},
		resolveResult,
	);

	assert.equal(tapResult.status, "success");
	assert.equal(tapResult.data.resolvedX, 300);
	assert.equal(tapResult.data.resolvedY, 650);
	assert.deepEqual(tapResult.data.command.slice(-2), ["300", "650"]);
});

test("tapResolvedTarget returns partial when resolved coordinates are missing", async () => {
	const resolveResult: ToolResult<ScrollAndResolveUiTargetData> = {
		status: "success",
		reasonCode: REASON_CODES.ok,
		sessionId: "scroll-tap-missing",
		durationMs: 1,
		attempts: 1,
		artifacts: [],
		data: {
			dryRun: false,
			runnerProfile: "phase1",
			outputPath: "output/evidence/ui-dumps/test/android.xml",
			query: { text: "Continue" },
			maxSwipes: 1,
			swipeDirection: "up",
			swipeDurationMs: 250,
			swipesPerformed: 1,
			commandHistory: [["capture"], ["swipe"]],
			exitCode: 0,
			result: { query: { text: "Continue" }, totalMatches: 1, matches: [] },
			resolution: {
				status: "missing_bounds",
				matchCount: 1,
				query: { text: "Continue" },
				matches: [],
			},
			supportLevel: "full",
		},
		nextSuggestions: [],
	};

	const tapResult = await uiActionToolInternals.tapResolvedTarget(
		{
			sessionId: "scroll-tap-missing",
			platform: "android",
			text: "Continue",
			dryRun: false,
		},
		resolveResult,
	);

	assert.equal(tapResult.status, "partial");
	assert.equal(tapResult.reasonCode, REASON_CODES.missingBounds);
	assert.equal(tapResult.data.resolvedX, undefined);
	assert.equal(tapResult.data.command.length, 0);
});

test("tapResolvedTarget stops on iOS describe-point mismatch before coordinate tap", async () => {
	const resolveResult: ToolResult<ScrollAndResolveUiTargetData> = {
		status: "success",
		reasonCode: REASON_CODES.ok,
		sessionId: "scroll-ios-mismatch",
		durationMs: 1,
		attempts: 1,
		artifacts: [],
		data: {
			dryRun: false,
			runnerProfile: "phase1",
			outputPath: "output/evidence/ui-dumps/test/ios.json",
			query: { resourceId: "login-submit-button" },
			maxSwipes: 1,
			swipeDirection: "up",
			swipeDurationMs: 250,
			swipesPerformed: 1,
			commandHistory: [["capture"], ["swipe"]],
			exitCode: 0,
			result: {
				query: { resourceId: "login-submit-button" },
				totalMatches: 1,
				matches: [],
			},
			resolution: {
				status: "resolved",
				matchCount: 1,
				query: { resourceId: "login-submit-button" },
				matches: [],
				matchedNode: {
					resourceId: "login-submit-button",
					className: "Button",
					text: "Continue",
					clickable: true,
					enabled: true,
					scrollable: false,
					bounds: "[240,620][360,680]",
				},
				resolvedBounds: {
					left: 240,
					top: 620,
					right: 360,
					bottom: 680,
					width: 120,
					height: 60,
					center: { x: 300, y: 650 },
				},
				resolvedPoint: { x: 300, y: 650 },
			},
			supportLevel: "full",
		},
		nextSuggestions: [],
	};

	const tapResult = await uiActionToolInternals.tapResolvedTarget(
		{
			sessionId: "scroll-ios-mismatch",
			platform: "ios",
			resourceId: "login-submit-button",
			dryRun: false,
		},
		resolveResult,
		{
			verifyResolvedIosPoint: async () => ({
				verified: false,
				command: ["describe-point", "300", "650"],
				exitCode: 0,
				reasonCode: REASON_CODES.noMatch,
			}),
		},
	);

	assert.equal(tapResult.status, "partial");
	assert.equal(tapResult.reasonCode, REASON_CODES.noMatch);
	assert.deepEqual(tapResult.data.command, ["describe-point", "300", "650"]);
});

test("tapResolvedTarget continues on iOS when describe-point agrees", async () => {
	const resolveResult: ToolResult<ScrollAndResolveUiTargetData> = {
		status: "success",
		reasonCode: REASON_CODES.ok,
		sessionId: "scroll-ios-verified",
		durationMs: 1,
		attempts: 1,
		artifacts: [],
		data: {
			dryRun: true,
			runnerProfile: "phase1",
			outputPath: "output/evidence/ui-dumps/test/ios.json",
			query: { resourceId: "login-submit-button" },
			maxSwipes: 1,
			swipeDirection: "up",
			swipeDurationMs: 250,
			swipesPerformed: 1,
			commandHistory: [["capture"], ["swipe"]],
			exitCode: 0,
			result: {
				query: { resourceId: "login-submit-button" },
				totalMatches: 1,
				matches: [],
			},
			resolution: {
				status: "resolved",
				matchCount: 1,
				query: { resourceId: "login-submit-button" },
				matches: [],
				matchedNode: {
					resourceId: "login-submit-button",
					className: "Button",
					text: "Continue",
					clickable: true,
					enabled: true,
					scrollable: false,
					bounds: "[240,620][360,680]",
				},
				resolvedBounds: {
					left: 240,
					top: 620,
					right: 360,
					bottom: 680,
					width: 120,
					height: 60,
					center: { x: 300, y: 650 },
				},
				resolvedPoint: { x: 300, y: 650 },
			},
			supportLevel: "full",
		},
		nextSuggestions: [],
	};

	const tapResult = await uiActionToolInternals.tapResolvedTarget(
		{
			sessionId: "scroll-ios-verified",
			platform: "ios",
			resourceId: "login-submit-button",
			dryRun: true,
		},
		resolveResult,
		{
			verifyResolvedIosPoint: async () => ({
				verified: true,
				command: ["describe-point", "300", "650"],
				exitCode: 0,
				reasonCode: REASON_CODES.ok,
			}),
		},
	);

	assert.equal(tapResult.status, "success");
	assert.equal(tapResult.data.command.includes("300"), true);
	assert.equal(tapResult.data.command.includes("650"), true);
});

test("verifyResolvedIosPoint keeps identifier-backed match when describe-point agrees", async () => {
	const verification = await uiActionToolInternals.verifyResolvedIosPoint({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "login-submit-button",
			className: "Button",
			text: "Continue",
			contentDesc: "Continue",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[40,300][280,380]",
		},
		resolvedQuery: { resourceId: "login-submit-button", text: "Continue" },
		resolvedPoint: { x: 120, y: 340 },
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "120", "340"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "120", "340"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						identifier: "login-submit-button",
						type: "Button",
						AXLabel: "Continue",
						frame: { x: 40, y: 300, width: 240, height: 80 },
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(verification.verified, true);
	assert.deepEqual(verification.command, ["describe-point", "120", "340"]);
});

// Regression: verifyResolvedIosPoint must use findNodeAtPoint, not nodes[0].
// When the hierarchy has Application root at index 0 and the target Button as a child,
// the old code would compare the root (no identifier, no text) against the expected
// button and always return noMatch.
test("verifyResolvedIosPoint finds target node at resolved point, not Application root", async () => {
	const verification = await uiActionToolInternals.verifyResolvedIosPoint({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "com.apple.settings.general",
			className: "Button",
			text: "General",
			contentDesc: "General",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[20,334][410,378]",
		},
		resolvedQuery: { text: "General" },
		resolvedPoint: { x: 215, y: 356 },
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "215", "356"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "215", "356"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			// Hierarchy: Application root at [0], Button child at [1]
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						type: "Application",
						AXLabel: "Settings",
						AXValue: null,
						frame: { x: 0, y: 0, width: 430, height: 932 },
						children: [
							{
								identifier: "com.apple.settings.general",
								type: "Button",
								AXLabel: "General",
								frame: { x: 20, y: 334, width: 390, height: 44 },
							},
						],
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(
		verification.verified,
		true,
		"Should find Button at resolved point, not use Application root",
	);
	assert.equal(verification.reasonCode, REASON_CODES.ok);
});

test("verifyResolvedIosPoint reports mismatch when describe-point returns different identifier", async () => {
	const verification = await uiActionToolInternals.verifyResolvedIosPoint({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "login-submit-button",
			className: "Button",
			text: "Continue",
			contentDesc: "Continue",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[40,300][280,380]",
		},
		resolvedQuery: { resourceId: "login-submit-button", text: "Continue" },
		resolvedPoint: { x: 120, y: 340 },
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "120", "340"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "120", "340"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						identifier: "other-button",
						type: "Button",
						AXLabel: "Continue",
						frame: { x: 40, y: 300, width: 240, height: 80 },
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(verification.verified, false);
	assert.equal(verification.reasonCode, REASON_CODES.noMatch);
});

test("verifyResolvedIosPoint accepts exact semantic fallback when query-backed label control matches", async () => {
	const verification = await uiActionToolInternals.verifyResolvedIosPoint({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			className: "Button",
			text: "Continue",
			contentDesc: "Continue",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[40,300][280,380]",
		},
		resolvedQuery: { text: "Continue", className: "Button", clickable: true },
		resolvedPoint: { x: 120, y: 340 },
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "120", "340"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "120", "340"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						type: "Button",
						AXLabel: "Continue",
						frame: { x: 40, y: 300, width: 240, height: 80 },
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(verification.verified, true);
	assert.equal(verification.reasonCode, REASON_CODES.ok);
});

test("verifyResolvedIosPoint succeeds when identifier-bearing Button contains smaller anonymous StaticText at center", async () => {
	const verification = await uiActionToolInternals.verifyResolvedIosPoint({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "library.createManage.entry",
			className: "Button",
			text: "New",
			contentDesc: "New",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[100,100][180,150]",
		},
		resolvedQuery: { resourceId: "library.createManage.entry" },
		resolvedPoint: { x: 140, y: 125 },
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "140", "125"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "140", "125"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						AXUniqueId: "library.createManage.entry",
						type: "Button",
						AXLabel: "New",
						frame: { x: 100, y: 100, width: 80, height: 50 },
						children: [
							{
								AXUniqueId: null,
								type: "StaticText",
								AXLabel: "New",
								frame: { x: 125, y: 115, width: 30, height: 20 },
							},
						],
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(verification.verified, true);
	assert.equal(verification.reasonCode, REASON_CODES.ok);
});

test("verifyResolvedIosPoint still fails when smaller covering node carries a different identifier", async () => {
	const verification = await uiActionToolInternals.verifyResolvedIosPoint({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "library.createManage.entry",
			className: "Button",
			text: "New",
			contentDesc: "New",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[100,100][180,150]",
		},
		resolvedQuery: { resourceId: "library.createManage.entry" },
		resolvedPoint: { x: 140, y: 125 },
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "140", "125"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "140", "125"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						AXUniqueId: "library.createManage.entry",
						type: "Button",
						AXLabel: "New",
						frame: { x: 100, y: 100, width: 80, height: 50 },
						children: [
							{
								AXUniqueId: "blocking.overlay.badge",
								type: "Button",
								AXLabel: "Overlay",
								frame: { x: 120, y: 110, width: 40, height: 30 },
							},
						],
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(verification.verified, false);
	assert.equal(verification.reasonCode, REASON_CODES.noMatch);
});

test("verifyTypedIosPostconditionWithHooks accepts updated text field value", async () => {
	const verification = await verifyTypedIosPostconditionWithHooks({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "login-email-input",
			className: "TextField",
			text: "old@example.com",
			contentDesc: "Email",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[40,220][320,280]",
		},
		resolvedQuery: { resourceId: "login-email-input", text: "Email" },
		resolvedPoint: { x: 120, y: 250 },
		typedValue: "new@example.com",
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "120", "250"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "120", "250"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						identifier: "login-email-input",
						type: "TextField",
						value: "new@example.com",
						AXLabel: "Email",
						frame: { x: 40, y: 220, width: 280, height: 60 },
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(verification.verified, true);
	assert.equal(verification.reasonCode, REASON_CODES.ok);
});

test("verifyTypedIosPostconditionWithHooks accepts secure field without echoed value", async () => {
	const verification = await verifyTypedIosPostconditionWithHooks({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "login-password-input",
			className: "SecureTextField",
			text: undefined,
			contentDesc: "Password",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[40,300][320,360]",
		},
		resolvedQuery: { resourceId: "login-password-input", text: "Password" },
		resolvedPoint: { x: 120, y: 330 },
		typedValue: "super-secret",
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "120", "330"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "120", "330"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						identifier: "login-password-input",
						type: "SecureTextField",
						AXLabel: "Password",
						frame: { x: 40, y: 300, width: 280, height: 60 },
					},
				]),
				stderr: "",
			},
		}),
	});

	assert.equal(verification.verified, true);
	assert.equal(verification.reasonCode, REASON_CODES.ok);
});

// Regression test: verifyTypedIosPostconditionWithHooks must use findNodeAtPoint,
// not nodes[0]. When the hierarchy has Application root at index 0 and the target
// TextField as a child, the old code would read the root's value (undefined) and
// always fail the typed value check.
test("verifyTypedIosPostconditionWithHooks finds editable node at resolved point, not root", async () => {
	const verification = await verifyTypedIosPostconditionWithHooks({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "settings-search",
			className: "TextField",
			text: "Search",
			contentDesc: null,
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[20,151][390,187]",
		},
		resolvedQuery: { text: "Search" },
		resolvedPoint: { x: 200, y: 170 },
		typedValue: "bluetooth",
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "200", "170"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => ({
			command: ["describe-point", "200", "170"],
			probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
			// Hierarchy: Application root at [0], TextField child at [1]
			execution: {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						type: "Application",
						AXLabel: "Settings",
						AXValue: null,
						frame: { x: 0, y: 0, width: 430, height: 932 },
						children: [
							{
								identifier: "settings-search",
								type: "TextField",
								value: "bluetooth",
								AXLabel: null,
								frame: { x: 20, y: 151, width: 370, height: 36 },
							},
						],
					},
				]),
				stderr: "",
			},
		}),
	});

	// The old bug would return verified=false with reasonCode=actionTypeFailed
	// because nodes[0] (Application root) has no value, so observedValue=undefined.
	assert.equal(
		verification.verified,
		true,
		"Should find TextField at resolved point, not use Application root",
	);
	assert.equal(verification.reasonCode, REASON_CODES.ok);
});

test("isIosSimulatorOnlyIdbActionError detects simulator-lifecycle protocol failures", () => {
	assert.equal(
		isIosSimulatorOnlyIdbActionError(
			"Target doesn't conform to FBSimulatorLifecycleCommands protocol 00008101-000D482C1E78001E",
		),
		true,
	);
	assert.equal(
		isIosSimulatorOnlyIdbActionError("some generic idb failure"),
		false,
	);
});

test("tapWithMaestroTool dry-run uses Maestro command preview for iOS physical devices", async () => {
	const result = await tapWithMaestroTool({
		sessionId: "ios-physical-tap-preview",
		platform: "ios",
		deviceId: "00008101-000D482C1E78001E",
		x: 120,
		y: 260,
		dryRun: true,
	});

	assert.equal(result.status, "success");
	assert.equal(result.reasonCode, REASON_CODES.ok);
	assert.deepEqual(result.data.command.slice(0, 6), [
		"maestro",
		"test",
		"--platform",
		"ios",
		"--udid",
		"00008101-000D482C1E78001E",
	]);
	assert.equal(
		result.data.command[result.data.command.length - 1],
		"output/evidence/ios-physical-actions/ios-physical-tap-preview/tap.maestro.yml",
	);
});

test("typeTextWithMaestroTool dry-run uses Maestro command preview for iOS physical devices", async () => {
	const result = await typeTextWithMaestroTool({
		sessionId: "ios-physical-type-preview",
		platform: "ios",
		deviceId: "00008101-000D482C1E78001E",
		text: "hello world",
		dryRun: true,
	});

	assert.equal(result.status, "success");
	assert.equal(result.reasonCode, REASON_CODES.ok);
	assert.deepEqual(result.data.command.slice(0, 6), [
		"maestro",
		"test",
		"--platform",
		"ios",
		"--udid",
		"00008101-000D482C1E78001E",
	]);
	assert.equal(
		result.data.command[result.data.command.length - 1],
		"output/evidence/ios-physical-actions/ios-physical-type-preview/type_text.maestro.yml",
	);
});

test("classifyAndroidKeyboardState detects visible and hidden IME dumps", () => {
	assert.deepEqual(
		uiActionToolInternals.classifyAndroidKeyboardState(
			"mInputShown=true\nimeWindowVis=0x1\nmCurId=com.example/.Ime",
		),
		{ visibility: "visible", reason: "input_method_visible" },
	);
	assert.deepEqual(
		uiActionToolInternals.classifyAndroidKeyboardState(
			"mInputShown=false\nimeWindowVis=0x0",
		),
		{ visibility: "hidden", reason: "input_method_hidden" },
	);
	assert.deepEqual(
		uiActionToolInternals.classifyAndroidKeyboardState("unrelated dump"),
		{ visibility: "unknown", reason: "input_method_state_unavailable" },
	);
});

test("probeAndroidKeyboardState returns command evidence for input stability", async () => {
	setExecuteRunnerForTesting(async (command) => ({
		exitCode: 0,
		stdout: "mInputShown=true\nimeWindowVis=0x1",
		stderr: "",
	}));

	const state = await uiActionToolInternals.probeAndroidKeyboardState({
		repoRoot: "/tmp/repo",
		deviceId: "android-1",
	});

	assert.equal(state.checked, true);
	assert.equal(state.visibility, "visible");
	assert.equal(state.reason, "input_method_visible");
	assert.deepEqual(state.command, [
		"adb",
		"-s",
		"android-1",
		"shell",
		"dumpsys",
		"input_method",
	]);
	assert.equal(state.exitCode, 0);
});

test("tapWithMaestroTool dry-run honors local manual runner backend preview for iOS physical devices", async () => {
	const previousBackend = process.env.IOS_PHYSICAL_ACTION_BACKEND;
	try {
		process.env.IOS_PHYSICAL_ACTION_BACKEND = "local_manual_runner";
		const result = await tapWithMaestroTool({
			sessionId: "ios-physical-tap-local-preview",
			platform: "ios",
			deviceId: "00008101-000D482C1E78001E",
			x: 100,
			y: 220,
			dryRun: true,
		});

		assert.equal(result.status, "success");
		assert.equal(result.reasonCode, REASON_CODES.ok);
		assert.deepEqual(result.data.command, [
			"bash",
			"scripts/dev/run-ios-owned-physical-runner.sh",
			"execute-flow",
		]);
	} finally {
		if (previousBackend === undefined) {
			delete process.env.IOS_PHYSICAL_ACTION_BACKEND;
		} else {
			process.env.IOS_PHYSICAL_ACTION_BACKEND = previousBackend;
		}
	}
});

test("tapWithMaestroTool requires structured owned-runner result for local manual runner", async () => {
	const previousBackend = process.env.IOS_PHYSICAL_ACTION_BACKEND;
	setExecuteRunnerForTesting(async () => ({
		exitCode: 0,
		stdout: "xcodebuild noise",
		stderr: "",
	}));
	try {
		process.env.IOS_PHYSICAL_ACTION_BACKEND = "local_manual_runner";
		const result = await tapWithMaestroTool({
			sessionId: "ios-physical-tap-local-structured",
			platform: "ios",
			deviceId: "00008101-000D482C1E78001E",
			x: 100,
			y: 220,
			dryRun: false,
		});

		assert.equal(result.status, "failed");
		assert.equal(result.reasonCode, REASON_CODES.adapterError);
		assert.match(
			result.nextSuggestions.join("\n"),
			/structured owned-runner result/i,
		);
	} finally {
		if (previousBackend === undefined) {
			delete process.env.IOS_PHYSICAL_ACTION_BACKEND;
		} else {
			process.env.IOS_PHYSICAL_ACTION_BACKEND = previousBackend;
		}
	}
});

test("typeTextWithMaestroTool maps structured owned-runner failure to failed status", async () => {
	const previousBackend = process.env.IOS_PHYSICAL_ACTION_BACKEND;
	setExecuteRunnerForTesting(async () => ({
		exitCode: 0,
		stdout: `${OWNED_RUNNER_RESULT_PREFIX}{"commandId":"ios-physical-type-local-structured-type_text","status":"failed","reasonCode":"ACTION_TYPE_FAILED","durationMs":4,"data":{},"artifacts":[],"message":"native typing failed"}`,
		stderr: "",
	}));
	try {
		process.env.IOS_PHYSICAL_ACTION_BACKEND = "local_manual_runner";
		const result = await typeTextWithMaestroTool({
			sessionId: "ios-physical-type-local-structured",
			platform: "ios",
			deviceId: "00008101-000D482C1E78001E",
			text: "hello",
			dryRun: false,
		});

		assert.equal(result.status, "failed");
		assert.equal(result.reasonCode, REASON_CODES.actionTypeFailed);
		assert.match(result.nextSuggestions.join("\n"), /native typing failed/);
	} finally {
		if (previousBackend === undefined) {
			delete process.env.IOS_PHYSICAL_ACTION_BACKEND;
		} else {
			process.env.IOS_PHYSICAL_ACTION_BACKEND = previousBackend;
		}
	}
});

test("buildIosPhysicalActionExecutionPlan defaults to Maestro CLI backend", () => {
	const plan = buildIosPhysicalActionExecutionPlan(
		"00008101-000D482C1E78001E",
		"output/evidence/ios-physical-actions/demo/tap.maestro.yml",
		{},
	);
	assert.equal(plan.backend, "maestro_cli");
	assert.deepEqual(plan.envPatch, {});
	assert.deepEqual(plan.command.slice(0, 6), [
		"maestro",
		"test",
		"--platform",
		"ios",
		"--udid",
		"00008101-000D482C1E78001E",
	]);
});

test("buildIosPhysicalActionExecutionPlan builds local manual runner command when configured", () => {
	const plan = buildIosPhysicalActionExecutionPlan(
		"00008101-000D482C1E78001E",
		"output/evidence/ios-physical-actions/demo/type_text.maestro.yml",
		{ IOS_PHYSICAL_ACTION_BACKEND: "local_manual_runner" },
	);
	assert.equal(plan.backend, "local_manual_runner");
	assert.deepEqual(plan.command, [
		"bash",
		"scripts/dev/run-ios-owned-physical-runner.sh",
		"execute-flow",
	]);
	assert.equal(
		plan.envPatch.IOS_OWNED_RUNNER_UDID,
		"00008101-000D482C1E78001E",
	);
	assert.equal(
		plan.envPatch.IOS_OWNED_RUNNER_FLOW_PATH,
		"output/evidence/ios-physical-actions/demo/type_text.maestro.yml",
	);
});

test("classifyIosPhysicalStartupFailure classifies locked-device preflight failures", () => {
	const classified = uiActionToolInternals.classifyIosPhysicalStartupFailure({
		stderr: "xcodebuild: Device may be locked (deviceprep code: -3)",
		exitCode: 70,
	});
	assert.equal(classified.reasonCode, REASON_CODES.deviceUnavailable);
	assert.equal(classified.startupPhase, "preflight");
});

test("classifyIosPhysicalStartupFailure classifies code74 dtxproxy handshake failures", () => {
	const classified = uiActionToolInternals.classifyIosPhysicalStartupFailure({
		stderr:
			"Connection peer refused channel request for dtxproxy:XCTestDriverInterface:XCTestManager_IDEInterface",
		exitCode: 74,
	});
	assert.equal(classified.reasonCode, REASON_CODES.adapterError);
	assert.equal(classified.startupPhase, "xctest_handshake");
});

test("classifyIosPhysicalStartupFailure classifies invalid-signature install failures", () => {
	const classified = uiActionToolInternals.classifyIosPhysicalStartupFailure({
		stderr:
			"Failed to verify code signature of OwnedRunnerUITests-Runner.app : 0xe8008018 (The identity used to sign the executable is no longer valid.)",
		exitCode: 13,
	});
	assert.equal(classified.reasonCode, REASON_CODES.configurationError);
	assert.equal(classified.startupPhase, "preflight");
});

test("classifyIosPhysicalStartupFailure does not over-classify generic install failures as signature issues", () => {
	const classified = uiActionToolInternals.classifyIosPhysicalStartupFailure({
		stderr:
			"Unable to install test runner on device due to transient install service error",
		exitCode: 13,
	});
	assert.notEqual(classified.reasonCode, REASON_CODES.configurationError);
	assert.notEqual(classified.startupPhase, "preflight");
});

test("buildIosPhysicalFailureSuggestions gives signature-specific preflight guidance", () => {
	const suggestions = uiActionToolInternals.buildIosPhysicalFailureSuggestions({
		reasonCode: REASON_CODES.configurationError,
		startupPhase: "preflight",
		backend: "local_manual_runner",
		summaryLine:
			"Runner installation failed during iOS preflight because the test-runner code signature could not be validated on device.",
	});
	assert.equal(suggestions.length, 1);
	assert.match(suggestions[0], /currently valid Apple Development identity/i);
});

test("buildIosPhysicalFailureSuggestions keeps backend-specific fallback guidance", () => {
	const suggestions = uiActionToolInternals.buildIosPhysicalFailureSuggestions({
		reasonCode: REASON_CODES.adapterError,
		startupPhase: "xctest_handshake",
		backend: "local_manual_runner",
		summaryLine: "Runner exited before channel bootstrap completed.",
	});
	assert.equal(suggestions.length, 1);
	assert.match(suggestions[0], /manual-runner cache preparation/i);
});

test("buildIosPhysicalExecutionEvidencePaths keeps session-scoped deterministic artifact path", () => {
	const paths = buildIosPhysicalExecutionEvidencePaths(
		"/tmp/repo",
		"session-xyz",
		"tap",
	);
	assert.equal(
		paths.relativePath,
		"output/evidence/ios-physical-actions/session-xyz/tap.execution.md",
	);
});

test("buildOwnedRunnerActionEnv extracts tap action payload from flow content", () => {
	const envPatch = buildOwnedRunnerActionEnv({
		actionType: "tap",
		flowContent: [
			"appId: com.example.app",
			"---",
			"- tapOn:",
			"    point:",
			"      x: 120",
			"      y: 340",
		].join("\n"),
	});
	assert.equal(envPatch.IOS_OWNED_RUNNER_ACTION_TYPE, "tap");
	assert.equal(envPatch.IOS_OWNED_RUNNER_TARGET_BUNDLE_ID, "com.example.app");
	assert.equal(envPatch.IOS_OWNED_RUNNER_ACTION_X, "120");
	assert.equal(envPatch.IOS_OWNED_RUNNER_ACTION_Y, "340");
});

test("buildOwnedRunnerActionEnv extracts text payload from type_text flow content", () => {
	const envPatch = buildOwnedRunnerActionEnv({
		actionType: "type_text",
		flowContent: [
			"appId: com.example.app",
			"---",
			'- inputText: "hello world"',
		].join("\n"),
	});
	assert.equal(envPatch.IOS_OWNED_RUNNER_ACTION_TYPE, "type_text");
	assert.equal(envPatch.IOS_OWNED_RUNNER_TARGET_BUNDLE_ID, "com.example.app");
	assert.equal(envPatch.IOS_OWNED_RUNNER_ACTION_TEXT, "hello world");
});

test("buildOwnedRunnerActionEnv ignores wildcard flow appId and preserves action payload", () => {
	const envPatch = buildOwnedRunnerActionEnv({
		actionType: "tap",
		flowContent: ['appId: "*"', "---", "- tapOn:", '    point: "12,34"'].join(
			"\n",
		),
	});
	assert.equal(envPatch.IOS_OWNED_RUNNER_TARGET_BUNDLE_ID, undefined);
	assert.equal(envPatch.IOS_OWNED_RUNNER_ACTION_TYPE, "tap");
});

test("detectIosImeInputMismatch flags Pinyin U+2006 candidate corruption and non-ASCII mismatch", () => {
	const pinyinHint = detectIosImeInputMismatch("Folder1", "Folder\u20061");
	assert.ok(pinyinHint);
	assert.match(pinyinHint, /\\u2006/);
	assert.match(pinyinHint, /AppleKeyboards/);

	const cjkHint = detectIosImeInputMismatch("Notes", "笔记");
	assert.ok(cjkHint);
	assert.match(cjkHint, /non-ASCII IME/);

	assert.equal(detectIosImeInputMismatch("Notes", "Notes"), undefined);
});

test("classifyIosKeyboardStateFromNodes detects visible, hidden, and unknown keyboard states", () => {
	assert.deepEqual(
		classifyIosKeyboardStateFromNodes(
			[{ className: "Keyboard", clickable: false, enabled: true, scrollable: false }],
			"en_US@sw=QWERTY;hw=Automatic",
		),
		{
			visibility: "visible",
			reason: "ios_keyboard_hierarchy_visible",
			imeType: "en_US@sw=QWERTY;hw=Automatic",
		},
	);
	assert.deepEqual(
		classifyIosKeyboardStateFromNodes(
			[{ className: "TextField", clickable: true, enabled: true, scrollable: false }],
			"en_US@sw=QWERTY",
		),
		{
			visibility: "hidden",
			reason: "ios_keyboard_hierarchy_hidden",
			imeType: "en_US@sw=QWERTY",
		},
	);
	assert.deepEqual(classifyIosKeyboardStateFromNodes([]), {
		visibility: "unknown",
		reason: "ios_keyboard_hierarchy_unavailable",
	});
});

test("typeIntoElementWithMaestroTool records iOS keyboardState and IME focusCause without aborting when hardware keyboard keeps software keyboard hidden", async () => {
	let typedCount = 0;
	setExecuteRunnerForTesting(async (command) => {
		const joined = command.join(" ");
		if (joined.includes("defaults read -g AppleKeyboards")) {
			return {
				exitCode: 0,
				stdout: "(\n    \"zh_Hans-Pinyin@sw=Pinyin-Simplified;hw=Automatic\",\n    \"en_US@sw=QWERTY;hw=Automatic\"\n)\n",
				stderr: "",
			};
		}
		if (joined.includes("describe-ui")) {
			const val = typedCount > 0 ? "Note\u20061" : "";
			return {
				exitCode: 0,
				stdout: JSON.stringify([
					{
						type: "Application",
						frame: { x: 0, y: 0, width: 390, height: 844 },
						children: [
							{
								type: "TextField",
								AXUniqueId: "note-title",
								AXValue: val,
								frame: { x: 20, y: 120, width: 300, height: 44 },
							},
						],
					},
				]),
				stderr: "",
			};
		}
		if (joined.includes(" type ")) {
			typedCount += 1;
			return { exitCode: 0, stdout: "", stderr: "" };
		}
		return { exitCode: 0, stdout: "ok", stderr: "" };
	});

	const result = await typeIntoElementWithMaestroTool({
		sessionId: "ios-type-kb-ime",
		platform: "ios",
		deviceId: "11111111-1111-1111-1111-111111111111",
		resourceId: "note-title",
		value: "Note1",
		focusSettleDelayMs: 0,
	});

	assert.equal(typedCount, 1, "iOS must not abort typing just because software keyboard is hidden");
	assert.equal(result.status, "partial");
	assert.equal(result.reasonCode, REASON_CODES.actionTypeFailed);
	assert.equal(result.data.keyboardState?.platform, "ios");
	assert.equal(result.data.keyboardState?.beforeFocus, "hidden");
	assert.equal(result.data.keyboardState?.afterFocus, "hidden");
	assert.equal(
		result.data.keyboardState?.imeType,
		"zh_Hans-Pinyin@sw=Pinyin-Simplified;hw=Automatic",
	);
	assert.equal(result.data.keyboardState?.focusCause, "ios_non_latin_ime_interference");
});

test("classifyIosKeyboardStateFromNodes and findVisibleIosSoftwareKeyboard ignore off-screen UIKeyboardLayout nodes", () => {
	const offscreenNodes = [
		{ className: "Application", bounds: "[0,0][402,874]", clickable: false, enabled: true, scrollable: false, depth: 0 },
		{
			className: "Group",
			resourceId: "UIKeyboardLayoutStar Preview",
			bounds: "[0,918][402,1144]",
			clickable: false,
			enabled: true,
			scrollable: false,
		},
	];
	assert.equal(findVisibleIosSoftwareKeyboard(offscreenNodes, 874), null);
	assert.deepEqual(
		classifyIosKeyboardStateFromNodes(offscreenNodes, "en_US@sw=QWERTY"),
		{
			visibility: "hidden",
			reason: "ios_keyboard_hierarchy_hidden",
			imeType: "en_US@sw=QWERTY",
		},
	);

	const onscreenNodes = [
		{ className: "Application", bounds: "[0,0][402,874]", clickable: false, enabled: true, scrollable: false, depth: 0 },
		{
			className: "Group",
			resourceId: "UIKeyboardLayoutStar Preview",
			bounds: "[0,590][402,816]",
			clickable: false,
			enabled: true,
			scrollable: false,
		},
	];
	assert.equal(findVisibleIosSoftwareKeyboard(onscreenNodes)?.resourceId, "UIKeyboardLayoutStar Preview");
	assert.deepEqual(
		classifyIosKeyboardStateFromNodes(onscreenNodes, "en_US@sw=QWERTY"),
		{
			visibility: "visible",
			reason: "ios_keyboard_hierarchy_visible",
			imeType: "en_US@sw=QWERTY",
		},
	);
});

test("verifyTypedIosPostconditionWithHooks matches parent editable node beneath child StaticText in a single describe-point call and retries delayed AXValue flush", async () => {
	let singleCallCount = 0;
	const childOverlayVerification = await verifyTypedIosPostconditionWithHooks({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "pageObject.text.editor",
			className: "TextArea",
			text: "",
			contentDesc: "Editor",
			clickable: false,
			enabled: true,
			scrollable: false,
			bounds: "[40,120][340,260]",
		},
		resolvedQuery: { resourceId: "pageObject.text.editor" },
		resolvedPoint: { x: 160, y: 180 },
		typedValue: "Hello World",
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "160", "180"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => {
			singleCallCount += 1;
			return {
				command: ["describe-point", "160", "180"],
				probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
				execution: {
					exitCode: 0,
					stdout: JSON.stringify([
						{
							identifier: "pageObject.text.editor",
							type: "TextArea",
							AXValue: "Hello World",
							frame: { x: 40, y: 120, width: 300, height: 140 },
							children: [
								{
									type: "StaticText",
									AXLabel: "Hello World",
									frame: { x: 50, y: 130, width: 200, height: 100 },
								},
							],
						},
					]),
					stderr: "",
				},
			};
		},
	});
	assert.equal(childOverlayVerification.verified, true);
	assert.equal(singleCallCount, 1);

	let pollAttempt = 0;
	const delayedFlushVerification = await verifyTypedIosPostconditionWithHooks({
		repoRoot: process.cwd(),
		deviceId: "ios-sim-1",
		resolvedNode: {
			resourceId: "search.input",
			className: "TextField",
			text: "",
			contentDesc: "Search",
			clickable: true,
			enabled: true,
			scrollable: false,
			bounds: "[40,120][340,160]",
		},
		resolvedQuery: { resourceId: "search.input" },
		resolvedPoint: { x: 160, y: 140 },
		typedValue: "flushed",
		retryDelaysMs: [0, 0],
		runtimeHooks: {
			platform: "ios",
			requiresProbe: true,
			probeFailureReasonCode: REASON_CODES.configurationError,
			buildTapCommand: () => ["tap"],
			buildDescribePointCommand: () => ["describe-point", "160", "140"],
			buildTypeTextCommand: () => ["type"],
			buildSwipeCommand: () => ["swipe"],
			buildHierarchyCapturePreviewCommand: () => ["describe-all"],
			probeUnavailableSuggestion: () => "probe unavailable",
			tapDryRunSuggestion: "tap dry",
			tapFailureSuggestion: "tap failed",
			typeTextDryRunSuggestion: "type dry",
			typeTextFailureSuggestion: "type failed",
		},
		executeDescribePointCommand: async () => {
			pollAttempt += 1;
			return {
				command: ["describe-point", "160", "140"],
				probeExecution: { exitCode: 0, stdout: "ok", stderr: "" },
				execution: {
					exitCode: 0,
					stdout: JSON.stringify([
						{
							identifier: "search.input",
							type: "TextField",
							value: pollAttempt >= 2 ? "flushed" : "",
							frame: { x: 40, y: 120, width: 300, height: 40 },
						},
					]),
					stderr: "",
				},
			};
		},
	});
	assert.equal(delayedFlushVerification.verified, true);
	assert.equal(pollAttempt, 2);
});

test("probeIosKeyboardState with prefetchedNodes skips describe-ui runner calls", async () => {
	const commandsRun: string[] = [];
	setExecuteRunnerForTesting(async (command) => {
		commandsRun.push(command.join(" "));
		if (command.join(" ").includes("defaults read -g AppleKeyboards")) {
			return { exitCode: 0, stdout: '(\n "en_US@sw=QWERTY;hw=Automatic"\n)\n', stderr: "" };
		}
		throw new Error(`Unexpected runner call: ${command.join(" ")}`);
	});

	const probe = await probeIosKeyboardState({
		repoRoot: process.cwd(),
		deviceId: "11111111-1111-1111-1111-111111111111",
		prefetchedNodes: [
			{ className: "TextField", resourceId: "note-title", clickable: true, enabled: true, scrollable: false },
		],
	});

	assert.equal(probe.checked, true);
	assert.equal(probe.visibility, "hidden");
	assert.equal(probe.imeType, "en_US@sw=QWERTY;hw=Automatic");
	assert.equal(commandsRun.some((c) => c.includes("describe-ui")), false);
});
