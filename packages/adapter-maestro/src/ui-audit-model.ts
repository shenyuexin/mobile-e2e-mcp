import type {
  AuditUiSurfaceData,
  InspectUiNode,
  Platform,
  PlatformFormFactor,
  UiAuditBaselineDiff,
  UiAuditContainmentRule,
  UiAuditContainmentViolationFinding,
  UiAuditDuplicateIdFinding,
  UiAuditEdgeClipFinding,
  UiAuditFindingNode,
  UiAuditFloatingOcclusionFinding,
  UiAuditHitTargetBiteFinding,
  UiAuditMissingIdFinding,
  UiAuditOverlapFinding,
  UiAuditRawI18nFinding,
  UiAuditSmallTargetFinding,
  UiAuditTruncatedTextFinding,
  UiAuditWrappedChipFinding,
  UiAuditZeroSizeFinding,
  UiBounds,
  UiSurfaceAuditIssueCounts,
} from "@mobile-e2e-mcp/contracts";
import {
  detectContainmentViolations,
  detectFloatingChromeOcclusions,
  detectHitTargetBites,
  detectTruncatedTextNodes,
  detectWrappedChips,
  resolveWindowAwareAuditScreenBounds,
} from "./ui-audit-geometry.js";
import { detectScreenBounds, parseUiBounds } from "./ui-model.js";

const INTERACTIVE_CLASS_NAMES = new Set([
  "button",
  "link",
  "switch",
  "checkbox",
  "toggle",
  "textfield",
  "securetextfield",
  "searchfield",
  "cell",
  "slider",
  "stepper",
  "segmentedcontrol",
  "tab",
  "menuitem",
  "menubaritem",
  "popupbutton",
  "radiobutton",
  "android.widget.button",
  "android.widget.imagebutton",
  "android.widget.edittext",
  "android.widget.checkbox",
  "android.widget.switch",
  "android.widget.radiobutton",
]);

const MISSING_ID_CLASS_NAMES = new Set([
  "button",
  "link",
  "switch",
  "checkbox",
  "toggle",
  "textfield",
  "securetextfield",
  "searchfield",
  "android.widget.button",
  "android.widget.imagebutton",
  "android.widget.edittext",
  "android.widget.checkbox",
  "android.widget.switch",
  "android.widget.radiobutton",
]);

const EDGE_CLIP_EXEMPT_CLASSES = new Set([
  "cell",
  "textarea",
  "textview",
  "scrollview",
  "webview",
  "recyclerview",
  "listview",
  "scrollarea",
  "outline",
  "table",
  "splitgroup",
  "androidx.recyclerview.widget.recyclerview",
]);

/** Collapsed macOS menus expose no screen frame; their AX items are not tappable targets. */
const ZERO_SIZE_EXEMPT_CLASSES = new Set([
  "menubar",
  "menubaritem",
  "menuitem",
]);

const RAW_I18N_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9_-]+){2,}$/;

export interface UiAuditProfile {
  platform: Platform;
  formFactor: PlatformFormFactor;
  guidelineName: string;
  minTouchTargetPt: number;
  severeTouchTargetPt: number;
  interactiveClassNames: ReadonlySet<string>;
}

/** Per-platform audit thresholds; macOS uses the desktop pointer-target profile. */
export const UI_AUDIT_PROFILES: Record<Platform, UiAuditProfile> = {
  android: {
    platform: "android",
    formFactor: "mobile",
    guidelineName: "Material Design 48dp",
    minTouchTargetPt: 48,
    severeTouchTargetPt: 40,
    interactiveClassNames: INTERACTIVE_CLASS_NAMES,
  },
  ios: {
    platform: "ios",
    formFactor: "mobile",
    guidelineName: "Apple HIG 44pt",
    minTouchTargetPt: 44,
    severeTouchTargetPt: 36,
    interactiveClassNames: INTERACTIVE_CLASS_NAMES,
  },
  macos: {
    platform: "macos",
    formFactor: "desktop",
    guidelineName: "macOS HIG 28pt pointer target",
    minTouchTargetPt: 28,
    severeTouchTargetPt: 20,
    interactiveClassNames: INTERACTIVE_CLASS_NAMES,
  },
};

export function getUiAuditProfile(platform: Platform): UiAuditProfile {
  return UI_AUDIT_PROFILES[platform];
}

const SF_SYMBOL_PREFIXES = [
  "pencil.",
  "photo.",
  "doc.",
  "chevron.",
  "arrow.",
  "gearshape.",
  "magnifyingglass.",
  "ellipsis.",
  "line.",
  "slider.",
  "plus.",
  "minus.",
  "xmark.",
  "checkmark.",
  "star.",
  "bookmark.",
  "sparkles.",
  "folder.",
  "trash.",
  "textformat.",
  "square.",
  "rectangle.",
  "hand.",
  "scribble.",
  "highlighter.",
  "eraser.",
];

const SYSTEM_CONTROL_LABELS = new Set([
  "shift",
  "delete",
  "more, numbers",
  "letters",
  "next keyboard",
  "return",
  "space",
  "dictation",
  "emoji",
  "dismiss keyboard",
  "hide keyboard",
  "globe",
  "sheet grabber",
  "clear text",
]);

export interface AuditUiNodesOptions {
  platform?: Platform;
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
}

export type UiNodesAuditCoreResult = Pick<
  AuditUiSurfaceData,
  | "surfaceName"
  | "screenBounds"
  | "totalNodes"
  | "visibleInteractiveCount"
  | "issueCounts"
  | "edgeClipping"
  | "smallTargets"
  | "siblingOverlaps"
  | "missingA11yId"
  | "duplicateA11yIds"
  | "rawI18nKeys"
  | "zeroSize"
  | "hitTargetBites"
  | "floatingOcclusions"
  | "containmentViolations"
  | "truncatedTexts"
  | "wrappedChips"
>;

function isLikelySfSymbolName(label: string, i18nKeyPrefixes: readonly string[]): boolean {
  if (i18nKeyPrefixes.some((prefix) => label.startsWith(prefix))) {
    return false;
  }
  if (
    label.includes(".and.") ||
    label.includes(".badge.") ||
    label.endsWith(".fill") ||
    label.includes(".circle") ||
    label.includes(".square") ||
    label.includes(".slash") ||
    label.includes(".dashed")
  ) {
    return true;
  }
  return SF_SYMBOL_PREFIXES.some((prefix) => label.startsWith(prefix));
}

function isSystemControlLabel(label: string | undefined): boolean {
  if (!label) {
    return false;
  }
  const trimmed = label.trim();
  if (!trimmed) {
    return false;
  }
  if (/^\S$/u.test(trimmed)) {
    return true;
  }
  return SYSTEM_CONTROL_LABELS.has(trimmed.toLowerCase());
}

function rectOverlapArea(a: UiBounds, b: UiBounds): number {
  const overlapX = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const overlapY = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return overlapX * overlapY;
}

function resolveNodeLabel(node: InspectUiNode): string | undefined {
  const candidate = node.contentDesc ?? node.text;
  return candidate && candidate.trim().length > 0 ? candidate.trim() : undefined;
}

const SYSTEM_SCROLLBAR_LABEL_PATTERN = /^(vertical|horizontal)\s+scroll\s*bar\b|^(垂直|水平)滚动条|^\d+\s*(pages?|页)$/i;

function isSystemScrollBarNode(node: InspectUiNode): boolean {
  const cls = (node.className ?? "").toLowerCase();
  if (cls !== "slider" && cls !== "scrollbar") {
    return false;
  }
  const label = resolveNodeLabel(node);
  return Boolean(label && SYSTEM_SCROLLBAR_LABEL_PATTERN.test(label));
}

function isInteractiveNode(node: InspectUiNode, interactiveClassNames: ReadonlySet<string>): boolean {
  if (node.enabled === false) {
    return false;
  }
  if (isSystemScrollBarNode(node)) {
    return false;
  }
  if (node.clickable) {
    return true;
  }
  const cls = (node.className ?? "").toLowerCase();
  return interactiveClassNames.has(cls);
}

function buildAncestorSets(nodes: InspectUiNode[]): Array<Set<number>> {
  const result: Array<Set<number>> = [];
  const stack: Array<{ id: number; depth: number }> = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const depth = nodes[i]?.depth;
    if (typeof depth !== "number") {
      result.push(new Set());
      continue;
    }
    while (stack.length > 0 && (stack[stack.length - 1]?.depth ?? 0) >= depth) {
      stack.pop();
    }
    result.push(new Set(stack.map((entry) => entry.id)));
    stack.push({ id: i, depth });
  }

  return result;
}

function toFindingNode(node: InspectUiNode, bounds: UiBounds): UiAuditFindingNode {
  const label = resolveNodeLabel(node);
  return {
    ...(node.className ? { className: node.className } : {}),
    ...(node.resourceId ? { resourceId: node.resourceId } : {}),
    ...(label ? { label } : {}),
    bounds,
  };
}

export function auditUiNodes(
  nodes: InspectUiNode[],
  options: AuditUiNodesOptions = {},
): UiNodesAuditCoreResult {
  const platform = options.platform ?? "ios";
  const profile = getUiAuditProfile(platform);
  const minTouchTargetPt = options.minTouchTargetPt ?? profile.minTouchTargetPt;
  const severeTouchTargetPt = options.severeTouchTargetPt ?? profile.severeTouchTargetPt;
  const maxOverlapRatio = options.maxOverlapRatio ?? 0.3;
  const minVisibleRatio = options.minVisibleRatio ?? 0.95;
  const i18nKeyPrefixes = options.i18nKeyPrefixes ?? [];
  const surfaceName = options.surfaceName ?? "current_surface";

  const detectedViewport = detectScreenBounds(nodes);
  const width = options.screenWidth && options.screenWidth > 0 ? options.screenWidth : detectedViewport.right - detectedViewport.left;
  const height = options.screenHeight && options.screenHeight > 0 ? options.screenHeight : detectedViewport.bottom - detectedViewport.top;
  const screenRect: UiBounds =
    platform === "macos"
      ? resolveWindowAwareAuditScreenBounds(nodes, {
          width: options.screenWidth && options.screenWidth > 0 ? options.screenWidth : width,
          height: options.screenHeight && options.screenHeight > 0 ? options.screenHeight : height,
        })
      : {
          left: 0,
          top: 0,
          right: width,
          bottom: height,
          width,
          height,
          center: { x: Math.round(width / 2), y: Math.round(height / 2) },
        };

  const ancestorSets = buildAncestorSets(nodes);
  const edgeClipping: UiAuditEdgeClipFinding[] = [];
  const smallTargets: UiAuditSmallTargetFinding[] = [];
  const siblingOverlaps: UiAuditOverlapFinding[] = [];
  const missingA11yId: UiAuditMissingIdFinding[] = [];
  const duplicateA11yIds: UiAuditDuplicateIdFinding[] = [];
  const rawI18nKeys: UiAuditRawI18nFinding[] = [];
  const zeroSize: UiAuditZeroSizeFinding[] = [];

  for (const node of nodes) {
    const bounds = parseUiBounds(node.bounds);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
      continue;
    }
    const overlap = rectOverlapArea(bounds, screenRect) / (bounds.width * bounds.height);
    if (overlap <= 0) {
      continue;
    }
    const label = resolveNodeLabel(node);
    if (label && RAW_I18N_KEY_PATTERN.test(label) && !isLikelySfSymbolName(label, i18nKeyPrefixes)) {
      rawI18nKeys.push({
        ...(node.className ? { className: node.className } : {}),
        ...(node.resourceId ? { resourceId: node.resourceId } : {}),
        label,
        bounds,
      });
    }
  }

  const visibleInteractive: Array<{ index: number; node: InspectUiNode; bounds: UiBounds; label?: string }> = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node || !isInteractiveNode(node, profile.interactiveClassNames)) {
      continue;
    }
    const bounds = parseUiBounds(node.bounds);
    if (!bounds) {
      continue;
    }
    const label = resolveNodeLabel(node);
    if (bounds.width <= 0 || bounds.height <= 0) {
      if (ZERO_SIZE_EXEMPT_CLASSES.has((node.className ?? "").toLowerCase())) {
        continue;
      }
      zeroSize.push({
        ...(node.className ? { className: node.className } : {}),
        ...(node.resourceId ? { resourceId: node.resourceId } : {}),
        ...(label ? { label } : {}),
        bounds,
      });
      continue;
    }

    const area = bounds.width * bounds.height;
    const visibleRatio = rectOverlapArea(bounds, screenRect) / area;
    if (visibleRatio <= 0) {
      continue;
    }

    visibleInteractive.push({ index: i, node, bounds, label });

    const cls = (node.className ?? "").toLowerCase();
    if (!EDGE_CLIP_EXEMPT_CLASSES.has(cls) && visibleRatio < minVisibleRatio) {
      edgeClipping.push({
        ...toFindingNode(node, bounds),
        visibleRatio: Number(visibleRatio.toFixed(2)),
      });
    }

    const systemControl = isSystemControlLabel(label);
    if (
      visibleRatio >= 0.5 &&
      (bounds.width < minTouchTargetPt || bounds.height < minTouchTargetPt) &&
      !systemControl
    ) {
      smallTargets.push({
        ...toFindingNode(node, bounds),
        severity:
          bounds.width < severeTouchTargetPt || bounds.height < severeTouchTargetPt
            ? "severe"
            : "compact",
        minRequiredPt: minTouchTargetPt,
      });
    }

    if (
      !node.resourceId &&
      (!cls || MISSING_ID_CLASS_NAMES.has(cls) || node.clickable) &&
      !systemControl
    ) {
      missingA11yId.push({
        ...(node.className ? { className: node.className } : {}),
        ...(label ? { label } : {}),
        bounds,
      });
    }
  }

  for (let i = 0; i < visibleInteractive.length; i += 1) {
    for (let j = i + 1; j < visibleInteractive.length; j += 1) {
      const a = visibleInteractive[i];
      const b = visibleInteractive[j];
      if (!a || !b) {
        continue;
      }
      if (ancestorSets[a.index]?.has(b.index) || ancestorSets[b.index]?.has(a.index)) {
        continue;
      }
      const intersection = rectOverlapArea(a.bounds, b.bounds);
      if (intersection <= 0) {
        continue;
      }
      const minArea = Math.min(a.bounds.width * a.bounds.height, b.bounds.width * b.bounds.height);
      const ratio = minArea > 0 ? intersection / minArea : 0;
      if (ratio > maxOverlapRatio) {
        siblingOverlaps.push({
          ratio: Number(ratio.toFixed(2)),
          a: toFindingNode(a.node, a.bounds),
          b: toFindingNode(b.node, b.bounds),
        });
      }
    }
  }

  const idBuckets = new Map<string, UiAuditFindingNode[]>();
  for (const item of visibleInteractive) {
    const id = item.node.resourceId;
    if (!id) {
      continue;
    }
    const bucket = idBuckets.get(id) ?? [];
    bucket.push(toFindingNode(item.node, item.bounds));
    idBuckets.set(id, bucket);
  }

  for (const [resourceId, occurrences] of idBuckets.entries()) {
    if (occurrences.length > 1) {
      duplicateA11yIds.push({
        resourceId,
        count: occurrences.length,
        occurrences,
      });
    }
  }

  const hitTargetBites: UiAuditHitTargetBiteFinding[] | undefined =
    options.minCenterDistancePt !== undefined && options.minCenterDistancePt > 0
      ? detectHitTargetBites(visibleInteractive, ancestorSets, options.minCenterDistancePt)
      : undefined;
  const floatingOcclusions: UiAuditFloatingOcclusionFinding[] | undefined =
    options.floatingChromeIds && options.floatingChromeIds.length > 0
      ? detectFloatingChromeOcclusions(nodes, visibleInteractive, ancestorSets, options.floatingChromeIds)
      : undefined;
  const containmentViolations: UiAuditContainmentViolationFinding[] | undefined =
    options.containmentRules && options.containmentRules.length > 0
      ? detectContainmentViolations(nodes, options.containmentRules)
      : undefined;
  const truncatedTexts: UiAuditTruncatedTextFinding[] | undefined =
    options.checkTextTruncation === true
      ? detectTruncatedTextNodes(nodes, screenRect)
      : undefined;
  const wrappedChips: UiAuditWrappedChipFinding[] | undefined =
    options.checkWrappedChips === true
      ? detectWrappedChips(nodes, {
          chipKeywords: options.chipKeywords,
          flagOversizedWidth: options.flagOversizedWidth,
          maxChipHeightPt: options.maxChipHeightPt,
          maxChipWidthPt: options.maxChipWidthPt,
        })
      : undefined;

  const severeSmallTargets = smallTargets.filter((item) => item.severity === "severe").length;
  const issueCounts: UiSurfaceAuditIssueCounts = {
    edgeClipping: edgeClipping.length,
    siblingOverlaps: siblingOverlaps.length,
    smallTargets: smallTargets.length,
    severeSmallTargets,
    missingA11yId: missingA11yId.length,
    duplicateA11yIds: duplicateA11yIds.length,
    rawI18nKeys: rawI18nKeys.length,
    zeroSize: zeroSize.length,
    ...(hitTargetBites !== undefined ? { hitTargetBites: hitTargetBites.length } : {}),
    ...(floatingOcclusions !== undefined ? { floatingOcclusions: floatingOcclusions.length } : {}),
    ...(containmentViolations !== undefined ? { containmentViolations: containmentViolations.length } : {}),
    ...(truncatedTexts !== undefined ? { truncatedTexts: truncatedTexts.length } : {}),
    ...(wrappedChips !== undefined ? { wrappedChips: wrappedChips.length } : {}),
    total:
      edgeClipping.length +
      siblingOverlaps.length +
      smallTargets.length +
      missingA11yId.length +
      duplicateA11yIds.length +
      rawI18nKeys.length +
      zeroSize.length +
      (hitTargetBites?.length ?? 0) +
      (floatingOcclusions?.length ?? 0) +
      (containmentViolations?.length ?? 0) +
      (truncatedTexts?.length ?? 0) +
      (wrappedChips?.length ?? 0),
  };

  return {
    surfaceName,
    screenBounds: { width, height },
    totalNodes: nodes.length,
    visibleInteractiveCount: visibleInteractive.length,
    issueCounts,
    edgeClipping,
    smallTargets,
    siblingOverlaps,
    missingA11yId,
    duplicateA11yIds,
    rawI18nKeys,
    zeroSize,
    ...(hitTargetBites !== undefined ? { hitTargetBites } : {}),
    ...(floatingOcclusions !== undefined ? { floatingOcclusions } : {}),
    ...(containmentViolations !== undefined ? { containmentViolations } : {}),
    ...(truncatedTexts !== undefined ? { truncatedTexts } : {}),
    ...(wrappedChips !== undefined ? { wrappedChips } : {}),
  };
}

export function buildUiAuditNextSuggestions(
  report: UiNodesAuditCoreResult,
  baselineDiff?: UiAuditBaselineDiff,
): string[] {
  const suggestions: string[] = [];
  if (baselineDiff?.skippedReason) {
    suggestions.push(`[ui-baseline] ${baselineDiff.skippedReason}`);
  }
  if (baselineDiff?.baselineFound && baselineDiff.matchedSurface && !baselineDiff.skippedReason) {
    if (baselineDiff.newIssueCounts.total > 0) {
      const sampleFps = baselineDiff.newRegressions
        .slice(0, 3)
        .map((r) => r.fingerprint)
        .join(", ");
      suggestions.push(
        `[ui-baseline] Detected +${baselineDiff.newIssueCounts.total} new regression(s) on '${report.surfaceName}' vs baseline (${sampleFps}).`,
      );
    }
    if (baselineDiff.resolvedIssueCounts.total > 0) {
      suggestions.push(
        `[ui-baseline] Resolved ${baselineDiff.resolvedIssueCounts.total} baseline issue(s) on '${report.surfaceName}'; run baseline update mode to tighten the ratchet.`,
      );
    }
  }
  if (report.edgeClipping.length > 0) {
    suggestions.push(`Inspect ${report.edgeClipping.length} edge-clipped interactive element(s) for layout/safe-area clipping.`);
  }
  if (report.siblingOverlaps.length > 0) {
    suggestions.push(`Inspect ${report.siblingOverlaps.length} overlapping sibling interactive pair(s) that may block taps.`);
  }
  if (report.issueCounts.severeSmallTargets > 0) {
    suggestions.push(`Enlarge ${report.issueCounts.severeSmallTargets} severe undersized touch target(s) to meet platform minimum hit targets.`);
  }
  if (report.duplicateA11yIds.length > 0) {
    suggestions.push(`Disambiguate ${report.duplicateA11yIds.length} duplicate accessibility/resource ID(s) to avoid AMBIGUOUS_MATCH.`);
  }
  if (report.rawI18nKeys.length > 0) {
    suggestions.push(`Resolve ${report.rawI18nKeys.length} raw i18n localization key(s) visible on '${report.surfaceName}'.`);
  }
  if (report.missingA11yId.length > 0) {
    suggestions.push(`Add stable accessibilityIdentifier / resourceId to ${report.missingA11yId.length} interactive control(s).`);
  }
  if ((report.hitTargetBites?.length ?? 0) > 0) {
    suggestions.push(`Increase spacing or add nearest-target arbitration for ${report.hitTargetBites!.length} adjacent hit-target bite pair(s).`);
  }
  if ((report.floatingOcclusions?.length ?? 0) > 0) {
    suggestions.push(`Reposition floating chrome or interactive canvas controls for ${report.floatingOcclusions!.length} cross-subtree occlusion(s).`);
  }
  if ((report.containmentViolations?.length ?? 0) > 0) {
    suggestions.push(`Keep ${report.containmentViolations!.length} out-of-bounds control(s) inside their designated container bounds.`);
  }
  if ((report.truncatedTexts?.length ?? 0) > 0) {
    suggestions.push(`Review ${report.truncatedTexts!.length} truncated or overflowing label(s) on '${report.surfaceName}'.`);
  }
  if ((report.wrappedChips?.length ?? 0) > 0) {
    suggestions.push(`Constrain ${report.wrappedChips!.length} wrapped/oversized chip(s) on '${report.surfaceName}' to single-line pill bounds.`);
  }
  return suggestions;
}
