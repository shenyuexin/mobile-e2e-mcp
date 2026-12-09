/** UI contracts: inspection, targeting, waiting, scrolling, navigation-back, screenshots, and visual diffs.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile, CapabilitySupportLevel } from "./platform.js";
import type { ReasonCode } from "../reason-codes.js";
import type { ExecutionEvidence, PageIdentity, ScrollOnlyContainerBounds, ToolStatus, UiBounds, UiPoint } from "./core.js";
import type { DesktopKeyModifier, DesktopMouseButton } from "./gesture.js";

export interface InspectUiNode {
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
  bounds?: string;
  /** Deterministic native AX path (desktop Apple AX trees). */
  axPath?: string;
}

export interface InspectUiCompactNode {
  id?: string;
  role?: string;
  label?: string;
  value?: string;
  enabled?: boolean;
  clickable?: boolean;
  bounds?: string;
  frame?: { x: number; y: number; width: number; height: number };
  interactive?: boolean;
  scrollable?: boolean;
  depth?: number;
}

/** Unified compact node shape emitted by `inspect_ui(compact: true)` on every platform. */
export type CompactUiNode = InspectUiCompactNode;

export interface InspectUiSummary {
  totalNodes: number;
  clickableNodes: number;
  scrollableNodes: number;
  nodesWithText: number;
  nodesWithContentDesc: number;
  sampleNodes: InspectUiNode[];
}

export type InspectUiMatchField = "resourceId" | "contentDesc" | "text" | "className" | "clickable";

export interface InspectUiQuery {
  resourceId?: string;
  contentDesc?: string;
  text?: string;
  className?: string;
  clickable?: boolean;
  limit?: number;
}

export interface InspectUiMatch {
  node: InspectUiNode;
  matchedBy: InspectUiMatchField[];
  score?: number;
  matchQuality?: "exact" | "prefix" | "substring" | "boolean";
  scoreBreakdown?: string[];
  isOffScreen?: boolean;
  viewportOverlapPercent?: number;
  distanceToViewportCenter?: number;
  obscuredByHigherRanked?: boolean;
  overlapPercentWithHigherRanked?: number;
  visibilityHeuristics?: string[];
}

export type UiTargetResolutionStatus = "resolved" | "no_match" | "ambiguous" | "missing_bounds" | "disabled_match" | "off_screen" | "unsupported" | "not_executed";

export interface AmbiguityDiff {
  scoreDelta?: number;
  differingFields: Array<{
    field: "resourceId" | "contentDesc" | "text" | "className" | "clickable" | "enabled" | "bounds";
    left?: string;
    right?: string;
  }>;
  suggestedSelectors: InspectUiQuery[];
}

export interface UiTargetResolution {
  status: UiTargetResolutionStatus;
  matchCount: number;
  query: InspectUiQuery;
  matches: InspectUiMatch[];
  bestCandidate?: InspectUiMatch;
  ambiguityReason?: string;
  ambiguityDiff?: AmbiguityDiff;
  matchedNode?: InspectUiNode;
  resolvedBounds?: UiBounds;
  resolvedPoint?: UiPoint;
}

export interface InspectUiQueryResult {
  query: InspectUiQuery;
  totalMatches: number;
  matches: InspectUiMatch[];
}

export type QueryUiMatchField = InspectUiMatchField;

export interface QueryUiSelector extends InspectUiQuery {}

export interface QueryUiMatch extends InspectUiMatch {}

export interface QueryUiData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  query: InspectUiQuery;
  command: string[];
  exitCode: number | null;
  result: InspectUiQueryResult;
  supportLevel: "full" | "partial";
  evidence?: ExecutionEvidence[];
  content?: string;
  summary?: InspectUiSummary;
}

export interface InspectUiInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  outputPath?: string;
  appId?: string;
  dryRun?: boolean;
  compact?: boolean;
  interactiveOnly?: boolean;
  idPrefix?: string;
  maxNodes?: number;
}

export interface InspectUiQueryInput extends InspectUiInput, InspectUiQuery {}

export interface QueryUiInput extends InspectUiQueryInput {}

export interface ScreenshotInput { sessionId: string; platform?: Platform; runnerProfile?: RunnerProfile; harnessConfigPath?: string; deviceId?: string; appId?: string; outputPath?: string; dryRun?: boolean; }

export interface ScreenshotData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  command: string[];
  exitCode: number | null;
  evidence?: ExecutionEvidence[];
}

export interface TypeTextInput { sessionId: string; platform?: Platform; runnerProfile?: RunnerProfile; harnessConfigPath?: string; deviceId?: string; appId?: string; text: string; dryRun?: boolean; }

export interface TypeTextData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  text: string;
  command: string[];
  exitCode: number | null;
}

export interface TapElementInput extends InspectUiQuery {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  outputPath?: string;
  appId?: string;
  button?: DesktopMouseButton;
  clickCount?: number;
  modifiers?: DesktopKeyModifier[];
  dryRun?: boolean;
}

export interface TapElementData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  query: InspectUiQuery;
  matchCount?: number;
  resolution?: UiTargetResolution;
  matchedNode?: InspectUiNode;
  resolvedBounds?: UiBounds;
  resolvedX?: number;
  resolvedY?: number;
  command: string[];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  fallbackUsed?: boolean;
  fallbackStrategy?: "cg_event_click";
  fallbackReason?: string;
}

export interface ResolveUiTargetInput extends InspectUiQueryInput {}

export interface ResolveUiTargetData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  query: InspectUiQuery;
  command: string[];
  exitCode: number | null;
  result: InspectUiQueryResult;
  resolution: UiTargetResolution;
  supportLevel: "full" | "partial";
  content?: string;
  summary?: InspectUiSummary;
}

export interface TypeIntoElementInput extends InspectUiQueryInput {
  platform?: Platform;
  value: string;
  focusSettleDelayMs?: number;
  clearBeforeType?: boolean;
  preferHid?: boolean;
}

export type TypeIntoElementTypingStrategy =
  | "default"
  | "axe_selected_type"
  | "axe_layout_type"
  | "axe_hid_keycodes";

export interface TypeIntoElementData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  query: InspectUiQuery;
  value: string;
  resolution: UiTargetResolution;
  commands: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  typingStrategy?: TypeIntoElementTypingStrategy;
  fallbackUsed?: boolean;
  keyboardState?: {
    checked: boolean;
    platform: Platform;
    beforeFocus?: "visible" | "hidden" | "unknown";
    afterFocus?: "visible" | "hidden" | "unknown";
    reason?: string;
    imeType?: string;
    focusCause?: string;
    command?: string[];
    exitCode?: number | null;
  };
}

export type UiOrchestrationStep = "scroll_resolve" | "tap";

export interface UiOrchestrationStepResult {
  step: UiOrchestrationStep;
  status: ToolStatus;
  reasonCode: ReasonCode;
  note?: string;
}

export interface ScrollAndTapElementInput extends ScrollAndResolveUiTargetInput {}

export interface ScrollAndTapElementData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  query: InspectUiQuery;
  maxSwipes: number;
  swipeDirection: UiScrollDirection;
  swipeDurationMs: number;
  stepResults: UiOrchestrationStepResult[];
  resolveResult: ScrollAndResolveUiTargetData;
  tapResult?: TapElementData;
  supportLevel: "full" | "partial";
}

export interface InspectUiData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  command: string[];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  evidence?: ExecutionEvidence[];
  platformSupportNote?: string;
  content?: string;
  pageContext?: import("../page-context.js").PageContext;
  summary?: InspectUiSummary;
  compactNodes?: InspectUiCompactNode[];
  totalNodeCount?: number;
  returnedNodeCount?: number;
}

export type WaitForUiMode = "visible" | "gone" | "unique";

export interface WaitForUiInput extends InspectUiQueryInput {
  timeoutMs?: number;
  intervalMs?: number;
  waitUntil?: WaitForUiMode;
}

export interface WaitForUiData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  query: InspectUiQuery;
  timeoutMs: number;
  intervalMs: number;
  waitUntil: WaitForUiMode;
  polls: number;
  command: string[];
  exitCode: number | null;
  result: InspectUiQueryResult;
  supportLevel: "full" | "partial";
  content?: string;
  summary?: InspectUiSummary;
}

/** Direction for scroll-and-resolve UI target scrolling. Vertical only. */
export type UiScrollDirection = "up" | "down";

export interface ScrollAndResolveUiTargetInput extends ResolveUiTargetInput {
  platform?: Platform;
  maxSwipes?: number;
  swipeDirection?: UiScrollDirection;
  swipeDurationMs?: number;
}

export interface ScrollAndResolveUiTargetData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  outputPath: string;
  query: InspectUiQuery;
  maxSwipes: number;
  swipeDirection: UiScrollDirection;
  swipeDurationMs: number;
  swipesPerformed: number;
  commandHistory: string[][];
  exitCode: number | null;
  result: InspectUiQueryResult;
  resolution: UiTargetResolution;
  supportLevel: "full" | "partial";
  content?: string;
  summary?: InspectUiSummary;
}

/** Structured gesture descriptor for scroll_only. Direction is the finger-swipe direction. */

export interface ScrollOnlyGesture {
  direction: "up" | "down" | "left" | "right";
  /** Start position as a ratio of the viewport (0-1). Must be provided with endRatio. */
  startRatio?: number;
  /** End position as a ratio of the viewport (0-1). Must be provided with startRatio. */
  endRatio?: number;
  /** Optional gesture coordinate container. When present, ratios/default anchors are relative to this rectangle. */
  containerBounds?: ScrollOnlyContainerBounds;
}

/** How the scroll_only runtime resolved the gesture input. */
export type ScrollOnlyGestureMode = "default" | "precision";

/** Input for the scroll_only MCP tool — swipe without target resolution. */
export interface ScrollOnlyInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  deviceId?: string;
  harnessConfigPath?: string;
  dryRun?: boolean;
  /** Number of swipe iterations to perform. Default: 1. */
  count?: number;
  /** Required structured gesture input. direction: up|down|left|right, optional startRatio/endRatio for precision. */
  gesture: ScrollOnlyGesture;
  swipeDurationMs?: number;
  /** Milliseconds to wait after each swipe for animation to settle. Default: 2000. */
  settleDelayMs?: number;
}

/** Output data for the scroll_only MCP tool. */
export interface ScrollOnlyData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  swipeDurationMs: number;
  countRequested: number;
  swipesPerformed: number;
  /** Executed swipe commands only; scroll_only does not imply hierarchy capture evidence. */
  commandHistory: string[][];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  /** Describes which gesture the runtime actually applied. */
  gestureApplied: {
    direction: "up" | "down" | "left" | "right";
    startRatio?: number;
    endRatio?: number;
    mode: ScrollOnlyGestureMode;
    coordinateScope?: "viewport" | "container";
    containerBoundsApplied?: ScrollOnlyContainerBounds;
  };
}

export type AndroidTextInputStrategy = "auto" | "maestro" | "oem_fallback";

// --- Plan 18-04: Element Screenshot & Visual Baseline ---

export interface ElementScreenshotInput {
  sessionId: string;
  selector: {
    text?: string;
    resourceId?: string;
    contentDesc?: string;
    role?: string;
  };
  outputPath?: string;
  cropPadding?: number;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  appId?: string;
  dryRun?: boolean;
}

export interface ElementBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementScreenshotData {
  fullScreenshotPath: string;
  croppedElementPath: string;
  elementBounds: ElementBounds;
  cropPadding: number;
  confidence: number;
}

export interface VisualDiffInput {
  sessionId?: string;
  selector?: {
    text?: string;
    resourceId?: string;
    contentDesc?: string;
    role?: string;
  };
  baselinePath?: string;
  currentPath?: string;
  threshold?: number;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  dryRun?: boolean;
}

export interface VisualStructuralDiff {
  addedElements?: string[];
  removedElements?: string[];
  changedText?: string[];
}

export interface VisualDiffData {
  baselinePath: string;
  currentPath: string;
  diffPath?: string;
  pixelDiffPercent: number;
  threshold: number;
  passed: boolean;
  structuralDiff?: VisualStructuralDiff;
}

/** Target scope for back navigation. */
export type BackTarget = "app" | "system";

/** iOS app-back strategy when no explicit selector is provided. */
export type IosBackStrategy = "selector_tap" | "edge_swipe" | "auto";

/** Concrete execution path taken for a back navigation attempt. */
export type BackExecutionPath =
  | "android_keyevent"
  | "ios_selector_tap"
  | "ios_auto_nav_bar"
  | "ios_edge_swipe"
  | "macos_escape"
  | "macos_cmd_bracket"
  | "unsupported";

/** Input for the navigate_back MCP tool. */
export interface NavigateBackInput {
  sessionId: string;
  platform?: Platform;
  appId?: string;
  deviceId?: string;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  dryRun?: boolean;
  /** Whether to target app-level or system-level back. Default: "app". */
  target?: BackTarget;
  /** iOS-only: which strategy to use for app back. Default: "selector_tap". */
  iosStrategy?: IosBackStrategy;
  /** Optional selector to target a specific back button (iOS app back). */
  selector?: InspectUiQuery;
  /** Wait for UI to stabilize after back navigation (default: true). */
  postBackWaitForStable?: boolean;
  /** Timeout for post-back stabilization check (default: 5000ms). */
  verificationTimeoutMs?: number;
}

/** Output data for the navigate_back MCP tool. */
export interface NavigateBackData {
  dryRun: boolean;
  target: BackTarget;
  /** Which concrete execution path was taken. */
  executedStrategy: BackExecutionPath;
  /** Support level for the attempted operation. */
  supportLevel: CapabilitySupportLevel;
  /** Whether a fallback path was used (e.g., edge_swipe after selector_tap). */
  fallbackUsed: boolean;
  /** Back button label matched when iosStrategy="auto" discovers a header control. */
  matchedBackLabel?: string;
  /** Selector constructed by iosStrategy="auto" when targeting an explicit back button. */
  discoveredSelector?: QueryUiSelector;
  /** The raw command that was executed (if applicable). */
  command?: string;
  /** Raw commands attempted when the tool uses a bounded internal retry ladder. */
  commandHistory?: string[];
  /** Exit code from the underlying process (if applicable). */
  exitCode?: number | null;
  /** Summary of screen state before navigation (if captured). */
  preStateSummary?: string;
  /** Summary of screen state after navigation (if captured). */
  stateChanged?: boolean | "unknown";
  /** Note about support boundaries (e.g., iOS system back is unsupported). */
  capabilityNote?: string;
  /** Whether post-back stabilization was verified. */
  postBackVerified?: boolean;
  /** Actual time waited for post-back stabilization (ms). */
  postBackStableAfterMs?: number;
  /** Page identity after back navigation (if stabilization succeeded). */
  postBackPageIdentity?: PageIdentity;
  /** Whether the page tree hash remained unchanged (same sample-node hierarchy).
   *
   *  IMPORTANT: matching hashes only mean the visible hierarchy didn't change.
   *  Back could still have dismissed a keyboard, changed readiness, exited the
   *  app, or failed to transition. Do NOT use this to infer stateChanged=false;
   *  let the caller decide based on full state comparison. */
  pageTreeHashUnchanged?: boolean;
  /** Page tree hash before back navigation (from StateSummary.pageIdentity.treeHash). */
  preBackTreeHash?: string;
  /** Page tree hash after back navigation (from StateSummary.pageIdentity.treeHash). */
  postBackTreeHash?: string;
}

/** Stability basis for wait_for_ui_stable. */
export type StabilityBasis = "visible-tree" | "semantic-subset" | "full-structure";

/** Input data for the wait_for_ui_stable MCP tool. */
export interface WaitForUiStableInput {
  sessionId: string;
  platform: Platform;
  runnerProfile?: RunnerProfile;
  deviceId?: string;
  appId?: string;
  timeoutMs?: number;
  intervalMs?: number;
  consecutiveStable?: number;
}

/** Output data for the wait_for_ui_stable MCP tool. */
export interface WaitForUiStableData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  stable: boolean;
  polls: number;
  stableAfterMs: number;
  stableFingerprint: string;
  lastDiffSignals?: string[];
  confidence: number;
  stabilityBasis: StabilityBasis;
  timeoutMs: number;
  intervalMs: number;
  consecutiveStable: number;
}
