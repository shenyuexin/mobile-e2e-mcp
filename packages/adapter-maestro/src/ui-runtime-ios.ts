import type { InspectUiNode } from "@mobile-e2e-mcp/contracts";
import { ACTION_TYPES, REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { CLI_COMMANDS } from "./constants/cli-commands.js";
import { getIosBackendRouter } from "./ios-backend-router.js";
import { executeAxeCommandWithPool } from "./axe-serve-pool.js";
import { isIosSimulatorUdid, parseAppleKeyboardsOutput } from "./ios-simulator-env.js";
import { buildFailureReason, executeRunnerWithTestHooks, hasExecuteRunnerTestOverride } from "./runtime-shared.js";
import {
	buildIosNativeLocatorCandidate,
	detectScreenBounds,
	extractIosEditableNodeValue,
	isIosEditableNode,
	parseIosInspectNodes,
	parseUiBounds,
} from "./ui-model.js";
import { executeUiActionCommand } from "./ui-runtime.js";
import type {
	UiKeyboardStateProbe,
	UiKeyboardVisibility,
	UiResolvedPointVerificationParams,
	UiResolvedPointVerificationResult,
	UiRuntimePlatformHooks,
	UiRuntimeProbeAction,
	UiTypedPostconditionVerificationParams,
} from "./ui-runtime-platform.js";

/**
 * Find all nodes whose bounds contain the given point, ordered from
 * smallest area (deepest/most specific child) to largest area (parent container).
 */
function findNodesAtPoint(
	nodes: InspectUiNode[],
	point: { x: number; y: number },
): InspectUiNode[] {
	const matchingWithArea: Array<{ node: InspectUiNode; area: number }> = [];
	for (const node of nodes) {
		if (!node.bounds) continue;
		const bounds = parseUiBounds(node.bounds);
		if (!bounds) continue;
		if (
			point.x >= bounds.left &&
			point.x <= bounds.right &&
			point.y >= bounds.top &&
			point.y <= bounds.bottom
		) {
			matchingWithArea.push({
				node,
				area: bounds.width * bounds.height,
			});
		}
	}
	matchingWithArea.sort((a, b) => a.area - b.area);
	return matchingWithArea.map((entry) => entry.node);
}

function findNodeAtPoint(
	nodes: InspectUiNode[],
	point: { x: number; y: number },
): InspectUiNode | undefined {
	return findNodesAtPoint(nodes, point)[0];
}

function matchesExpectedIosLocator(
	candidate: ReturnType<typeof buildIosNativeLocatorCandidate>,
	expected: NonNullable<ReturnType<typeof buildIosNativeLocatorCandidate>>,
): boolean {
	return (
		candidate?.kind === expected.kind &&
		candidate.value === expected.value &&
		candidate.text === expected.text &&
		candidate.contentDesc === expected.contentDesc &&
		candidate.className === expected.className
	);
}

function escapeYamlDoubleQuoted(value: string): string {
	return value
		.replaceAll("\\", "\\\\")
		.replaceAll('"', '\\"')
		.replaceAll("\n", "\\n");
}

export function buildIosPhysicalTapFlowYaml(x: number, y: number): string {
	return [
		'appId: "*"',
		"---",
		"- tapOn:",
		`    point: "${String(x)},${String(y)}"`,
		"",
	].join("\n");
}

export function buildIosPhysicalTypeTextFlowYaml(text: string): string {
	return [
		'appId: "*"',
		"---",
		`- inputText: "${escapeYamlDoubleQuoted(text)}"`,
		"",
	].join("\n");
}

export function buildIosPhysicalMaestroCommand(
	deviceId: string,
	flowPath: string,
): string[] {
	return ["maestro", "test", "--platform", "ios", "--udid", deviceId, flowPath];
}

export type IosPhysicalActionBackend = "maestro_cli" | "local_manual_runner";

export interface IosPhysicalActionExecutionPlan {
	backend: IosPhysicalActionBackend;
	command: string[];
	envPatch: Record<string, string>;
}

export function resolveIosPhysicalActionBackend(
	env: NodeJS.ProcessEnv = process.env,
): IosPhysicalActionBackend {
	const configured = env.IOS_PHYSICAL_ACTION_BACKEND?.trim().toLowerCase();
	if (configured === "local_manual_runner") {
		return "local_manual_runner";
	}
	return "maestro_cli";
}

export function buildIosPhysicalActionExecutionPlan(
	deviceId: string,
	flowPath: string,
	env: NodeJS.ProcessEnv = process.env,
): IosPhysicalActionExecutionPlan {
	const backend = resolveIosPhysicalActionBackend(env);
	if (backend === "local_manual_runner") {
		return {
			backend,
			command: [
				"bash",
				"scripts/dev/run-ios-owned-physical-runner.sh",
				"execute-flow",
			],
			envPatch: {
				IOS_OWNED_RUNNER_UDID: deviceId,
				IOS_OWNED_RUNNER_FLOW_PATH: flowPath,
			},
		};
	}
	return {
		backend,
		command: buildIosPhysicalMaestroCommand(deviceId, flowPath),
		envPatch: {},
	};
}

function buildProbeSuggestion(action: UiRuntimeProbeAction): string {
	if (action === "inspect_ui") {
		return "iOS inspect_ui uses xcrun simctl (simulators) or devicectl+Maestro (physical devices). Run 'mobile-e2e-mcp doctor' to verify backend availability.";
	}
	if (action === ACTION_TYPES.tap) {
		return "iOS tap uses xcrun simctl io tap (simulators) or WDA/Maestro-backed physical execution by default. Set IOS_PHYSICAL_ACTION_BACKEND=local_manual_runner for experimental owned-runner tap trials.";
	}
	return "iOS type_text uses xcrun simctl keyboard type (simulators) or WDA/Maestro-backed physical execution by default. Set IOS_PHYSICAL_ACTION_BACKEND=local_manual_runner for experimental owned-runner text trials.";
}

export function isIosSimulatorOnlyIdbActionError(stderr: string): boolean {
	return stderr.toLowerCase().includes("fbsimulatorlifecyclecommands protocol");
}

export async function verifyResolvedIosPointWithHooks(
	params: UiResolvedPointVerificationParams & {
		executeDescribePointCommand?: typeof executeUiActionCommand;
	},
): Promise<UiResolvedPointVerificationResult> {
	const expected = buildIosNativeLocatorCandidate(
		params.resolvedNode,
		params.resolvedQuery,
	);
	const command =
		params.runtimeHooks.buildDescribePointCommand?.(
			params.deviceId,
			params.resolvedPoint.x,
			params.resolvedPoint.y,
		) ?? [];
	if (!expected || command.length === 0) {
		return { verified: false, command, exitCode: null };
	}

	const executeDescribePoint =
		params.executeDescribePointCommand ?? executeUiActionCommand;
	const actionResult = await executeDescribePoint({
		repoRoot: params.repoRoot,
		command,
		requiresProbe: params.runtimeHooks.requiresProbe,
		probeRuntimeAvailability: params.runtimeHooks.probeRuntimeAvailability,
	});
	if (!actionResult.execution) {
		return {
			verified: false,
			command,
			exitCode: actionResult.probeExecution?.exitCode ?? null,
			reasonCode: params.runtimeHooks.probeFailureReasonCode,
		};
	}
	if (actionResult.execution.exitCode !== 0) {
		return {
			verified: false,
			command,
			exitCode: actionResult.execution.exitCode,
			reasonCode: buildFailureReason(
				actionResult.execution.stderr,
				actionResult.execution.exitCode,
			),
		};
	}

	const allNodes = parseIosInspectNodes(actionResult.execution.stdout);
	const nodesAtPoint = findNodesAtPoint(allNodes, params.resolvedPoint);
	let verified = false;
	if (nodesAtPoint.length > 0) {
		for (const node of nodesAtPoint) {
			const candidate = buildIosNativeLocatorCandidate(
				node,
				params.resolvedQuery,
			);
			if (matchesExpectedIosLocator(candidate, expected)) {
				verified = true;
				break;
			}
			// Occlusion safety guard: if a smaller node covering the target point
			// owns a different explicit identifier, stop walking up to ancestors.
			if (
				expected.kind === "identifier" &&
				node.resourceId &&
				node.resourceId !== expected.value
			) {
				break;
			}
		}
	} else {
		const fallbackCandidate = buildIosNativeLocatorCandidate(
			allNodes[0],
			params.resolvedQuery,
		);
		verified = matchesExpectedIosLocator(fallbackCandidate, expected);
	}

	// If the tap succeeded (exitCode 0) but the node doesn't match, the screen likely
	// changed due to navigation. Report it as not verified so the caller can decide
	// based on full state comparison rather than silently masking the mismatch.
	if (!verified && actionResult.execution.exitCode === 0) {
		return {
			verified: false,
			command,
			exitCode: actionResult.execution.exitCode,
			reasonCode: REASON_CODES.noMatch,
		};
	}

	return {
		verified,
		command,
		exitCode: actionResult.execution.exitCode,
		reasonCode: verified ? REASON_CODES.ok : REASON_CODES.noMatch,
	};
}

export const DEFAULT_IOS_FOCUS_SETTLE_DELAY_MS = 350;

export function detectIosImeInputMismatch(
	expected: string,
	observed: string | undefined,
): string | undefined {
	if (!observed) {
		return undefined;
	}
	if (observed.includes("\u2006")) {
		return `Observed typed value ${JSON.stringify(observed)} contains Apple Pinyin candidate separator (\\u2006) instead of ${JSON.stringify(expected)}. Check '-g AppleKeyboards' with 'mobile-e2e-mcp doctor' and ensure an English keyboard is first.`;
	}
	const expectedIsAscii = /^[\x20-\x7e]+$/.test(expected);
	const observedHasNonAscii = /[^\x20-\x7e]/.test(observed);
	if (expectedIsAscii && observedHasNonAscii) {
		return `Observed typed value ${JSON.stringify(observed)} contains non-ASCII IME characters instead of expected ASCII ${JSON.stringify(expected)}. Run 'mobile-e2e-mcp doctor' to check simulator AppleKeyboards.`;
	}
	return undefined;
}

function resolvePointMatchWithOcclusionGuard(
	allNodes: InspectUiNode[],
	resolvedPoint: { x: number; y: number },
	expected: NonNullable<ReturnType<typeof buildIosNativeLocatorCandidate>>,
	resolvedQuery: UiTypedPostconditionVerificationParams["resolvedQuery"],
): { verified: boolean; matchedNode: InspectUiNode | undefined } {
	const nodesAtPoint = findNodesAtPoint(allNodes, resolvedPoint);
	if (nodesAtPoint.length === 0) {
		const fallbackNode = allNodes[0];
		const fallbackCandidate = buildIosNativeLocatorCandidate(fallbackNode, resolvedQuery);
		return {
			verified: matchesExpectedIosLocator(fallbackCandidate, expected),
			matchedNode: fallbackNode,
		};
	}

	for (const node of nodesAtPoint) {
		const candidate = buildIosNativeLocatorCandidate(node, resolvedQuery);
		if (matchesExpectedIosLocator(candidate, expected)) {
			return { verified: true, matchedNode: node };
		}
		// Occlusion safety guard: if a smaller node covering the target point
		// owns a different explicit identifier, stop walking up to ancestors.
		if (
			expected.kind === "identifier" &&
			node.resourceId &&
			node.resourceId !== expected.value
		) {
			break;
		}
	}

	return { verified: false, matchedNode: undefined };
}

export async function verifyTypedIosPostconditionWithHooks(
	params: UiTypedPostconditionVerificationParams & {
		executeDescribePointCommand?: typeof executeUiActionCommand;
	},
): Promise<UiResolvedPointVerificationResult> {
	const expected = buildIosNativeLocatorCandidate(
		params.resolvedNode,
		params.resolvedQuery,
	);
	const command =
		params.runtimeHooks.buildDescribePointCommand?.(
			params.deviceId,
			params.resolvedPoint.x,
			params.resolvedPoint.y,
		) ?? [];
	if (!expected || command.length === 0) {
		return { verified: false, command, exitCode: null };
	}

	const executeDescribePoint =
		params.executeDescribePointCommand ?? executeUiActionCommand;
	const requiresEditableValueCheck =
		isIosEditableNode(params.resolvedNode) &&
		params.resolvedNode.className?.toLowerCase() !== "securetextfield";
	const defaultRetryDelays: readonly number[] = params.executeDescribePointCommand
		? []
		: process.env.M2E_TEST_FAST_RETRY === "1"
			? [0, 0]
			: [200, 300];
	const retryDelays = params.retryDelaysMs ?? defaultRetryDelays;
	const maxAttempts = requiresEditableValueCheck ? 1 + retryDelays.length : 1;

	let lastObservedValue: string | undefined;
	let lastExitCode: number | null = null;

	for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
		const actionResult = await executeDescribePoint({
			repoRoot: params.repoRoot,
			command,
			requiresProbe: params.runtimeHooks.requiresProbe,
			probeRuntimeAvailability: params.runtimeHooks.probeRuntimeAvailability,
		});
		if (!actionResult.execution) {
			return {
				verified: false,
				command,
				exitCode: actionResult.probeExecution?.exitCode ?? null,
				reasonCode: params.runtimeHooks.probeFailureReasonCode,
			};
		}
		lastExitCode = actionResult.execution.exitCode;
		if (actionResult.execution.exitCode !== 0) {
			return {
				verified: false,
				command,
				exitCode: actionResult.execution.exitCode,
				reasonCode: buildFailureReason(
					actionResult.execution.stderr,
					actionResult.execution.exitCode,
				),
			};
		}

		const allNodes = parseIosInspectNodes(actionResult.execution.stdout);
		const locatorMatch = resolvePointMatchWithOcclusionGuard(
			allNodes,
			params.resolvedPoint,
			expected,
			params.resolvedQuery,
		);
		if (!locatorMatch.verified || !locatorMatch.matchedNode) {
			return {
				verified: false,
				command,
				exitCode: actionResult.execution.exitCode,
				reasonCode: REASON_CODES.noMatch,
			};
		}

		if (!requiresEditableValueCheck) {
			return {
				verified: true,
				command,
				exitCode: actionResult.execution.exitCode,
				reasonCode: REASON_CODES.ok,
			};
		}

		lastObservedValue = extractIosEditableNodeValue(locatorMatch.matchedNode);
		if (lastObservedValue === params.typedValue) {
			return {
				verified: true,
				command,
				exitCode: actionResult.execution.exitCode,
				reasonCode: REASON_CODES.ok,
			};
		}

		if (attempt < retryDelays.length) {
			const delayMs = retryDelays[attempt] ?? 0;
			if (delayMs > 0) {
				await new Promise((resolve) => setTimeout(resolve, delayMs));
			}
		}
	}

	return {
		verified: false,
		command,
		exitCode: lastExitCode,
		reasonCode: REASON_CODES.actionTypeFailed,
		diagnosticHint: detectIosImeInputMismatch(
			params.typedValue,
			lastObservedValue,
		),
	};
}

const IOS_KEYBOARD_PROBE_TIMEOUT_MS = 3000;
const IOS_APPLE_KEYBOARDS_TIMEOUT_MS = 1500;
const IOS_APPLE_KEYBOARDS_CACHE_TTL_MS = 60_000;

const appleKeyboardsCache = new Map<string, { primaryKeyboard?: string; expiresAt: number }>();

/** Clear cached simulator AppleKeyboards entries (for tests). */
export function clearIosAppleKeyboardsCacheForTesting(): void {
	appleKeyboardsCache.clear();
}

interface ExtractedRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

function readNodeRect(node: Record<string, unknown> | InspectUiNode): ExtractedRect | undefined {
	const rec = node as Record<string, unknown>;
	if (typeof rec.bounds === "string") {
		const b = parseUiBounds(rec.bounds);
		if (b) {
			return { x: b.left, y: b.top, width: b.width, height: b.height };
		}
	}
	const frame = rec.frame;
	if (frame && typeof frame === "object") {
		const f = frame as Record<string, unknown>;
		const x = Number(f.x ?? f.left ?? 0);
		const y = Number(f.y ?? f.top ?? 0);
		const width = Number(
			f.width ?? (f.right !== undefined && f.left !== undefined ? Number(f.right) - Number(f.left) : 0),
		);
		const height = Number(
			f.height ?? (f.bottom !== undefined && f.top !== undefined ? Number(f.bottom) - Number(f.top) : 0),
		);
		if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height)) {
			return { x, y, width, height };
		}
	}
	return undefined;
}

function resolveViewportHeightHint(
	nodes: readonly (Record<string, unknown> | InspectUiNode)[],
	viewportHeight?: number,
): number {
	if (typeof viewportHeight === "number" && Number.isFinite(viewportHeight) && viewportHeight > 0) {
		return viewportHeight;
	}
	const detected = detectScreenBounds(nodes as InspectUiNode[]);
	if (detected.height > 0 && (detected.top > 0 || detected.bottom > 0) && nodes.some((n) => "bounds" in n && typeof n.bounds === "string")) {
		return detected.height;
	}
	let maxH = 0;
	for (const node of nodes) {
		const rec = node as Record<string, unknown>;
		const typeLower = String(rec.className ?? rec.type ?? rec.role ?? "").toLowerCase();
		const uid = String(rec.resourceId ?? rec.axUniqueId ?? rec.AXUniqueId ?? rec.identifier ?? "");
		if (typeLower.includes("keyboard") || uid.startsWith("UIKeyboardLayout")) {
			continue;
		}
		const rect = readNodeRect(node);
		if (rect && rect.height > maxH && (typeLower.includes("application") || typeLower.includes("window") || rec.depth === 0)) {
			maxH = rect.height;
		}
	}
	return maxH;
}

/**
 * Finds a visible on-screen iOS software keyboard node while ignoring off-screen
 * `UIKeyboardLayout*` containers parked below the viewport height.
 */
export function findVisibleIosSoftwareKeyboard<T extends Record<string, unknown> | InspectUiNode>(
	nodes: readonly T[],
	viewportHeight?: number,
): T | null {
	if (!Array.isArray(nodes) || nodes.length === 0) {
		return null;
	}
	const displayHeight = resolveViewportHeightHint(nodes, viewportHeight);
	const maxVisibleY = displayHeight > 0 ? Math.max(40, displayHeight - 20) : Number.POSITIVE_INFINITY;
	for (const node of nodes) {
		const rec = node as Record<string, unknown>;
		const typeStr = String(rec.className ?? rec.type ?? "");
		const roleStr = String(rec.role ?? "");
		const uidStr = String(rec.resourceId ?? rec.axUniqueId ?? rec.AXUniqueId ?? rec.identifier ?? "");
		const isKeyboardCandidate =
			typeStr.toLowerCase().includes("keyboard") ||
			roleStr.toLowerCase().includes("keyboard") ||
			uidStr.startsWith("UIKeyboardLayout");
		if (!isKeyboardCandidate) {
			continue;
		}
		const rect = readNodeRect(node);
		if (rect) {
			if (rect.width <= 40 || rect.height <= 40) {
				continue;
			}
			if (rect.y >= maxVisibleY) {
				continue;
			}
		}
		return node;
	}
	return null;
}

export function classifyIosKeyboardStateFromNodes(
	nodes: InspectUiNode[],
	primaryKeyboard?: string,
	options?: { viewportHeight?: number },
): { visibility: UiKeyboardVisibility; reason: string; imeType?: string } {
	if (nodes.length === 0) {
		return {
			visibility: "unknown",
			reason: "ios_keyboard_hierarchy_unavailable",
			...(primaryKeyboard ? { imeType: primaryKeyboard } : {}),
		};
	}

	const displayHeight = resolveViewportHeightHint(nodes, options?.viewportHeight);
	const maxVisibleY = displayHeight > 0 ? Math.max(40, displayHeight - 20) : Number.POSITIVE_INFINITY;

	const hasKeyboardNode = nodes.some((node) => {
		const classLower = (node.className ?? "").toLowerCase();
		const resourceId = node.resourceId ?? "";
		const labelLower = (node.text ?? node.contentDesc ?? "").trim().toLowerCase();
		const isCandidate =
			classLower.includes("keyboard") ||
			resourceId.startsWith("UIKeyboardLayout") ||
			labelLower === "next keyboard" ||
			labelLower === "dismiss keyboard" ||
			labelLower === "dictation" ||
			labelLower === "emoji";
		if (!isCandidate) {
			return false;
		}
		const rect = readNodeRect(node);
		if (rect) {
			if (rect.width <= 0 || rect.height <= 0 || rect.y >= maxVisibleY) {
				return false;
			}
		}
		return true;
	});

	if (hasKeyboardNode) {
		return {
			visibility: "visible",
			reason: "ios_keyboard_hierarchy_visible",
			...(primaryKeyboard ? { imeType: primaryKeyboard } : {}),
		};
	}

	return {
		visibility: "hidden",
		reason: "ios_keyboard_hierarchy_hidden",
		...(primaryKeyboard ? { imeType: primaryKeyboard } : {}),
	};
}

export async function probeIosKeyboardState(params: {
	repoRoot: string;
	deviceId: string;
	prefetchedNodes?: InspectUiNode[];
}): Promise<UiKeyboardStateProbe> {
	const router = getIosBackendRouter();
	const backend = router.selectBackend(params.deviceId);
	const command = backend.buildHierarchyCaptureCommand(params.deviceId);

	const useTestOverride = hasExecuteRunnerTestOverride();
	const resolvePrimaryKeyboard = async (): Promise<string | undefined> => {
		if (!isIosSimulatorUdid(params.deviceId)) {
			return undefined;
		}
		if (!useTestOverride) {
			const cached = appleKeyboardsCache.get(params.deviceId);
			if (cached && Date.now() < cached.expiresAt) {
				return cached.primaryKeyboard;
			}
		}
		try {
			const imeExec = await executeRunnerWithTestHooks(
				[CLI_COMMANDS.xcrun, "simctl", "spawn", params.deviceId, "defaults", "read", "-g", "AppleKeyboards"],
				params.repoRoot,
				process.env,
				{ timeoutMs: IOS_APPLE_KEYBOARDS_TIMEOUT_MS },
			);
			const primary = imeExec.exitCode === 0 ? parseAppleKeyboardsOutput(imeExec.stdout)[0] : undefined;
			if (!useTestOverride && imeExec.exitCode === 0) {
				appleKeyboardsCache.set(params.deviceId, {
					primaryKeyboard: primary,
					expiresAt: Date.now() + IOS_APPLE_KEYBOARDS_CACHE_TTL_MS,
				});
			}
			return primary;
		} catch {
			// Best-effort IME metadata; never block typing on simulator defaults query.
			return undefined;
		}
	};

	if (params.prefetchedNodes !== undefined) {
		const primaryKeyboard = await resolvePrimaryKeyboard();
		const classification = classifyIosKeyboardStateFromNodes(params.prefetchedNodes, primaryKeyboard);
		return {
			checked: true,
			platform: "ios",
			...classification,
			command,
			exitCode: 0,
		};
	}

	const hierarchyExec =
		command[0] === "axe"
			? await executeAxeCommandWithPool(command, params.repoRoot, process.env, {
					timeoutMs: IOS_KEYBOARD_PROBE_TIMEOUT_MS,
				})
			: await executeRunnerWithTestHooks(command, params.repoRoot, process.env, {
					timeoutMs: IOS_KEYBOARD_PROBE_TIMEOUT_MS,
				});

	const primaryKeyboard = await resolvePrimaryKeyboard();

	if (hierarchyExec.exitCode !== 0) {
		return {
			checked: true,
			platform: "ios",
			visibility: "unknown",
			reason: "ios_keyboard_probe_failed",
			...(primaryKeyboard ? { imeType: primaryKeyboard } : {}),
			command,
			exitCode: hierarchyExec.exitCode,
		};
	}

	const nodes = parseIosInspectNodes(hierarchyExec.stdout);
	const classification = classifyIosKeyboardStateFromNodes(nodes, primaryKeyboard);
	return {
		checked: true,
		platform: "ios",
		...classification,
		command,
		exitCode: hierarchyExec.exitCode,
	};
}

export function createIosUiRuntimeHooks(): UiRuntimePlatformHooks {
	const router = getIosBackendRouter();

	return {
		platform: "ios",
		requiresProbe: true,
		probeFailureReasonCode: REASON_CODES.configurationError,
		probeKeyboardState: probeIosKeyboardState,
		buildTapCommand: (deviceId, x, y) => {
			const backend = router.selectBackend(deviceId);
			return backend.buildTapCommand(deviceId, x, y);
		},
		buildDescribePointCommand: (deviceId, x, y) => {
			const backend = router.selectBackend(deviceId);
			return backend.buildDescribePointCommand
				? backend.buildDescribePointCommand(deviceId, x, y)
				: backend.buildHierarchyCaptureCommand(deviceId);
		},
		verifyResolvedPoint: verifyResolvedIosPointWithHooks,
		verifyTypedPostcondition: verifyTypedIosPostconditionWithHooks,
		settleAfterFocus: async ({ settleDelayMs }) => {
			const envDelayRaw = process.env.M2E_IOS_FOCUS_SETTLE_MS;
			const parsedEnvDelay =
				envDelayRaw !== undefined && envDelayRaw.trim().length > 0
					? Number(envDelayRaw)
					: undefined;
			const delayMs =
				settleDelayMs ??
				(parsedEnvDelay !== undefined &&
				Number.isFinite(parsedEnvDelay) &&
				parsedEnvDelay >= 0
					? Math.floor(parsedEnvDelay)
					: DEFAULT_IOS_FOCUS_SETTLE_DELAY_MS);
			if (delayMs > 0) {
				await new Promise((resolve) => setTimeout(resolve, delayMs));
			}
		},
		buildTypeTextCommand: (deviceId, text) => {
			const backend = router.selectBackend(deviceId);
			return backend.buildTypeTextCommand(deviceId, text);
		},
		buildSwipeCommand: (deviceId, swipe) => {
			const backend = router.selectBackend(deviceId);
			return backend.buildSwipeCommand(deviceId, swipe);
		},
		buildGestureCommands: (deviceId, gesture) => {
			const backend = router.selectBackend(deviceId);
			if (gesture.type === "sequence") {
				if (backend.buildBatchGestureCommands) {
					const batchPlan = backend.buildBatchGestureCommands(deviceId, gesture.steps);
					return {
						supported: true,
						commands: batchPlan.commands,
						stepDelaysMs: batchPlan.stepDelaysMs,
						commandTimeoutMs: Math.max(30000, gesture.durationMs + 15000),
						supportLevel: "full",
						backendId: backend.backendId,
					};
				}
			} else if (gesture.type === "draw") {
				if (backend.buildDrawCommand) {
					return {
						supported: true,
						commands: [
							backend.buildDrawCommand(deviceId, {
								points: gesture.points,
								...(gesture.segmentDurationsMs
									? { segmentDurationsMs: gesture.segmentDurationsMs }
									: {}),
								durationMs: gesture.durationMs,
								close: gesture.close,
								preDelayMs: gesture.preDelayMs,
								postDelayMs: gesture.postDelayMs,
							}),
						],
						supportLevel: "full",
						backendId: backend.backendId,
					};
				}
			} else if (gesture.type === "drag") {
				if (backend.buildDragCommand) {
					return {
						supported: true,
						commands: [
							backend.buildDragCommand(deviceId, {
								start: gesture.start,
								end: gesture.end,
								durationMs: gesture.durationMs,
								steps: gesture.steps,
								holdMs: gesture.holdMs,
								preDelayMs: gesture.preDelayMs,
								postDelayMs: gesture.postDelayMs,
							}),
						],
						supportLevel: "full",
						backendId: backend.backendId,
					};
				}
			} else if (backend.buildMultiTouchGestureCommand) {
				return {
					supported: true,
					commands: [backend.buildMultiTouchGestureCommand(deviceId, gesture)],
					supportLevel: "full",
					backendId: backend.backendId,
				};
			}
			return {
				supported: false,
				backendId: backend.backendId,
				reason: `Selected iOS backend '${backend.backendId}' does not support perform_gesture (${gesture.type}).`,
				suggestion: "Use an iOS simulator with AXe v2.2+ installed (brew install cameroncooke/axe/axe).",
			};
		},
		buildBackPressedCommand: () => {
			throw new Error(
				"iOS does not support deterministic system-level back navigation. Use navigate_back with target: 'app' and a selector for app-level back.",
			);
		},
		buildHierarchyCapturePreviewCommand: (deviceId) => {
			const backend = router.selectBackend(deviceId);
			return backend.buildHierarchyCaptureCommand(deviceId);
		},
		probeRuntimeAvailability: async (repoRoot) => {
			return router.probeActionRuntime(repoRoot);
		},
		probeUnavailableSuggestion: buildProbeSuggestion,
		tapDryRunSuggestion:
			"Run tap without dryRun to perform iOS coordinate tap through the auto-selected backend (simctl for simulators, devicectl+Maestro for physical devices).",
		tapFailureSuggestion:
			"If iOS tap fails, check simulator boot state or physical device connectivity. Verify backend selection with 'mobile-e2e-mcp doctor'.",
		typeTextDryRunSuggestion:
			"Run type_text without dryRun to perform iOS text entry through the auto-selected backend.",
		typeTextFailureSuggestion:
			"If iOS type_text fails, verify backend availability and device state. Run 'mobile-e2e-mcp doctor' for diagnostics.",
	};
}
