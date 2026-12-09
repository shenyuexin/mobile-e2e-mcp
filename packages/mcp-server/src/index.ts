import { readdir } from "node:fs/promises";
import path from "node:path";
import {
  auditUiSurfaceWithMaestro as auditUiSurface,
  cancelRecordSessionWithMaestro as cancelRecordSession,
  captureJsConsoleLogsWithMaestro as captureJsConsoleLogs,
  captureJsNetworkEventsWithMaestro as captureJsNetworkEvents,
  classifyInterruptionWithMaestro as classifyInterruption,
  collectDebugEvidenceWithMaestro as collectDebugEvidence,
  collectDiagnosticsWithMaestro as collectDiagnostics,
  compareAgainstBaselineWithMaestro as compareAgainstBaseline,
  completeTaskWithMaestro as completeTask,
  cropElementScreenshot as captureElementScreenshot,
  describeCapabilitiesWithMaestro as describeCapabilities,
  detectInterruptionWithMaestro as detectInterruption,
  diagnoseNetworkFailureWithMaestro as diagnoseNetworkFailure,
  endRecordSessionWithMaestro as endRecordSession,
  evidencePaths,
  executeIntentPlanWithMaestro as executeIntent,
  explainLastFailureWithMaestro as explainLastFailure,
  findSimilarFailuresWithMaestro as findSimilarFailures,
  getActionOutcomeWithMaestro as getActionOutcome,
  getCrashSignalsWithMaestro as getCrashSignals,
  getLogsWithMaestro as getLogs,
  getPageContextWithMaestro as getPageContext,
  getRecordSessionStatusWithMaestro as getRecordSessionStatus,
  getScreenSummaryWithMaestro as getScreenSummary,
  getSessionStateWithMaestro as getSessionState,
  inspectNetworkPolicyWithMaestro as inspectNetworkPolicy,
  inspectUiWithMaestro as inspectUi,
  installAppWithMaestro as installApp,
  launchAppWithMaestro as launchApp,
  listAvailableDevices as listDevices,
  listJsDebugTargetsWithMaestro as listJsDebugTargets,
  measureAndroidPerformanceWithMaestro as measureAndroidPerformance,
  measureIosPerformanceWithMaestro as measureIosPerformance,
  navigateBackWithMaestro as navigateBack,
  performActionWithEvidenceWithMaestro as performActionWithEvidence,
  performGestureWithMaestro as performGesture,
  pressKeyWithMaestro as pressKey,
  probeNetworkReadiness as probeNetworkReadinessTool,
  queryUiWithMaestro as queryUi,
  rankFailureCandidatesWithMaestro as rankFailureCandidates,
  recordScreenWithMaestro as recordScreen,
  recoverToKnownStateWithMaestro as recoverToKnownState,
  replayCheckpointChainWithMaestro as replayCheckpointChainTool,
  replayLastStablePathWithMaestro as replayLastStablePath,
  resetAppStateWithMaestro as resetAppState,
  resolveRepoPath,
  resolveUiTargetWithMaestro as resolveUiTarget,
  resumeInterruptedActionWithMaestro as resumeInterruptedAction,
  runDoctor as doctor,
  runFlowWithMaestro as runFlow,
  scrollAndResolveUiTargetWithMaestro as scrollAndResolveUiTarget,
  scrollAndTapElementWithMaestro as scrollAndTapElement,
  scrollOnlyWithMaestro as scrollOnly,
  startRecordSessionWithMaestro as startRecordSession,
  suggestKnownRemediationWithMaestro as suggestKnownRemediation,
  takeScreenshotWithMaestro as takeScreenshot,
  tapElementWithMaestro as tapElement,
  tapWithMaestro as tap,
  terminateAppWithMaestro as terminateApp,
  typeIntoElementWithMaestro as typeIntoElement,
  typeTextWithMaestro as typeText,
  validateFlow as validateFlowTool,
  withAxeHidQuarantineFields,
  waitForUiStableWithMaestro as waitForUiStable,
  waitForUiWithMaestro as waitForUi,
} from "@mobile-e2e-mcp/adapter-maestro";
import type {
  ClassifyInterruptionInput,
  DetectInterruptionInput,
  PerformActionWithEvidenceInput,
  Platform,
	RequestManualHandoffInput,
	ResolveInterruptionInput,
	ResumeInterruptedActionInput,
	ToolResult,
	ToolSetName,
} from "@mobile-e2e-mcp/contracts";
import {
	MINIMAL_GATEWAY_TOOL_NAMES,
	REASON_CODES,
	TOOL_NAMES,
	TOOLSET_NAMES,
	type MinimalGatewayToolName,
} from "@mobile-e2e-mcp/contracts";
import {
	GATEWAY_TOOL_ANNOTATIONS,
	GATEWAY_TOOL_DESCRIPTIONS,
	GATEWAY_TOOL_SCHEMAS,
	INTERNAL_TOOL_SCHEMAS,
	deriveToolAnnotations,
	type JsonSchemaObject,
	type ToolAnnotations,
	type ToolPolicyMetadata,
} from "./tool-schemas.js";
import { filterToolListByToolset } from "./toolsets.js";
import {
	appendSessionTimelineEvent,
	coreEvidencePaths,
	legacyCoreEvidencePaths,
	loadSessionRecord,
	recoverStaleLeases,
	runExclusive,
} from "@mobile-e2e-mcp/core";
import {
  type ToolPolicyRequirement,
} from "./constants/policy-scopes.js";
import { enforcePolicyForTool } from "./policy-guard.js";
import {
	type CreateServerOptions,
	MobileE2EMcpServer,
	type MobileE2EMcpToolContractMap,
	type MobileE2EMcpToolName,
	type MobileE2EMcpToolRegistry,
} from "./server.js";
import { compareVisualBaselineTool } from "./tools/compare-visual-baseline.js";
import { endSession } from "./tools/end-session.js";
import { exportSessionFlow } from "./tools/export-session-flow.js";
import { performActionWithAutoRemediation } from "./tools/perform-action-with-auto-remediation.js";
import { persistSessionEvidenceCapture } from "./tools/persist-session-evidence.js";
import { recordTaskFlow } from "./tools/record-task-flow.js";
import { requestManualHandoff } from "./tools/request-manual-handoff.js";
import { resolveInterruption } from "./tools/resolve-interruption.js";
import { startSession } from "./tools/start-session.js";

interface ActiveSessionCandidate {
	sessionId: string;
	session: NonNullable<
		Awaited<ReturnType<typeof loadSessionRecord>>
	>["session"];
}

type ToolName = MobileE2EMcpToolName;
type ToolInput<TName extends ToolName> =
	MobileE2EMcpToolContractMap[TName]["input"];
type ToolOutputData<TName extends ToolName> =
	MobileE2EMcpToolContractMap[TName]["outputData"];
type ToolOutput<TName extends ToolName> = ToolResult<ToolOutputData<TName>>;
type ToolHandler<TName extends ToolName> = (
	input: ToolInput<TName>,
) => Promise<ToolOutput<TName>>;
type AnyToolHandler = {
	bivarianceHack(input: unknown): Promise<ToolResult<unknown>>;
}["bivarianceHack"];

// ToolPolicyRequirement is imported from ./constants/policy-scopes.js

interface ToolDescriptor {
	name: ToolName;
	description: string;
	handler?: AnyToolHandler;
	createHandler?: (
		registry: Partial<MobileE2EMcpToolRegistry>,
	) => AnyToolHandler;
	policy: {
		enforced: boolean;
		requiredScopes: readonly ToolPolicyRequirement[];
	};
	session: {
		required: boolean;
		requireResolvedSessionContext?: boolean;
	};
	audit: {
		captureResultEvidence: boolean;
	};
	typing: {
		inputType: string;
		outputType: string;
	};
}

type SessionScopedInput = {
	sessionId?: string;
	platform?: Platform;
	deviceId?: string;
	appId?: string;
	runnerProfile?: string | null;
};

export type ToolListItem = {
	name: ToolName;
	description: string;
};

function defineToolDescriptor<TName extends ToolName>(
	descriptor: Omit<ToolDescriptor, "typing"> & { name: TName },
): ToolDescriptor {
	return {
		...descriptor,
		typing: {
			inputType: "typed",
			outputType: "typed_tool_result",
		},
	};
}

async function listActiveSessionCandidates(
	repoRoot: string,
): Promise<ActiveSessionCandidate[]> {
	const sessionsDirs = [
		path.resolve(repoRoot, coreEvidencePaths.sessions()),
		path.resolve(repoRoot, legacyCoreEvidencePaths.sessions()),
	];
	const seenSessionIds = new Set<string>();
	const candidates: ActiveSessionCandidate[] = [];
	for (const sessionsDir of sessionsDirs) {
		try {
			const entries = await readdir(sessionsDir, { withFileTypes: true });
			for (const entry of entries) {
				if (!entry.isFile() || !entry.name.endsWith(".json")) {
					continue;
				}
				const sessionId = entry.name.slice(0, -".json".length);
				if (seenSessionIds.has(sessionId)) {
					continue;
				}
				seenSessionIds.add(sessionId);
				const record = await loadSessionRecord(repoRoot, sessionId);
				if (!record || record.closed) {
					continue;
				}
				candidates.push({ sessionId, session: record.session });
			}
		} catch {
			continue;
		}
	}
	return candidates;
}

function pickImplicitSessionId(
	input: {
		platform?: Platform;
		deviceId?: string;
		appId?: string;
		runnerProfile?: string | null;
	},
	candidates: ActiveSessionCandidate[],
): { selectedSessionId?: string; ambiguity: boolean } {
	const filtered = candidates.filter((candidate) => {
		if (input.platform && candidate.session.platform !== input.platform) {
			return false;
		}
		if (input.deviceId && candidate.session.deviceId !== input.deviceId) {
			return false;
		}
		if (input.appId && candidate.session.appId !== input.appId) {
			return false;
		}
		if (
			input.runnerProfile &&
			candidate.session.profile !== input.runnerProfile
		) {
			return false;
		}
		return true;
	});

	if (filtered.length === 1) {
		return { selectedSessionId: filtered[0].sessionId, ambiguity: false };
	}
	if (filtered.length > 1) {
		return { ambiguity: true };
	}
	if (candidates.length === 1) {
		return { selectedSessionId: candidates[0].sessionId, ambiguity: false };
	}
	return { ambiguity: candidates.length > 1 };
}

function withPolicy<TName extends ToolName>(
	toolName: TName,
	handler: ToolHandler<TName>,
): ToolHandler<TName> {
	return async (input: ToolInput<TName>): Promise<ToolOutput<TName>> => {
		const denied = await enforcePolicyForTool(toolName, input);
		if (denied) {
			return denied as unknown as ToolOutput<TName>;
		}
		return handler(input);
	};
}

function withPolicyAndAudit<TName extends ToolName>(
	toolName: TName,
	handler: ToolHandler<TName>,
): ToolHandler<TName> {
	return withPolicy(toolName, async (input: ToolInput<TName>) => {
		const result = await handler(input);
		await persistSessionEvidenceCapture({
			toolName,
			sessionId:
				typeof input === "object" && input !== null && "sessionId" in input
					? ((input as { sessionId?: unknown }).sessionId as string | undefined)
					: undefined,
			result,
		});
		return result;
	});
}

function withSessionExecution<TName extends ToolName>(
	toolName: TName,
	handler: ToolHandler<TName>,
	options?: { requireResolvedSessionContext?: boolean },
): ToolHandler<TName> {
	return async (input: ToolInput<TName>): Promise<ToolOutput<TName>> => {
		const asOutput = (result: ToolResult<unknown>): ToolOutput<TName> =>
			result as ToolOutput<TName>;
		const sessionInput = input as SessionScopedInput;
		let sessionId = sessionInput.sessionId;
		const repoRoot = resolveRepoPath();

		if (!sessionId) {
			const activeCandidates = await listActiveSessionCandidates(repoRoot);
			const picked = pickImplicitSessionId(sessionInput, activeCandidates);
			if (picked.selectedSessionId) {
				sessionId = picked.selectedSessionId;
			} else if (picked.ambiguity && options?.requireResolvedSessionContext) {
				return asOutput({
					status: "failed",
					reasonCode: REASON_CODES.configurationError,
					sessionId: `session-auto-resolve-${Date.now()}`,
					durationMs: 0,
					attempts: 1,
					artifacts: [],
					data: {
						activeSessionCount: activeCandidates.length,
					},
					nextSuggestions: [
						"Multiple active sessions were found; pass sessionId explicitly to disambiguate.",
						"Or provide platform/deviceId to narrow the session context.",
					],
				});
			}
		}

		if (!sessionId) {
			return handler(input);
		}

		const staleRecovered = await recoverStaleLeases(repoRoot, 5 * 60 * 1000);
		for (const lease of staleRecovered.recovered) {
			await appendSessionTimelineEvent(repoRoot, lease.sessionId, {
				timestamp: new Date().toISOString(),
				type: "lease_recovered_stale",
				detail: `Recovered stale lease for ${lease.platform}/${lease.deviceId}.`,
			});
		}
		const sessionRecord = await loadSessionRecord(repoRoot, sessionId);
		if (!sessionRecord || sessionRecord.closed) {
			if (options?.requireResolvedSessionContext && !sessionInput.platform) {
				return asOutput({
					status: "failed",
					reasonCode: REASON_CODES.configurationError,
					sessionId,
					durationMs: 0,
					attempts: 1,
					artifacts: [],
					data: {
						sessionFound: Boolean(sessionRecord),
						sessionClosed: Boolean(sessionRecord?.closed),
					},
					nextSuggestions: [
						"Start an active session first (start_session) before calling this lifecycle tool with sessionId-only arguments.",
					],
				});
			}
			return handler(input);
		}

		if (
			sessionInput.platform &&
			sessionInput.platform !== sessionRecord.session.platform
		) {
			return asOutput({
				status: "failed",
				reasonCode: REASON_CODES.configurationError,
				sessionId,
				durationMs: 0,
				attempts: 1,
				artifacts: [],
				data: {
					expectedPlatform: sessionRecord.session.platform,
					receivedPlatform: sessionInput.platform,
				},
				nextSuggestions: [
					"Use the same platform as the active session for session-bound tools.",
				],
			});
		}

		if (
			sessionInput.deviceId &&
			sessionInput.deviceId !== sessionRecord.session.deviceId
		) {
			return asOutput({
				status: "failed",
				reasonCode: REASON_CODES.configurationError,
				sessionId,
				durationMs: 0,
				attempts: 1,
				artifacts: [],
				data: {
					expectedDeviceId: sessionRecord.session.deviceId,
					receivedDeviceId: sessionInput.deviceId,
				},
				nextSuggestions: [
					"Use the same deviceId as the active session for session-bound tools.",
				],
			});
		}

		if (
			sessionInput.appId &&
			sessionInput.appId !== sessionRecord.session.appId
		) {
			return asOutput({
				status: "failed",
				reasonCode: REASON_CODES.configurationError,
				sessionId,
				durationMs: 0,
				attempts: 1,
				artifacts: [],
				data: {
					expectedAppId: sessionRecord.session.appId,
					receivedAppId: sessionInput.appId,
				},
				nextSuggestions: [
					"Use the same appId as the active session for session-bound tools.",
				],
			});
		}

		if (
			sessionRecord.session.profile &&
			sessionInput.runnerProfile &&
			sessionInput.runnerProfile !== sessionRecord.session.profile
		) {
			return asOutput({
				status: "failed",
				reasonCode: REASON_CODES.configurationError,
				sessionId,
				durationMs: 0,
				attempts: 1,
				artifacts: [],
				data: {
					expectedRunnerProfile: sessionRecord.session.profile,
					receivedRunnerProfile: sessionInput.runnerProfile,
				},
				nextSuggestions: [
					"Use the same runnerProfile as the active session for session-bound tools.",
				],
			});
		}

		const normalizedInput = {
			...(input as Record<string, unknown>),
			sessionId,
			platform: sessionRecord.session.platform,
			deviceId: sessionRecord.session.deviceId,
			appId: sessionInput.appId ?? sessionRecord.session.appId,
			runnerProfile:
				sessionInput.runnerProfile ??
				sessionRecord.session.profile ??
				undefined,
		} as ToolInput<TName>;

		const exclusive = await runExclusive(
			{
				repoRoot,
				sessionId,
				platform: sessionRecord.session.platform,
				deviceId: sessionRecord.session.deviceId,
				toolName,
			},
			async () => handler(normalizedInput),
		);

		const result = exclusive.value;
		if (result.status !== "success" && result.status !== "partial") {
			return result;
		}

		const artifacts = [
			...result.artifacts,
			...staleRecovered.recovered.map(
				(lease: { platform: string; deviceId: string }) =>
					`${evidencePaths.leases()}/${lease.platform}-${lease.deviceId}.json`,
			),
		];

		// Phase 12-08: This cast is unavoidable because TypeScript cannot infer the exact
		// ToolOutputData<TName> type from a generic union at runtime. The union of all
		// possible data shapes does not overlap cleanly with Record<string, unknown>.
		const resultData =
			typeof result.data === "object" && result.data !== null
				? (result.data as unknown as Record<string, unknown>)
				: {};

		return {
			...result,
			artifacts: Array.from(new Set(artifacts)),
			data: {
				...resultData,
				queueWaitMs: exclusive.queueWaitMs,
			} as unknown as ToolOutputData<TName>,
		};
	};
}

function composeToolHandler(
	descriptor: ToolDescriptor,
	registry: Partial<MobileE2EMcpToolRegistry>,
): AnyToolHandler {
	const base = descriptor.handler ?? descriptor.createHandler?.(registry);
	if (!base) {
		throw new Error(`Descriptor '${descriptor.name}' is missing a handler.`);
	}

	let wrapped = base;
	if (descriptor.audit.captureResultEvidence) {
		wrapped = withPolicyAndAudit(
			descriptor.name as ToolName,
			wrapped as ToolHandler<ToolName>,
		) as AnyToolHandler;
	} else if (descriptor.policy.enforced) {
		wrapped = withPolicy(
			descriptor.name as ToolName,
			wrapped as ToolHandler<ToolName>,
		) as AnyToolHandler;
	}
	if (descriptor.session.required) {
		wrapped = withSessionExecution(
			descriptor.name as ToolName,
			wrapped as ToolHandler<ToolName>,
			{
				requireResolvedSessionContext:
					descriptor.session.requireResolvedSessionContext,
			},
		) as AnyToolHandler;
	}
	const inner = wrapped;
	const withQuarantine: AnyToolHandler = async (input: unknown) => {
		const result = await inner(input as never);
		const deviceId =
			typeof input === "object" &&
			input !== null &&
			"deviceId" in input &&
			typeof (input as { deviceId?: unknown }).deviceId === "string"
				? ((input as { deviceId: string }).deviceId as string)
				: undefined;
		return withAxeHidQuarantineFields(result as ToolResult<unknown>, deviceId);
	};
	return withQuarantine;
}

const TOOL_DESCRIPTORS: ReadonlyArray<ToolDescriptor> = [
	defineToolDescriptor({
		name: TOOL_NAMES.captureJsConsoleLogs,
		description:
			"Capture one-shot React Native or Expo JS console events through the Metro inspector WebSocket.",
		handler: captureJsConsoleLogs,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.captureJsNetworkEvents,
		description:
			"Capture one-shot React Native or Expo JS network events through the Metro inspector WebSocket.",
		handler: captureJsNetworkEvents,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.captureElementScreenshot,
		description:
			"Capture a screenshot cropped to a specific UI element's bounds for visual regression testing.",
		handler: captureElementScreenshot,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.compareAgainstBaseline,
		description:
			"Compare the current action outcome against a previously successful local baseline.",
		handler: compareAgainstBaseline,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.compareVisualBaseline,
		description:
			"Compare a current screenshot against a visual baseline image, returning pixel-diff percentage and pass/fail status.",
		handler: compareVisualBaselineTool,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.collectDebugEvidence,
		description:
			"Capture AI-friendly summarized debug evidence from logs and crash signals, with optional diagnostics escalation.",
		handler: collectDebugEvidence,
		policy: { enforced: true, requiredScopes: ["diagnostics"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.collectDiagnostics,
		description:
			"Capture an Android bugreport bundle or an iOS simulator diagnostics bundle.",
		handler: collectDiagnostics,
		policy: { enforced: true, requiredScopes: ["diagnostics"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.detectInterruption,
		description:
			"Detect interruption signals from current state summary and UI evidence.",
		handler: (input: DetectInterruptionInput) => detectInterruption(input),
		policy: { enforced: true, requiredScopes: ["interrupt"] },
		session: { required: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.classifyInterruption,
		description:
			"Classify interruption type and confidence from structured interruption signals.",
		handler: (input: ClassifyInterruptionInput) => classifyInterruption(input),
		policy: { enforced: true, requiredScopes: ["interrupt"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.describeCapabilities,
		description:
			"Return the current platform capability profile before invoking platform-specific tools.",
		handler: describeCapabilities,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.doctor,
		description: "Check command availability and device readiness.",
		handler: doctor,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.executeIntent,
		description:
			"Execute a high-level intent by planning a bounded mobile action with evidence.",
		handler: executeIntent,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.completeTask,
		description:
			"Execute a bounded multi-step task plan and return per-step outcomes.",
		handler: completeTask,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.startRecordSession,
		description:
			"Start passive recording for manual interactions on Android or iOS targets.",
		handler: startRecordSession,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.getRecordSessionStatus,
		description: "Get passive recording session status, counts, and warnings.",
		handler: getRecordSessionStatus,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.endRecordSession,
		description:
			"Stop passive recording, map captured events, and export replayable flow.",
		handler: endRecordSession,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.cancelRecordSession,
		description: "Cancel an active passive recording session.",
		handler: cancelRecordSession,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.exportSessionFlow,
		description:
			"Export persisted session action records to a replayable Maestro flow YAML.",
		handler: exportSessionFlow,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.recordTaskFlow,
		description:
			"Export a task-oriented flow snapshot from persisted session actions.",
		handler: recordTaskFlow,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.requestManualHandoff,
		description:
			"Record an explicit operator handoff checkpoint for OTP, consent, captcha, or protected-page workflows.",
		handler: (input: RequestManualHandoffInput) => requestManualHandoff(input),
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.explainLastFailure,
		description:
			"Explain the most recent action failure using deterministic attribution heuristics.",
		handler: explainLastFailure,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.findSimilarFailures,
		description:
			"Find locally indexed failures that resemble the current failure signature.",
		handler: findSimilarFailures,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.getActionOutcome,
		description: "Load a previously recorded action outcome by actionId.",
		handler: getActionOutcome,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.getCrashSignals,
		description:
			"Capture recent Android crash or ANR evidence and inspect the iOS simulator crash reporter tree.",
		handler: getCrashSignals,
		policy: { enforced: true, requiredScopes: ["diagnostics"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.getLogs,
		description:
			"Capture recent Android logcat output or recent iOS simulator logs.",
		handler: getLogs,
		policy: { enforced: true, requiredScopes: ["diagnostics"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.getScreenSummary,
		description:
			"Capture a compact current-screen summary with actionable targets and blocking signals.",
		handler: getScreenSummary,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.getSessionState,
		description:
			"Return compact AI-first session state with latest screen, readiness, and recent failure signals.",
		handler: getSessionState,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.getPageContext,
		description:
			"Return a normalized page-context snapshot and any mapped interruption semantics for the current screen.",
		handler: getPageContext,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.inspectUi,
		description:
			"Capture a device UI hierarchy dump; iOS still relies on idb-backed hierarchy artifacts.",
		handler: inspectUi,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.queryUi,
		description:
			"Query Android or iOS hierarchy dumps by selector fields and return structured matches.",
		handler: queryUi,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.resolveUiTarget,
		description:
			"Resolve a UI selector to a single actionable Android or iOS target or report ambiguity.",
		handler: resolveUiTarget,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.scrollAndResolveUiTarget,
		description:
			"Scroll Android UI containers while trying to resolve a selector to a single actionable target. iOS: use scroll_only → wait_for_ui → resolve_ui_target instead.",
		handler: scrollAndResolveUiTarget,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.scrollOnly,
		description:
			"Perform scroll gestures without target resolution. Supports optional gesture.containerBounds for container-targeted coordinates; use with wait_for_ui and resolve_ui_target for explicit control.",
		handler: scrollOnly,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.performGesture,
		description:
			"Perform canvas/multi-touch gestures (draw polyline stroke, drag, pinch, double_tap, two_finger_tap, or coalesced sequence flows via axe batch) with absolute or container-normalized coordinates. Full simulator support on iOS via AXe v2.2+; partial support on Android (drag, 2-point draw, double_tap via adb).",
		handler: performGesture,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.scrollAndTapElement,
		description:
			"Scroll Android UI containers until a target resolves, then tap the resolved element. iOS: use scroll_only → wait_for_ui → tap_element instead.",
		handler: scrollAndTapElement,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.installApp,
		description:
			"Install a native or flutter artifact onto a target device/simulator.",
		handler: installApp,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.listJsDebugTargets,
		description:
			"Discover React Native or Expo JS debug targets from the Metro inspector endpoint.",
		handler: listJsDebugTargets,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.launchApp,
		description:
			"Launch the selected app or Expo URL on a target device/simulator.",
		handler: launchApp,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.listDevices,
		description: "List Android devices and iOS simulators/physical devices.",
		handler: listDevices,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.measureAndroidPerformance,
		description:
			"Capture an Android Perfetto time window and return a lightweight AI-friendly performance summary.",
		handler: measureAndroidPerformance,
		policy: { enforced: true, requiredScopes: ["diagnostics"] },
		session: { required: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.measureIosPerformance,
		description:
			"Capture an iOS xctrace time window and return a lightweight AI-friendly performance summary.",
		handler: measureIosPerformance,
		policy: { enforced: true, requiredScopes: ["diagnostics"] },
		session: { required: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.navigateBack,
		description:
			"Navigate back using platform-specific mechanisms: Android KEYEVENT_BACK or iOS app back button tap.",
		handler: navigateBack,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.performActionWithEvidence,
		description:
			"Execute one bounded action and automatically capture pre/post state plus outcome evidence.",
		createHandler: (registry) => {
			const explainLastFailureHandler =
				registry.explain_last_failure ??
				withPolicy(TOOL_NAMES.explainLastFailure, explainLastFailure);
			const compareAgainstBaselineHandler =
				registry.compare_against_baseline ??
				withPolicy(TOOL_NAMES.compareAgainstBaseline, compareAgainstBaseline);
			const rankFailureCandidatesHandler =
				registry.rank_failure_candidates ??
				withPolicy(TOOL_NAMES.rankFailureCandidates, rankFailureCandidates);
			const suggestKnownRemediationHandler =
				registry.suggest_known_remediation ??
				withPolicy(TOOL_NAMES.suggestKnownRemediation, suggestKnownRemediation);
			const recoverToKnownStateHandler =
				registry.recover_to_known_state ??
				withSessionExecution(
					TOOL_NAMES.recoverToKnownState,
					withPolicy(TOOL_NAMES.recoverToKnownState, recoverToKnownState),
					{ requireResolvedSessionContext: true },
				);
			const replayLastStablePathHandler =
				registry.replay_last_stable_path ??
				withSessionExecution(
					TOOL_NAMES.replayLastStablePath,
					withPolicy(TOOL_NAMES.replayLastStablePath, replayLastStablePath),
					{ requireResolvedSessionContext: true },
				);
			return async (input: PerformActionWithEvidenceInput) =>
				performActionWithAutoRemediation(input, {
					performAction: performActionWithEvidence,
					compareAgainstBaseline: compareAgainstBaselineHandler,
					explainLastFailure: explainLastFailureHandler,
					rankFailureCandidates: rankFailureCandidatesHandler,
					suggestKnownRemediation: suggestKnownRemediationHandler,
					recoverToKnownState: recoverToKnownStateHandler,
					replayLastStablePath: replayLastStablePathHandler,
				});
		},
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.rankFailureCandidates,
		description:
			"Rank likely failure layers for the latest attributed action window.",
		handler: rankFailureCandidates,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.recordScreen,
		description:
			"Record screen output on Android (adb), iOS simulator (axe/simctl), or a macOS window (screencapture) in fixed duration or non-blocking start/stop mode (with optional discardOnStop).",
		handler: recordScreen,
		policy: { enforced: true, requiredScopes: ["diagnostics"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.recoverToKnownState,
		description:
			"Attempt a bounded deterministic recovery such as wait-ready or app relaunch.",
		handler: recoverToKnownState,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.resolveInterruption,
		description:
			"Resolve interruption with policy-aware signature matching and bounded actions.",
		handler: (input: ResolveInterruptionInput) => resolveInterruption(input),
		policy: {
			enforced: true,
			requiredScopes: ["interrupt", "interrupt-high-risk"],
		},
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.resumeInterruptedAction,
		description:
			"Replay interrupted action from checkpoint with drift detection.",
		handler: (input: ResumeInterruptedActionInput) =>
			resumeInterruptedAction(input),
		policy: { enforced: true, requiredScopes: ["interrupt"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.replayLastStablePath,
		description:
			"Replay the latest successful bounded action recorded for this session.",
		handler: replayLastStablePath,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.replayCheckpointChain,
		description:
			"Replay a chain of low-risk actions from the last stable checkpoint in a session, with divergence detection.",
		handler: replayCheckpointChainTool,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.resetAppState,
		description:
			"Reset app state using clear_data, uninstall_reinstall, or keychain_reset strategy.",
		handler: resetAppState,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.takeScreenshot,
		description: "Capture a screenshot from a target device or simulator.",
		handler: takeScreenshot,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.tap,
		description:
			"Perform a coordinate tap on Android, iOS simulators through idb, or iOS physical devices through a generated Maestro action flow.",
		handler: tap,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.tapElement,
		description:
			"Resolve a UI selector to a single Android or iOS target and tap only when the match is unambiguous.",
		handler: tapElement,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.terminateApp,
		description: "Terminate the selected app on a target device or simulator.",
		handler: terminateApp,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.typeText,
		description:
			"Perform direct text input on Android, iOS simulators through idb, or iOS physical devices through a generated Maestro action flow.",
		handler: typeText,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.typeIntoElement,
		description:
			"Resolve a UI selector, focus the matched Android or iOS element, and type text.",
		handler: typeIntoElement,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.pressKey,
		description:
			"Press a canonical keyboard key or combo (for example cmd+shift+r, space, escape) on a native macOS desktop target with frontmost-app focus verification. Desktop-only in Phase 1.",
		handler: pressKey,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.validateFlow,
		description:
			"Validate a Maestro flow or recorded session against the current app state without executing actions.",
		handler: validateFlowTool,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.waitForUi,
		description:
			"Poll the Android or iOS hierarchy until a selector matches or timeout is reached.",
		handler: waitForUi,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.waitForUiStable,
		description:
			"Poll the UI hierarchy until consecutive snapshots produce the same structural hash, indicating the UI has stopped animating.",
		handler: waitForUiStable,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.diagnoseNetworkFailure,
		description:
			"Diagnose an observed failed network request and attribute likely Android cleartext or iOS ATS release policy blockers.",
		handler: diagnoseNetworkFailure,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.inspectNetworkPolicy,
		description:
			"Inspect Android cleartext and iOS ATS release policy for provided HTTP endpoints using decoded manifest, network-security-config, or Info.plist evidence.",
		handler: inspectNetworkPolicy,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: true },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.probeNetworkReadiness,
		description:
			"Probe network readiness on Android or iOS device, returning connectivity status, latency, DNS health, backend reachability, and a recovery strategy recommendation.",
		handler: probeNetworkReadinessTool,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.startSession,
		description: "Create a typed mobile execution session.",
		handler: startSession,
		policy: { enforced: true, requiredScopes: ["none"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.runFlow,
		description: "Run the selected flow through the Maestro adapter.",
		handler: runFlow,
		policy: { enforced: true, requiredScopes: ["write"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.suggestKnownRemediation,
		description:
			"Suggest remediation based on similar failures, local baselines, and built-in readiness skill routing.",
		handler: suggestKnownRemediation,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.auditUiSurface,
		description:
			"Run deterministic structural, HIG/Material touch-target, hit-target bite, floating-chrome occlusion, containment, text-truncation, overlap, edge-clipping, accessibility-ID, and raw i18n key audits on the current screen or provided UI nodes.",
		handler: auditUiSurface,
		policy: { enforced: true, requiredScopes: ["read"] },
		session: { required: true, requireResolvedSessionContext: true },
		audit: { captureResultEvidence: false },
	}),
	defineToolDescriptor({
		name: TOOL_NAMES.endSession,
		description: "Close a session and return final metadata.",
		handler: endSession,
		policy: { enforced: false, requiredScopes: ["none"] },
		session: { required: false },
		audit: { captureResultEvidence: false },
	}),
];

const TOOL_DESCRIPTOR_BY_NAME = new Map<string, ToolDescriptor>(
	TOOL_DESCRIPTORS.map((descriptor) => [descriptor.name, descriptor]),
);

/** Policy/session metadata for one internal tool (drives MCP annotations). */
export function getToolPolicyMetadata(
	toolName: string,
): ToolPolicyMetadata | undefined {
	const descriptor = TOOL_DESCRIPTOR_BY_NAME.get(toolName);
	if (!descriptor) {
		return undefined;
	}
	return {
		requiredScopes: descriptor.policy.requiredScopes,
		sessionRequired: descriptor.session.required,
	};
}

export interface McpToolListEntry {
	name: string;
	description: string;
	inputSchema: JsonSchemaObject;
	annotations: ToolAnnotations;
}

export interface InternalToolCatalogEntry extends McpToolListEntry {
	name: ToolName;
}

/** Compact-but-real catalog of all 69 internal tools (schemas+annotations). */
export function buildInternalToolCatalog(): InternalToolCatalogEntry[] {
	return TOOL_DESCRIPTORS.map((descriptor) => ({
		name: descriptor.name,
		description: descriptor.description,
		inputSchema: INTERNAL_TOOL_SCHEMAS[descriptor.name],
		annotations: deriveToolAnnotations(descriptor.name, {
			requiredScopes: descriptor.policy.requiredScopes,
			sessionRequired: descriptor.session.required,
		}),
	}));
}

function buildGatewayToolList(): McpToolListEntry[] {
	return MINIMAL_GATEWAY_TOOL_NAMES.map((name: MinimalGatewayToolName) => ({
		name,
		description: GATEWAY_TOOL_DESCRIPTIONS[name],
		inputSchema: GATEWAY_TOOL_SCHEMAS[name],
		annotations: GATEWAY_TOOL_ANNOTATIONS[name],
	}));
}

/** Full MCP `tools/list` payload entries for the active toolset. */
export function buildMcpToolList(
	toolset: ToolSetName = TOOLSET_NAMES.full,
): McpToolListEntry[] {
	if (toolset === TOOLSET_NAMES.minimal) {
		return buildGatewayToolList();
	}
	const catalog = new Map(
		buildInternalToolCatalog().map((entry) => [entry.name, entry]),
	);
	return TOOL_DESCRIPTORS.map((descriptor) => catalog.get(descriptor.name)!)
		.filter((entry) => filterToolListByToolset([entry], toolset).length > 0);
}

export function buildToolListMetadata(
	toolset: ToolSetName = TOOLSET_NAMES.full,
): ToolListItem[] {
	if (toolset === TOOLSET_NAMES.minimal) {
		return buildGatewayToolList().map((entry) => ({
			name: entry.name as ToolName,
			description: entry.description,
		}));
	}
	const items = TOOL_DESCRIPTORS.map((descriptor) => ({
		name: descriptor.name,
		description: descriptor.description,
	}));
	return filterToolListByToolset(items, toolset);
}

export {
	buildToolsetDeniedResult,
	DEFAULT_MCP_TOOLSET,
	filterToolListByToolset,
	isToolEnabledInToolset,
	MINIMAL_GATEWAY_TOOL_NAME_SET,
	parseToolsetFlag,
	resolveMcpToolset,
} from "./toolsets.js";
export { dispatchGatewayTool, type GatewayCatalogEntry } from "./gateway.js";

export function createServer(options?: CreateServerOptions): MobileE2EMcpServer {
	const registry: Record<ToolName, AnyToolHandler> = {} as Record<
		ToolName,
		AnyToolHandler
	>;

	for (const descriptor of TOOL_DESCRIPTORS) {
		registry[descriptor.name] = composeToolHandler(
			descriptor,
			registry as unknown as Partial<MobileE2EMcpToolRegistry>,
		);
	}

	return new MobileE2EMcpServer(
		registry as unknown as MobileE2EMcpToolRegistry,
		options,
	);
}
