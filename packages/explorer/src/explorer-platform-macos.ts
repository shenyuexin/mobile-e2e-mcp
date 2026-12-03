import type {
  ExplorerNavigateBackInput,
  ExplorerNavigateBackSelector,
  ExplorerPlatformHooks,
} from "./explorer-platform.js";
import type { UiHierarchy } from "./types.js";
import { parseUiTreeFromInspectData } from "./ui-tree-parser.js";

const TITLE_STAGE_ID_PATTERN = /(^|[._-])(document|screen|sheet|popover|stage)?(title|label)$/i;
const SANDBOX_LABEL_ID = "sandbox-label";

function nodeLabel(node: UiHierarchy): string | undefined {
  const raw = node.text || node.contentDesc || node.accessibilityLabel || node.label;
  const cleaned = raw?.trim().replace(/\s+/g, " ");
  return cleaned && cleaned.length > 0 ? cleaned : undefined;
}

function nodeType(node: UiHierarchy): string {
  return (node.className ?? node.elementType ?? "").trim();
}

function flattenTree(node: UiHierarchy, result: UiHierarchy[] = []): UiHierarchy[] {
  result.push(node);
  for (const child of node.children ?? []) {
    flattenTree(child, result);
  }
  return result;
}

/** Unattended traversal must never click the macOS/Apple menu bar. */
function isMenuBarNode(node: UiHierarchy): boolean {
  const type = nodeType(node);
  return (
    node.axPath === "menu" ||
    (node.axPath?.startsWith("menu/") ?? false) ||
    type === "MenuBar" ||
    type === "MenuBarItem"
  );
}

function stripMenuBarNodes(node: UiHierarchy): UiHierarchy | undefined {
  if (isMenuBarNode(node)) return undefined;
  if (!node.children || node.children.length === 0) return node;
  const children = node.children
    .map((child) => stripMenuBarNodes(child))
    .filter((child): child is UiHierarchy => child !== undefined);
  return { ...node, children };
}

function parseInspectUi(
  data: Record<string, unknown>,
  options: { fallbackToDataRoot: boolean },
): UiHierarchy | null {
  const tree = parseUiTreeFromInspectData(data, options);
  if (!tree) return null;
  const stripped = stripMenuBarNodes(tree);
  if (stripped) return stripped;
  return {
    className: "Root",
    clickable: false,
    enabled: true,
    scrollable: false,
    children: [],
  };
}

function combineTitles(windowTitle: string | undefined, stageLabel: string | undefined): string | undefined {
  if (!windowTitle) return stageLabel;
  if (!stageLabel || stageLabel === windowTitle) return windowTitle;
  return `${windowTitle} — ${stageLabel}`;
}

function extractScreenTitle(uiTree: UiHierarchy): string | undefined {
  const elements = flattenTree(uiTree).filter((node) => !isMenuBarNode(node));

  // 1. Explicit heading wins (e.g. a SwiftUI/AppKit section heading).
  for (const node of elements) {
    if (nodeType(node) === "Heading") {
      const label = nodeLabel(node);
      if (label) return label;
    }
  }

  // 2. Title/stage-identified StaticText. The stage label must distinguish
  //    READY / REVIEW_STAGE_ACTIVE / CARD_STUDIO_ACTIVE across navigation.
  const explicit: Array<{ id: string; label: string }> = [];
  for (const node of elements) {
    if (nodeType(node) !== "StaticText") continue;
    const id = (node.AXUniqueId ?? node.resourceId ?? "").trim();
    if (!id || id === SANDBOX_LABEL_ID) continue;
    if (!TITLE_STAGE_ID_PATTERN.test(id)) continue;
    const label = nodeLabel(node);
    if (label) explicit.push({ id, label });
  }
  const stageChange = explicit.find(
    (entry) => /stage/i.test(entry.id) && entry.label !== "READY",
  );
  const windowTitleCandidates = elements.filter(
    (node) => nodeType(node) === "Window" || nodeType(node) === "Toolbar",
  );
  const windowTitle = windowTitleCandidates.map((node) => nodeLabel(node)).find(Boolean);
  const primary = stageChange ?? explicit[0];
  if (primary) return combineTitles(windowTitle, primary.label);
  if (windowTitle) return windowTitle;

  // 3. Toolbar/Window title was handled above; fall back to a short StaticText.
  for (const node of elements) {
    if (nodeType(node) !== "StaticText") continue;
    const label = nodeLabel(node);
    if (label && label.length < 50) return label.split(" ").slice(0, 3).join(" ");
  }
  return undefined;
}

function extractAppId(uiTree: UiHierarchy): string | undefined {
  const elements = flattenTree(uiTree).filter((node) => !isMenuBarNode(node));
  for (const node of elements) {
    if (nodeType(node) === "Window" || nodeType(node) === "Application") {
      const raw = node as Record<string, unknown>;
      const candidate =
        node.packageName ??
        (typeof raw.bundleIdentifier === "string" ? raw.bundleIdentifier : undefined) ??
        (typeof raw.bundleId === "string" ? raw.bundleId : undefined);
      if (candidate) return candidate;
    }
  }
  for (const node of elements) {
    const raw = node as Record<string, unknown>;
    const candidate =
      node.packageName ??
      (typeof raw.bundleIdentifier === "string" ? raw.bundleIdentifier : undefined);
    if (candidate) return candidate;
  }
  return undefined;
}

function buildNavigateBackSelector(
  args?: ExplorerNavigateBackInput,
): ExplorerNavigateBackSelector | undefined {
  if (args?.selector) return { ...args.selector };
  if (args?.parentPageTitle) {
    return { text: args.parentPageTitle, contentDesc: args.parentPageTitle };
  }
  return { text: "Back", contentDesc: "Back" };
}

export function createExplorerPlatformMacosHooks(): ExplorerPlatformHooks {
  return {
    platform: "macos",
    parseInspectUi,
    extractScreenTitle,
    extractAppId,
    buildNavigateBackSelector,
  };
}
