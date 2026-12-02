import type {
	BackendProbeResult,
	IosDrawGestureParams,
	IosDragGestureParams,
	IosExecutionBackend,
	IosMultiTouchGestureParams,
	IosSequenceGestureStep,
} from "./ios-backend-types.js";

// WDA JSON response envelope
interface WdaResponse {
	value: unknown;
	sessionId?: string;
}

// WDA /source JSON schema (simplified)
interface WdaElement {
	type?: string;
	name?: string | null;
	label?: string | null;
	value?: string | null;
	rect?: { x: number; y: number; width: number; height: number };
	isEnabled?: boolean;
	isVisible?: boolean;
	accessible?: boolean;
	children?: WdaElement[];
}

// Transformed format compatible with parseIosInspectNodes (via flattenIosInspectNodes)
export interface TransformedElement {
	type: string;
	AXLabel: string | null;
	title: string | null;
	AXValue: string | null;
	frame?: { x: number; y: number; width: number; height: number };
	enabled: boolean;
	custom_actions: string[];
	children: TransformedElement[];
}

/** Transform a single WDA element to parseIosInspectNodes-compatible format. */
export function transformWdaElement(
	wdaElement: WdaElement,
): TransformedElement {
	return {
		type: wdaElement.type?.replace("XCUIElementType", "") ?? "Unknown",
		AXLabel: wdaElement.name ?? wdaElement.label ?? null,
		title: wdaElement.label ?? null,
		AXValue: wdaElement.value ?? null,
		frame: wdaElement.rect
			? {
					x: wdaElement.rect.x,
					y: wdaElement.rect.y,
					width: wdaElement.rect.width,
					height: wdaElement.rect.height,
				}
			: undefined,
		enabled: wdaElement.isEnabled ?? true,
		custom_actions: isClickableWdaType(wdaElement.type) ? ["default"] : [],
		children: (wdaElement.children ?? []).map((child) =>
			transformWdaElement(child),
		),
	};
}

function isClickableWdaType(type: string | undefined): boolean {
	const stripped = type?.replace("XCUIElementType", "") ?? "";
	return [
		"Button",
		"Link",
		"Cell",
		"Switch",
		"Slider",
		"SegmentedControl",
		"Picker",
	].includes(stripped);
}

// ---------------------------------------------------------------------------
// W3C WebDriver Actions payloads (pointer/touch sources)
// ---------------------------------------------------------------------------

export interface WdaPointerAction {
	type: "pointerMove" | "pointerDown" | "pointerUp" | "pause";
	duration?: number;
	x?: number;
	y?: number;
	origin?: string;
	button?: number;
}

export interface WdaPointerSource {
	type: "pointer";
	id: string;
	parameters: { pointerType: "touch" };
	actions: WdaPointerAction[];
}

export interface WdaActionsPayload {
	actions: WdaPointerSource[];
}

function pauseAction(durationMs: number): WdaPointerAction {
	return { type: "pause", duration: Math.max(1, Math.round(durationMs)) };
}

function moveAction(
	x: number,
	y: number,
	durationMs: number,
	origin = "viewport",
): WdaPointerAction {
	return {
		type: "pointerMove",
		duration: Math.max(0, Math.round(durationMs)),
		x,
		y,
		origin,
	};
}

function downAction(): WdaPointerAction {
	return { type: "pointerDown", button: 0 };
}

function upAction(): WdaPointerAction {
	return { type: "pointerUp", button: 0 };
}

function touchPointer(id: string, actions: WdaPointerAction[]): WdaPointerSource {
	return { type: "pointer", id, parameters: { pointerType: "touch" }, actions };
}

function withDelays(
	actions: WdaPointerAction[],
	preDelayMs?: number,
	postDelayMs?: number,
): WdaPointerAction[] {
	return [
		...(typeof preDelayMs === "number" && preDelayMs > 0 ? [pauseAction(preDelayMs)] : []),
		...actions,
		...(typeof postDelayMs === "number" && postDelayMs > 0 ? [pauseAction(postDelayMs)] : []),
	];
}

/** Build a W3C actions payload for a timestamped draw trajectory. */
export function buildWdaDrawActionsPayload(draw: IosDrawGestureParams): WdaActionsPayload {
	const actions: WdaPointerAction[] = [];
	const points = draw.points;
	const segmentCount = Math.max(1, points.length - 1 + (draw.close ? 1 : 0));
	const evenDurationMs = Math.max(1, Math.round(draw.durationMs / segmentCount));

	actions.push(moveAction(points[0]!.x, points[0]!.y, 0));
	actions.push(downAction());
	for (let i = 1; i < points.length; i += 1) {
		const explicit = draw.segmentDurationsMs?.[i - 1];
		const duration = typeof explicit === "number" && Number.isFinite(explicit)
			? Math.max(1, Math.round(explicit))
			: evenDurationMs;
		actions.push(moveAction(points[i]!.x, points[i]!.y, duration));
	}
	if (draw.close && points.length > 1) {
		const explicit = draw.segmentDurationsMs?.[points.length - 1];
		const duration = typeof explicit === "number" && Number.isFinite(explicit)
			? Math.max(1, Math.round(explicit))
			: evenDurationMs;
		actions.push(moveAction(points[0]!.x, points[0]!.y, duration));
	}
	actions.push(upAction());
	return {
		actions: [touchPointer("finger1", withDelays(actions, draw.preDelayMs, draw.postDelayMs))],
	};
}

/** Build a W3C actions payload for a drag with optional hold and interpolation. */
export function buildWdaDragActionsPayload(drag: IosDragGestureParams): WdaActionsPayload {
	const steps = Math.max(1, Math.floor(drag.steps ?? 10));
	const perStepMs = Math.max(1, Math.round(drag.durationMs / steps));
	const actions: WdaPointerAction[] = [moveAction(drag.start.x, drag.start.y, 0), downAction()];
	if (typeof drag.holdMs === "number" && drag.holdMs > 0) {
		actions.push(pauseAction(drag.holdMs));
	}
	for (let i = 1; i <= steps; i += 1) {
		const ratio = i / steps;
		actions.push(moveAction(
			drag.start.x + (drag.end.x - drag.start.x) * ratio,
			drag.start.y + (drag.end.y - drag.start.y) * ratio,
			perStepMs,
		));
	}
	actions.push(upAction());
	return {
		actions: [touchPointer("finger1", withDelays(actions, drag.preDelayMs, drag.postDelayMs))],
	};
}

/** Build a W3C actions payload for pinch / double-tap / two-finger-tap. */
export function buildWdaMultiTouchActionsPayload(
	gesture: IosMultiTouchGestureParams,
): WdaActionsPayload {
	if (gesture.type === "pinch") {
		const center = gesture.center ?? { x: 200, y: 400 };
		const startRadius = gesture.radius ?? 100;
		const endRadius = Math.max(10, Math.round(startRadius * gesture.scale));
		const duration = Math.max(1, Math.round(gesture.durationMs));
		const makePointer = (id: string, sign: -1 | 1): WdaPointerSource =>
			touchPointer(id, withDelays([
				moveAction(center.x + sign * startRadius, center.y, 0),
				downAction(),
				moveAction(center.x + sign * endRadius, center.y, duration),
				upAction(),
			], gesture.preDelayMs, gesture.postDelayMs));
		return { actions: [makePointer("finger1", -1), makePointer("finger2", 1)] };
	}

	if (gesture.type === "double_tap") {
		const tap = (): WdaPointerAction[] => [
			moveAction(gesture.point.x, gesture.point.y, 0),
			downAction(),
			upAction(),
		];
		const actions = [
			...tap(),
			pauseAction(gesture.intervalMs ?? 100),
			...tap(),
		];
		return {
			actions: [touchPointer("finger1", withDelays(actions, gesture.preDelayMs, gesture.postDelayMs))],
		};
	}

	const tapAt = (point: { x: number; y: number }): WdaPointerAction[] => [
		moveAction(point.x, point.y, 0),
		downAction(),
		upAction(),
	];
	return {
		actions: [
			touchPointer("finger1", withDelays(tapAt(gesture.point1), gesture.preDelayMs, gesture.postDelayMs)),
			touchPointer("finger2", withDelays(tapAt(gesture.point2), gesture.preDelayMs, gesture.postDelayMs)),
		],
	};
}

function wdaActionsCommand(deviceId: string, payload: WdaActionsPayload): string[] {
	return [
		"__wda_http__",
		deviceId,
		"POST",
		"/session/__auto__/actions",
		JSON.stringify(payload),
	];
}

export interface WdaExecutionResult {
	success: boolean;
	data?: unknown;
	error?: string;
}

/**
 * IosExecutionBackend for iOS physical devices using WebDriverAgent (WDA) HTTP API.
 *
 * WDA runs on the device, accessible via iproxy port forwarding:
 * `iproxy 8100 8100 --udid <deviceId>`
 *
 * Oracle Review findings built in:
 * - WDA /source XCUIElementType prefix stripped via transformWdaSource()
 * - No custom_actions in WDA → synthesized from type-based clickable detection
 * - Direct fetch() HTTP calls (no curl hack)
 * - WDA /status endpoint for probeAvailability
 *
 * @see https://github.com/appium/WebDriverAgent
 */
export class WdaRealDeviceBackend implements IosExecutionBackend {
	readonly backendId = "wda" as const;
	readonly backendName = "WebDriverAgent";

	readonly supportLevel = {
		tap: "full" as const,
		typeText: "full" as const,
		swipe: "full" as const,
		hierarchy: "full" as const,
		screenshot: "full" as const,
	};

	// WDA is accessible via iproxy forwarding on localhost:8100
	private getBaseUrl(): string {
		return "http://localhost:8100";
	}

	async probePreflightReadiness(
		_deviceId: string,
	): Promise<BackendProbeResult> {
		try {
			const response = await fetch(`${this.getBaseUrl()}/status`, {
				method: "GET",
				signal: AbortSignal.timeout(3000),
			});
			if (!response.ok) {
				return {
					available: false,
					error: `WDA /status returned ${response.status}`,
				};
			}
			const data = (await response.json()) as WdaResponse;
			const value = data.value as Record<string, unknown> | undefined;
			const sessionId = value?.sessionId as string | undefined;
			return {
				available: true,
				version: sessionId ? `session:${sessionId.slice(0, 8)}` : "ready",
			};
		} catch (error) {
			return {
				available: false,
				error: `WDA not reachable at ${this.getBaseUrl()}: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}

	async probeAvailability(_repoRoot: string): Promise<BackendProbeResult> {
		return this.probePreflightReadiness("probe");
	}

	buildTapCommand(deviceId: string, x: number, y: number): string[] {
		return [
			"__wda_http__",
			deviceId,
			"POST",
			"/wda/tap",
			JSON.stringify({ x, y }),
		];
	}

	buildTypeTextCommand(deviceId: string, text: string): string[] {
		return [
			"__wda_http__",
			deviceId,
			"POST",
			"/wda/keys",
			JSON.stringify({ value: text.split("") }),
		];
	}

	buildSwipeCommand(
		deviceId: string,
		swipe: {
			start: { x: number; y: number };
			end: { x: number; y: number };
			durationMs: number;
		},
	): string[] {
		return [
			"__wda_http__",
			deviceId,
			"POST",
			"/wda/dragfromtoforduration",
			JSON.stringify({
				fromX: swipe.start.x,
				fromY: swipe.start.y,
				toX: swipe.end.x,
				toY: swipe.end.y,
				duration: swipe.durationMs / 1000,
			}),
		];
	}

	buildDrawCommand(deviceId: string, draw: IosDrawGestureParams): string[] {
		return wdaActionsCommand(deviceId, buildWdaDrawActionsPayload(draw));
	}

	buildDragCommand(deviceId: string, drag: IosDragGestureParams): string[] {
		return wdaActionsCommand(deviceId, buildWdaDragActionsPayload(drag));
	}

	buildMultiTouchGestureCommand(
		deviceId: string,
		gesture: IosMultiTouchGestureParams,
	): string[] {
		return wdaActionsCommand(deviceId, buildWdaMultiTouchActionsPayload(gesture));
	}

	buildBatchGestureCommands(
		deviceId: string,
		steps: IosSequenceGestureStep[],
	): { commands: string[][]; stepDelaysMs: number[] } {
		const commands: string[][] = [];
		const stepDelaysMs: number[] = [];
		let pendingDelayMs = 0;

		for (const step of steps) {
			if (step.type === "sleep") {
				pendingDelayMs += step.durationMs;
				continue;
			}
			let command: string[];
			if (step.type === "draw") {
				command = this.buildDrawCommand(deviceId, step);
			} else if (step.type === "drag") {
				command = this.buildDragCommand(deviceId, step);
			} else {
				command = this.buildMultiTouchGestureCommand(deviceId, step);
			}
			commands.push(command);
			stepDelaysMs.push(pendingDelayMs);
			pendingDelayMs = 0;
		}
		if (pendingDelayMs > 0) {
			if (stepDelaysMs.length > 0) {
				stepDelaysMs[stepDelaysMs.length - 1] =
					(stepDelaysMs[stepDelaysMs.length - 1] ?? 0) + pendingDelayMs;
			} else {
				stepDelaysMs.push(pendingDelayMs);
			}
		}
		return { commands, stepDelaysMs };
	}

	buildHierarchyCaptureCommand(deviceId: string): string[] {
		return ["__wda_http__", deviceId, "GET", "/source", "{}"];
	}

	buildScreenshotCommand(deviceId: string, _outputPath: string): string[] {
		return ["__wda_http__", deviceId, "GET", "/screenshot", "{}"];
	}

	// Direct HTTP execution methods (preferred path over command builders)
	async executeWdaRequest(
		_deviceId: string,
		method: string,
		path: string,
		body?: unknown,
	): Promise<WdaExecutionResult> {
		const url = `${this.getBaseUrl()}${path}`;
		try {
			const response = await fetch(url, {
				method,
				headers:
					method === "POST"
						? { "Content-Type": "application/json" }
						: undefined,
				body: body ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(10000),
			});
			if (!response.ok) {
				return {
					success: false,
					error: `WDA ${method} ${path} returned ${response.status}`,
				};
			}
			const data = (await response.json()) as WdaResponse;
			return { success: true, data: data.value };
		} catch (error) {
			return {
				success: false,
				error: `WDA request failed: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}

	// Transform WDA /source JSON → parseIosInspectNodes compatible format
	transformWdaSource(wdaElement: WdaElement): TransformedElement {
		return transformWdaElement(wdaElement);
	}

	buildFailureSuggestion(action: string, _deviceId: string): string {
		const suggestions: Record<string, string> = {
			tap: "Check WDA is running (iproxy 8100 8100 --udid <udid>) and coordinates are within screen bounds.",
			typeText:
				"Check WDA is running and a text field is focused on the device.",
			swipe: "Check WDA is running and coordinates are valid.",
			hierarchy:
				"Check WDA is running. Try 'curl http://localhost:8100/source' manually.",
			screenshot: "Check WDA is running.",
		};
		return (
			suggestions[action] ??
			`Check WDA connectivity. Run 'curl http://localhost:8100/status' to verify.`
		);
	}
}
