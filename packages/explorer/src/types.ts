/**
 * Core type definitions for the explorer engine.
 *
 * This is the SHARED contract for 25-02 (Report) and 25-03 (Config).
 * Types must be stable and well-documented.
 */

import type {
	DecisionAdvisoryMetadata,
	ExplorerDecisionConfig,
	PageContext,
	ScrollOnlyContainerBounds,
} from "@mobile-e2e-mcp/contracts";
import type { ExplorerRuleAction, ExplorerRuleCategory, ExplorerRuleConfig, ExplorerRuleSource, ExplorerRuleSupportLevel } from "./rules/rule-types.js";
import type { ExplorerRedactionConfig } from "./report/redaction.js";

// ---------------------------------------------------------------------------
// §3.1 Configuration Schema
// ---------------------------------------------------------------------------

/** Match criteria for a sampling rule. */
export interface SamplingRuleMatch {
	/** Full path prefix to match (e.g. ["General", "Fonts", "System Fonts"]). */
	pathPrefix?: string[];
	/** Screen title to match (exact). */
	screenTitle?: string;
	/** Screen ID to match (exact). */
	screenId?: string;
}

/** Strategy for sampling high-fanout collection pages. */
export type SamplingStrategy = "representative-child";

/** A sampling rule for high-fanout repeated collection pages. */
export interface SamplingRule {
	/** How to match this rule against the current page. */
	match: SamplingRuleMatch;
	/** Explorer mode(s) this rule applies to. */
	mode?: ExplorationMode;
	/** Sampling strategy to use when matched. */
	strategy: SamplingStrategy;
	/** Max children to validate as representatives (default: 1). */
	maxChildrenToValidate?: number;
	/** Stop after the first successful child navigation. */
	stopAfterFirstSuccessfulNavigation?: boolean;
	/** Action labels to exclude (e.g. ["Download"]). */
	excludeActions?: string[];
}

export interface SkipPageRule {
	match: SamplingRuleMatch;
	reason?: string;
}

/** Match criteria for a skip-element rule. */
export interface SkipElementRuleMatch {
	/** Element label to match (case-insensitive substring match). */
	elementLabel?: string;
	/** Element label regex pattern to match. */
	elementLabelPattern?: string;
	/** Current page title where the element appears. */
	screenTitle?: string;
	/** Path prefix of parent elements leading to this element. */
	pathPrefix?: string[];
}

/** A rule to skip specific elements before tapping them. */
export interface SkipElementRule {
	/** How to match this rule against a candidate element. */
	match: SkipElementRuleMatch;
	/** Human-readable reason for skipping this element. */
	reason?: string;
}

/** Credentials for auto-login auth mode. */
export interface TestCredentials {
	/** Accessibility ID or selector for the username/identifier field. */
	identifierField: string;
	/** Accessibility ID or selector for the password field. */
	passwordField: string;
	/** Text or ID of the login/submit button. */
	submitAction: string;
	/** The identifier value (username/email). */
	identifier: string;
	/** Environment variable name for password (never stored in plaintext). */
	passwordEnv: string;
}

/** Exploration mode determining how deeply the engine traverses. */
export type ExplorationMode = "smoke" | "scoped" | "full";

/** Scope filter for 'scoped' mode. */
export interface ExplorationScope {
	type: "screen-title" | "element-text" | "tab-index" | "module-name";
	value: string | number;
}

/** Auth strategy for the exploration session. */
export type AuthConfig =
	| { type: "already-logged-in" }
	| { type: "skip-auth" }
	| { type: "handoff" }
	| { type: "auto-login"; credentials: TestCredentials };

/** How to handle element tap failures. */
export type FailureStrategy = "retry-3" | "skip" | "handoff";

/** How to handle elements that may cause destructive actions. */
export type DestructiveActionPolicy = "skip" | "confirm" | "allow";
/** How to handle stateful form-entry branches (create/add/manage/select address-like flows). */
export type StatefulFormPolicy = "skip" | "confirm" | "allow";
/** How to handle explicit create/add/new editor-entry actions. */
export type EditorEntryPolicy = "skip" | "confirm" | "allow";

/** Inclusive rectangle used to scope clickable elements during exploration. */
export interface ExplorerScopeBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Target platform for the exploration session. */
export type ExplorerPlatform =
	| "ios-simulator"
	| "ios-device"
	| "android-emulator"
	| "android-device"
	| "macos";

/**
 * Main configuration for the explorer engine.
 * SPEC §3.1 — all fields from the config schema.
 */
export interface ExplorerConfig {
	/** Exploration depth mode. */
	mode: ExplorationMode;
	/** Optional scope filter for 'scoped' mode. */
	scope?: ExplorationScope;
	/** Authentication strategy. */
	auth: AuthConfig;
	/** How to handle tap failures. */
	failureStrategy: FailureStrategy;
	/** Maximum depth to traverse (default: 8). */
	maxDepth: number;
	/** Maximum unique pages to visit (derived from timeout / avgPageTime). */
	maxPages: number;
	/** Total timeout in milliseconds. */
	timeoutMs: number;
	/** Run ID to diff against, or null for no comparison. */
	compareWith: string | null;
	/** Target platform. */
	platform: ExplorerPlatform;
	/** How to handle destructive elements (SPEC §4.4, R1-#1). */
	destructiveActionPolicy: DestructiveActionPolicy;
	/** How to handle stateful form-entry branches that are risky but not strictly destructive. */
	statefulFormPolicy?: StatefulFormPolicy;
	/** How to handle explicit Create/Add/New editor-entry actions. */
	editorEntryPolicy?: EditorEntryPolicy;
	/** Maximum successful side-effect/editor actions with the same label per page context. */
	maxActionSuccessesPerContext?: number;
	/** Bundle ID / package name of the target app. */
	appId: string;
	/** Native macOS app bundle path (launched instead of installing an artifact). */
	appBundlePath?: string;
	/** Optional target device/simulator UDID override. */
	deviceId?: string;
	/** Optional process environment variables injected at app launch (never persisted). */
	launchEnv?: Record<string, string>;
	/** Optional flow path executed once after launch to reach a seeded subtree. */
	seedFlow?: string;
	/** Optional deep link passed to launch_app so exploration starts on a seeded screen. */
	seedUrl?: string;
	/** Resource ids tapped in order after launch to reach a seeded subtree. */
	seedTapIds?: string[];
	/** Restrict clickable elements to the first matching UI container. */
	scopeContainerId?: string;
	/** Restrict clickable elements to those whose frame center is inside these bounds. */
	scopeBounds?: ExplorerScopeBounds;
	/** Base output directory for reports. */
	reportDir: string;
	/** Sampling rules for high-fanout collection pages (smoke mode). */
	samplingRules?: SamplingRule[];
	/** Maximum depth for external app exploration (default: 1).
	 *
	 * When an external link (e.g., "Learn more") opens another app like Safari,
	 * this limits how deep the explorer goes in the external app.
	 * Configurable so users can increase it later if needed.
	 */
	externalLinkMaxDepth?: number;
	/** Owner packages to gate (skip DFS) when detected by pageContext.
	 *
	 * When the page context reports an ownerPackage in this list,
	 * the page is treated as an external app surface and not expanded.
	 */
	blockedOwnerPackages?: string[];
	skipPages?: SkipPageRule[];
	/** Rules to skip specific elements before tapping them (pre-tap filter). */
	skipElements?: SkipElementRule[];
	/** Rule registry configuration for explainable traversal policy. */
	rules?: ExplorerRuleConfig;
	/** Opt-in PII/secret redaction applied across generated report artifacts. */
	redaction?: ExplorerRedactionConfig;
	/** Route runtime progress logs to stderr so stdout stays clean (e.g. `--json`). */
	quiet?: boolean;
	/** Strictly opt-in System-1 Decision Engine configuration (ADR-010). */
	decision?: ExplorerDecisionConfig;
}

// ---------------------------------------------------------------------------
// §4.2 Page Snapshot
// ---------------------------------------------------------------------------

/**
 * UiHierarchy — raw output from inspect_ui MCP tool.
 *
 * Currently typed as a flexible shape because the exact structure from
 * InspectUiNode may vary. The `children` property is a placeholder —
 * actual child nesting depends on the MCP tool's tree serialization.
 *
 * After 25-00 spike: this matches InspectUiNode from contracts.
 */
export interface UiHierarchy {
	index?: number;
	depth?: number;
	text?: string;
	resourceId?: string;
	className?: string;
	packageName?: string;
	contentDesc?: string;
	clickable: boolean;
	enabled: boolean;
	scrollable: boolean;
	bounds?: string | { x: number; y: number; width: number; height: number } | { left: number; top: number; right: number; bottom: number };
	/** Child nodes in the UI tree. */
	children?: UiHierarchy[];
	/** iOS-specific: accessibility label. */
	accessibilityLabel?: string;
	/** iOS-specific: accessibility traits. */
	accessibilityTraits?: string[];
	/** iOS-specific: accessibility role. */
	accessibilityRole?: string;
	/** Visible text content in this node. */
	visibleTexts?: string[];
	/** Frame/bounds as a structured object. */
	frame?: { x: number; y: number; width: number; height: number };
	/** iOS AXUniqueId for stable targeting. */
	AXUniqueId?: string;
	/** Native macOS AX element path (e.g. `w0/...` or `menu/...`). */
	axPath?: string;
	/** iOS AXValue for toggle state (e.g., "0"/"1", "On"/"Off"). */
	AXValue?: string;
	/** Element type label (className alias for classification). */
	elementType?: string;
	/** Human-readable label (alias for contentDesc/text). */
	label?: string;
	/** Parent node reference (set during tree traversal for context lookups). */
	parent?: UiHierarchy;
	/** Any additional properties from the MCP tool. */
	[key: string]: unknown;
}

/** Selector for targeting a UI element. */
export interface ElementSelector {
	/** Resource ID / AXUniqueId (most stable, works on both iOS and Android). */
	resourceId?: string;
	/** Content description / accessibilityLabel. */
	contentDesc?: string;
	/** Visible text content. */
	text?: string;
	/** Element type/class name. */
	elementType?: string;
	/** Fallback coordinate-based position. */
	position?: { x: number; y: number };
}

/** A UI element that can be tapped during exploration. */
export interface ClickableTarget {
	label: string;
	selector: ElementSelector;
	elementType: string;
	priority?: number;
	isExternalLink?: boolean;
	isPseudoNavigation?: boolean;
}

/**
 * A snapshot of the current screen state.
 * SPEC §4.2 — captured after each navigation action.
 */
export interface PageSnapshot {
	/** Unique screen identifier (from structural hash). */
	screenId: string;
	/** Human-readable screen title (if detectable). */
	screenTitle?: string;
	/** Route name (if available from the framework). */
	routeName?: string;
	/** Full UI hierarchy tree. */
	uiTree: UiHierarchy;
	/** Clickable elements on this page (filtered and prioritized). */
	clickableElements: ClickableTarget[];
	/** Path to the screenshot image file. */
	screenshotPath: string;
	/** ISO timestamp when the snapshot was captured. */
	capturedAt: string;
	/** Screen ID of the parent page (null for root). */
	arrivedFrom: string | null;
	/** Label of the element that led to this page (null for root). */
	viaElement: string | null;
	/** Depth in the exploration tree (0 = root). */
	depth: number;
	/** Time in milliseconds for the page to load/stabilize. */
	loadTimeMs: number;
	/** Stability score from wait_for_ui_stable (1.0 = fully stable). */
	stabilityScore: number;
	/** Bundle ID of the app that owns this screen (for app switching detection). */
	appId?: string;
	/** Harness-detected page context, if inspect_ui surfaced it. */
	pageContext?: PageContext;
	/** Whether this screen belongs to an external app (e.g., Safari opened from link). */
	isExternalApp?: boolean;
	/** Whether this page was reached but intentionally not expanded further. */
	explorationStatus?: "expanded" | "reached-not-expanded";
	/** Policy or rule that stopped further exploration. */
	stoppedByPolicy?: string;
	/** Rule family responsible for classification. */
	ruleFamily?: string;
	/** Recovery or exit method after intentional stop. */
	recoveryMethod?: string;
	/** Machine-readable rule decision that caused gating/skipping, if available. */
	ruleDecision?: RuleDecisionEntry;
	/** Machine-readable rule decisions for skipped/deferred child elements, if available. */
	ruleDecisions?: RuleDecisionEntry[];
	/** Auditable page-level Decision advisory metadata (when opted in). */
	decisionPageAdvisory?: DecisionAdvisoryMetadata;
	/** Auditable element-batch Decision advisory metadata (when opted in). */
	decisionElementAdvisory?: DecisionAdvisoryMetadata;
}

export interface RuleDecisionEntry {
	ruleId: string;
	category: ExplorerRuleCategory;
	action: ExplorerRuleAction;
	reason: string;
	source?: ExplorerRuleSource;
	path: string[];
	screenTitle?: string;
	elementLabel?: string;
	recoveryMethod?: string;
	supportLevel?: ExplorerRuleSupportLevel;
	caveat?: string;
}

// ---------------------------------------------------------------------------
// Dedup types
// ---------------------------------------------------------------------------

/** Result of the dedup check against previously visited pages. */
export interface DedupResult {
	/** Whether this page has already been visited. */
	alreadyVisited: boolean;
	/** ID of the matching page (if already visited). */
	matchedId?: string;
	/** Confidence level of the match. */
	confidence?: "text" | "structure" | "visual";
	/** Warning message for near-matches or edge cases. */
	warning?: string;
}

// ---------------------------------------------------------------------------
// Engine types — per-element immediate exploration DFS (SPEC §4.1 v3.0)
// ---------------------------------------------------------------------------

/** Opaque state held in a frame for page-change validation. */
export interface PageState {
	/** Screen ID for page identity checks (text-based hash). */
	screenId?: string;
	/** Human-readable screen title for iOS back button targeting. */
	screenTitle?: string;
	/** Normalized page-context type for runtime logging. */
	pageContextType?: string;
	/** Structural hash of the UI tree (stable across dynamic text changes). */
	structureHash?: string;
}

/**
 * DFS stack frame with mutable element cursor.
 *
 * CRITICAL: Uses elementIndex as a mutable cursor (not pop+for loop).
 * This ensures each element is explored on the correct page.
 * SPEC §4.1, R2-A — fixes the sibling exploration bug.
 */
export interface Frame {
	/** Opaque page state for validation. */
	state: PageState;
	/** Depth in the exploration tree. */
	depth: number;
	/** Path of element labels leading to this frame. */
	path: string[];
	/** Mutable cursor: index of the next element to explore. */
	elementIndex: number;
	/** Pre-computed clickable elements on this page (prioritized). */
	elements: ClickableTarget[];
	/** Parent page title — used as iOS back button text. */
	parentTitle?: string;
	/** Bundle ID of the app that owns this page (for app switching detection). */
	appId?: string;
	/** Whether this page belongs to an external app (skip back navigation). */
	isExternalApp?: boolean;
	/** Labels of elements known to be no-ops on this page (screenId unchanged). */
	noOpElements?: Set<string>;
	/** Scroll-aware exploration state for long scrollable pages. */
	scrollState?: {
		/** Whether this page is scrollable and scroll discovery is active. */
		enabled: boolean;
		/** Current segment cursor (0-based). */
		segmentIndex: number;
		/** All discovered segments; each segment is a viewport of clickable elements. */
		segments: ClickableTarget[][];
		/** Cumulative element dedup keys across all segments for this page. */
		seenKeys: Set<string>;
		/** Stable page identity for same-page detection after scroll. */
		pageFingerprint: string;
		/** Hard limit on segments to prevent infinite loops (default 10). */
		maxSegments: number;
		/** Current restore attempt count. */
		restoreAttempts: number;
		/** Hard limit on restore attempts per segment (default 3). */
		maxRestoreAttempts: number;
		/** Rule decisions observed while filtering scroll segment elements. */
		ruleDecisions?: RuleDecisionEntry[];
		/** Scroll axis orientation. Default: `"vertical"`. */
		axis?: "vertical" | "horizontal";
		/** Direction to advance scroll for next segment. Default: `"up"` (downward scroll). */
		forwardDirection?: "up" | "left";
		/** Direction to scroll back when restoring position. Default: `"up"`. */
		restoreDirection?: "up" | "right";
		/** Scroll strategy: continuous smooth scroll vs discrete page-snap. Default: `"continuous-scroll"`. */
		strategy?: "continuous-scroll" | "page-snap";
		/** Support maturity level for this scroll capability. Default: `"stable"`. */
		supportLevel?: "stable" | "experimental";
		/** Optional coordinate container for horizontal scroll gestures. */
		containerBounds?: ScrollOnlyContainerBounds;
	};
}

/** Default values for optional scrollState fields. */
const SCROLL_STATE_DEFAULTS = {
	axis: "vertical" as const,
	forwardDirection: "up" as const,
	restoreDirection: "up" as const,
	strategy: "continuous-scroll" as const,
	supportLevel: "stable" as const,
};

/**
 * Fill in default values for optional scrollState fields.
 * Throws if called with undefined.
 */
export function normalizeScrollState(
	ss: Frame["scrollState"],
): NonNullable<Frame["scrollState"]> {
	if (!ss) {
		throw new Error("normalizeScrollState called with undefined scrollState");
	}
	return { ...SCROLL_STATE_DEFAULTS, ...ss };
}

/** Registry of visited pages with dedup capability. */
export interface PageRegistryContract {
	/** Check if a snapshot matches a previously visited page. */
	dedup(snapshot: PageSnapshot, path?: string[]): Promise<DedupResult>;
	/** Register a new page in the registry. */
	register(result: DedupResult, snapshot: PageSnapshot, path: string[]): void;
	/** Get all registered page entries. */
	getEntries(): PageEntry[];
	/** Number of unique pages registered. */
	count: number;
}

/** Circuit breaker state for per-page failure tracking. */
export interface CircuitBreakerState {
	/** Number of consecutive pages with zero successful navigations. */
	consecutiveFailedPages: number;
	/** Failure count for the current page. */
	currentPageFailures: number;
	/** Configurable threshold (default 3 failures per page). */
	threshold: number;
}

// ---------------------------------------------------------------------------
// Exploration result types
// ---------------------------------------------------------------------------

/** Failure entry logged when an element tap fails. */
export interface FailureEntry {
	/** Screen ID of the page where the failure occurred. */
	pageScreenId: string;
	/** Label of the element that failed. */
	elementLabel: string;
	/** Type of failure. */
	failureType:
		| "TAP_FAILED"
		| "TIMEOUT"
		| "CRASH"
		| "BACKTRACK_MISMATCH"
		| "INTERRUPTED";
	/** Number of retry attempts. */
	retryCount: number;
	/** Error message. */
	errorMessage: string;
	/** Depth in the exploration tree. */
	depth: number;
	/** Path of element labels leading to this failure. */
	path: string[];
}

/** Transition lifecycle event type. */
export type TransitionLifecycleEventType =
	| "action_sent"
	| "post_state_observed"
	| "transition_committed"
	| "transition_rejected";

/** Transition lifecycle counters for observability. */
export interface TransitionLifecycleSummary {
	actionSent: number;
	postStateObserved: number;
	transitionCommitted: number;
	transitionRejected: number;
}

export type TransitionKind =
	| "forward"
	| "back"
	| "cancel"
	| "home"
	| "relaunch";

export interface StateGraphSummary {
	nodeCount: number;
	edgeCount: number;
	committedEdgeCount: number;
	rejectedEdgeCount: number;
}

/** Complete result of an exploration session. */
export interface ExplorationResult {
	/** Registry of all visited pages. */
	visited: PageRegistryContract;
	/** Log of all failures. */
	failed: FailureLogContract;
	/** Whether the exploration was aborted early. */
	aborted?: boolean;
	/** Reason for abortion (if aborted). */
	abortReason?: string;
	/** Sampling metadata for high-fanout collection pages. */
	sampling?: {
		/** Pages where sampling was applied (screenId set). */
		appliedPages: string[];
		/** Total children skipped due to sampling. */
		skippedChildren: number;
		/** Per-page sampling details for report rendering. */
		details?: Record<
			string,
			{
				screenTitle?: string;
				totalChildren: number;
				exploredChildren: number;
				skippedChildren: number;
				exploredLabels: string[];
				skippedLabels: string[];
			}
		>;
	};
	/** Transition lifecycle summary for auditing navigation progress. */
	transitionLifecycle?: TransitionLifecycleSummary;
	/** StateGraph summary metrics for this run. */
	stateGraph?: StateGraphSummary;
}

/** Failure log collection. */
export interface FailureLogContract {
	/** Record a new failure entry. */
	record(entry: FailureEntry): void;
	/** Get all failure entries. */
	getEntries(): FailureEntry[];
}

// ---------------------------------------------------------------------------
// Report types
// ---------------------------------------------------------------------------

/** A page entry in the exploration report. */
export interface PageEntry {
	/** Unique page ID (sequential, e.g., "page-001"). */
	id: string;
	/** Screen identifier. */
	screenId: string;
	/** Human-readable screen title. */
	screenTitle?: string;
	/** Optional normalized page-context snapshot from the harness. */
	pageContext?: PageContext;
	/** Depth in the exploration tree. */
	depth: number;
	/** Path of element labels leading to this page. */
	path: string[];
	/** Screen ID of the parent page. */
	arrivedFrom: string | null;
	/** Label of the element that led to this page. */
	viaElement: string | null;
	/** Page load time in milliseconds. */
	loadTimeMs: number;
	/** Number of clickable elements found. */
	clickableCount: number;
	/** Whether this page had any failures. */
	hasFailure: boolean;
	/** The original snapshot (for report generation). */
	snapshot?: PageSnapshot;
	/** Whether this page was fully expanded or intentionally not expanded. */
	explorationStatus?: "expanded" | "reached-not-expanded";
	/** Policy or rule that stopped further exploration. */
	stoppedByPolicy?: string;
	/** Rule family responsible for classification. */
	ruleFamily?: string;
	/** Recovery or exit method after intentional stop. */
	recoveryMethod?: string;
	/** Machine-readable rule decision that caused gating/skipping, if available. */
	ruleDecision?: RuleDecisionEntry;
	/** Machine-readable rule decisions for skipped/deferred child elements, if available. */
	ruleDecisions?: RuleDecisionEntry[];
}

/** Action to take on failure. */
export type Action = "abort" | "retry" | "skip" | "handoff";

// ---------------------------------------------------------------------------
// Backtrack types
// ---------------------------------------------------------------------------

/** Result of a backtracking operation. */
export interface BacktrackResult {
	/** Whether the back navigation succeeded. */
	success: boolean;
	/** Screen ID after backtracking (for validation). */
	screenId?: string;
	/** Error message if backtracking failed. */
	error?: string;
}

// ---------------------------------------------------------------------------
// Re-export McpToolInterface for consumers that need it
// ---------------------------------------------------------------------------

export type { InvokableServer, McpToolInterface } from "./mcp-adapter.js";
