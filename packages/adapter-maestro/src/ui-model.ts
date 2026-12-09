import type {
  AmbiguityDiff,
  InspectUiCompactNode,
  InspectUiMatch,
  InspectUiMatchField,
  InspectUiNode,
  InspectUiQueryResult,
  InspectUiSummary,
  Platform,
  QueryUiSelector,
  ReasonCode,
  ScrollOnlyContainerBounds,
  UiBounds,
  UiPoint,
  UiScrollDirection,
  UiTargetResolution,
  UiTargetResolutionStatus,
  UiTreeFormat,
  WaitForUiMode,
} from "@mobile-e2e-mcp/contracts";
import { assertNever, getPlatformDescriptor, REASON_CODES } from "@mobile-e2e-mcp/contracts";

/**
 * UI tree parsing is selected by *data format*, not by platform name.
 * macOS and iOS both produce Apple Accessibility JSON; Android produces XML.
 */
export function parseUiHierarchyByFormat(format: UiTreeFormat, content: string): InspectUiNode[] {
  switch (format) {
    case "android_xml":
      return parseAndroidUiHierarchyNodes(content);
    case "apple_ax_json":
      return parseIosInspectNodes(content);
    default:
      return assertNever(format, "parseUiHierarchyByFormat");
  }
}

export function parseUiHierarchyForPlatform(platform: Platform, content: string): InspectUiNode[] {
  return parseUiHierarchyByFormat(getPlatformDescriptor(platform).uiTreeFormat, content);
}

export interface ResolvedUiTarget {
  matchCount: number;
  matchedNode?: InspectUiNode;
  resolvedBounds?: UiBounds;
  resolvedPoint?: UiPoint;
}

export interface UiSwipeCoordinates {
  start: UiPoint;
  end: UiPoint;
  durationMs: number;
}

export interface IosNativeLocatorCandidate {
  kind: "identifier" | "semantic";
  value?: string;
  text?: string;
  contentDesc?: string;
  className?: string;
}

export interface WaitForUiReadFailureState {
  consecutiveFailures: number;
  maxConsecutiveFailures: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readNonEmptyString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

const XML_ENTITY_REGEX = /&(quot|apos|lt|gt|amp|#10|#39);/g;
const XML_ENTITY_MAP: Record<string, string> = {
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  amp: "&",
  "#10": "\n",
  "#39": "'",
};

function decodeXmlText(value: string | undefined): string | undefined {
  if (!value || !value.includes("&")) {
    return value;
  }
  return value.replace(XML_ENTITY_REGEX, (full, entity: string) => XML_ENTITY_MAP[entity] ?? full);
}

export function normalizeQueryUiSelector(query: QueryUiSelector): QueryUiSelector {
  const normalized: QueryUiSelector = {};

  if (query.resourceId && query.resourceId.length > 0) {
    normalized.resourceId = query.resourceId;
  }
  if (query.contentDesc && query.contentDesc.length > 0) {
    normalized.contentDesc = query.contentDesc;
  }
  if (query.text && query.text.length > 0) {
    normalized.text = query.text;
  }
  if (query.className && query.className.length > 0) {
    normalized.className = query.className;
  }
  if (query.clickable !== undefined) {
    normalized.clickable = query.clickable;
  }
  if (typeof query.limit === "number" && Number.isFinite(query.limit) && query.limit > 0) {
    normalized.limit = Math.floor(query.limit);
  }

  return normalized;
}

export function hasQueryUiSelector(query: QueryUiSelector): boolean {
  return query.resourceId !== undefined
    || query.contentDesc !== undefined
    || query.text !== undefined
    || query.className !== undefined
    || query.clickable !== undefined;
}

export function buildIosNativeLocatorCandidate(
  node: InspectUiNode | undefined,
  query?: QueryUiSelector,
): IosNativeLocatorCandidate | undefined {
  if (!node?.resourceId) {
    const semanticText = query?.text && node?.text === query.text ? node.text : undefined;
    const semanticContentDesc = query?.contentDesc && node?.contentDesc === query.contentDesc ? node.contentDesc : undefined;
    const semanticClassName = query?.className && node?.className === query.className ? node.className : undefined;
    if (!(semanticText && (semanticClassName || semanticContentDesc))) {
      return undefined;
    }
    const candidate: IosNativeLocatorCandidate = {
      kind: "semantic",
      text: semanticText,
    };
    if (semanticContentDesc) {
      candidate.contentDesc = semanticContentDesc;
    }
    if (semanticClassName) {
      candidate.className = semanticClassName;
    }
    return candidate;
  }
  return {
    kind: "identifier",
    value: node.resourceId,
  };
}

export function isIosEditableNode(node: InspectUiNode | undefined): boolean {
  const className = node?.className?.toLowerCase();
  return className === "textfield"
    || className === "securetextfield"
    || className === "searchfield"
    || className === "textview"
    || className === "textarea"
    || className === "edittext";
}

export function extractIosEditableNodeValue(node: InspectUiNode | undefined): string | undefined {
  if (!isIosEditableNode(node)) {
    return undefined;
  }
  const className = node?.className?.toLowerCase();
  if (className === "securetextfield") {
    return undefined;
  }
  return node?.text;
}

const ANDROID_NODE_REGEX = /<node([^>]*)\/?>(?:<\/node>)?/g;
const ANDROID_ATTR_REGEX = /([\w:-]+)="([^"]*)"/g;

export function parseAndroidUiHierarchyNodes(xml: string): InspectUiNode[] {
  const nodes: InspectUiNode[] = [];
  ANDROID_NODE_REGEX.lastIndex = 0;

  for (
    let match = ANDROID_NODE_REGEX.exec(xml);
    match !== null;
    match = ANDROID_NODE_REGEX.exec(xml)
  ) {
    const rawAttributes = match[1] ?? "";
    let index: number | undefined;
    let text: string | undefined;
    let resourceId: string | undefined;
    let className: string | undefined;
    let packageName: string | undefined;
    let contentDesc: string | undefined;
    let clickable = false;
    let enabled = true;
    let scrollable = false;
    let bounds: string | undefined;

    ANDROID_ATTR_REGEX.lastIndex = 0;
    for (
      let attrMatch = ANDROID_ATTR_REGEX.exec(rawAttributes);
      attrMatch !== null;
      attrMatch = ANDROID_ATTR_REGEX.exec(rawAttributes)
    ) {
      const key = attrMatch[1];
      const rawValue = attrMatch[2] ?? "";
      switch (key) {
        case "index":
          if (rawValue.length > 0) index = Number(decodeXmlText(rawValue));
          break;
        case "text":
          if (rawValue.length > 0) text = decodeXmlText(rawValue);
          break;
        case "resource-id":
          if (rawValue.length > 0) resourceId = decodeXmlText(rawValue);
          break;
        case "class":
          if (rawValue.length > 0) className = decodeXmlText(rawValue);
          break;
        case "package":
          if (rawValue.length > 0) packageName = decodeXmlText(rawValue);
          break;
        case "content-desc":
          if (rawValue.length > 0) contentDesc = decodeXmlText(rawValue);
          break;
        case "clickable":
          clickable = rawValue === "true";
          break;
        case "enabled":
          enabled = rawValue !== "false";
          break;
        case "scrollable":
          scrollable = rawValue === "true";
          break;
        case "bounds":
          if (rawValue.length > 0) bounds = decodeXmlText(rawValue);
          break;
      }
    }

    nodes.push({
      index,
      text,
      resourceId,
      className,
      packageName,
      contentDesc,
      clickable,
      enabled,
      scrollable,
      bounds,
    });
  }

  return nodes;
}

export const DEFAULT_COMPACT_INSPECT_MAX_NODES = 150;

function isInteractiveInspectNode(node: InspectUiNode): boolean {
  if (node.clickable || node.scrollable) return true;
  const role = (node.className ?? "").toLowerCase();
  return /button|textfield|securetextfield|searchfield|textarea|textview|switch|slider|toggle|link|tab|picker|checkbox|edittext|seekbar|menuitem/.test(role);
}

/** Filters parsed UI hierarchy nodes into a token-efficient compact node list. */
export function filterCompactInspectNodes(
  nodes: InspectUiNode[],
  options?: {
    interactiveOnly?: boolean;
    idPrefix?: string;
    maxNodes?: number;
  },
): InspectUiCompactNode[] {
  const idPrefix = options?.idPrefix?.trim();
  const maxNodes =
    typeof options?.maxNodes === "number" && Number.isFinite(options.maxNodes) && options.maxNodes > 0
      ? Math.floor(options.maxNodes)
      : DEFAULT_COMPACT_INSPECT_MAX_NODES;

  const filtered: InspectUiCompactNode[] = [];
  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const node = nodes[nodeIndex];
    if (!node) {
      continue;
    }
    if (options?.interactiveOnly && !isInteractiveInspectNode(node)) {
      continue;
    }
    if (idPrefix && !(node.resourceId ?? "").startsWith(idPrefix)) {
      continue;
    }
    const interactive = isInteractiveInspectNode(node);
    const label = node.text ?? node.contentDesc;
    const rawValue = (node as { value?: unknown }).value;
    const value = typeof rawValue === "string" && rawValue.length > 0 ? rawValue : undefined;
    const parsedBounds = parseUiBounds(node.bounds);
    const compact: InspectUiCompactNode = {
      id: node.resourceId ?? node.axPath ?? `node-${nodeIndex}`,
      ...(node.className ? { role: node.className } : {}),
      ...(label ? { label } : {}),
      ...(value ? { value } : {}),
      enabled: node.enabled !== false,
      clickable: Boolean(node.clickable),
      ...(node.bounds ? { bounds: node.bounds } : {}),
      ...(parsedBounds
        ? {
            frame: {
              x: parsedBounds.left,
              y: parsedBounds.top,
              width: parsedBounds.width,
              height: parsedBounds.height,
            },
          }
        : {}),
      ...(interactive ? { interactive: true } : {}),
      ...(node.scrollable ? { scrollable: true } : {}),
      ...(node.depth !== undefined ? { depth: node.depth } : {}),
    };
    filtered.push(compact);
    if (filtered.length >= maxNodes) {
      break;
    }
  }
  return filtered;
}

export function buildInspectUiSummary(nodes: InspectUiNode[]): InspectUiSummary {
  const candidates = nodes.filter((node) => node.clickable || node.text || node.contentDesc || node.resourceId);
  const sampleNodes = candidates
    .sort((a, b) => {
      const aHasText = Boolean(a.text || a.contentDesc) ? 1 : 0;
      const bHasText = Boolean(b.text || b.contentDesc) ? 1 : 0;
      if (aHasText !== bHasText) return bHasText - aHasText;
      const aClickable = a.clickable ? 1 : 0;
      const bClickable = b.clickable ? 1 : 0;
      if (aClickable !== bClickable) return bClickable - aClickable;
      return 0;
    })
    .slice(0, 40);
  return {
    totalNodes: nodes.length,
    clickableNodes: nodes.filter((node) => node.clickable).length,
    scrollableNodes: nodes.filter((node) => node.scrollable).length,
    nodesWithText: nodes.filter((node) => Boolean(node.text)).length,
    nodesWithContentDesc: nodes.filter((node) => Boolean(node.contentDesc)).length,
    sampleNodes,
  };
}

export function parseInspectUiSummary(xml: string): InspectUiSummary {
  return buildInspectUiSummary(parseAndroidUiHierarchyNodes(xml));
}

const APPLE_AX_CLICKABLE_ROLES = new Set([
  "button", "link", "cell", "menuitem", "menubaritem", "popupbutton", "checkbox", "radiobutton", "row",
]);
const APPLE_AX_TEXT_LABEL_ROLES = new Set([
  "button", "link", "cell", "statictext", "menuitem", "menubaritem", "row",
]);

function toIosInspectNode(node: Record<string, unknown>, depth: number): InspectUiNode {
  const frame = isRecord(node.frame) ? node.frame : undefined;
  const frameX = typeof frame?.x === "number" ? frame.x : 0;
  const frameY = typeof frame?.y === "number" ? frame.y : 0;
  const frameWidth = typeof frame?.width === "number" ? frame.width : 0;
  const frameHeight = typeof frame?.height === "number" ? frame.height : 0;
  const bounds = frame ? `[${String(frameX)},${String(frameY)}][${String(frameX + frameWidth)},${String(frameY + frameHeight)}]` : undefined;
  const type = readNonEmptyString(node, "type") ?? undefined;

  const stableIdentifier = readNonEmptyString(node, "identifier")
    ?? readNonEmptyString(node, "AXIdentifier")
    ?? readNonEmptyString(node, "id")
    ?? readNonEmptyString(node, "AXUniqueId")
    ?? undefined;
  const title = readNonEmptyString(node, "title") ?? undefined;
  const label = readNonEmptyString(node, "AXLabel")
    ?? readNonEmptyString(node, "name")
    ?? undefined;
  const valueText = readNonEmptyString(node, "value")
    ?? readNonEmptyString(node, "AXValue")
    ?? undefined;
  const normalizedType = (type ?? "").toLowerCase();
  const labelEligibleForText = APPLE_AX_TEXT_LABEL_ROLES.has(normalizedType);
  const editableType = isIosEditableNode({
    className: type,
    clickable: false,
    enabled: true,
    scrollable: false,
  });

  return {
    depth,
    text: editableType ? (valueText ?? title) : (title ?? valueText ?? (labelEligibleForText ? label : undefined)),
    resourceId: stableIdentifier,
    className: type,
    packageName: readNonEmptyString(node, "bundleIdentifier")
      ?? readNonEmptyString(node, "bundleId")
      ?? readNonEmptyString(node, "bundle")
      ?? undefined,
    contentDesc: label,
    clickable: typeof node.clickable === "boolean"
      ? node.clickable
      : APPLE_AX_CLICKABLE_ROLES.has(normalizedType)
        || (Array.isArray(node.custom_actions) && node.custom_actions.length > 0),
    enabled: node.enabled !== false,
    scrollable: typeof node.scrollable === "boolean"
      ? node.scrollable
      : /scroll|table|outline/.test(normalizedType),
    bounds,
    ...(typeof node.axPath === "string" ? { axPath: node.axPath } : {}),
  };
}

/** Desktop-facing alias; `apple_ax_json` shares the Apple AX node shape. */
export const toAppleAxInspectNode = toIosInspectNode;

function flattenIosInspectNodes(input: unknown, output: InspectUiNode[], depth = 0): void {
  if (!Array.isArray(input)) {
    return;
  }

  for (const item of input) {
    if (!isRecord(item)) {
      continue;
    }
    output.push(toIosInspectNode(item, depth));
    flattenIosInspectNodes(item.children, output, depth + 1);
  }
}

function calculateBoundsOverlapRatio(left: UiBounds, right: UiBounds): number {
  if (
    left.width <= 0
    || left.height <= 0
    || right.width <= 0
    || right.height <= 0
    || left.left >= right.right
    || left.right <= right.left
    || left.top >= right.bottom
    || left.bottom <= right.top
  ) {
    return 0;
  }
  const overlapX = Math.min(left.right, right.right) - Math.max(left.left, right.left);
  const overlapY = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
  const overlapArea = overlapX * overlapY;
  const leftArea = left.width * left.height;
  return Number((overlapArea / leftArea).toFixed(2));
}

function annotateOverlap(matches: InspectUiMatch[]): InspectUiMatch[] {
  const parsedBounds = matches.map((match) => parseUiBounds(match.node.bounds));
  return matches.map((match, index) => {
    const matchBounds = parsedBounds[index];
    if (!matchBounds) {
      return match;
    }
    let maxOverlap = 0;
    let strongestOccluderScore: number | undefined;
    let strongestOccluderClickable = false;
    for (let candidateIndex = 0; candidateIndex < index; candidateIndex += 1) {
      const higherBounds = parsedBounds[candidateIndex];
      if (!higherBounds) {
        continue;
      }
      const overlap = calculateBoundsOverlapRatio(matchBounds, higherBounds);
      if (overlap > maxOverlap) {
        const higherRanked = matches[candidateIndex];
        maxOverlap = overlap;
        strongestOccluderScore = higherRanked?.score;
        strongestOccluderClickable = higherRanked?.node.clickable === true;
      }
    }
    const visibilityHeuristics: string[] = [];
    if (maxOverlap >= 0.8) visibilityHeuristics.push(`heavy_overlap:${String(maxOverlap)}`);
    if (strongestOccluderClickable) visibilityHeuristics.push("occluded_by_clickable_candidate");
    if (typeof strongestOccluderScore === "number" && typeof match.score === "number") {
      visibilityHeuristics.push(`occluder_score_delta:${String(Number((strongestOccluderScore - match.score).toFixed(2)))}`);
    }
    if (match.viewportOverlapPercent !== undefined && match.viewportOverlapPercent < 0.25) {
      visibilityHeuristics.push(`low_viewport_visibility:${String(match.viewportOverlapPercent)}`);
    }
    return {
      ...match,
      overlapPercentWithHigherRanked: maxOverlap > 0 ? maxOverlap : undefined,
      obscuredByHigherRanked: maxOverlap >= 0.8 ? true : undefined,
      visibilityHeuristics: visibilityHeuristics.length > 0 ? visibilityHeuristics : undefined,
    };
  });
}

export function parseIosInspectNodes(jsonText: string): InspectUiNode[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const nodes: InspectUiNode[] = [];

  // Handle both array input (axe/idb format) and single-object input (WDA /source format).
  // WDA returns a single root element with children, while axe/idb returns an array of
  // top-level elements. Wrap single objects in an array for consistent processing.
  const inputArray = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" ? [parsed] : []);
  flattenIosInspectNodes(inputArray, nodes);
  return nodes;
}

export function parseIosInspectSummary(jsonText: string): InspectUiSummary {
  return buildInspectUiSummary(parseIosInspectNodes(jsonText));
}

function matchesQueryString(nodeValue: string | undefined, queryValue: string | undefined): boolean {
  if (queryValue === undefined) {
    return true;
  }
  if (!nodeValue) {
    return false;
  }
  return nodeValue.toLocaleLowerCase().includes(queryValue.toLocaleLowerCase());
}

function classifyStringMatch(nodeValue: string | undefined, queryValue: string | undefined): { matched: boolean; quality?: "exact" | "prefix" | "substring"; score: number; note?: string } {
  if (queryValue === undefined) {
    return { matched: true, score: 0 };
  }
  if (!nodeValue) {
    return { matched: false, score: 0 };
  }
  const normalizedNode = nodeValue.toLocaleLowerCase();
  const normalizedQuery = queryValue.toLocaleLowerCase();
  if (normalizedNode === normalizedQuery) {
    return { matched: true, quality: "exact", score: 6, note: "exact text match" };
  }
  if (normalizedNode.startsWith(normalizedQuery)) {
    return { matched: true, quality: "prefix", score: 4, note: "prefix text match" };
  }
  if (normalizedNode.includes(normalizedQuery)) {
    return { matched: true, quality: "substring", score: 2, note: "substring text match" };
  }
  return { matched: false, score: 0 };
}

export function detectViewportBounds(nodes: InspectUiNode[]): UiBounds {
  const candidateBounds = nodes
    .map((node) => parseUiBounds(node.bounds))
    .filter((bounds): bounds is UiBounds => bounds !== undefined);
  const scrollableBounds = nodes
    .filter((node) => node.scrollable)
    .map((node) => parseUiBounds(node.bounds))
    .filter((bounds): bounds is UiBounds => bounds !== undefined);

  return scrollableBounds[0]
    ?? candidateBounds.sort((left, right) => (right.width * right.height) - (left.width * left.height))[0]
    ?? {
      left: 0,
      top: 0,
      right: 1080,
      bottom: 1920,
      width: 1080,
      height: 1920,
      center: { x: 540, y: 960 },
    };
}

function largestBounds(items: InspectUiNode[]): UiBounds | undefined {
  let best: UiBounds | undefined;
  let bestArea = 0;
  for (const node of items) {
    const bounds = parseUiBounds(node.bounds);
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
      continue;
    }
    const area = bounds.width * bounds.height;
    if (area > bestArea) {
      best = bounds;
      bestArea = area;
    }
  }
  return best;
}

export function detectScreenBounds(nodes: InspectUiNode[]): UiBounds {
  const windowNodes = nodes.filter((node) => node.className === "Application" || node.className === "Window");
  const rootDepthNodes = nodes.filter((node) => node.depth === 0);
  const primary = largestBounds(windowNodes) ?? largestBounds(rootDepthNodes);

  if (primary) {
    // Foldable / landscape iOS AX snapshots (e.g. iPhone Duo unfolded) may leave
    // depth=0 Application in unrotated portrait dims while depth=1 Group/Window holds rotated landscape bounds.
    const rotatedChildren = nodes.filter((node) => {
      if (node.depth !== 1 || (node.className !== "Window" && node.className !== "Group")) {
        return false;
      }
      const b = parseUiBounds(node.bounds);
      if (!b || b.width <= 0 || b.height <= 0) {
        return false;
      }
      return Math.abs(b.width - primary.height) <= 2 && Math.abs(b.height - primary.width) <= 2;
    });
    const rotated = largestBounds(rotatedChildren);
    if (rotated) {
      return rotated;
    }
    return primary;
  }

  return largestBounds(nodes)
    ?? {
      left: 0,
      top: 0,
      right: 1080,
      bottom: 1920,
      width: 1080,
      height: 1920,
      center: { x: 540, y: 960 },
    };
}

export function calculateViewportOverlap(bounds: UiBounds, viewport: UiBounds): number {
  const visibleX = Math.max(0, Math.min(bounds.right, viewport.right) - Math.max(bounds.left, viewport.left));
  const visibleY = Math.max(0, Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top));
  const visibleArea = visibleX * visibleY;
  const totalArea = bounds.width * bounds.height;
  if (totalArea <= 0) {
    return 0;
  }
  return Number((visibleArea / totalArea).toFixed(2));
}

function calculateDistanceToViewportCenter(bounds: UiBounds, viewport: UiBounds): number {
  const dx = bounds.center.x - viewport.center.x;
  const dy = bounds.center.y - viewport.center.y;
  return Math.round(Math.sqrt((dx * dx) + (dy * dy)));
}

export function diffAmbiguousCandidates(matches: InspectUiMatch[]): AmbiguityDiff | undefined {
  const left = matches[0];
  const right = matches[1];
  if (!left || !right) {
    return undefined;
  }

  const differingFields: AmbiguityDiff["differingFields"] = [];
  const maybePush = (field: AmbiguityDiff["differingFields"][number]["field"], leftValue: unknown, rightValue: unknown) => {
    if (leftValue === rightValue) {
      return;
    }
    differingFields.push({
      field,
      left: leftValue === undefined ? undefined : String(leftValue),
      right: rightValue === undefined ? undefined : String(rightValue),
    });
  };

  maybePush("resourceId", left.node.resourceId, right.node.resourceId);
  maybePush("contentDesc", left.node.contentDesc, right.node.contentDesc);
  maybePush("text", left.node.text, right.node.text);
  maybePush("className", left.node.className, right.node.className);
  maybePush("clickable", left.node.clickable, right.node.clickable);
  maybePush("enabled", left.node.enabled, right.node.enabled);
  maybePush("bounds", left.node.bounds, right.node.bounds);

  const suggestedSelectors = [
    left.node.resourceId ? { resourceId: left.node.resourceId } : undefined,
    left.node.contentDesc ? { contentDesc: left.node.contentDesc } : undefined,
    left.node.text ? { text: left.node.text } : undefined,
    left.node.clickable !== right.node.clickable ? { clickable: left.node.clickable } : undefined,
  ].filter((value): value is NonNullable<typeof value> => value !== undefined).slice(0, 3);

  return {
    scoreDelta: left.score !== undefined && right.score !== undefined ? Number(((left.score ?? 0) - (right.score ?? 0)).toFixed(2)) : undefined,
    differingFields,
    suggestedSelectors,
  };
}

export function queryUiNodes(nodes: InspectUiNode[], query: QueryUiSelector): { totalMatches: number; matches: InspectUiMatch[] } {
  const allMatches: InspectUiMatch[] = [];
  let viewport: UiBounds | undefined;

  for (const node of nodes) {
    const matchedBy: InspectUiMatchField[] = [];
    const scoreBreakdown: string[] = [];
    let score = 0;
    let matchQuality: InspectUiMatch["matchQuality"];

    if (query.resourceId !== undefined) {
      const result = classifyStringMatch(node.resourceId, query.resourceId);
      if (!result.matched) {
        continue;
      }
      matchedBy.push("resourceId");
      score += result.quality === "exact" ? 10 : result.quality === "prefix" ? 8 : 6;
      scoreBreakdown.push(result.note ?? "resourceId match");
      matchQuality = matchQuality ?? result.quality;
    }

    if (query.contentDesc !== undefined) {
      const result = classifyStringMatch(node.contentDesc, query.contentDesc);
      if (!result.matched) {
        continue;
      }
      matchedBy.push("contentDesc");
      score += result.score;
      scoreBreakdown.push(result.note ?? "content description match");
      matchQuality = matchQuality ?? result.quality;
    }

    if (query.text !== undefined) {
      const result = classifyStringMatch(node.text, query.text);
      if (!result.matched) {
        continue;
      }
      matchedBy.push("text");
      score += result.score;
      scoreBreakdown.push(result.note ?? "text match");
      matchQuality = matchQuality ?? result.quality;
    }

    if (query.className !== undefined) {
      const result = classifyStringMatch(node.className, query.className);
      if (!result.matched) {
        continue;
      }
      matchedBy.push("className");
      score += result.score;
      scoreBreakdown.push(result.note ?? "class name match");
      matchQuality = matchQuality ?? result.quality;
    }

    if (query.clickable !== undefined) {
      if (node.clickable !== query.clickable) {
        continue;
      }
      matchedBy.push("clickable");
      score += 1;
      scoreBreakdown.push("clickable flag matched");
      matchQuality = matchQuality ?? "boolean";
    }

    if (!viewport) {
      viewport = detectScreenBounds(nodes);
    }
    const parsedBounds = parseUiBounds(node.bounds);
    const viewportOverlapPercent = parsedBounds ? calculateViewportOverlap(parsedBounds, viewport) : undefined;
    const isOffScreen = typeof viewportOverlapPercent === "number" ? viewportOverlapPercent <= 0 : false;
    const distanceToViewportCenter = parsedBounds ? calculateDistanceToViewportCenter(parsedBounds, viewport) : undefined;

    if (node.enabled === false) {
      score -= 3;
      scoreBreakdown.push("disabled node penalty");
    }
    if (!node.bounds) {
      score -= 2;
      scoreBreakdown.push("missing bounds penalty");
    }
    if (isOffScreen) {
      score -= 2;
      scoreBreakdown.push(`off-screen penalty (${String(viewportOverlapPercent)})`);
    } else if (typeof viewportOverlapPercent === "number") {
      score += 2;
      scoreBreakdown.push(`visible in viewport bonus (${String(viewportOverlapPercent)})`);
    }
    if (node.clickable) {
      score += 1;
      scoreBreakdown.push("clickable node bonus");
    }
    if (typeof node.depth === "number") {
      const depthBonus = Math.min(3, node.depth);
      score += depthBonus;
      scoreBreakdown.push(`leaf-depth bonus (${String(depthBonus)})`);
    }
    if (node.contentDesc || node.text) {
      score += 1;
      scoreBreakdown.push("human-readable node bonus");
    }
    if (typeof distanceToViewportCenter === "number") {
      const centerBonus = Math.max(0, 2 - Math.floor(distanceToViewportCenter / 500));
      if (centerBonus > 0) {
        score += centerBonus;
        scoreBreakdown.push(`viewport centrality bonus (${String(centerBonus)})`);
      }
    }

    allMatches.push({ node, matchedBy, score, matchQuality, scoreBreakdown, isOffScreen, viewportOverlapPercent, distanceToViewportCenter });
  }

  const sortedMatches = annotateOverlap(allMatches.sort((left, right) => {
    const scoreDelta = (right.score ?? 0) - (left.score ?? 0);
    if (scoreDelta !== 0) {
      return scoreDelta;
    }
    const leftEnabled = left.node.enabled === false ? 0 : 1;
    const rightEnabled = right.node.enabled === false ? 0 : 1;
    if (rightEnabled !== leftEnabled) {
      return rightEnabled - leftEnabled;
    }
    const leftVisible = left.isOffScreen ? 0 : 1;
    const rightVisible = right.isOffScreen ? 0 : 1;
    if (rightVisible !== leftVisible) {
      return rightVisible - leftVisible;
    }
    const leftClickable = left.node.clickable ? 1 : 0;
    const rightClickable = right.node.clickable ? 1 : 0;
    if (rightClickable !== leftClickable) {
      return rightClickable - leftClickable;
    }
    const leftDistance = left.distanceToViewportCenter ?? Number.MAX_SAFE_INTEGER;
    const rightDistance = right.distanceToViewportCenter ?? Number.MAX_SAFE_INTEGER;
    return leftDistance - rightDistance;
  })).map((match) => {
    if (match.obscuredByHigherRanked) {
      return {
        ...match,
        score: (match.score ?? 0) - ((match.node.clickable ? 1 : 2)),
        scoreBreakdown: [...(match.scoreBreakdown ?? []), `obscured penalty (${String(match.overlapPercentWithHigherRanked)})`, ...(match.visibilityHeuristics ?? [])],
      };
    }
    if ((match.viewportOverlapPercent ?? 1) < 0.25) {
      return {
        ...match,
        score: (match.score ?? 0) - 1,
        scoreBreakdown: [...(match.scoreBreakdown ?? []), ...(match.visibilityHeuristics ?? [])],
      };
    }
    return match;
  }).sort((left, right) => (right.score ?? 0) - (left.score ?? 0));

  return {
    totalMatches: sortedMatches.length,
    matches: query.limit === undefined ? sortedMatches : sortedMatches.slice(0, query.limit),
  };
}

function parseStrictDecimalSlice(source: string, start: number, end: number): number {
  if (end <= start) return Number.NaN;
  let i = start;
  if (source.charCodeAt(i) === 45 /* '-' */) {
    i += 1;
    if (i >= end) return Number.NaN;
  }
  let hasDigitsBeforeDot = false;
  while (i < end) {
    const code = source.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      hasDigitsBeforeDot = true;
      i += 1;
    } else if (code === 46 /* '.' */) {
      if (!hasDigitsBeforeDot) return Number.NaN;
      i += 1;
      if (i >= end) return Number.NaN;
      while (i < end) {
        const decCode = source.charCodeAt(i);
        if (decCode < 48 || decCode > 57) return Number.NaN;
        i += 1;
      }
      break;
    } else {
      return Number.NaN;
    }
  }
  return hasDigitsBeforeDot ? Number(source.slice(start, end)) : Number.NaN;
}

export function parseUiBounds(bounds: string | undefined): UiBounds | undefined {
  if (!bounds || bounds.length < 9 || bounds.charCodeAt(0) !== 91 || bounds.charCodeAt(bounds.length - 1) !== 93) {
    return undefined;
  }

  const c1 = bounds.indexOf(",", 1);
  if (c1 <= 1) return undefined;
  const sep = bounds.indexOf("][", c1 + 1);
  if (sep <= c1 + 1) return undefined;
  const c2 = bounds.indexOf(",", sep + 2);
  if (c2 <= sep + 2 || c2 >= bounds.length - 2) return undefined;

  const left = parseStrictDecimalSlice(bounds, 1, c1);
  const top = parseStrictDecimalSlice(bounds, c1 + 1, sep);
  const right = parseStrictDecimalSlice(bounds, sep + 2, c2);
  const bottom = parseStrictDecimalSlice(bounds, c2 + 1, bounds.length - 1);
  if (Number.isNaN(left) || Number.isNaN(top) || Number.isNaN(right) || Number.isNaN(bottom)) {
    return undefined;
  }
  if (right < left || bottom < top) {
    return undefined;
  }
  const width = right - left;
  const height = bottom - top;

  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
    center: {
      x: Math.round(left + width / 2),
      y: Math.round(top + height / 2),
    },
  };
}

/**
 * Computes a safe tap coordinate for resolved UI bounds.
 * Unselected SwiftUI rail rows (`height < 24 && width > 100`) often expose a trailing
 * spacer whose geometric center is non-interactive; target the leading label region instead.
 */
export function computeSafeUiTargetPoint(bounds: UiBounds): UiPoint {
  if (bounds.height > 0 && bounds.height < 24 && bounds.width > 100) {
    return {
      x: Math.round(bounds.left + Math.min(28, bounds.width * 0.2)),
      y: bounds.center.y,
    };
  }
  return bounds.center;
}

export function resolveFirstTapTarget(matches: InspectUiMatch[]): ResolvedUiTarget {
  const matchedNode = matches[0]?.node;
  const resolvedBounds = parseUiBounds(matchedNode?.bounds);
  return {
    matchCount: matches.length,
    matchedNode,
    resolvedBounds,
    resolvedPoint: resolvedBounds ? computeSafeUiTargetPoint(resolvedBounds) : undefined,
  };
}

function selectDominantCandidate(matches: InspectUiMatch[]): InspectUiMatch | undefined {
  const bestCandidate = matches[0];
  const secondCandidate = matches[1];
  if (!bestCandidate || !secondCandidate) {
    return undefined;
  }

  const bestBounds = parseUiBounds(bestCandidate.node.bounds);
  if (!bestBounds || bestCandidate.node.enabled === false || bestCandidate.isOffScreen) {
    return undefined;
  }
  if ((bestCandidate.viewportOverlapPercent ?? 1) < 0.25) {
    return undefined;
  }

  const bestHasStrongSelector = bestCandidate.matchedBy.some((field) => field === "resourceId" || field === "text" || field === "contentDesc");
  if (!bestHasStrongSelector || bestCandidate.matchQuality !== "exact") {
    return undefined;
  }

  const secondHasStrongSelector = secondCandidate.matchedBy.some((field) => field === "resourceId" || field === "text" || field === "contentDesc");
  const secondIsPeerExact = secondHasStrongSelector && secondCandidate.matchQuality === "exact";
  const bestHasExactResourceId = bestCandidate.matchQuality === "exact" && bestCandidate.matchedBy.includes("resourceId");
  const secondHasExactResourceId = secondCandidate.matchQuality === "exact" && secondCandidate.matchedBy.includes("resourceId");
  const exactResourceIdMatches = matches.filter(
    (m) =>
      m.matchQuality === "exact" &&
      m.matchedBy.includes("resourceId") &&
      m.node.enabled !== false &&
      !m.isOffScreen &&
      (m.viewportOverlapPercent ?? 1) >= 0.25,
  );
  const uniqueExactResourceId =
    bestHasExactResourceId && !secondHasExactResourceId && exactResourceIdMatches.length === 1;
  const topScore = bestCandidate.score ?? 0;
  const secondScore = secondCandidate.score ?? 0;
  const scoreDelta = topScore - secondScore;

  if (scoreDelta < (uniqueExactResourceId ? 2 : 3)) {
    return undefined;
  }

  if (secondIsPeerExact && !(bestHasExactResourceId && !secondHasExactResourceId)) {
    return undefined;
  }

  return bestCandidate;
}

const INTERACTIVE_LEAF_CLASSES = new Set([
  "button",
  "textfield",
  "securetextfield",
  "searchfield",
  "textview",
  "textarea",
  "switch",
  "checkbox",
  "toggle",
  "link",
  "menuitem",
  "slider",
  "stepper",
  "segmentedcontrol",
  "tab",
  "android.widget.button",
  "android.widget.edittext",
  "android.widget.checkbox",
  "android.widget.switch",
  "android.widget.radiobutton",
  "android.widget.imagebutton",
]);

const NON_INTERACTIVE_CONTAINER_CLASSES = new Set([
  "group",
  "other",
  "view",
  "layout",
  "container",
  "scrollarea",
  "scrollview",
  "cell",
  "collectionview",
  "table",
  "window",
  "application",
  "android.view.viewgroup",
  "android.widget.framelayout",
  "android.widget.linearlayout",
  "android.widget.relativelayout",
  "androidx.constraintlayout.widget.constraintlayout",
]);

function selectInteractiveLeafOverContainers(matches: InspectUiMatch[]): InspectUiMatch | undefined {
  const visibleEnabled = matches.filter(
    (match) => match.node.enabled !== false && !match.isOffScreen && (match.viewportOverlapPercent ?? 1) >= 0.25,
  );
  if (visibleEnabled.length < 2) {
    return undefined;
  }

  for (const match of visibleEnabled) {
    const hasStrongSelector = match.matchedBy.some(
      (field) => field === "resourceId" || field === "text" || field === "contentDesc",
    );
    if (!hasStrongSelector || match.matchQuality !== "exact") {
      return undefined;
    }
  }

  const leaves: InspectUiMatch[] = [];
  const others: InspectUiMatch[] = [];
  for (const match of visibleEnabled) {
    const cls = (match.node.className ?? "").toLowerCase();
    if (INTERACTIVE_LEAF_CLASSES.has(cls)) {
      leaves.push(match);
    } else {
      others.push(match);
    }
  }

  if (leaves.length !== 1 || others.length === 0) {
    return undefined;
  }

  const leaf = leaves[0];
  const leafBounds = parseUiBounds(leaf.node.bounds);
  if (!leafBounds) {
    return undefined;
  }

  for (const other of others) {
    const cls = (other.node.className ?? "").toLowerCase();
    if (INTERACTIVE_LEAF_CLASSES.has(cls)) {
      return undefined;
    }
    if (other.node.clickable !== false && !NON_INTERACTIVE_CONTAINER_CLASSES.has(cls)) {
      return undefined;
    }
    if (leaf.node.depth !== undefined && other.node.depth !== undefined && leaf.node.depth < other.node.depth) {
      return undefined;
    }
    const otherBounds = parseUiBounds(other.node.bounds);
    if (!otherBounds) {
      return undefined;
    }
    if (calculateBoundsOverlapRatio(leafBounds, otherBounds) < 0.85) {
      return undefined;
    }
  }

  return leaf;
}

export function buildUiTargetResolution(query: QueryUiSelector, result: InspectUiQueryResult, supportLevel: "full" | "partial"): UiTargetResolution {
  if (supportLevel === "partial") {
    return {
      status: "unsupported",
      matchCount: result.totalMatches,
      query,
      matches: result.matches,
    };
  }

  if (result.totalMatches === 0) {
    return {
      status: "no_match",
      matchCount: 0,
      query,
      matches: result.matches,
    };
  }

  if (result.totalMatches > 1 && result.matches.every((match) => match.isOffScreen)) {
    return {
      status: "off_screen",
      matchCount: result.totalMatches,
      query,
      matches: result.matches,
      bestCandidate: result.matches[0],
      ambiguityReason: "Matching nodes were found, but they are currently outside the visible viewport.",
    };
  }

  if (result.totalMatches > 1) {
    const bestCandidate = result.matches[0];
    const dominantCandidate =
      selectDominantCandidate(result.matches) ??
      selectInteractiveLeafOverContainers(result.matches);
    if (dominantCandidate) {
      const matchedNode = dominantCandidate.node;
      const resolvedBounds = parseUiBounds(matchedNode.bounds);
      if (resolvedBounds) {
        return {
          status: "resolved",
          matchCount: result.totalMatches,
          query,
          matches: result.matches,
          bestCandidate: dominantCandidate,
          matchedNode,
          resolvedBounds,
          resolvedPoint: computeSafeUiTargetPoint(resolvedBounds),
        };
      }
    }
    const topScore = bestCandidate?.score;
    const secondScore = result.matches[1]?.score;
    const ambiguityDiff = diffAmbiguousCandidates(result.matches);
    if (bestCandidate?.node.enabled === false && result.matches.every((match) => match.node.enabled === false)) {
      return {
        status: "disabled_match",
        matchCount: result.totalMatches,
        query,
        matches: result.matches,
        bestCandidate,
        ambiguityReason: "Only disabled matches were found for the selector.",
        ambiguityDiff,
      };
    }
    return {
      status: "ambiguous",
      matchCount: result.totalMatches,
      query,
      matches: result.matches,
      bestCandidate,
      ambiguityReason: topScore !== undefined && secondScore !== undefined && topScore === secondScore
        ? `Multiple candidates have the same top ranking score. Top diff: ${ambiguityDiff?.differingFields.map((item) => `${item.field}(${item.left ?? "∅"} vs ${item.right ?? "∅"})`).join(", ") ?? "none"}.`
        : "Multiple candidates matched; narrow the selector to disambiguate.",
      ambiguityDiff,
    };
  }

  const matchedNode = result.matches[0]?.node;
  const bestCandidate = result.matches[0];
  if (bestCandidate?.isOffScreen || ((bestCandidate?.viewportOverlapPercent ?? 1) < 0.25)) {
    return {
      status: "off_screen",
      matchCount: result.totalMatches,
      query,
      matches: result.matches,
      bestCandidate,
      matchedNode,
      ambiguityReason: "The best matching node is currently outside the visible viewport.",
    };
  }
  if (matchedNode && matchedNode.enabled === false) {
    return {
      status: "disabled_match",
      matchCount: result.totalMatches,
      query,
      matches: result.matches,
      bestCandidate,
      matchedNode,
      ambiguityReason: "The best matching node is disabled.",
    };
  }
  const resolvedBounds = parseUiBounds(matchedNode?.bounds);
  if (!matchedNode || !resolvedBounds) {
    return {
      status: "missing_bounds",
      matchCount: result.totalMatches,
      query,
      matches: result.matches,
      bestCandidate,
      matchedNode,
    };
  }

  return {
    status: "resolved",
    matchCount: result.totalMatches,
    query,
    matches: result.matches,
    bestCandidate,
    matchedNode,
    resolvedBounds,
    resolvedPoint: computeSafeUiTargetPoint(resolvedBounds),
  };
}

export function buildNonExecutedUiTargetResolution(query: QueryUiSelector, supportLevel: "full" | "partial"): UiTargetResolution {
  return {
    status: supportLevel === "full" ? "not_executed" : "unsupported",
    matchCount: 0,
    query,
    matches: [],
  };
}

export function reasonCodeForResolutionStatus(status: UiTargetResolutionStatus): ReasonCode {
  if (status === "resolved") {
    return REASON_CODES.ok;
  }
  if (status === "no_match") {
    return REASON_CODES.noMatch;
  }
  if (status === "ambiguous") {
    return REASON_CODES.ambiguousMatch;
  }
  if (status === "missing_bounds") {
    return REASON_CODES.missingBounds;
  }
  if (status === "disabled_match") {
    return REASON_CODES.actionFocusFailed;
  }
  if (status === "off_screen") {
    return REASON_CODES.noMatch;
  }
  if (status === "not_executed") {
    return REASON_CODES.adapterError;
  }
  return REASON_CODES.unsupportedOperation;
}

export function isWaitConditionMet(result: InspectUiQueryResult, waitUntil: WaitForUiMode): boolean {
  if (waitUntil === "gone") {
    return result.totalMatches === 0;
  }
  if (waitUntil === "unique") {
    return result.totalMatches === 1;
  }
  const bestCandidate = result.matches[0];
  if (!bestCandidate) {
    return false;
  }
  if (bestCandidate.isOffScreen) {
    return false;
  }
  return (bestCandidate.viewportOverlapPercent ?? 1) >= 0.25;
}

export function shouldAbortWaitForUiAfterReadFailure(state: WaitForUiReadFailureState): boolean {
  return state.consecutiveFailures >= state.maxConsecutiveFailures;
}

export function buildScrollSwipeCoordinates(nodes: InspectUiNode[], direction: UiScrollDirection, durationMs: number): UiSwipeCoordinates {
  const viewport = detectViewportBounds(nodes);

  const x = viewport.center.x;
  const upper = Math.round(viewport.top + viewport.height * 0.25);
  const lower = Math.round(viewport.top + viewport.height * 0.75);

  return direction === "up"
    ? { start: { x, y: lower }, end: { x, y: upper }, durationMs }
    : { start: { x, y: upper }, end: { x, y: lower }, durationMs };
}

/** Extended swipe direction supporting horizontal gestures for scroll_only. */
export type ScrollOnlySwipeDirection = "up" | "down" | "left" | "right";

/**
 * Build swipe coordinates for scroll_only with optional viewport-relative ratios.
 * When nodes are empty (scroll_only mode), uses viewport defaults.
 * When ratios are provided, they override the default start/end positions.
 */
export function buildScrollOnlySwipeCoordinates(
  nodes: InspectUiNode[],
  direction: ScrollOnlySwipeDirection,
  durationMs: number,
  startRatio?: number,
  endRatio?: number,
  containerBounds?: ScrollOnlyContainerBounds,
): UiSwipeCoordinates {
  const viewport = containerBounds
    ? {
        left: containerBounds.x,
        top: containerBounds.y,
        right: containerBounds.x + containerBounds.width,
        bottom: containerBounds.y + containerBounds.height,
        width: containerBounds.width,
        height: containerBounds.height,
        center: {
          x: containerBounds.x + containerBounds.width / 2,
          y: containerBounds.y + containerBounds.height / 2,
        },
      }
    : detectViewportBounds(nodes);

  if (startRatio !== undefined && endRatio !== undefined) {
    // Precision mode: use explicit ratios
    if (direction === "left" || direction === "right") {
      // Horizontal: y stays centered, x spans the ratio range
      const y = viewport.center.y;
      const startX = Math.round(viewport.left + viewport.width * startRatio);
      const endX = Math.round(viewport.left + viewport.width * endRatio);
      return { start: { x: startX, y }, end: { x: endX, y }, durationMs };
    }
    // Vertical: x stays centered, y spans the ratio range
    const x = viewport.center.x;
    const startY = Math.round(viewport.top + viewport.height * startRatio);
    const endY = Math.round(viewport.top + viewport.height * endRatio);
    return { start: { x, y: startY }, end: { x, y: endY }, durationMs };
  }

  // Default mode: use repo-owned default anchors per direction
  const centerX = viewport.center.x;
  const centerY = viewport.center.y;
  const upper = Math.round(viewport.top + viewport.height * 0.25);
  const lower = Math.round(viewport.top + viewport.height * 0.75);
  const left = Math.round(viewport.left + viewport.width * 0.25);
  const right = Math.round(viewport.left + viewport.width * 0.75);

  switch (direction) {
    case "up":
      return { start: { x: centerX, y: lower }, end: { x: centerX, y: upper }, durationMs };
    case "down":
      return { start: { x: centerX, y: upper }, end: { x: centerX, y: lower }, durationMs };
    case "left":
      return { start: { x: right, y: centerY }, end: { x: left, y: centerY }, durationMs };
    case "right":
      return { start: { x: left, y: centerY }, end: { x: right, y: centerY }, durationMs };
    default: {
      const _exhaustive: never = direction;
      throw new Error(`Unknown scroll direction: ${_exhaustive}`);
    }
  }
}

export interface IosBackButtonCandidate {
  node: InspectUiNode;
  label: string;
  selector: QueryUiSelector;
  matchKind: "explicit_back" | "modal_dismiss" | "navbar_left_button";
}

function buildSelectorFromIosNode(node: InspectUiNode): { label: string; selector: QueryUiSelector } | undefined {
  const resourceId = node.resourceId?.trim();
  const contentDesc = node.contentDesc?.trim();
  const text = node.text?.trim();
  const label = text || contentDesc || resourceId;
  if (!label) {
    return undefined;
  }
  if (resourceId) {
    return { label, selector: { resourceId } };
  }
  if (contentDesc) {
    return { label, selector: { contentDesc } };
  }
  return { label, selector: { text } };
}

function isIosButtonLikeNode(node: InspectUiNode): boolean {
  const classLower = (node.className ?? "").toLowerCase();
  return node.clickable === true || classLower.includes("button");
}

function matchesExplicitBackLabel(candidateText: string): boolean {
  const trimmed = candidateText.trim().toLowerCase();
  if (!trimmed) {
    return false;
  }
  if (/^(back|返回|chevron\.left|navigationbar\.back|backbutton)$/.test(trimmed)) {
    return true;
  }
  return /(backbutton|back_button|nav_back|chevron\.left|navigationbar\.back)/.test(trimmed);
}

function matchesModalDismissLabel(candidateText: string): boolean {
  return /^(close|dismiss|done|cancel|关闭|完成|取消)$/.test(candidateText.trim().toLowerCase());
}

/** Discover a deterministic top-bar back/dismiss button from parsed iOS UI nodes. */
export function findIosBackButtonCandidate(nodes: InspectUiNode[]): IosBackButtonCandidate | undefined {
  if (nodes.length === 0) {
    return undefined;
  }

  const parsedEntries = nodes
    .map((node) => ({ node, bounds: parseUiBounds(node.bounds) }))
    .filter((entry): entry is { node: InspectUiNode; bounds: UiBounds } => entry.bounds !== undefined);

  const viewportWidth = Math.max(
    320,
    parsedEntries.reduce((max, entry) => Math.max(max, entry.bounds.right), 390),
  );
  const viewportHeight = Math.max(
    640,
    parsedEntries.reduce((max, entry) => Math.max(max, entry.bounds.bottom), 844),
  );

  const headerMaxY = viewportHeight * 0.22;
  const leftMaxX = viewportWidth * 0.45;
  const headerButtons = parsedEntries.filter(
    (entry) =>
      entry.node.enabled !== false &&
      isIosButtonLikeNode(entry.node) &&
      entry.bounds.top <= headerMaxY,
  );

  for (const entry of headerButtons) {
    if (entry.bounds.left > leftMaxX) {
      continue;
    }
    const labels = [entry.node.text, entry.node.contentDesc, entry.node.resourceId].filter(
      (value): value is string => Boolean(value && value.trim()),
    );
    if (labels.some(matchesExplicitBackLabel)) {
      const built = buildSelectorFromIosNode(entry.node);
      if (built) {
        return { node: entry.node, ...built, matchKind: "explicit_back" };
      }
    }
  }

  for (const entry of headerButtons) {
    const labels = [entry.node.text, entry.node.contentDesc, entry.node.resourceId].filter(
      (value): value is string => Boolean(value && value.trim()),
    );
    if (labels.some(matchesModalDismissLabel)) {
      const built = buildSelectorFromIosNode(entry.node);
      if (built) {
        return { node: entry.node, ...built, matchKind: "modal_dismiss" };
      }
    }
  }

  const navBars = parsedEntries.filter((entry) => {
    const classLower = (entry.node.className ?? "").toLowerCase();
    return (
      (classLower.includes("navigationbar") || classLower.includes("nav bar") || classLower.includes("navigation bar")) &&
      entry.bounds.top <= headerMaxY
    );
  });

  if (navBars.length > 0) {
    const navLeftButtons = headerButtons.filter((entry) =>
      navBars.some(
        (nav) =>
          entry.bounds.top >= nav.bounds.top - 4 &&
          entry.bounds.bottom <= nav.bounds.bottom + 4 &&
          entry.bounds.left <= nav.bounds.left + nav.bounds.width * 0.35,
      ),
    );
    if (navLeftButtons.length === 1) {
      const built = buildSelectorFromIosNode(navLeftButtons[0].node);
      if (built) {
        return { node: navLeftButtons[0].node, ...built, matchKind: "navbar_left_button" };
      }
    }
  }

  return undefined;
}
