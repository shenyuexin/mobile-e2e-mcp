import { runMacosTap, runMacosTypeText, runMacosTapElement, runMacosTypeIntoElement } from "./ui-action-macos.js";
import type {
	ReasonCode,
	ScrollAndResolveUiTargetData,
	ScrollAndTapElementData,
	ScrollAndTapElementInput,
	TapData,
	TapElementData,
	TapElementInput,
	TapInput,
	ToolResult,
	TypeIntoElementData,
	TypeIntoElementInput,
	TypeTextData,
	TypeTextInput,
	UiOrchestrationStepResult,
} from "@mobile-e2e-mcp/contracts";
import { ACTION_TYPES, REASON_CODES } from "@mobile-e2e-mcp/contracts";
import {
  buildMacosUnsupportedCommandEnvelope,
  buildMacosUnsupportedCommandsEnvelope,
  buildMacosUnsupportedResult,
  buildMacosUnsupportedScrollResolveData,
  buildMacosUnsupportedUiTargetResolution,
} from "./macos-phase0.js";
import { resolveRuntimeHookReasonCode, resolveRuntimeHookStatus } from "./platform-value-model.js";
import { evidencePaths } from "./artifact-paths.js";
import { isIosPhysicalDeviceId } from "./device-runtime.js";
import {
	buildDefaultDeviceId,
	DEFAULT_HARNESS_CONFIG_PATH,
	DEFAULT_RUNNER_PROFILE,
	loadHarnessSelection,
	resolveRepoPath,
} from "./harness-config.js";
import {
	buildAxeBatchClearFieldCommand,
	buildAxeBatchHidCommand,
	buildAxeClearFieldCommands,
	buildAxeEnhancedTypeCommand,
	encodeAsciiToAxeHidCommands,
	executeWithAxeInputStoppedRetry,
	isAxeQuarantinedError,
	isAxeHidQuarantinedError,
	axeHidQuarantineRecoveryHint,
	isAxeRejectedBeforeInputError,
	isAxeSelectedScreenUnsupportedError,
	markAxeSelectedScreenUnsupported,
	resolveAxeSelectedScreen,
} from "./ios-axe-input.js";
import { executeAxeCommandWithPool } from "./axe-serve-pool.js";
import { isIosSimulatorUdid, isNonLatinImeKeyboard } from "./ios-simulator-env.js";
import { buildFailureReason, hasExecuteRunnerTestOverride } from "./runtime-shared.js";
import { scrollAndResolveUiTargetWithMaestroTool } from "./ui-action-scroll.js";
// Extracted modules (Phase 19: keep facade under 1500 lines)
import {
	buildIosPhysicalActionFlowPaths,
	buildIosPhysicalFailureSuggestions,
	classifyIosPhysicalStartupFailure,
	executeIosPhysicalAction,
} from "./ui-action-tools-ios-physical.js";
import { resolveUiTargetWithMaestroTool } from "./ui-inspection-tools.js";
import {
	buildNonExecutedUiTargetResolution,
	parseIosInspectNodes,
	reasonCodeForResolutionStatus,
} from "./ui-model.js";
import { executeUiActionCommand } from "./ui-runtime.js";
import {
	classifyAndroidKeyboardState,
	probeAndroidKeyboardState,
} from "./ui-runtime-android.js";
import {
	buildIosPhysicalActionExecutionPlan,
	buildIosPhysicalTapFlowYaml,
	buildIosPhysicalTypeTextFlowYaml,
	isIosSimulatorOnlyIdbActionError,
	resolveIosPhysicalActionBackend,
	verifyResolvedIosPointWithHooks,
} from "./ui-runtime-ios.js";
import {
	resolveUiRuntimePlatformHooks,
	type UiKeyboardStateProbe,
} from "./ui-runtime-platform.js";
import {
	buildMissingPlatformSuggestion,
	buildUiQuery,
	buildUnknownUiDumpOutputPath,
} from "./ui-tool-shared.js";
import {
	buildResolutionNextSuggestions,
	DEFAULT_SCROLL_DURATION_MS,
	DEFAULT_SCROLL_MAX_SWIPES,
	normalizeScrollDirection,
} from "./ui-tool-utils.js";

function isOkReasonCode(reasonCode: ReasonCode): boolean {
	return reasonCode === REASON_CODES.ok;
}

function toTypeIntoKeyboardState(
	beforeFocus?: UiKeyboardStateProbe,
	afterFocus?: UiKeyboardStateProbe,
	focusCause?: string,
): TypeIntoElementData["keyboardState"] | undefined {
	if (!beforeFocus && !afterFocus) {
		return undefined;
	}
	const latest = afterFocus ?? beforeFocus;
	const imeType = latest?.imeType ?? beforeFocus?.imeType;
	return {
		checked: true,
		platform: latest?.platform ?? "android",
		...(beforeFocus ? { beforeFocus: beforeFocus.visibility } : {}),
		...(afterFocus ? { afterFocus: afterFocus.visibility } : {}),
		reason: latest?.reason,
		...(imeType ? { imeType } : {}),
		...(focusCause ? { focusCause } : {}),
		command: latest?.command,
		exitCode: latest?.exitCode,
	};
}

async function tapResolvedTarget(
	input: ScrollAndTapElementInput,
	resolveResult: ToolResult<ScrollAndResolveUiTargetData>,
	overrides?: {
		verifyResolvedIosPoint?: typeof verifyResolvedIosPointWithHooks;
	},
): Promise<ToolResult<TapElementData>> {
	const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
	const platform = input.platform ?? "android";
	const resolution = resolveResult.data.resolution;
	if (
		!resolution.resolvedPoint ||
		!resolution.resolvedBounds ||
		!resolution.matchedNode
	) {
		return {
			status: "partial",
			reasonCode: reasonCodeForResolutionStatus(resolution.status),
			sessionId: input.sessionId,
			durationMs: 0,
			attempts: 1,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query: resolveResult.data.query,
				matchCount: resolution.matchCount,
				resolution,
				matchedNode: resolution.matchedNode,
				resolvedBounds: resolution.resolvedBounds,
				resolvedX: resolution.resolvedPoint?.x,
				resolvedY: resolution.resolvedPoint?.y,
				command: [],
				exitCode: null,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: buildResolutionNextSuggestions(
				resolution.status,
				"scroll_and_tap_element",
				resolution,
			),
		};
	}
	const repoRoot = resolveRepoPath();
	const runtimeHooks = resolveUiRuntimePlatformHooks(platform);

	if (runtimeHooks.verifyResolvedPoint && !input.dryRun) {
		const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
		const selection = await loadHarnessSelection(
			repoRoot,
			platform,
			runnerProfile,
			input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
		);
		const deviceId =
			input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(platform);
		const verify =
			overrides?.verifyResolvedIosPoint ?? runtimeHooks.verifyResolvedPoint;
		const verification = await verify({
			repoRoot,
			deviceId,
			resolvedNode: resolution.matchedNode,
			resolvedQuery: resolveResult.data.query,
			resolvedPoint: resolution.resolvedPoint,
			runtimeHooks,
		});
		if (!verification.verified && verification.reasonCode) {
			return {
				status: "partial",
				reasonCode: verification.reasonCode,
				sessionId: input.sessionId,
				durationMs: 0,
				attempts: 1,
				artifacts: resolveResult.artifacts,
				data: {
					dryRun: false,
					runnerProfile,
					query: resolveResult.data.query,
					matchCount: resolution.matchCount,
					resolution,
					matchedNode: resolution.matchedNode,
					resolvedBounds: resolution.resolvedBounds,
					resolvedX: resolution.resolvedPoint.x,
					resolvedY: resolution.resolvedPoint.y,
					command: verification.command,
					exitCode: verification.exitCode,
					supportLevel: resolveResult.data.supportLevel,
				},
				nextSuggestions: [
					"The resolved iOS selector could not be confirmed at the target point. Refresh the hierarchy or scroll the element into a cleaner viewport before retrying.",
				],
			};
		}
	}

	const tapResult = await tapWithMaestroTool({
		sessionId: input.sessionId,
		platform,
		runnerProfile: input.runnerProfile,
		harnessConfigPath: input.harnessConfigPath,
		deviceId: input.deviceId,
		x: resolution.resolvedPoint.x,
		y: resolution.resolvedPoint.y,
		dryRun: input.dryRun,
	});

	return {
		status: tapResult.status,
		reasonCode: tapResult.reasonCode,
		sessionId: input.sessionId,
		durationMs: tapResult.durationMs,
		attempts: tapResult.attempts,
		artifacts: tapResult.artifacts,
		data: {
			dryRun: Boolean(input.dryRun),
			runnerProfile,
			query: resolveResult.data.query,
			matchCount: resolution.matchCount,
			resolution,
			matchedNode: resolution.matchedNode,
			resolvedBounds: resolution.resolvedBounds,
			resolvedX: resolution.resolvedPoint.x,
			resolvedY: resolution.resolvedPoint.y,
			command: tapResult.data.command,
			exitCode: tapResult.data.exitCode,
			supportLevel: resolveResult.data.supportLevel,
		},
		nextSuggestions: tapResult.nextSuggestions,
	};
}

// iOS physical action helpers extracted to ui-action-tools-ios-physical.ts (Phase 19)
// Re-exported for testability:
export {
	buildIosPhysicalActionFlowPaths,
	buildIosPhysicalExecutionEvidencePaths,
	buildIosPhysicalFailureSuggestions,
	buildOwnedRunnerActionEnv,
	classifyIosPhysicalStartupFailure,
	executeIosPhysicalAction,
	persistIosPhysicalExecutionEvidence,
} from "./ui-action-tools-ios-physical.js";

export const uiActionToolInternals = {
	tapResolvedTarget,
	classifyIosPhysicalStartupFailure,
	buildIosPhysicalFailureSuggestions,
	verifyResolvedIosPoint: verifyResolvedIosPointWithHooks,
	classifyAndroidKeyboardState,
	probeAndroidKeyboardState,
};

export async function tapWithMaestroTool(
	input: TapInput,
): Promise<ToolResult<TapData>> {
	const startTime = Date.now();
  if (input.platform === "macos") {
    return runMacosTap(input, startTime);
  }
  if (
    input.platform !== undefined
    && (
      (input.button !== undefined && input.button !== "left")
      || (input.clickCount !== undefined && input.clickCount !== 1)
      || (input.modifiers !== undefined && input.modifiers.length > 0)
    )
  ) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.unsupportedOperation,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
        x: input.x,
        y: input.y,
        command: [],
        exitCode: null,
      },
      nextSuggestions: [
        "Desktop mouse button, clickCount and modifiers are only supported on platform macos; mobile taps stay left-click/single.",
      ],
    };
  }
if (!input.platform) {
		return {
			status: "failed",
			reasonCode: REASON_CODES.configurationError,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: [],
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
				x: input.x,
				y: input.y,
				command: [],
				exitCode: null,
			},
			nextSuggestions: [buildMissingPlatformSuggestion(ACTION_TYPES.tap)],
		};
	}
	const repoRoot = resolveRepoPath();
	const runtimeHooks = resolveUiRuntimePlatformHooks(input.platform);
	const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
	const selection = await loadHarnessSelection(
		repoRoot,
		input.platform,
		runnerProfile,
		input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
	);
	const deviceId =
		input.deviceId ??
		selection.deviceId ??
		buildDefaultDeviceId(input.platform);

	const command = runtimeHooks.buildTapCommand(deviceId, input.x, input.y);
	const isIosPhysicalTarget =
		input.platform === "ios" && isIosPhysicalDeviceId(deviceId);
	const iosPhysicalFlowPaths = isIosPhysicalTarget
		? buildIosPhysicalActionFlowPaths(
				repoRoot,
				input.sessionId,
				ACTION_TYPES.tap,
			)
		: undefined;
	const iosPhysicalCommand =
		isIosPhysicalTarget && iosPhysicalFlowPaths
			? buildIosPhysicalActionExecutionPlan(
					deviceId,
					iosPhysicalFlowPaths.relativePath,
				).command
			: undefined;
	if (input.dryRun) {
		return {
			status: "success",
			reasonCode: REASON_CODES.ok,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: [],
			data: {
				dryRun: true,
				runnerProfile,
				x: input.x,
				y: input.y,
				command: iosPhysicalCommand ?? command,
				exitCode: 0,
			},
			nextSuggestions: [
				isIosPhysicalTarget
					? `Run tap without dryRun to execute an iOS physical-device Maestro point flow (${evidencePaths.iosPhysicalActions()}/<sessionId>/tap.maestro.yml).`
					: runtimeHooks.tapDryRunSuggestion,
			],
		};
	}

	if (isIosPhysicalTarget) {
		const execution = await executeIosPhysicalAction({
			repoRoot,
			deviceId,
			sessionId: input.sessionId,
			actionType: ACTION_TYPES.tap,
			flowContent: buildIosPhysicalTapFlowYaml(input.x, input.y),
			targetAppId: selection.appId,
			requireStructuredOwnedRunnerResult:
				resolveIosPhysicalActionBackend() === "local_manual_runner",
		});
		return {
			status: isOkReasonCode(execution.reasonCode) ? "success" : "failed",
			reasonCode: execution.reasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: execution.artifacts,
			data: {
				dryRun: false,
				runnerProfile,
				x: input.x,
				y: input.y,
				command: execution.fallbackUsed
					? ["fallback:maestro_cli", ...execution.command]
					: execution.command,
				exitCode: execution.exitCode,
			},
			nextSuggestions: execution.nextSuggestions,
		};
	}

	const { result: actionResult, retryCount } = await executeWithAxeInputStoppedRetry(
		command,
		() =>
			executeUiActionCommand({
				repoRoot,
				command,
				requiresProbe: runtimeHooks.requiresProbe,
				probeRuntimeAvailability: runtimeHooks.probeRuntimeAvailability,
			}),
	);
	const attempts = 1 + retryCount;
	if (!actionResult.execution) {
		return {
			status: "partial",
			reasonCode: runtimeHooks.probeFailureReasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts,
			artifacts: [],
			data: {
				dryRun: false,
				runnerProfile,
				x: input.x,
				y: input.y,
				command,
				exitCode: actionResult.probeExecution?.exitCode ?? null,
			},
			nextSuggestions: [
				runtimeHooks.probeUnavailableSuggestion(ACTION_TYPES.tap),
			],
		};
	}

	const execution = actionResult.execution;
	const simulatorOnlyIdbError =
		input.platform === "ios" &&
		isIosPhysicalDeviceId(deviceId) &&
		isIosSimulatorOnlyIdbActionError(execution.stderr);
	const tapReasonCode = simulatorOnlyIdbError
		? REASON_CODES.unsupportedOperation
		: buildFailureReason(execution.stderr, execution.exitCode);
	const trimmedStderr = execution.stderr.trim();
	const tapSuggestions =
		execution.exitCode === 0
			? []
			: simulatorOnlyIdbError
				? [
						"Direct iOS tap failed. For simulators, verify axe is installed (brew install cameroncooke/axe/axe). For physical devices, verify WDA is running (iproxy 8100 8100 --udid <udid>).",
					]
				: [
						runtimeHooks.tapFailureSuggestion,
						...(trimmedStderr.length > 0 ? [`Command stderr: ${trimmedStderr.slice(0, 240)}`] : []),
					];
	return {
		status: execution.exitCode === 0 ? "success" : "failed",
		reasonCode: execution.exitCode === 0 ? REASON_CODES.ok : tapReasonCode,
		sessionId: input.sessionId,
		durationMs: Date.now() - startTime,
		attempts,
		artifacts: [],
		data: {
			dryRun: false,
			runnerProfile,
			x: input.x,
			y: input.y,
			command,
			exitCode: execution.exitCode,
		},
		nextSuggestions: tapSuggestions,
	};
}

export async function typeTextWithMaestroTool(
	input: TypeTextInput,
): Promise<ToolResult<TypeTextData>> {
	const startTime = Date.now();
  if (input.platform === "macos") {
    return runMacosTypeText(input, startTime);
  }
if (!input.platform) {
		return {
			status: "failed",
			reasonCode: REASON_CODES.configurationError,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: [],
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
				text: input.text,
				command: [],
				exitCode: null,
			},
			nextSuggestions: [buildMissingPlatformSuggestion("type_text")],
		};
	}
	const repoRoot = resolveRepoPath();
	const runtimeHooks = resolveUiRuntimePlatformHooks(input.platform);
	const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
	const selection = await loadHarnessSelection(
		repoRoot,
		input.platform,
		runnerProfile,
		input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
	);
	const deviceId =
		input.deviceId ??
		selection.deviceId ??
		buildDefaultDeviceId(input.platform);

	const command = runtimeHooks.buildTypeTextCommand(deviceId, input.text);
	const isIosPhysicalTarget =
		input.platform === "ios" && isIosPhysicalDeviceId(deviceId);
	const iosPhysicalFlowPaths = isIosPhysicalTarget
		? buildIosPhysicalActionFlowPaths(repoRoot, input.sessionId, "type_text")
		: undefined;
	const iosPhysicalCommand =
		isIosPhysicalTarget && iosPhysicalFlowPaths
			? buildIosPhysicalActionExecutionPlan(
					deviceId,
					iosPhysicalFlowPaths.relativePath,
				).command
			: undefined;
	if (input.dryRun) {
		return {
			status: resolveRuntimeHookStatus(runtimeHooks.platform),
			reasonCode: resolveRuntimeHookReasonCode(runtimeHooks.platform),
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: [],
			data: {
				dryRun: true,
				runnerProfile,
				text: input.text,
				command: iosPhysicalCommand ?? command,
				exitCode: 0,
			},
			nextSuggestions: [
				isIosPhysicalTarget
					? `Run type_text without dryRun to execute an iOS physical-device Maestro input flow (${evidencePaths.iosPhysicalActions()}/<sessionId>/type_text.maestro.yml).`
					: runtimeHooks.typeTextDryRunSuggestion,
			],
		};
	}

	if (isIosPhysicalTarget) {
		const execution = await executeIosPhysicalAction({
			repoRoot,
			deviceId,
			sessionId: input.sessionId,
			actionType: "type_text",
			flowContent: buildIosPhysicalTypeTextFlowYaml(input.text),
			targetAppId: selection.appId,
			requireStructuredOwnedRunnerResult:
				resolveIosPhysicalActionBackend() === "local_manual_runner",
		});
		return {
			status: isOkReasonCode(execution.reasonCode) ? "success" : "failed",
			reasonCode: execution.reasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: execution.artifacts,
			data: {
				dryRun: false,
				runnerProfile,
				text: input.text,
				command: execution.fallbackUsed
					? ["fallback:maestro_cli", ...execution.command]
					: execution.command,
				exitCode: execution.exitCode,
			},
			nextSuggestions: execution.nextSuggestions,
		};
	}

	const { result: actionResult, retryCount } = await executeWithAxeInputStoppedRetry(
		command,
		() =>
			executeUiActionCommand({
				repoRoot,
				command,
				requiresProbe: runtimeHooks.requiresProbe,
				probeRuntimeAvailability: runtimeHooks.probeRuntimeAvailability,
			}),
	);
	const attempts = 1 + retryCount;
	if (!actionResult.execution) {
		return {
			status: "partial",
			reasonCode: runtimeHooks.probeFailureReasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts,
			artifacts: [],
			data: {
				dryRun: false,
				runnerProfile,
				text: input.text,
				command,
				exitCode: actionResult.probeExecution?.exitCode ?? null,
			},
			nextSuggestions: [runtimeHooks.probeUnavailableSuggestion("type_text")],
		};
	}

	const execution = actionResult.execution;
	const simulatorOnlyIdbError =
		input.platform === "ios" &&
		isIosPhysicalDeviceId(deviceId) &&
		isIosSimulatorOnlyIdbActionError(execution.stderr);
	const typeReasonCode = simulatorOnlyIdbError
		? REASON_CODES.unsupportedOperation
		: buildFailureReason(execution.stderr, execution.exitCode);
	const typeSuggestions =
		execution.exitCode === 0
			? []
			: simulatorOnlyIdbError
				? [
						"Direct iOS type_text failed. For simulators, verify axe is installed (brew install cameroncooke/axe/axe). For physical devices, verify WDA is running (iproxy 8100 8100 --udid <udid>).",
					]
				: [runtimeHooks.typeTextFailureSuggestion];
	return {
		status: execution.exitCode === 0 ? "success" : "failed",
		reasonCode: execution.exitCode === 0 ? REASON_CODES.ok : typeReasonCode,
		sessionId: input.sessionId,
		durationMs: Date.now() - startTime,
		attempts,
		artifacts: [],
		data: {
			dryRun: false,
			runnerProfile,
			text: input.text,
			command,
			exitCode: execution.exitCode,
		},
		nextSuggestions: typeSuggestions,
	};
}

export async function tapElementWithMaestroTool(
	input: TapElementInput,
): Promise<ToolResult<TapElementData>> {
	const startTime = Date.now();
  if (input.platform === "macos") {
    return runMacosTapElement(input, startTime);
  }
  if (
    input.platform !== undefined
    && (
      (input.button !== undefined && input.button !== "left")
      || (input.clickCount !== undefined && input.clickCount !== 1)
      || (input.modifiers !== undefined && input.modifiers.length > 0)
    )
  ) {
    return {
      status: "failed",
      reasonCode: REASON_CODES.unsupportedOperation,
      sessionId: input.sessionId,
      durationMs: Date.now() - startTime,
      attempts: 1,
      artifacts: [],
      data: {
        dryRun: Boolean(input.dryRun),
        runnerProfile: input.runnerProfile ?? DEFAULT_RUNNER_PROFILE,
        query: buildUiQuery(input),
        command: [],
        exitCode: null,
        supportLevel: "partial",
      },
      nextSuggestions: [
        "Desktop mouse button, clickCount and modifiers are only supported on platform macos.",
      ],
    };
  }
if (!input.platform) {
		const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
		const query = buildUiQuery(input);
		return {
			status: "failed",
			reasonCode: REASON_CODES.configurationError,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: [],
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				command: [],
				exitCode: null,
				supportLevel: "partial",
			},
			nextSuggestions: [
				buildMissingPlatformSuggestion(ACTION_TYPES.tapElement),
			],
		};
	}
	const platform = input.platform;
	const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
	const repoRoot = resolveRepoPath();
	const runtimeHooks = resolveUiRuntimePlatformHooks(platform);
	const resolveResult = await resolveUiTargetWithMaestroTool({
		sessionId: input.sessionId,
		platform,
		runnerProfile: input.runnerProfile,
		harnessConfigPath: input.harnessConfigPath,
		deviceId: input.deviceId,
		outputPath: input.outputPath,
		resourceId: input.resourceId,
		contentDesc: input.contentDesc,
		text: input.text,
		className: input.className,
		clickable: input.clickable,
		limit: input.limit,
		dryRun: input.dryRun,
	});
	const query = resolveResult.data.query;

	if (resolveResult.status === "failed") {
		return {
			status: "failed",
			reasonCode: resolveResult.reasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				matchCount: resolveResult.data.resolution.matchCount,
				resolution: resolveResult.data.resolution,
				matchedNode: resolveResult.data.resolution.matchedNode,
				resolvedBounds: resolveResult.data.resolution.resolvedBounds,
				resolvedX: resolveResult.data.resolution.resolvedPoint?.x,
				resolvedY: resolveResult.data.resolution.resolvedPoint?.y,
				command: resolveResult.data.command,
				exitCode: resolveResult.data.exitCode,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: resolveResult.nextSuggestions,
		};
	}

	const resolution = resolveResult.data.resolution;
	if (
		input.dryRun &&
		(resolution.status === "unsupported" ||
			resolution.status === "not_executed")
	) {
		return {
			status: "partial",
			reasonCode: REASON_CODES.unsupportedOperation,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: true,
				runnerProfile,
				query,
				matchCount: resolution.matchCount,
				resolution,
				matchedNode: resolution.matchedNode,
				resolvedBounds: resolution.resolvedBounds,
				resolvedX: resolution.resolvedPoint?.x,
				resolvedY: resolution.resolvedPoint?.y,
				command: resolveResult.data.command,
				exitCode: resolveResult.data.exitCode,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: [
				"tap_element dry-run does not resolve live UI selectors. Run resolve_ui_target or tap_element without --dry-run to resolve against the current hierarchy.",
			],
		};
	}
	if (
		resolveResult.status !== "success" ||
		!resolution.resolvedPoint ||
		!resolution.resolvedBounds ||
		!resolution.matchedNode
	) {
		return {
			status: "partial",
			reasonCode: resolveResult.reasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				matchCount: resolution.matchCount,
				resolution,
				matchedNode: resolution.matchedNode,
				resolvedBounds: resolution.resolvedBounds,
				resolvedX: resolution.resolvedPoint?.x,
				resolvedY: resolution.resolvedPoint?.y,
				command: resolveResult.data.command,
				exitCode: resolveResult.data.exitCode,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: buildResolutionNextSuggestions(
				resolution.status,
				ACTION_TYPES.tapElement,
				resolution,
			),
		};
	}

	if (runtimeHooks.verifyResolvedPoint && !input.dryRun) {
		const selection = await loadHarnessSelection(
			repoRoot,
			platform,
			runnerProfile,
			input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
		);
		const deviceId =
			input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(platform);
		const verification = await runtimeHooks.verifyResolvedPoint({
			repoRoot,
			deviceId,
			resolvedNode: resolution.matchedNode,
			resolvedQuery: query,
			resolvedPoint: resolution.resolvedPoint,
			runtimeHooks,
		});
		if (!verification.verified && verification.reasonCode) {
			return {
				status: "partial",
				reasonCode: verification.reasonCode,
				sessionId: input.sessionId,
				durationMs: Date.now() - startTime,
				attempts: resolveResult.attempts + 1,
				artifacts: resolveResult.artifacts,
				data: {
					dryRun: false,
					runnerProfile,
					query,
					matchCount: resolution.matchCount,
					resolution,
					matchedNode: resolution.matchedNode,
					resolvedBounds: resolution.resolvedBounds,
					resolvedX: resolution.resolvedPoint.x,
					resolvedY: resolution.resolvedPoint.y,
					command: verification.command,
					exitCode: verification.exitCode,
					supportLevel: resolveResult.data.supportLevel,
				},
				nextSuggestions: [
					"The resolved iOS selector could not be confirmed at the target point. Refresh the hierarchy or scroll the element into a cleaner viewport before retrying tap_element.",
				],
			};
		}
	}

	const tapResult = await tapWithMaestroTool({
		sessionId: input.sessionId,
		platform,
		runnerProfile: input.runnerProfile,
		harnessConfigPath: input.harnessConfigPath,
		deviceId: input.deviceId,
		x: resolution.resolvedPoint.x,
		y: resolution.resolvedPoint.y,
		dryRun: input.dryRun,
	});
	return {
		status: tapResult.status,
		reasonCode: tapResult.reasonCode,
		sessionId: input.sessionId,
		durationMs: Date.now() - startTime,
		attempts: resolveResult.attempts + tapResult.attempts,
		artifacts: resolveResult.artifacts,
		data: {
			dryRun: Boolean(input.dryRun),
			runnerProfile,
			query,
			matchCount: resolution.matchCount,
			resolution,
			matchedNode: resolution.matchedNode,
			resolvedBounds: resolution.resolvedBounds,
			resolvedX: resolution.resolvedPoint.x,
			resolvedY: resolution.resolvedPoint.y,
			command: tapResult.data.command,
			exitCode: tapResult.data.exitCode,
			supportLevel: resolveResult.data.supportLevel,
		},
		nextSuggestions: tapResult.nextSuggestions,
	};
}

export async function typeIntoElementWithMaestroTool(
	input: TypeIntoElementInput,
): Promise<ToolResult<TypeIntoElementData>> {
	const startTime = Date.now();
  if (input.platform === "macos") {
    return runMacosTypeIntoElement(input, startTime);
  }
if (!input.platform) {
		const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
		const query = buildUiQuery(input);
		return {
			status: "failed",
			reasonCode: REASON_CODES.configurationError,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: [],
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				value: input.value,
				resolution: buildNonExecutedUiTargetResolution(query, "partial"),
				commands: [],
				exitCode: null,
				supportLevel: "partial",
			},
			nextSuggestions: [
				buildMissingPlatformSuggestion(ACTION_TYPES.typeIntoElement),
			],
		};
	}
	const platform = input.platform;
	const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
	const repoRoot = resolveRepoPath();
	const runtimeHooks = resolveUiRuntimePlatformHooks(platform);
	const resolveResult = await resolveUiTargetWithMaestroTool({
		sessionId: input.sessionId,
		platform,
		runnerProfile: input.runnerProfile,
		harnessConfigPath: input.harnessConfigPath,
		deviceId: input.deviceId,
		outputPath: input.outputPath,
		resourceId: input.resourceId,
		contentDesc: input.contentDesc,
		text: input.text,
		className: input.className,
		clickable: input.clickable,
		limit: input.limit,
		dryRun: input.dryRun,
	});
	const query = resolveResult.data.query;
	const resolution = resolveResult.data.resolution;

	if (resolveResult.status === "failed") {
		return {
			status: "failed",
			reasonCode: resolveResult.reasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				value: input.value,
				resolution,
				commands:
					resolveResult.data.command.length > 0
						? [resolveResult.data.command]
						: [],
				exitCode: resolveResult.data.exitCode,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: resolveResult.nextSuggestions,
		};
	}

	if (
		input.dryRun &&
		(resolution.status === "unsupported" ||
			resolution.status === "not_executed")
	) {
		return {
			status: "partial",
			reasonCode: REASON_CODES.unsupportedOperation,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: true,
				runnerProfile,
				query,
				value: input.value,
				resolution,
				commands:
					resolveResult.data.command.length > 0
						? [resolveResult.data.command]
						: [],
				exitCode: resolveResult.data.exitCode,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: [
				"type_into_element dry-run does not resolve live UI selectors. Run resolve_ui_target or type_into_element without --dry-run to resolve against the current hierarchy.",
			],
		};
	}

	if (resolveResult.status !== "success" || !resolution.resolvedPoint) {
		return {
			status: "partial",
			reasonCode: resolveResult.reasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				value: input.value,
				resolution,
				commands: [],
				exitCode: resolveResult.data.exitCode,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: buildResolutionNextSuggestions(
				resolution.status,
				ACTION_TYPES.typeIntoElement,
				resolution,
			),
		};
	}

	if (
		runtimeHooks.verifyResolvedPoint &&
		!input.dryRun &&
		resolution.matchedNode
	) {
		const selection = await loadHarnessSelection(
			repoRoot,
			platform,
			runnerProfile,
			input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
		);
		const deviceId =
			input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(platform);
		const verification = await runtimeHooks.verifyResolvedPoint({
			repoRoot,
			deviceId,
			resolvedNode: resolution.matchedNode,
			resolvedQuery: query,
			resolvedPoint: resolution.resolvedPoint,
			runtimeHooks,
		});
		if (!verification.verified && verification.reasonCode) {
			return {
				status: "partial",
				reasonCode: verification.reasonCode,
				sessionId: input.sessionId,
				durationMs: Date.now() - startTime,
				attempts: resolveResult.attempts + 1,
				artifacts: resolveResult.artifacts,
				data: {
					dryRun: false,
					runnerProfile,
					query,
					value: input.value,
					resolution,
					commands: [verification.command],
					exitCode: verification.exitCode,
					supportLevel: resolveResult.data.supportLevel,
				},
				nextSuggestions: [
					"The resolved iOS selector could not be confirmed at the focus point. Refresh the hierarchy or scroll the element into a cleaner viewport before retrying type_into_element.",
				],
			};
		}
	}

	let resolvedTypeDeviceId: string | undefined;
	if (!input.dryRun && (runtimeHooks.probeKeyboardState || runtimeHooks.settleAfterFocus || runtimeHooks.verifyTypedPostcondition)) {
		const selection = await loadHarnessSelection(
			repoRoot,
			platform,
			runnerProfile,
			input.harnessConfigPath ?? DEFAULT_HARNESS_CONFIG_PATH,
		);
		resolvedTypeDeviceId =
			input.deviceId ?? selection.deviceId ?? buildDefaultDeviceId(platform);
	}

	let keyboardBeforeFocus: UiKeyboardStateProbe | undefined;
	let keyboardAfterFocus: UiKeyboardStateProbe | undefined;
	if (!input.dryRun && runtimeHooks.probeKeyboardState && resolvedTypeDeviceId) {
		const prefetchedNodes =
			platform === "ios" && resolveResult.data.content
				? parseIosInspectNodes(resolveResult.data.content)
				: undefined;
		keyboardBeforeFocus = await runtimeHooks.probeKeyboardState({
			repoRoot,
			deviceId: resolvedTypeDeviceId,
			...(prefetchedNodes && prefetchedNodes.length > 0 ? { prefetchedNodes } : {}),
		});
	}

	const focusResult = await tapWithMaestroTool({
		sessionId: input.sessionId,
		platform,
		runnerProfile: input.runnerProfile,
		harnessConfigPath: input.harnessConfigPath,
		deviceId: input.deviceId,
		x: resolution.resolvedPoint.x,
		y: resolution.resolvedPoint.y,
		dryRun: input.dryRun,
	});
	const focusCommand = focusResult.data.command;

	if (focusResult.status === "failed") {
		return {
			status: "failed",
			reasonCode: REASON_CODES.actionFocusFailed,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: resolveResult.attempts + focusResult.attempts,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				value: input.value,
				resolution,
				commands: [focusCommand],
				exitCode: focusResult.data.exitCode,
				supportLevel: resolveResult.data.supportLevel,
				keyboardState: toTypeIntoKeyboardState(keyboardBeforeFocus, undefined, "focus_tap_failed"),
			},
			nextSuggestions: focusResult.nextSuggestions,
		};
	}

	if (!input.dryRun && runtimeHooks.probeKeyboardState && resolvedTypeDeviceId) {
		keyboardAfterFocus = await runtimeHooks.probeKeyboardState({
			repoRoot,
			deviceId: resolvedTypeDeviceId,
		});
		if (keyboardAfterFocus.visibility === "hidden" && runtimeHooks.settleBeforeKeyboardRecheck) {
			await runtimeHooks.settleBeforeKeyboardRecheck();
			keyboardAfterFocus = await runtimeHooks.probeKeyboardState({
				repoRoot,
				deviceId: resolvedTypeDeviceId,
			});
		}
		// Only Android treats hidden software IME after focus as a focus failure;
		// iOS simulators with Hardware Keyboard attached keep the software keyboard hidden.
		if (platform === "android" && keyboardAfterFocus.visibility === "hidden") {
			return {
				status: "partial",
				reasonCode: REASON_CODES.actionFocusFailed,
				sessionId: input.sessionId,
				durationMs: Date.now() - startTime,
				attempts: resolveResult.attempts + focusResult.attempts + 1,
				artifacts: resolveResult.artifacts,
				data: {
					dryRun: false,
					runnerProfile,
					query,
					value: input.value,
					resolution,
					commands: [focusCommand, keyboardAfterFocus.command],
					exitCode: keyboardAfterFocus.exitCode,
					supportLevel: resolveResult.data.supportLevel,
					keyboardState: toTypeIntoKeyboardState(
						keyboardBeforeFocus,
						keyboardAfterFocus,
						"android_ime_not_shown_after_tap",
					),
				},
				nextSuggestions: [
					"The Android keyboard did not appear after focusing the target field. Re-resolve the input field, verify it is editable and enabled, then retry type_into_element.",
				],
			};
		}
	}

	if (!input.dryRun && runtimeHooks.settleAfterFocus && resolvedTypeDeviceId) {
		await runtimeHooks.settleAfterFocus({
			repoRoot,
			deviceId: resolvedTypeDeviceId,
			settleDelayMs: input.focusSettleDelayMs,
		});
	}

	const keyboardState = toTypeIntoKeyboardState(
		keyboardBeforeFocus,
		keyboardAfterFocus,
	);
	const isIosSimulator =
		platform === "ios" &&
		resolvedTypeDeviceId !== undefined &&
		isIosSimulatorUdid(resolvedTypeDeviceId) &&
		!input.dryRun;

	const runAxeTypeOnce = async (cmd: string[]) => {
		const { result, retryCount } = await executeWithAxeInputStoppedRetry(cmd, () =>
			executeUiActionCommand({
				repoRoot,
				command: cmd,
				requiresProbe: false,
			}),
		);
		return {
			command: cmd,
			execution: result.execution,
			attempts: 1 + retryCount,
		};
	};

	const runAxeClearField = async (deviceId: string) => {
		if (!hasExecuteRunnerTestOverride()) {
			const batchCmd = buildAxeBatchClearFieldCommand(deviceId);
			const batchRes = await runAxeTypeOnce(batchCmd);
			if (batchRes.execution?.exitCode === 0 || isAxeQuarantinedError(batchRes.execution)) {
				return {
					executed: [batchCmd],
					attempts: batchRes.attempts,
					quarantined: isAxeQuarantinedError(batchRes.execution),
					exitCode: batchRes.execution?.exitCode ?? (isAxeQuarantinedError(batchRes.execution) ? 1 : 0),
				};
			}
		}
		const clearCommands = buildAxeClearFieldCommands(deviceId);
		const executed: string[][] = [];
		let clearAttempts = 0;
		for (const clearCmd of clearCommands) {
			const res = await runAxeTypeOnce(clearCmd);
			executed.push(clearCmd);
			clearAttempts += res.attempts;
			if (isAxeQuarantinedError(res.execution)) {
				return { executed, attempts: clearAttempts, quarantined: true, exitCode: res.execution?.exitCode ?? 1 };
			}
		}
		return { executed, attempts: clearAttempts, quarantined: false, exitCode: 0 };
	};

	const runAxeHidFallback = async (deviceId: string) => {
		const hidCommands = encodeAsciiToAxeHidCommands(deviceId, input.value);
		if (!hidCommands) {
			return undefined;
		}
		if (!hasExecuteRunnerTestOverride() && hidCommands.length > 1) {
			const batchCmd = buildAxeBatchHidCommand(deviceId, input.value);
			if (batchCmd) {
				const batchRes = await runAxeTypeOnce(batchCmd);
				const batchExitCode = batchRes.execution?.exitCode ?? null;
				const quarantined = isAxeQuarantinedError(batchRes.execution);
				if (batchExitCode === 0 || quarantined) {
					return {
						executed: [batchCmd],
						attempts: batchRes.attempts,
						exitCode: batchExitCode,
						quarantined,
						execution: batchRes.execution,
					};
				}
			}
		}
		const executed: string[][] = [];
		let hidAttempts = 0;
		let lastExitCode: number | null = 0;
		let quarantined = false;
		let lastExecution: { exitCode: number | null; stdout?: string; stderr?: string } | undefined;
		for (const hidCmd of hidCommands) {
			const res = await runAxeTypeOnce(hidCmd);
			executed.push(hidCmd);
			hidAttempts += res.attempts;
			lastExecution = res.execution;
			lastExitCode = res.execution?.exitCode ?? null;
			if (isAxeQuarantinedError(res.execution)) {
				quarantined = true;
				break;
			}
			if (lastExitCode !== 0) {
				break;
			}
		}
		return {
			executed,
			attempts: hidAttempts,
			exitCode: lastExitCode,
			quarantined,
			execution: lastExecution,
		};
	};

	const commands: string[][] = [focusCommand];
	let typeStatus: "success" | "failed" | "partial" = "failed";
	let typeExitCode: number | null = null;
	let typeAttempts = 0;
	let typeSuggestions: string[] = [];
	let typingStrategy: TypeIntoElementData["typingStrategy"] = "default";
	let fallbackUsed = false;
	let primaryExecution: { exitCode: number | null; stdout?: string; stderr?: string } | undefined;

	if (isIosSimulator && resolvedTypeDeviceId) {
		if (input.clearBeforeType === true) {
			const cleared = await runAxeClearField(resolvedTypeDeviceId);
			commands.push(...cleared.executed);
			typeAttempts += cleared.attempts;
			if (cleared.quarantined) {
				return {
					status: "failed",
					reasonCode: REASON_CODES.actionTypeFailed,
					sessionId: input.sessionId,
					durationMs: Date.now() - startTime,
					attempts: resolveResult.attempts + focusResult.attempts + typeAttempts,
					artifacts: resolveResult.artifacts,
					data: {
						dryRun: false,
						runnerProfile,
						query,
						value: input.value,
						resolution,
						commands,
						exitCode: cleared.exitCode,
						supportLevel: resolveResult.data.supportLevel,
						keyboardState,
					},
					nextSuggestions: [runtimeHooks.typeTextFailureSuggestion],
					quarantined: true,
					recoveryHint: axeHidQuarantineRecoveryHint(resolvedTypeDeviceId),
				};
			}
		}

		const selectedScreen = await resolveAxeSelectedScreen(resolvedTypeDeviceId, repoRoot, {
			execute: executeAxeCommandWithPool,
		});
		const focusResourceId = input.resourceId ?? resolution.matchedNode?.resourceId;
		let usedDefaultType = false;
		let handledByPreferredHid = false;

		if (input.preferHid === true) {
			const hidPreferred = await runAxeHidFallback(resolvedTypeDeviceId);
			if (hidPreferred) {
				commands.push(...hidPreferred.executed);
				typeAttempts += hidPreferred.attempts;
				primaryExecution = hidPreferred.execution;
				typeExitCode = hidPreferred.exitCode;
				typingStrategy = "axe_hid_keycodes";
				typeStatus = hidPreferred.exitCode === 0 ? "success" : "failed";
				typeSuggestions = typeStatus === "success" ? [] : [runtimeHooks.typeTextFailureSuggestion];
				if (hidPreferred.exitCode === 0 || hidPreferred.quarantined) {
					handledByPreferredHid = true;
				}
			}
		}

		if (!handledByPreferredHid) {
			if (selectedScreen && focusResourceId) {
				const enhancedCmd = buildAxeEnhancedTypeCommand(resolvedTypeDeviceId, input.value, {
					layout: "us",
					focusId: focusResourceId,
					selectedScreen,
				});
				const enhancedRes = await runAxeTypeOnce(enhancedCmd);
				if (
					enhancedRes.execution?.exitCode !== 0 &&
					isAxeSelectedScreenUnsupportedError(
						`${enhancedRes.execution?.stderr ?? ""}\n${enhancedRes.execution?.stdout ?? ""}`,
					)
				) {
					markAxeSelectedScreenUnsupported();
					usedDefaultType = true;
				} else {
					commands.push(enhancedCmd);
					typeAttempts += enhancedRes.attempts;
					primaryExecution = enhancedRes.execution;
					typeExitCode = enhancedRes.execution?.exitCode ?? null;
					typeStatus = typeExitCode === 0 ? "success" : "failed";
					typingStrategy = "axe_selected_type";
					typeSuggestions = typeStatus === "success" ? [] : [runtimeHooks.typeTextFailureSuggestion];
				}
			} else if (!hasExecuteRunnerTestOverride()) {
				const layoutCmd = buildAxeEnhancedTypeCommand(resolvedTypeDeviceId, input.value, {
					layout: "us",
				});
				const layoutRes = await runAxeTypeOnce(layoutCmd);
				commands.push(layoutCmd);
				typeAttempts += layoutRes.attempts;
				primaryExecution = layoutRes.execution;
				typeExitCode = layoutRes.execution?.exitCode ?? null;
				typeStatus = typeExitCode === 0 ? "success" : "failed";
				typingStrategy = "axe_layout_type";
				typeSuggestions = typeStatus === "success" ? [] : [runtimeHooks.typeTextFailureSuggestion];
			} else {
				usedDefaultType = true;
			}
		}

		if (usedDefaultType) {
			const defaultCmd = runtimeHooks.buildTypeTextCommand(resolvedTypeDeviceId, input.value);
			const defaultRes = await executeWithAxeInputStoppedRetry(defaultCmd, () =>
				executeUiActionCommand({
					repoRoot,
					command: defaultCmd,
					requiresProbe: runtimeHooks.requiresProbe,
					probeRuntimeAvailability: runtimeHooks.probeRuntimeAvailability,
				}),
			);
			const defaultAttempts = 1 + defaultRes.retryCount;
			if (!defaultRes.result.execution) {
				return {
					status: "partial",
					reasonCode: runtimeHooks.probeFailureReasonCode,
					sessionId: input.sessionId,
					durationMs: Date.now() - startTime,
					attempts: resolveResult.attempts + focusResult.attempts + typeAttempts + defaultAttempts,
					artifacts: resolveResult.artifacts,
					data: {
						dryRun: false,
						runnerProfile,
						query,
						value: input.value,
						resolution,
						commands: [...commands, defaultCmd],
						exitCode: defaultRes.result.probeExecution?.exitCode ?? null,
						supportLevel: resolveResult.data.supportLevel,
						keyboardState,
					},
					nextSuggestions: [runtimeHooks.probeUnavailableSuggestion("type_text")],
				};
			}
			commands.push(defaultCmd);
			typeAttempts += defaultAttempts;
			primaryExecution = defaultRes.result.execution;
			typeExitCode = primaryExecution.exitCode;
			typeStatus = typeExitCode === 0 ? "success" : "failed";
			typeSuggestions = typeStatus === "success" ? [] : [runtimeHooks.typeTextFailureSuggestion];
		}

		if (
			typeStatus !== "success" &&
			!isAxeQuarantinedError(primaryExecution) &&
			(isAxeRejectedBeforeInputError(primaryExecution) ||
				(!hasExecuteRunnerTestOverride() &&
					(typingStrategy === "axe_selected_type" || typingStrategy === "axe_layout_type")))
		) {
			const hidFallback = await runAxeHidFallback(resolvedTypeDeviceId);
			if (hidFallback) {
				commands.push(...hidFallback.executed);
				typeAttempts += hidFallback.attempts;
				typeExitCode = hidFallback.exitCode;
				primaryExecution = hidFallback.execution;
				typingStrategy = "axe_hid_keycodes";
				fallbackUsed = true;
				typeStatus = hidFallback.exitCode === 0 ? "success" : "failed";
				typeSuggestions = typeStatus === "success" ? [] : [runtimeHooks.typeTextFailureSuggestion];
			}
		}
	} else {
		const typeResult = await typeTextWithMaestroTool({
			sessionId: input.sessionId,
			platform,
			runnerProfile: input.runnerProfile,
			harnessConfigPath: input.harnessConfigPath,
			deviceId: input.deviceId,
			text: input.value,
			dryRun: input.dryRun,
		});
		commands.push(typeResult.data.command);
		typeAttempts += typeResult.attempts;
		typeExitCode = typeResult.data.exitCode;
		typeStatus = typeResult.status;
		typeSuggestions = typeResult.nextSuggestions;
	}

	if (
		typeStatus === "success" &&
		runtimeHooks.verifyTypedPostcondition &&
		!input.dryRun &&
		resolution.matchedNode &&
		resolvedTypeDeviceId
	) {
		let verification = await runtimeHooks.verifyTypedPostcondition({
			repoRoot,
			deviceId: resolvedTypeDeviceId,
			resolvedNode: resolution.matchedNode,
			resolvedQuery: query,
			resolvedPoint: resolution.resolvedPoint,
			typedValue: input.value,
			runtimeHooks,
		});

		if (
			!verification.verified &&
			isIosSimulator &&
			!fallbackUsed &&
			typingStrategy !== "axe_hid_keycodes" &&
			!hasExecuteRunnerTestOverride() &&
			!isAxeQuarantinedError(primaryExecution)
		) {
			const cleared = await runAxeClearField(resolvedTypeDeviceId);
			commands.push(...cleared.executed);
			typeAttempts += cleared.attempts;
			if (!cleared.quarantined) {
				const refocus = await tapWithMaestroTool({
					sessionId: input.sessionId,
					platform,
					runnerProfile: input.runnerProfile,
					harnessConfigPath: input.harnessConfigPath,
					deviceId: input.deviceId,
					x: resolution.resolvedPoint.x,
					y: resolution.resolvedPoint.y,
					dryRun: false,
				});
				commands.push(refocus.data.command);
				typeAttempts += refocus.attempts;
				const hidFallback = await runAxeHidFallback(resolvedTypeDeviceId);
				if (hidFallback) {
					commands.push(...hidFallback.executed);
					typeAttempts += hidFallback.attempts;
					typeExitCode = hidFallback.exitCode;
					typingStrategy = "axe_hid_keycodes";
					fallbackUsed = true;
					if (hidFallback.exitCode === 0) {
						verification = await runtimeHooks.verifyTypedPostcondition({
							repoRoot,
							deviceId: resolvedTypeDeviceId,
							resolvedNode: resolution.matchedNode,
							resolvedQuery: query,
							resolvedPoint: resolution.resolvedPoint,
							typedValue: input.value,
							runtimeHooks,
						});
					} else {
						typeStatus = "failed";
					}
				}
			}
		}

		if (!verification.verified && verification.reasonCode) {
			const imeType = keyboardState?.imeType;
			const focusCause = imeType && isNonLatinImeKeyboard(imeType)
				? "ios_non_latin_ime_interference"
				: keyboardAfterFocus?.visibility === "hidden"
					? "ios_keyboard_hidden_or_focus_lost"
					: "ios_post_type_value_mismatch";
			return {
				status: "partial",
				reasonCode: verification.reasonCode,
				sessionId: input.sessionId,
				durationMs: Date.now() - startTime,
				attempts:
					resolveResult.attempts +
					focusResult.attempts +
					typeAttempts +
					1,
				artifacts: resolveResult.artifacts,
				data: {
					dryRun: false,
					runnerProfile,
					query,
					value: input.value,
					resolution,
					commands: [...commands, verification.command],
					exitCode: verification.exitCode,
					supportLevel: resolveResult.data.supportLevel,
					...(typingStrategy !== "default" ? { typingStrategy } : {}),
					...(fallbackUsed ? { fallbackUsed: true } : {}),
					keyboardState: toTypeIntoKeyboardState(
						keyboardBeforeFocus,
						keyboardAfterFocus,
						focusCause,
					),
				},
				nextSuggestions: [
					...(verification.diagnosticHint ? [verification.diagnosticHint] : []),
					"The iOS field could not be re-verified after typing. Refresh the hierarchy, confirm focus stayed on the target field, and retry type_into_element.",
				],
			};
		}
	}

	return {
		status: typeStatus,
		reasonCode:
			typeStatus === "success"
				? REASON_CODES.ok
				: REASON_CODES.actionTypeFailed,
		sessionId: input.sessionId,
		durationMs: Date.now() - startTime,
		attempts:
			resolveResult.attempts + focusResult.attempts + typeAttempts,
		artifacts: resolveResult.artifacts,
		data: {
			dryRun: Boolean(input.dryRun),
			runnerProfile,
			query,
			value: input.value,
			resolution,
			commands,
			exitCode: typeExitCode,
			supportLevel: resolveResult.data.supportLevel,
			...(typingStrategy !== "default" ? { typingStrategy } : {}),
			...(fallbackUsed ? { fallbackUsed: true } : {}),
			keyboardState,
		},
		nextSuggestions: typeSuggestions,
		...(typeStatus === "failed" && isAxeHidQuarantinedError(primaryExecution)
			? {
					quarantined: true,
					recoveryHint: axeHidQuarantineRecoveryHint(resolvedTypeDeviceId ?? input.deviceId),
				}
			: {}),
	};
}

// scrollAndResolveUiTargetWithMaestroTool extracted to ui-action-scroll.ts (Phase 19)
// Re-exported for backward compatibility:
export {
	scrollAndResolveUiTargetWithMaestroTool,
	scrollOnlyWithMaestroTool,
} from "./ui-action-scroll.js";
export async function scrollAndTapElementWithMaestroTool(
	input: ScrollAndTapElementInput,
): Promise<ToolResult<ScrollAndTapElementData>> {
	const startTime = Date.now();
	if (input.platform === "macos") {
		return buildMacosUnsupportedResult(input.sessionId, startTime, {
			dryRun: Boolean(input.dryRun),
			runnerProfile: "native_macos",
			query: buildUiQuery(input),
			maxSwipes: 0,
			swipeDirection: "up",
			swipeDurationMs: 0,
			stepResults: [],
			resolveResult: buildMacosUnsupportedScrollResolveData(buildUiQuery(input), input.dryRun),
			supportLevel: "partial",
		} satisfies ScrollAndTapElementData);
	}
	if (!input.platform) {
		const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
		const query = buildUiQuery(input);
		return {
			status: "failed",
			reasonCode: REASON_CODES.configurationError,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: 1,
			artifacts: [],
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query,
				maxSwipes:
					typeof input.maxSwipes === "number" && input.maxSwipes >= 0
						? Math.floor(input.maxSwipes)
						: DEFAULT_SCROLL_MAX_SWIPES,
				swipeDirection: normalizeScrollDirection(input.swipeDirection),
				swipeDurationMs:
					typeof input.swipeDurationMs === "number" && input.swipeDurationMs > 0
						? Math.floor(input.swipeDurationMs)
						: DEFAULT_SCROLL_DURATION_MS,
				stepResults: [],
				resolveResult: {
					dryRun: Boolean(input.dryRun),
					runnerProfile,
					outputPath: buildUnknownUiDumpOutputPath({
						sessionId: input.sessionId,
						runnerProfile,
						outputPath: input.outputPath,
					}),
					query,
					maxSwipes:
						typeof input.maxSwipes === "number" && input.maxSwipes >= 0
							? Math.floor(input.maxSwipes)
							: DEFAULT_SCROLL_MAX_SWIPES,
					swipeDirection: normalizeScrollDirection(input.swipeDirection),
					swipeDurationMs:
						typeof input.swipeDurationMs === "number" &&
						input.swipeDurationMs > 0
							? Math.floor(input.swipeDurationMs)
							: DEFAULT_SCROLL_DURATION_MS,
					swipesPerformed: 0,
					commandHistory: [],
					exitCode: null,
					result: { query, totalMatches: 0, matches: [] },
					resolution: buildNonExecutedUiTargetResolution(query, "partial"),
					supportLevel: "partial",
				},
				supportLevel: "partial",
			},
			nextSuggestions: [
				buildMissingPlatformSuggestion("scroll_and_tap_element"),
			],
		};
	}
	const runnerProfile = input.runnerProfile ?? DEFAULT_RUNNER_PROFILE;
	const stepResults: UiOrchestrationStepResult[] = [];
	const resolveResult = await scrollAndResolveUiTargetWithMaestroTool(input);

	stepResults.push({
		step: "scroll_resolve",
		status: resolveResult.status,
		reasonCode: resolveResult.reasonCode,
		note: resolveResult.nextSuggestions[0],
	});
	if (resolveResult.status !== "success") {
		return {
			status: resolveResult.status,
			reasonCode: resolveResult.reasonCode,
			sessionId: input.sessionId,
			durationMs: Date.now() - startTime,
			attempts: resolveResult.attempts,
			artifacts: resolveResult.artifacts,
			data: {
				dryRun: Boolean(input.dryRun),
				runnerProfile,
				query: resolveResult.data.query,
				maxSwipes: resolveResult.data.maxSwipes,
				swipeDirection: resolveResult.data.swipeDirection,
				swipeDurationMs: resolveResult.data.swipeDurationMs,
				stepResults,
				resolveResult: resolveResult.data,
				supportLevel: resolveResult.data.supportLevel,
			},
			nextSuggestions: resolveResult.nextSuggestions,
		};
	}

	const tapResult = await tapResolvedTarget(input, resolveResult);
	stepResults.push({
		step: ACTION_TYPES.tap,
		status: tapResult.status,
		reasonCode: tapResult.reasonCode,
		note: tapResult.nextSuggestions[0],
	});
	return {
		status: tapResult.status,
		reasonCode: tapResult.reasonCode,
		sessionId: input.sessionId,
		durationMs: Date.now() - startTime,
		attempts: resolveResult.attempts + tapResult.attempts,
		artifacts: [...resolveResult.artifacts, ...tapResult.artifacts],
		data: {
			dryRun: Boolean(input.dryRun),
			runnerProfile,
			query: resolveResult.data.query,
			maxSwipes: resolveResult.data.maxSwipes,
			swipeDirection: resolveResult.data.swipeDirection,
			swipeDurationMs: resolveResult.data.swipeDurationMs,
			stepResults,
			resolveResult: resolveResult.data,
			tapResult: tapResult.data,
			supportLevel: tapResult.data.supportLevel,
		},
		nextSuggestions: tapResult.nextSuggestions,
	};
}

export {
	type NavigateBackTestHooks,
	navigateBackWithMaestroTool,
	resetNavigateBackTestHooksForTesting,
	setNavigateBackTestHooksForTesting,
} from "./ui-action-back.js";
