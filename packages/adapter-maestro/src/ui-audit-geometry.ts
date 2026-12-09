import type {
  InspectUiNode,
  UiAuditContainmentRule,
  UiAuditContainmentViolationFinding,
  UiAuditFindingNode,
  UiAuditFloatingOcclusionFinding,
  UiAuditHitTargetBiteFinding,
  UiAuditTruncatedTextFinding,
  UiAuditWrappedChipFinding,
  UiBounds,
} from "@mobile-e2e-mcp/contracts";
import { detectScreenBounds, parseUiBounds } from "./ui-model.js";

export interface IndexedInteractiveAuditItem {
  index: number;
  node: InspectUiNode;
  bounds: UiBounds;
  label?: string;
}

const SINGLE_LINE_TRUNCATION_CLASSES = new Set([
  "button",
  "tab",
  "menuitem",
  "segmentedcontrol",
  "android.widget.button",
]);

function computeRectOverlapArea(a: UiBounds, b: UiBounds): number {
  const overlapX = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const overlapY = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return overlapX * overlapY;
}

function resolveNodeText(node: InspectUiNode): string | undefined {
  const candidate = node.contentDesc ?? node.text;
  return candidate && candidate.trim().length > 0 ? candidate.trim() : undefined;
}

function toAuditFindingNode(node: InspectUiNode, bounds: UiBounds): UiAuditFindingNode {
  const label = resolveNodeText(node);
  return {
    ...(node.className ? { className: node.className } : {}),
    ...(node.resourceId ? { resourceId: node.resourceId } : {}),
    ...(label ? { label } : {}),
    bounds,
  };
}

function matchesChromePattern(resourceId: string | undefined, pattern: string): boolean {
  if (!resourceId) return false;
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith("*")) {
    return resourceId.startsWith(trimmed.slice(0, -1));
  }
  if (trimmed.endsWith(".")) {
    return resourceId.startsWith(trimmed);
  }
  return resourceId === trimmed;
}

/**
 * Detects adjacent sibling/non-ancestor interactive controls whose hit centers sit closer
 * than `minCenterDistancePt`, causing ambiguous touch ownership ("hit-target bite").
 */
export function detectHitTargetBites(
  visibleInteractive: readonly IndexedInteractiveAuditItem[],
  ancestorSets: readonly Set<number>[],
  minCenterDistancePt: number,
): UiAuditHitTargetBiteFinding[] {
  if (!Number.isFinite(minCenterDistancePt) || minCenterDistancePt <= 0) {
    return [];
  }
  const findings: UiAuditHitTargetBiteFinding[] = [];
  for (let i = 0; i < visibleInteractive.length; i += 1) {
    for (let j = i + 1; j < visibleInteractive.length; j += 1) {
      const a = visibleInteractive[i];
      const b = visibleInteractive[j];
      if (!a || !b) continue;
      if (ancestorSets[a.index]?.has(b.index) || ancestorSets[b.index]?.has(a.index)) {
        continue;
      }
      const dx = a.bounds.center.x - b.bounds.center.x;
      const dy = a.bounds.center.y - b.bounds.center.y;
      const distance = Math.hypot(dx, dy);
      if (distance < minCenterDistancePt) {
        const minArea = Math.min(a.bounds.width * a.bounds.height, b.bounds.width * b.bounds.height);
        const overlapRatio = minArea > 0 ? computeRectOverlapArea(a.bounds, b.bounds) / minArea : 0;
        findings.push({
          centerDistancePt: Number(distance.toFixed(2)),
          minRequiredDistancePt: minCenterDistancePt,
          overlapRatio: Number(overlapRatio.toFixed(2)),
          a: toAuditFindingNode(a.node, a.bounds),
          b: toAuditFindingNode(b.node, b.bounds),
        });
      }
    }
  }
  return findings;
}

/**
 * Detects cross-subtree occlusion where designated floating chrome (`floatingChromeIds`)
 * overlaps unrelated visible interactive controls below/across the UI tree.
 */
export function detectFloatingChromeOcclusions(
  nodes: readonly InspectUiNode[],
  visibleInteractive: readonly IndexedInteractiveAuditItem[],
  ancestorSets: readonly Set<number>[],
  floatingChromeIds: readonly string[],
): UiAuditFloatingOcclusionFinding[] {
  const patterns = floatingChromeIds.map((p) => p.trim()).filter(Boolean);
  if (patterns.length === 0) {
    return [];
  }

  const floatingIndices = new Set<number>();
  const floatingItems: IndexedInteractiveAuditItem[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;
    if (!patterns.some((pat) => matchesChromePattern(node.resourceId, pat))) {
      continue;
    }
    const bounds = parseUiBounds(node.bounds);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
      continue;
    }
    floatingIndices.add(i);
    floatingItems.push({ index: i, node, bounds, label: resolveNodeText(node) });
  }

  if (floatingItems.length === 0) {
    return [];
  }

  const findings: UiAuditFloatingOcclusionFinding[] = [];
  for (const floating of floatingItems) {
    for (const candidate of visibleInteractive) {
      if (candidate.index === floating.index) continue;
      if (floatingIndices.has(candidate.index)) continue;
      if (ancestorSets[candidate.index]?.has(floating.index) || ancestorSets[floating.index]?.has(candidate.index)) {
        continue;
      }
      if (Array.from(floatingIndices).some((fIdx) => ancestorSets[candidate.index]?.has(fIdx))) {
        continue;
      }
      const candidateArea = candidate.bounds.width * candidate.bounds.height;
      if (candidateArea <= 0) continue;
      const overlap = computeRectOverlapArea(floating.bounds, candidate.bounds);
      const ratio = overlap / candidateArea;
      if (ratio >= 0.05) {
        findings.push({
          overlapRatio: Number(ratio.toFixed(2)),
          floating: toAuditFindingNode(floating.node, floating.bounds),
          occluded: toAuditFindingNode(candidate.node, candidate.bounds),
        });
      }
    }
  }
  return findings;
}

/**
 * Verifies that visible elements matching each rule's `targetIdPrefix` remain inside
 * the bounds of the matching `containerId` pane (e.g. split-pane / modal containment).
 */
export function detectContainmentViolations(
  nodes: readonly InspectUiNode[],
  rules: readonly UiAuditContainmentRule[],
): UiAuditContainmentViolationFinding[] {
  if (rules.length === 0) {
    return [];
  }

  const visibleWithBounds: Array<{ node: InspectUiNode; bounds: UiBounds }> = [];
  for (const node of nodes) {
    const bounds = parseUiBounds(node.bounds);
    if (bounds && bounds.width > 0 && bounds.height > 0) {
      visibleWithBounds.push({ node, bounds });
    }
  }

  const findings: UiAuditContainmentViolationFinding[] = [];
  for (const rule of rules) {
    const prefix = rule.targetIdPrefix.trim();
    const containerId = rule.containerId.trim();
    if (!prefix || !containerId) continue;
    const tolerance = rule.tolerancePt ?? 2;

    const matchingTargets = visibleWithBounds.filter(
      ({ node }) => node.resourceId && node.resourceId !== containerId && node.resourceId.startsWith(prefix),
    );
    if (matchingTargets.length === 0) continue;

    const container = visibleWithBounds.find(({ node }) => node.resourceId === containerId);
    if (!container) {
      for (const target of matchingTargets) {
        findings.push({
          ruleContainerId: containerId,
          target: toAuditFindingNode(target.node, target.bounds),
          reason: "container_missing",
        });
      }
      continue;
    }

    for (const target of matchingTargets) {
      const t = target.bounds;
      const c = container.bounds;
      const outside =
        t.left < c.left - tolerance ||
        t.top < c.top - tolerance ||
        t.right > c.right + tolerance ||
        t.bottom > c.bottom + tolerance;
      if (outside) {
        findings.push({
          ruleContainerId: containerId,
          target: toAuditFindingNode(target.node, target.bounds),
          containerBounds: c,
          reason: "outside_bounds",
        });
      }
    }
  }
  return findings;
}

function estimateSingleLineTextWidthPt(label: string): number {
  let width = 0;
  for (const ch of label) {
    const code = ch.codePointAt(0) ?? 0;
    const isWide =
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef);
    width += isWide ? 11 : 6;
  }
  return width;
}

/**
 * Flags visible UI nodes whose labels show ellipsis truncation (`…` / `...`) or
 * estimated single-line width overflow inside compact interactive buttons/tabs.
 */
export function detectTruncatedTextNodes(
  nodes: readonly InspectUiNode[],
  screenRect: UiBounds,
): UiAuditTruncatedTextFinding[] {
  const findings: UiAuditTruncatedTextFinding[] = [];
  for (const node of nodes) {
    const bounds = parseUiBounds(node.bounds);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;
    const overlap = computeRectOverlapArea(bounds, screenRect) / (bounds.width * bounds.height);
    if (overlap <= 0) continue;

    const label = resolveNodeText(node);
    if (!label) continue;

    if (label.endsWith("\u2026") || (label.endsWith("...") && label.length > 3)) {
      findings.push({
        ...toAuditFindingNode(node, bounds),
        label,
        reason: "ellipsis_suffix",
      });
      continue;
    }

    const cls = (node.className ?? "").toLowerCase();
    if (
      SINGLE_LINE_TRUNCATION_CLASSES.has(cls) &&
      label.length >= 4 &&
      !label.includes("\n") &&
      bounds.height <= 56 &&
      estimateSingleLineTextWidthPt(label) > bounds.width + 6
    ) {
      findings.push({
        ...toAuditFindingNode(node, bounds),
        label,
        reason: "width_overflow_estimate",
      });
    }
  }
  return findings;
}

export const DEFAULT_CHIP_KEYWORDS: readonly string[] = [
  "chip",
  "pill",
  "template",
  "grade",
  "tag",
];
export const DEFAULT_MAX_CHIP_HEIGHT_PT = 44;
export const DEFAULT_MAX_CHIP_WIDTH_PT = 180;

export interface DetectWrappedChipsOptions {
  chipKeywords?: readonly string[];
  maxChipHeightPt?: number;
  maxChipWidthPt?: number;
  flagOversizedWidth?: boolean;
}

function isChipCandidate(node: InspectUiNode): boolean {
  return node.clickable === true || /\b(button|axbutton|chip)\b/i.test(node.className ?? "");
}

/**
 * Detects chip/pill-like nodes whose rendered size exceeds chip bounds,
 * indicating wrapped text or an unwrapped oversized chip.
 */
export function detectWrappedChips(
  nodes: readonly InspectUiNode[],
  options: DetectWrappedChipsOptions = {},
): UiAuditWrappedChipFinding[] {
  const keywords = (options.chipKeywords?.length ? options.chipKeywords : DEFAULT_CHIP_KEYWORDS)
    .map((keyword) => keyword.trim().toLowerCase())
    .filter(Boolean);
  const maxChipHeightPt = options.maxChipHeightPt ?? DEFAULT_MAX_CHIP_HEIGHT_PT;
  const maxChipWidthPt = options.maxChipWidthPt ?? DEFAULT_MAX_CHIP_WIDTH_PT;
  const findings: UiAuditWrappedChipFinding[] = [];

  for (const node of nodes) {
    if (!isChipCandidate(node)) continue;
    const bounds = parseUiBounds(node.bounds);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;
    const label = resolveNodeText(node);
    const haystack = `${label ?? ""} ${node.className ?? ""} ${node.resourceId ?? ""}`.toLowerCase();
    const keyword = keywords
      .map((candidate) => ({ candidate, index: haystack.indexOf(candidate) }))
      .filter((entry) => entry.index >= 0)
      .sort((a, b) => a.index - b.index || b.candidate.length - a.candidate.length)[0]?.candidate;
    if (!keyword) continue;

    if (bounds.width <= maxChipWidthPt && bounds.height > maxChipHeightPt) {
      findings.push({
        ...toAuditFindingNode(node, bounds),
        keyword,
        reason: "wrapped_height",
        heightPt: bounds.height,
        widthPt: bounds.width,
        maxChipHeightPt,
        maxChipWidthPt,
      });
    } else if (options.flagOversizedWidth === true && bounds.width > maxChipWidthPt) {
      findings.push({
        ...toAuditFindingNode(node, bounds),
        keyword,
        reason: "width_exceeded",
        heightPt: bounds.height,
        widthPt: bounds.width,
        maxChipHeightPt,
        maxChipWidthPt,
      });
    }
  }
  return findings;
}

/**
 * Resolves an audit screen rect anchored at the detected window origin.
 * On offset/secondary displays (common on macOS), node bounds are absolute
 * screen coordinates; anchoring at the window origin prevents false
 * `edgeClipping` findings that a 0,0-origin rect would produce.
 */
export function resolveWindowAwareAuditScreenBounds(
  nodes: readonly InspectUiNode[],
  fallbackScreen: { width: number; height: number },
): UiBounds {
  const windowNode = nodes.find((node) => {
    if (node.className !== "Window" && node.className !== "AXWindow") {
      return false;
    }
    const bounds = parseUiBounds(node.bounds);
    return Boolean(bounds && bounds.width > 0 && bounds.height > 0);
  });
  if (windowNode) {
    const win = parseUiBounds(windowNode.bounds)!;
    return {
      left: win.left,
      top: win.top,
      right: win.right,
      bottom: win.bottom,
      width: win.width,
      height: win.height,
      center: { x: Math.round((win.left + win.right) / 2), y: Math.round((win.top + win.bottom) / 2) },
    };
  }
  let minLeft = Number.POSITIVE_INFINITY;
  let minTop = Number.POSITIVE_INFINITY;
  let maxRight = Number.NEGATIVE_INFINITY;
  let maxBottom = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    const bounds = parseUiBounds(node.bounds);
    if (!bounds) continue;
    minLeft = Math.min(minLeft, bounds.left);
    minTop = Math.min(minTop, bounds.top);
    maxRight = Math.max(maxRight, bounds.right);
    maxBottom = Math.max(maxBottom, bounds.bottom);
  }
  if (!Number.isFinite(minLeft) || !Number.isFinite(minTop)) {
    const width = Math.max(0, fallbackScreen.width);
    const height = Math.max(0, fallbackScreen.height);
    return {
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      center: { x: Math.round(width / 2), y: Math.round(height / 2) },
    };
  }
  const detected = detectScreenBounds([...nodes]);
  const unionWidth = maxRight - minLeft;
  const unionHeight = maxBottom - minTop;
  const width = fallbackScreen.width > 0 ? fallbackScreen.width : Math.max(detected.width, unionWidth);
  const height = fallbackScreen.height > 0 ? fallbackScreen.height : Math.max(detected.height, unionHeight);
  return {
    left: minLeft,
    top: minTop,
    right: minLeft + width,
    bottom: minTop + height,
    width,
    height,
    center: { x: Math.round(minLeft + width / 2), y: Math.round(minTop + height / 2) },
  };
}
