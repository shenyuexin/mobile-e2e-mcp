import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
	InspectUiNode,
	InspectUiSummary,
	QueryUiInput,
	QueryUiMatch,
	QueryUiSelector,
	ReasonCode,
	UiTargetResolution,
	WaitForUiMode,
} from "@mobile-e2e-mcp/contracts";
import { ACTION_TYPES, REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { evidencePaths } from "./artifact-paths.js";
import { getIosBackendRouter } from "./ios-backend-router.js";
import type { WdaRealDeviceBackend } from "./ios-backend-wda.js";
import { transformWdaElement } from "./ios-backend-wda.js";
import {
	buildLegacyOwnedRunnerActionEnv,
	buildOwnedRunnerCommandEnv,
	parseOwnedRunnerResultFromStdout,
} from "./ios-owned-runner-protocol.js";
import {
	buildFailureReason,
	type CommandExecution,
	executeRunner,
	executeRunnerWithTestHooks,
} from "./runtime-shared.js";
import { executeAxeCommandWithPool } from "./axe-serve-pool.js";
import {
	resolveIdbCliPath,
	resolveIdbCompanionPath,
} from "./toolchain-runtime.js";
import {
	buildInspectUiSummary,
	buildNonExecutedUiTargetResolution,
	buildUiTargetResolution,
	isWaitConditionMet,
	parseAndroidUiHierarchyNodes,
	parseIosInspectNodes,
	queryUiNodes,
	shouldAbortWaitForUiAfterReadFailure,
} from "./ui-model.js";

type WdaElementInput = Parameters<typeof transformWdaElement>[0];

function readWdaResponseValue(data: unknown): unknown {
	if (data && typeof data === "object" && "value" in data) {
		return (data as { value?: unknown }).value ?? data;
	}
	return data;
}

function readWdaSessionId(data: unknown): string | undefined {
	if (!data || typeof data !== "object") return undefined;
	const envelope = data as Record<string, unknown>;
	const value =
		envelope.value && typeof envelope.value === "object"
			? (envelope.value as Record<string, unknown>)
			: undefined;
	const candidate = value?.sessionId ?? envelope.sessionId;
	return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}

export { resolveIdbCliPath, resolveIdbCompanionPath };

export interface AndroidUiSnapshot {
	command: string[];
	readCommand: string[];
	relativeOutputPath: string;
	absoluteOutputPath: string;
	readExecution: CommandExecution;
	nodes: InspectUiNode[];
	summary?: InspectUiSummary;
	queryResult: { totalMatches: number; matches: QueryUiMatch[] };
}

export interface AndroidUiSnapshotFailure {
	reasonCode: ReasonCode;
	exitCode: number | null;
	outputPath: string;
	command: string[];
	message: string;
}

export interface IosUiSnapshot {
	command: string[];
	relativeOutputPath: string;
	absoluteOutputPath: string;
	execution: CommandExecution;
	nodes: InspectUiNode[];
	summary?: InspectUiSummary;
	queryResult: { totalMatches: number; matches: QueryUiMatch[] };
}

export interface IosUiSnapshotFailure {
	reasonCode: ReasonCode;
	exitCode: number | null;
	outputPath: string;
	command: string[];
	message: string;
}

export function isDegenerateIosSnapshot(nodes: InspectUiNode[]): boolean {
	if (nodes.length !== 1) {
		return false;
	}
	const root = nodes[0];
	return (
		root?.className === "Application" &&
		!root.text &&
		!root.contentDesc &&
		root.bounds === "[0,0][0,0]"
	);
}

export interface UiActionExecutionResult {
	command: string[];
	execution?: CommandExecution;
	probeExecution?: CommandExecution;
}

export interface UiRuntimeSnapshot {
	command: string[];
	relativeOutputPath: string;
	absoluteOutputPath: string;
	exitCode: number | null;
	stdout: string;
	stderr: string;
	nodes: InspectUiNode[];
	summary?: InspectUiSummary;
	queryResult: { totalMatches: number; matches: QueryUiMatch[] };
}

export interface UiWaitPollingState {
	outputPath: string;
	command: string[];
	exitCode: number | null;
	result: {
		query: QueryUiSelector;
		totalMatches: number;
		matches: QueryUiMatch[];
	};
	absoluteOutputPath?: string;
	content?: string;
	summary?: InspectUiSummary;
}

export type UiWaitPollingOutcome =
	| {
			outcome: "matched";
			polls: number;
			state: UiWaitPollingState;
	  }
	| {
			outcome: "timeout";
			polls: number;
			state: UiWaitPollingState;
	  }
	| {
			outcome: "failure";
			polls: number;
			reasonCode: ReasonCode;
			message: string;
			state: UiWaitPollingState;
	  };

export interface UiScrollResolutionState {
	outputPath: string;
	commandHistory: string[][];
	exitCode: number | null;
	result: {
		query: QueryUiSelector;
		totalMatches: number;
		matches: QueryUiMatch[];
	};
	resolution: UiTargetResolution;
	swipesPerformed: number;
	attempts: number;
	absoluteOutputPath?: string;
	content?: string;
	summary?: InspectUiSummary;
}

export type UiScrollResolutionOutcome =
	| {
			outcome: "resolved";
			state: UiScrollResolutionState;
	  }
	| {
			outcome: "stopped";
			state: UiScrollResolutionState;
	  }
	| {
			outcome: "max_swipes";
			state: UiScrollResolutionState;
	  }
	| {
			outcome: "failure";
			reasonCode: ReasonCode;
			message: string;
			state: UiScrollResolutionState;
	  };

interface RunUiWaitPollingLoopOptions {
	query: QueryUiSelector;
	waitUntil: WaitForUiMode;
	timeoutMs: number;
	intervalMs: number;
	defaultOutputPath: string;
	previewCommand: string[];
	captureSnapshot: () => Promise<
		UiRuntimeSnapshot | AndroidUiSnapshotFailure | IosUiSnapshotFailure
	>;
	buildRetryableSnapshotFailure?: (snapshot: UiRuntimeSnapshot) =>
		| {
				reasonCode: ReasonCode;
				message: string;
		  }
		| undefined;
	buildCaptureFailureAbortMessage?: (
		consecutiveFailures: number,
		failure: AndroidUiSnapshotFailure | IosUiSnapshotFailure,
	) => string;
	maxConsecutiveRetryableFailures?: number;
	now?: () => number;
	delayMs?: (ms: number) => Promise<void>;
}

interface RunUiScrollResolveLoopOptions {
	query: QueryUiSelector;
	maxSwipes: number;
	defaultOutputPath: string;
	captureSnapshot: () => Promise<
		UiRuntimeSnapshot | AndroidUiSnapshotFailure | IosUiSnapshotFailure
	>;
	buildSwipeCommand: (nodes: InspectUiNode[]) => string[];
	executeSwipeCommand: (command: string[]) => Promise<CommandExecution>;
	scrollFailureMessage: string;
	buildRetryableSnapshotFailure?: (snapshot: UiRuntimeSnapshot) =>
		| {
				reasonCode: ReasonCode;
				message: string;
		  }
		| undefined;
}

function buildEmptyQueryResult(query: QueryUiSelector): {
	query: QueryUiSelector;
	totalMatches: number;
	matches: QueryUiMatch[];
} {
	return {
		query,
		totalMatches: 0,
		matches: [],
	};
}

function normalizeAndroidUiSnapshot(
	snapshot: AndroidUiSnapshot,
): UiRuntimeSnapshot {
	return {
		command: snapshot.command,
		relativeOutputPath: snapshot.relativeOutputPath,
		absoluteOutputPath: snapshot.absoluteOutputPath,
		exitCode: snapshot.readExecution.exitCode,
		stdout: snapshot.readExecution.stdout,
		stderr: snapshot.readExecution.stderr,
		nodes: snapshot.nodes,
		summary: snapshot.summary,
		queryResult: snapshot.queryResult,
	};
}

function normalizeIosUiSnapshot(snapshot: IosUiSnapshot): UiRuntimeSnapshot {
	return {
		command: snapshot.command,
		relativeOutputPath: snapshot.relativeOutputPath,
		absoluteOutputPath: snapshot.absoluteOutputPath,
		exitCode: snapshot.execution.exitCode,
		stdout: snapshot.execution.stdout,
		stderr: snapshot.execution.stderr,
		nodes: snapshot.nodes,
		summary: snapshot.summary,
		queryResult: snapshot.queryResult,
	};
}

function isUiRuntimeSnapshotFailure(
	value: UiRuntimeSnapshot | AndroidUiSnapshotFailure | IosUiSnapshotFailure,
): value is AndroidUiSnapshotFailure | IosUiSnapshotFailure {
	return "message" in value;
}

function buildWaitPollingStateFromSnapshot(
	query: QueryUiSelector,
	snapshot: UiRuntimeSnapshot,
): UiWaitPollingState {
	return {
		outputPath: snapshot.relativeOutputPath,
		command: snapshot.command,
		exitCode: snapshot.exitCode,
		result: { query, ...snapshot.queryResult },
		absoluteOutputPath: snapshot.absoluteOutputPath,
		content: snapshot.stdout,
		summary: snapshot.summary,
	};
}

function buildWaitPollingFailureStateFromSnapshot(
	query: QueryUiSelector,
	snapshot: UiRuntimeSnapshot,
): UiWaitPollingState {
	return {
		outputPath: snapshot.relativeOutputPath,
		command: snapshot.command,
		exitCode: snapshot.exitCode,
		result: buildEmptyQueryResult(query),
	};
}

function buildWaitPollingStateFromFailure(
	query: QueryUiSelector,
	failure: AndroidUiSnapshotFailure | IosUiSnapshotFailure,
): UiWaitPollingState {
	return {
		outputPath: failure.outputPath,
		command: failure.command,
		exitCode: failure.exitCode,
		result: buildEmptyQueryResult(query),
	};
}

function buildDefaultWaitPollingState(
	query: QueryUiSelector,
	outputPath: string,
	previewCommand: string[],
): UiWaitPollingState {
	return {
		outputPath,
		command: previewCommand,
		exitCode: null,
		result: buildEmptyQueryResult(query),
	};
}

function buildScrollResolutionStateFromSnapshot(
	query: QueryUiSelector,
	snapshot: UiRuntimeSnapshot,
	commandHistory: string[][],
	swipesPerformed: number,
): UiScrollResolutionState {
	const result = { query, ...snapshot.queryResult };
	return {
		outputPath: snapshot.relativeOutputPath,
		commandHistory,
		exitCode: snapshot.exitCode,
		result,
		resolution: buildUiTargetResolution(query, result, "full"),
		swipesPerformed,
		attempts: swipesPerformed + 1,
		absoluteOutputPath: snapshot.absoluteOutputPath,
		content: snapshot.stdout,
		summary: snapshot.summary,
	};
}

function buildEmptyScrollResolutionState(
	query: QueryUiSelector,
	outputPath: string,
	commandHistory: string[][],
	swipesPerformed: number,
	exitCode: number | null,
): UiScrollResolutionState {
	return {
		outputPath,
		commandHistory,
		exitCode,
		result: buildEmptyQueryResult(query),
		resolution: buildNonExecutedUiTargetResolution(query, "full"),
		swipesPerformed,
		attempts: swipesPerformed + 1,
	};
}

function shouldContinueScrollResolution(
	status: UiTargetResolution["status"],
): boolean {
	return status === "no_match" || status === "off_screen";
}

export function buildIdbCommand(baseArgs: string[]): string[] {
	const idbCliPath = resolveIdbCliPath() ?? "idb";
	const companionPath = resolveIdbCompanionPath();
	return companionPath
		? [idbCliPath, "--companion-path", companionPath, ...baseArgs]
		: [idbCliPath, ...baseArgs];
}

const DEFAULT_UI_ACTION_TIMEOUT_MS = 30_000;

export async function probeIdbAvailability(
	repoRoot: string,
): Promise<CommandExecution | undefined> {
	return executeRunner(
		buildIdbCommand(["--help"]),
		repoRoot,
		process.env,
	).catch(() => undefined);
}

export async function executeUiActionCommand(options: {
	repoRoot: string;
	command: string[];
	requiresProbe: boolean;
	timeoutMs?: number;
	probeRuntimeAvailability?: (
		repoRoot: string,
	) => Promise<CommandExecution | undefined>;
}): Promise<UiActionExecutionResult> {
	const result: UiActionExecutionResult = {
		command: options.command,
	};

	if (options.requiresProbe) {
		result.probeExecution = await options.probeRuntimeAvailability?.(
			options.repoRoot,
		);
		if (!result.probeExecution || result.probeExecution.exitCode !== 0) {
			return result;
		}
	}

	// Handle WDA internal commands (__wda_http__) that bypass shell execution.
	// These are internal HTTP requests to WebDriverAgent on physical devices.
	if (options.command[0] === "__wda_http__") {
		const [, _deviceId, method, wdaPath, body] = options.command;
		const baseUrl = process.env.WDA_BASE_URL ?? `http://localhost:8100`;

		// Security: WDA must always be local. Reject user-controlled URLs to prevent SSRF.
		if (
			!baseUrl.startsWith("http://localhost") &&
			!baseUrl.startsWith("http://127.0.0.1")
		) {
			result.execution = {
				exitCode: 1,
				stdout: "",
				stderr: `WDA_BASE_URL must be http://localhost or http://127.0.0.1, got: ${baseUrl}`,
			};
			return result;
		}

		try {
			let resolvedWdaPath = wdaPath;
			if (resolvedWdaPath.includes("__auto__")) {
				const statusResponse = await fetch(`${baseUrl}/status`, {
					method: "GET",
					signal: AbortSignal.timeout(10000),
				});
				if (!statusResponse.ok) {
					result.execution = {
						exitCode: 1,
						stdout: "",
						stderr: `WDA /status returned ${statusResponse.status}`,
					};
					return result;
				}
				let sessionId = readWdaSessionId(await statusResponse.json());
				if (!sessionId) {
					const sessionResponse = await fetch(`${baseUrl}/session`, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ capabilities: {} }),
						signal: AbortSignal.timeout(10000),
					});
					if (!sessionResponse.ok) {
						result.execution = {
							exitCode: 1,
							stdout: "",
							stderr: `WDA session creation returned ${sessionResponse.status}`,
						};
						return result;
					}
					sessionId = readWdaSessionId(await sessionResponse.json());
				}
				if (!sessionId) {
					result.execution = {
						exitCode: 1,
						stdout: "",
						stderr: "Unable to resolve an active WDA session id for __auto__ route.",
					};
					return result;
				}
				resolvedWdaPath = resolvedWdaPath.replace("__auto__", encodeURIComponent(sessionId));
			}

			const response = await fetch(`${baseUrl}${resolvedWdaPath}`, {
				method,
				headers:
					method === "POST"
						? { "Content-Type": "application/json" }
						: undefined,
				body: body && body !== "{}" ? body : undefined,
				signal: AbortSignal.timeout(10000),
			});
			if (!response.ok) {
				result.execution = {
					exitCode: 1,
					stdout: "",
					stderr: `WDA ${method} ${wdaPath} returned ${response.status}`,
				};
			} else {
				const data = (await response.json()) as unknown;
				const rawValue = readWdaResponseValue(data);

				// WDA /source returns raw XCUIElementType format that must be transformed
				// to the parseIosInspectNodes-compatible format (AXLabel, frame, etc.).
				// Uses the canonical transformWdaElement from ios-backend-wda.ts.
				let stdout: string;
				if (wdaPath === "/source" && rawValue && typeof rawValue === "object") {
					const transformed = transformWdaElement(rawValue as WdaElementInput);
					stdout = JSON.stringify(transformed);
				} else {
					stdout = JSON.stringify(rawValue);
				}
				result.execution = { exitCode: 0, stdout, stderr: "" };
			}
		} catch (error) {
			result.execution = {
				exitCode: 1,
				stdout: "",
				stderr: `WDA request failed: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
		return result;
	}

	if (options.command[0] === "__owned_runner_unsupported__") {
		result.execution = {
			exitCode: 1,
			stdout: "",
			stderr: `Owned runner backend does not yet support ${options.command[2] ?? "unknown"}. Use IOS_EXECUTION_BACKEND=wda for this surface until owned runner support lands.`,
		};
		return result;
	}

	if (options.command[0] === "__owned_runner_hierarchy__") {
		const [, deviceId] = options.command;
		const commandId = `${deviceId}-hierarchy`;
		const ownedRunnerCommand = {
			commandId,
			sessionId: commandId,
			action: "hierarchy" as const,
		};
		const execution = await executeRunnerWithTestHooks(
			["bash", "scripts/dev/run-ios-owned-physical-runner.sh", "execute-flow"],
			options.repoRoot,
			{
				...process.env,
				IOS_OWNED_RUNNER_UDID: deviceId,
				IOS_OWNED_RUNNER_FLOW_PATH: "owned-runner-hierarchy",
				...buildOwnedRunnerCommandEnv(ownedRunnerCommand),
				...buildLegacyOwnedRunnerActionEnv(ownedRunnerCommand),
			},
			{ timeoutMs: DEFAULT_UI_ACTION_TIMEOUT_MS },
		);
		const runnerResult = parseOwnedRunnerResultFromStdout(execution.stdout);
		if (execution.exitCode !== 0) {
			result.execution = {
				exitCode: 1,
				stdout: "",
				stderr:
					runnerResult?.message ??
					`Owned runner hierarchy transport failed with exitCode ${execution.exitCode}.`,
			};
			return result;
		}
		if (!runnerResult) {
			result.execution = {
				exitCode: 1,
				stdout: "",
				stderr:
					"Owned runner hierarchy capture completed without a structured owned-runner result.",
			};
			return result;
		}
		if (runnerResult.commandId !== commandId) {
			result.execution = {
				exitCode: 1,
				stdout: "",
				stderr: `Owned runner hierarchy result commandId mismatch: expected ${commandId}, got ${runnerResult.commandId}.`,
			};
			return result;
		}
		const hierarchyJson = runnerResult.data.hierarchyJson;
		if (
			runnerResult.status !== "success" ||
			runnerResult.reasonCode !== REASON_CODES.ok ||
			typeof hierarchyJson !== "string"
		) {
			result.execution = {
				exitCode: 1,
				stdout: "",
				stderr:
					runnerResult.message ??
					"Owned runner hierarchy capture did not return hierarchyJson with OK reasonCode.",
			};
			return result;
		}
		const nodes = parseIosInspectNodes(hierarchyJson);
		if (nodes.length === 0) {
			result.execution = {
				exitCode: 1,
				stdout: "",
				stderr:
					"Owned runner hierarchy capture returned empty or unparseable hierarchyJson.",
			};
			return result;
		}
		result.execution = { exitCode: 0, stdout: hierarchyJson, stderr: "" };
		return result;
	}

	const actionTimeoutMs = options.timeoutMs ?? DEFAULT_UI_ACTION_TIMEOUT_MS;
	result.execution =
		options.command[0] === "axe"
			? await executeAxeCommandWithPool(
					options.command,
					options.repoRoot,
					process.env,
					{
						timeoutMs: actionTimeoutMs,
					},
				)
			: await executeRunnerWithTestHooks(
					options.command,
					options.repoRoot,
					process.env,
					{
						timeoutMs: actionTimeoutMs,
					},
				);
	return result;
}

export function buildAndroidUiDumpCommands(deviceId: string): {
	dumpCommand: string[];
	readCommand: string[];
} {
	return {
		dumpCommand: [
			"adb",
			"-s",
			deviceId,
			"shell",
			"-T",
			"uiautomator",
			"dump",
			"/sdcard/view.xml",
		],
		readCommand: ["adb", "-s", deviceId, "shell", "cat", "/sdcard/view.xml"],
	};
}

export function buildIosUiDescribeCommand(deviceId: string): string[] {
	return buildIdbCommand([
		"ui",
		"describe-all",
		"--udid",
		deviceId,
		"--json",
		"--nested",
	]);
}

export function buildIosUiDescribePointCommand(
	deviceId: string,
	x: number,
	y: number,
): string[] {
	return buildIdbCommand([
		"ui",
		"describe-point",
		String(x),
		String(y),
		"--udid",
		deviceId,
		"--json",
		"--nested",
	]);
}

export function buildIosSwipeCommand(
	deviceId: string,
	swipe: {
		start: { x: number; y: number };
		end: { x: number; y: number };
		durationMs: number;
	},
): string[] {
	return buildIdbCommand([
		"ui",
		ACTION_TYPES.swipe,
		String(swipe.start.x),
		String(swipe.start.y),
		String(swipe.end.x),
		String(swipe.end.y),
		"--duration",
		String(swipe.durationMs / 1000),
		"--udid",
		deviceId,
	]);
}

export function isAndroidUiSnapshotFailure(
	value: AndroidUiSnapshot | AndroidUiSnapshotFailure,
): value is AndroidUiSnapshotFailure {
	return "message" in value;
}

export function isIosUiSnapshotFailure(
	value: IosUiSnapshot | IosUiSnapshotFailure,
): value is IosUiSnapshotFailure {
	return "message" in value;
}

export async function captureAndroidUiSnapshot(
	repoRoot: string,
	deviceId: string,
	sessionId: string,
	runnerProfile: string,
	outputPath: string | undefined,
	query: QueryUiInput,
): Promise<AndroidUiSnapshot | AndroidUiSnapshotFailure> {
	const relativeOutputPath =
		outputPath ??
		path.posix.join(
			evidencePaths.uiDumps(),
			sessionId,
			`android-${runnerProfile}.xml`,
		);
	const absoluteOutputPath = path.resolve(repoRoot, relativeOutputPath);
	const { dumpCommand, readCommand } = buildAndroidUiDumpCommands(deviceId);
	const command = [...dumpCommand, ...readCommand];

	await mkdir(path.dirname(absoluteOutputPath), { recursive: true });
	const dumpExecution = await executeRunner(dumpCommand, repoRoot, process.env);

	// Some OEM devices (e.g., vivo) may kill the uiautomator dump process (exit 137 / SIGKILL)
	// even though the dump file was written successfully. Attempt a read to verify the dump
	// actually completed before declaring failure.
	const readExecution = await executeRunner(readCommand, repoRoot, process.env);
	const readProducedValidXml =
		readExecution.exitCode === 0 &&
		readExecution.stdout.trim().startsWith("<?xml");

	if (dumpExecution.exitCode !== 0 && !readProducedValidXml) {
		return {
			reasonCode: buildFailureReason(
				dumpExecution.stderr,
				dumpExecution.exitCode,
			),
			exitCode: dumpExecution.exitCode,
			outputPath: relativeOutputPath,
			command,
			message:
				"Check Android device state and ensure uiautomator dump is permitted before retrying UI resolution.",
		};
	}

	if (readExecution.exitCode === 0) {
		await writeFile(absoluteOutputPath, readExecution.stdout, "utf8");
	}
	const nodes =
		readExecution.exitCode === 0
			? parseAndroidUiHierarchyNodes(readExecution.stdout)
			: [];
	const summary =
		readExecution.exitCode === 0 ? buildInspectUiSummary(nodes) : undefined;
	const queryResult =
		readExecution.exitCode === 0
			? queryUiNodes(nodes, query)
			: { totalMatches: 0, matches: [] as QueryUiMatch[] };

	return {
		command,
		readCommand,
		relativeOutputPath,
		absoluteOutputPath,
		readExecution,
		nodes,
		summary,
		queryResult,
	};
}

export async function captureIosUiSnapshot(
	repoRoot: string,
	deviceId: string,
	sessionId: string,
	runnerProfile: string,
	outputPath: string | undefined,
	query: QueryUiInput,
	options?: { persistDump?: boolean },
): Promise<IosUiSnapshot | IosUiSnapshotFailure> {
	const relativeOutputPath =
		outputPath ??
		path.posix.join(
			evidencePaths.uiDumps(),
			sessionId,
			`ios-${runnerProfile}.json`,
		);
	const absoluteOutputPath = path.resolve(repoRoot, relativeOutputPath);

	const router = getIosBackendRouter();
	const backend = router.selectBackend(deviceId);

	let execution: CommandExecution;
	let command: string[];

	if (backend.backendId === "axe") {
		command = backend.buildHierarchyCaptureCommand(deviceId);
		execution = await executeAxeCommandWithPool(command, repoRoot, process.env, {
			timeoutMs: 30_000,
		});
	} else if (backend.backendId === "wda") {
		command = backend.buildHierarchyCaptureCommand(deviceId);
		const wdaBackend = backend as WdaRealDeviceBackend;
		const result = await wdaBackend.executeWdaRequest(
			deviceId,
			"GET",
			"/source",
		);
		if (result.success) {
			const transformed = wdaBackend.transformWdaSource(
				result.data as WdaElementInput,
			);
			execution = {
				exitCode: 0,
				stdout: JSON.stringify(transformed),
				stderr: "",
			};
		} else {
			execution = {
				exitCode: 1,
				stdout: "",
				stderr: result.error ?? "WDA request failed",
			};
		}
	} else if (backend.backendId === "owned-runner") {
		command = backend.buildHierarchyCaptureCommand(deviceId);
		const actionResult = await executeUiActionCommand({
			repoRoot,
			command,
			requiresProbe: false,
		});
		execution = actionResult.execution ?? {
			exitCode: 1,
			stdout: "",
			stderr:
				"Owned runner hierarchy capture did not produce an execution result.",
		};
	} else if (backend.backendId === "idb") {
		// Fallback to idb for backward compatibility
		command = buildIosUiDescribeCommand(deviceId);
		const idbProbe = await probeIdbAvailability(repoRoot);
		if (!idbProbe || idbProbe.exitCode !== 0) {
			return {
				reasonCode: REASON_CODES.configurationError,
				exitCode: idbProbe?.exitCode ?? null,
				outputPath: relativeOutputPath,
				command,
				message:
					"iOS hierarchy capture failed. For simulators, install axe (brew install cameroncooke/axe/axe). For physical devices, set up WDA and run iproxy 8100 8100 --udid <udid>.",
			};
		}
		execution = await executeRunner(command, repoRoot, process.env);
	} else {
		// simctl/devicectl/maestro don't support hierarchy capture directly
		return {
			reasonCode: REASON_CODES.configurationError,
			exitCode: null,
			outputPath: relativeOutputPath,
			command: [],
			message: `Backend ${backend.backendId} does not support hierarchy capture. Use axe (simulators) or WDA (physical devices).`,
		};
	}

	if (execution.exitCode !== 0 && backend.backendId !== "idb") {
		return {
			reasonCode: REASON_CODES.configurationError,
			exitCode: execution.exitCode,
			outputPath: relativeOutputPath,
			command,
			message: `iOS hierarchy capture via ${backend.backendName} failed: ${execution.stderr.trim()}`,
		};
	}

	if (options?.persistDump !== false && execution.exitCode === 0) {
		await mkdir(path.dirname(absoluteOutputPath), { recursive: true });
		await writeFile(absoluteOutputPath, execution.stdout, "utf8");
	}
	const nodes =
		execution.exitCode === 0 ? parseIosInspectNodes(execution.stdout) : [];
	if (execution.exitCode === 0 && isDegenerateIosSnapshot(nodes)) {
		return {
			reasonCode: REASON_CODES.deviceUnavailable,
			exitCode: execution.exitCode,
			outputPath: relativeOutputPath,
			command,
			message:
				"iOS hierarchy capture returned only a degenerate application root. The app may not be inspectable yet; retry after launch settles or verify the current simulator UI state.",
		};
	}
	const summary =
		execution.exitCode === 0 ? buildInspectUiSummary(nodes) : undefined;
	const queryResult =
		execution.exitCode === 0
			? queryUiNodes(nodes, query)
			: { totalMatches: 0, matches: [] as QueryUiMatch[] };

	return {
		command,
		relativeOutputPath,
		absoluteOutputPath,
		execution,
		nodes,
		summary,
		queryResult,
	};
}

export async function captureAndroidUiRuntimeSnapshot(
	repoRoot: string,
	deviceId: string,
	sessionId: string,
	runnerProfile: string,
	outputPath: string | undefined,
	query: QueryUiInput,
): Promise<UiRuntimeSnapshot | AndroidUiSnapshotFailure> {
	const snapshot = await captureAndroidUiSnapshot(
		repoRoot,
		deviceId,
		sessionId,
		runnerProfile,
		outputPath,
		query,
	);
	return isAndroidUiSnapshotFailure(snapshot)
		? snapshot
		: normalizeAndroidUiSnapshot(snapshot);
}

export async function captureIosUiRuntimeSnapshot(
	repoRoot: string,
	deviceId: string,
	sessionId: string,
	runnerProfile: string,
	outputPath: string | undefined,
	query: QueryUiInput,
	options?: { persistDump?: boolean },
): Promise<UiRuntimeSnapshot | IosUiSnapshotFailure> {
	const snapshot = await captureIosUiSnapshot(
		repoRoot,
		deviceId,
		sessionId,
		runnerProfile,
		outputPath,
		query,
		options,
	);
	return isIosUiSnapshotFailure(snapshot)
		? snapshot
		: normalizeIosUiSnapshot(snapshot);
}

export async function runUiWaitPollingLoop(
	options: RunUiWaitPollingLoopOptions,
): Promise<UiWaitPollingOutcome> {
	const now = options.now ?? (() => Date.now());
	const delayMs = options.delayMs ?? delay;
	const deadline = now() + options.timeoutMs;
	let polls = 0;
	let consecutiveRetryableFailures = 0;
	let lastSnapshot: UiRuntimeSnapshot | undefined;
	let lastCaptureFailure:
		| AndroidUiSnapshotFailure
		| IosUiSnapshotFailure
		| undefined;

	while (now() <= deadline) {
		polls += 1;
		const capture = await options.captureSnapshot();

		if (isUiRuntimeSnapshotFailure(capture)) {
			lastCaptureFailure = capture;
			if (typeof options.maxConsecutiveRetryableFailures === "number") {
				consecutiveRetryableFailures += 1;
				if (
					shouldAbortWaitForUiAfterReadFailure({
						consecutiveFailures: consecutiveRetryableFailures,
						maxConsecutiveFailures: options.maxConsecutiveRetryableFailures,
					})
				) {
					return {
						outcome: "failure",
						polls,
						reasonCode: capture.reasonCode,
						message:
							options.buildCaptureFailureAbortMessage?.(
								consecutiveRetryableFailures,
								capture,
							) ?? capture.message,
						state: buildWaitPollingStateFromFailure(options.query, capture),
					};
				}
			}
		} else {
			lastSnapshot = capture;
			lastCaptureFailure = undefined;

			const retryableFailure = options.buildRetryableSnapshotFailure?.(capture);
			if (retryableFailure) {
				consecutiveRetryableFailures += 1;
				if (
					typeof options.maxConsecutiveRetryableFailures === "number" &&
					shouldAbortWaitForUiAfterReadFailure({
						consecutiveFailures: consecutiveRetryableFailures,
						maxConsecutiveFailures: options.maxConsecutiveRetryableFailures,
					})
				) {
					return {
						outcome: "failure",
						polls,
						reasonCode: retryableFailure.reasonCode,
						message: retryableFailure.message,
						state: buildWaitPollingFailureStateFromSnapshot(
							options.query,
							capture,
						),
					};
				}
			} else {
				consecutiveRetryableFailures = 0;
				if (
					isWaitConditionMet(
						{ query: options.query, ...capture.queryResult },
						options.waitUntil,
					)
				) {
					return {
						outcome: "matched",
						polls,
						state: buildWaitPollingStateFromSnapshot(options.query, capture),
					};
				}
			}
		}

		if (now() < deadline) {
			await delayMs(options.intervalMs);
		}
	}

	if (lastCaptureFailure) {
		return {
			outcome: "failure",
			polls,
			reasonCode: lastCaptureFailure.reasonCode,
			message: lastCaptureFailure.message,
			state: buildWaitPollingStateFromFailure(
				options.query,
				lastCaptureFailure,
			),
		};
	}

	return {
		outcome: "timeout",
		polls,
		state: lastSnapshot
			? buildWaitPollingStateFromSnapshot(options.query, lastSnapshot)
			: buildDefaultWaitPollingState(
					options.query,
					options.defaultOutputPath,
					options.previewCommand,
				),
	};
}

export async function runUiScrollResolveLoop(
	options: RunUiScrollResolveLoopOptions,
): Promise<UiScrollResolutionOutcome> {
	let swipesPerformed = 0;
	const commandHistory: string[][] = [];

	while (swipesPerformed <= options.maxSwipes) {
		const capture = await options.captureSnapshot();
		if (isUiRuntimeSnapshotFailure(capture)) {
			return {
				outcome: "failure",
				reasonCode: capture.reasonCode,
				message: capture.message,
				state: buildEmptyScrollResolutionState(
					options.query,
					capture.outputPath,
					[...commandHistory, capture.command],
					swipesPerformed,
					capture.exitCode,
				),
			};
		}

		commandHistory.push(capture.command);
		const retryableFailure = options.buildRetryableSnapshotFailure?.(capture);
		if (retryableFailure) {
			return {
				outcome: "failure",
				reasonCode: retryableFailure.reasonCode,
				message: retryableFailure.message,
				state: buildEmptyScrollResolutionState(
					options.query,
					capture.relativeOutputPath,
					[...commandHistory],
					swipesPerformed,
					capture.exitCode,
				),
			};
		}

		const snapshotState = buildScrollResolutionStateFromSnapshot(
			options.query,
			capture,
			[...commandHistory],
			swipesPerformed,
		);
		if (!shouldContinueScrollResolution(snapshotState.resolution.status)) {
			return {
				outcome:
					snapshotState.resolution.status === "resolved"
						? "resolved"
						: "stopped",
				state: snapshotState,
			};
		}

		if (swipesPerformed === options.maxSwipes) {
			// 达到最大滑动次数后，再等待一段时间让 View 层级完全更新，
			// 然后做最终确认 capture。
			await delay(2000);
			const finalCapture = await options.captureSnapshot();
			if (!isUiRuntimeSnapshotFailure(finalCapture)) {
				const finalRetryableFailure =
					options.buildRetryableSnapshotFailure?.(finalCapture);
				if (!finalRetryableFailure) {
					const finalSnapshotState = buildScrollResolutionStateFromSnapshot(
						options.query,
						finalCapture,
						[...commandHistory, finalCapture.command],
						swipesPerformed,
					);
					if (
						!shouldContinueScrollResolution(
							finalSnapshotState.resolution.status,
						)
					) {
						return {
							outcome:
								finalSnapshotState.resolution.status === "resolved"
									? "resolved"
									: "stopped",
							state: finalSnapshotState,
						};
					}
					return { outcome: "max_swipes", state: finalSnapshotState };
				}
			}
			return {
				outcome: "max_swipes",
				state: snapshotState,
			};
		}

		const swipeCommand = options.buildSwipeCommand(capture.nodes);
		commandHistory.push(swipeCommand);
		const swipeExecution = await options.executeSwipeCommand(swipeCommand);
		if (swipeExecution.exitCode !== 0) {
			return {
				outcome: "failure",
				reasonCode: REASON_CODES.actionScrollFailed,
				message: options.scrollFailureMessage,
				state: {
					...snapshotState,
					commandHistory: [...commandHistory],
					exitCode: swipeExecution.exitCode,
				},
			};
		}

		// 滑动命令返回后，惯性滚动（fling）还在进行中。
		// 等待动画完全停止、View 层级更新后再 capture 下一次 UI 快照。
		// Android RecyclerView/ListView 的惯性滚动 + 视图回收需要较长时间。
		await delay(2000);

		swipesPerformed += 1;
	}

	return {
		outcome: "max_swipes",
		state: buildEmptyScrollResolutionState(
			options.query,
			options.defaultOutputPath,
			commandHistory,
			swipesPerformed,
			null,
		),
	};
}

export const uiRuntimeInternals = {
	executeUiActionCommand,
	isDegenerateIosSnapshot,
	runUiWaitPollingLoop,
	runUiScrollResolveLoop,
};
