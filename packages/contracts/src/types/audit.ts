/** UI-surface audit contracts: baseline model and geometry/accessibility findings.
 *
 * Extracted from types.ts; re-exported via types.ts for backward compatibility.
 */

import type { Platform, RunnerProfile } from "./platform.js";
import type { UiBounds } from "./core.js";
import type { InspectUiNode } from "./ui.js";

export type UiAuditBaselineCategory =
  | "edgeClipping"
  | "siblingOverlaps"
  | "severeSmallTargets"
  | "missingA11yId"
  | "duplicateA11yIds"
  | "rawI18nKeys"
  | "zeroSize";

export type UiAuditBaselineMode = "compare" | "update";

export interface UiAuditBaselineCategoryCounts {
  edgeClipping: number;
  siblingOverlaps: number;
  severeSmallTargets: number;
  missingA11yId: number;
  duplicateA11yIds: number;
  rawI18nKeys: number;
  zeroSize: number;
  total: number;
}

export interface UiAuditBaselineMetadata {
  deviceName?: string;
  deviceId?: string;
  appearance?: "light" | "dark" | "unknown";
  iosVersion?: string;
  appBuild?: string;
  screenWidth?: number;
  screenHeight?: number;
  platform?: Platform;
}

export interface UiAuditBaselineSurfaceEntry {
  counts: Omit<UiAuditBaselineCategoryCounts, "total">;
  fingerprints: Record<UiAuditBaselineCategory, Record<string, number>>;
  metadata?: UiAuditBaselineMetadata;
}

export interface UiAuditBaselineFile {
  schemaVersion: 1;
  updatedAt: string;
  surfaces: Record<string, UiAuditBaselineSurfaceEntry>;
}

export interface UiAuditBaselineRegressionItem {
  category: UiAuditBaselineCategory;
  fingerprint: string;
  delta: number;
  baselineCount: number;
  currentCount: number;
}

export interface UiAuditBaselineDiff {
  baselinePath: string;
  mode: UiAuditBaselineMode;
  baselineFound: boolean;
  matchedSurface: boolean;
  baselineUpdated: boolean;
  skippedReason?: string;
  baselineMetadata?: UiAuditBaselineMetadata;
  currentMetadata?: UiAuditBaselineMetadata;
  newIssueCounts: UiAuditBaselineCategoryCounts;
  preExistingIssueCounts: UiAuditBaselineCategoryCounts;
  resolvedIssueCounts: UiAuditBaselineCategoryCounts;
  newRegressions: UiAuditBaselineRegressionItem[];
  resolvedItems: UiAuditBaselineRegressionItem[];
}

export interface UiAuditContainmentRule {
  targetIdPrefix: string;
  containerId: string;
  tolerancePt?: number;
}

export interface UiAuditHitTargetBiteFinding {
  centerDistancePt: number;
  minRequiredDistancePt: number;
  overlapRatio: number;
  a: UiAuditFindingNode;
  b: UiAuditFindingNode;
}

export interface UiAuditFloatingOcclusionFinding {
  overlapRatio: number;
  floating: UiAuditFindingNode;
  occluded: UiAuditFindingNode;
}

export interface UiAuditContainmentViolationFinding {
  ruleContainerId: string;
  target: UiAuditFindingNode;
  containerBounds?: UiBounds;
  reason: "outside_bounds" | "container_missing";
}

export interface UiAuditTruncatedTextFinding extends UiAuditFindingNode {
  label: string;
  reason: "ellipsis_suffix" | "width_overflow_estimate";
}

export interface UiAuditWrappedChipFinding extends UiAuditFindingNode {
  keyword: string;
  reason: "wrapped_height" | "width_exceeded";
  heightPt: number;
  widthPt: number;
  maxChipHeightPt: number;
  maxChipWidthPt: number;
}

export interface AuditUiSurfaceInput {
  sessionId: string;
  platform?: Platform;
  runnerProfile?: RunnerProfile;
  harnessConfigPath?: string;
  deviceId?: string;
  outputPath?: string;
  surfaceName?: string;
  screenWidth?: number;
  screenHeight?: number;
  minTouchTargetPt?: number;
  severeTouchTargetPt?: number;
  maxOverlapRatio?: number;
  minVisibleRatio?: number;
  minCenterDistancePt?: number;
  floatingChromeIds?: string[];
  containmentRules?: UiAuditContainmentRule[];
  checkTextTruncation?: boolean;
  checkWrappedChips?: boolean;
  flagOversizedWidth?: boolean;
  chipKeywords?: string[];
  maxChipHeightPt?: number;
  maxChipWidthPt?: number;
  i18nKeyPrefixes?: string[];
  nodes?: InspectUiNode[];
  baselinePath?: string;
  baselineMode?: UiAuditBaselineMode;
  baselineMetadata?: UiAuditBaselineMetadata;
  ignoreBaselineMetadataMismatch?: boolean;
  dryRun?: boolean;
}

export interface UiAuditFindingNode {
  className?: string;
  resourceId?: string;
  label?: string;
  bounds: UiBounds;
}

export interface UiAuditEdgeClipFinding extends UiAuditFindingNode {
  visibleRatio: number;
}

export interface UiAuditSmallTargetFinding extends UiAuditFindingNode {
  severity: "severe" | "compact";
  minRequiredPt: number;
}

export interface UiAuditOverlapFinding {
  ratio: number;
  a: UiAuditFindingNode;
  b: UiAuditFindingNode;
}

export interface UiAuditMissingIdFinding {
  className?: string;
  label?: string;
  bounds: UiBounds;
}

export interface UiAuditDuplicateIdFinding {
  resourceId: string;
  count: number;
  occurrences: UiAuditFindingNode[];
}

export interface UiAuditRawI18nFinding extends UiAuditFindingNode {
  label: string;
}

export interface UiAuditZeroSizeFinding {
  className?: string;
  resourceId?: string;
  label?: string;
  bounds?: UiBounds;
}

export interface UiSurfaceAuditIssueCounts {
  edgeClipping: number;
  siblingOverlaps: number;
  smallTargets: number;
  severeSmallTargets: number;
  missingA11yId: number;
  duplicateA11yIds: number;
  rawI18nKeys: number;
  zeroSize: number;
  hitTargetBites?: number;
  floatingOcclusions?: number;
  containmentViolations?: number;
  truncatedTexts?: number;
  wrappedChips?: number;
  total: number;
}

export interface AuditUiSurfaceData {
  dryRun: boolean;
  runnerProfile: RunnerProfile;
  surfaceName: string;
  outputPath?: string;
  command: string[];
  exitCode: number | null;
  supportLevel: "full" | "partial";
  screenBounds: { width: number; height: number };
  totalNodes: number;
  visibleInteractiveCount: number;
  issueCounts: UiSurfaceAuditIssueCounts;
  edgeClipping: UiAuditEdgeClipFinding[];
  smallTargets: UiAuditSmallTargetFinding[];
  siblingOverlaps: UiAuditOverlapFinding[];
  missingA11yId: UiAuditMissingIdFinding[];
  duplicateA11yIds: UiAuditDuplicateIdFinding[];
  rawI18nKeys: UiAuditRawI18nFinding[];
  zeroSize: UiAuditZeroSizeFinding[];
  hitTargetBites?: UiAuditHitTargetBiteFinding[];
  floatingOcclusions?: UiAuditFloatingOcclusionFinding[];
  containmentViolations?: UiAuditContainmentViolationFinding[];
  truncatedTexts?: UiAuditTruncatedTextFinding[];
  wrappedChips?: UiAuditWrappedChipFinding[];
  baselineDiff?: UiAuditBaselineDiff;
}
