import type { ClickableTarget, Frame } from "./types.js";

const SIDE_EFFECT_PATTERNS = [
  /download/i,
  /install/i,
  /change\s+avatar/i,
  /profile\s+picture/i,
  /purchase/i,
  /buy/i,
  /delete/i,
  /remove/i,
  /erase/i,
  /reset/i,
  /sign\s*out/i,
  /log\s*out/i,
];

const NAVIGATION_CONTROL_PATTERNS = [
  /^back$/i,
  /^cancel$/i,
  /^done$/i,
  /^close$/i,
  /^xmark$/i,
];

export function isSideEffectAction(label: string): boolean {
  return SIDE_EFFECT_PATTERNS.some((pattern) => pattern.test(label));
}

export function isNavigationControlAction(label: string): boolean {
  return NAVIGATION_CONTROL_PATTERNS.some((pattern) => pattern.test(label.trim()));
}

function compareExplorationOrder(a: ClickableTarget, b: ClickableTarget): number {
  const aIsNav = isNavigationControlAction(a.label) || isSideEffectAction(a.label);
  const bIsNav = isNavigationControlAction(b.label) || isSideEffectAction(b.label);
  if (aIsNav === bIsNav) return 0;
  return aIsNav ? 1 : -1;
}

export function compareFrameExplorationOrder(
  a: ClickableTarget,
  b: ClickableTarget,
  frame: Frame,
): number {
  const parentTitle = frame.parentTitle?.trim().toLowerCase();
  const aReturnsToParent = parentTitle !== undefined && a.label.trim().toLowerCase() === parentTitle;
  const bReturnsToParent = parentTitle !== undefined && b.label.trim().toLowerCase() === parentTitle;
  if (aReturnsToParent !== bReturnsToParent) {
    return aReturnsToParent ? 1 : -1;
  }
  return compareExplorationOrder(a, b);
}

export function shouldGateExternalAppFrame(frame: Frame, externalLinkMaxDepth: number): boolean {
  if (!frame.isExternalApp) {
    return false;
  }

  if (frame.depth <= externalLinkMaxDepth) {
    return false;
  }

  const hasSafeElements = frame.elements.some(
    (candidate) =>
      !isNavigationControlAction(candidate.label) &&
      !isSideEffectAction(candidate.label),
  );

  return !hasSafeElements;
}

export interface SamplingState {
  appliedPages: Set<string>;
  skippedChildren: number;
  details: Record<string, {
    screenTitle?: string;
    totalChildren: number;
    exploredChildren: number;
    skippedChildren: number;
    exploredLabels: string[];
    skippedLabels: string[];
  }>;
}

export function elementIdentity(element: ClickableTarget): string {
  return `${element.label}::${JSON.stringify(element.selector)}`;
}
