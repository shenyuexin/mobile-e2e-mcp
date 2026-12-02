/**
 * Seeded subtree entry & container scoping for the explorer.
 *
 * Pure/bounded helpers kept out of the DFS engine so `engine.ts` stays small.
 * Seed steps run once, right after launch, before the root snapshot is taken.
 */

import type { FailureLog } from "./engine-helpers.js";
import type { McpToolInterface } from "./types.js";
import type { ExplorerConfig, FailureEntry, UiHierarchy } from "./types.js";

export type { ExplorerScopeBounds } from "./types.js";
import type { ExplorerScopeBounds } from "./types.js";

export const SEED_UI_STABLE_TIMEOUT_MS = 5000;

export type SeedEntryResult =
  | { ok: true; stepsExecuted: number }
  | { ok: false; reason: string; failedStep: string };

/**
 * Execute configured seed steps (flow then tap ids) before exploration.
 * Each step is followed by a bounded UI-stabilize wait.
 */
export async function executeSeedEntry(
  config: ExplorerConfig,
  mcp: McpToolInterface,
): Promise<SeedEntryResult> {
  let stepsExecuted = 0;

  if (config.seedFlow) {
    if (typeof mcp.runFlow !== "function") {
      return {
        ok: false,
        reason: "MCP adapter does not support runFlow for seedFlow",
        failedStep: "seedFlow",
      };
    }
    const res = await mcp.runFlow({ flowPath: config.seedFlow, appId: config.appId });
    if (res.status !== "success" && res.status !== "partial") {
      return {
        ok: false,
        reason: `seedFlow '${config.seedFlow}' failed: ${res.reasonCode}`,
        failedStep: "seedFlow",
      };
    }
    await mcp.waitForUiStable({ timeoutMs: SEED_UI_STABLE_TIMEOUT_MS });
    stepsExecuted += 1;
  }

  if (config.seedTapIds?.length) {
    for (const id of config.seedTapIds) {
      const res = await mcp.tapElement({ resourceId: id });
      if (res.status !== "success" && res.status !== "partial") {
        return {
          ok: false,
          reason: `seedTapId '${id}' failed: ${res.reasonCode}`,
          failedStep: `seedTapId:${id}`,
        };
      }
      await mcp.waitForUiStable({ timeoutMs: SEED_UI_STABLE_TIMEOUT_MS });
      stepsExecuted += 1;
    }
  }

  return { ok: true, stepsExecuted };
}

/** Record a seed failure and produce the engine abort payload. */
export function abortFromSeedFailure(
  failed: FailureLog,
  seedRes: Extract<SeedEntryResult, { ok: false }>,
): { aborted: true; abortReason: string } {
  const entry: FailureEntry = {
    pageScreenId: "seed-entry",
    elementLabel: seedRes.failedStep,
    failureType: "TAP_FAILED",
    retryCount: 0,
    errorMessage: seedRes.reason,
    depth: 0,
    path: [],
  };
  failed.record(entry);
  return { aborted: true, abortReason: seedRes.reason };
}

/**
 * Find the first node in the UI tree whose resourceId or AXUniqueId matches
 * the scoped container id. Returns the original tree when no scope is set.
 */
export function resolveScopedUiSubtree(
  uiTree: UiHierarchy,
  scopeContainerId?: string,
): UiHierarchy | null {
  if (!scopeContainerId) return uiTree;

  const stack: UiHierarchy[] = [uiTree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.resourceId === scopeContainerId || node.AXUniqueId === scopeContainerId) {
      return node;
    }
    if (node.children) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push(node.children[i]!);
      }
    }
  }
  return null;
}

/** Whether an element's frame center falls inside the optional scope bounds. */
export function isElementWithinScopeBounds(
  el: UiHierarchy,
  scopeBounds?: ExplorerScopeBounds,
): boolean {
  if (!scopeBounds) return true;
  if (!el.frame) return false;
  const cx = el.frame.x + el.frame.width / 2;
  const cy = el.frame.y + el.frame.height / 2;
  return (
    cx >= scopeBounds.x &&
    cx <= scopeBounds.x + scopeBounds.width &&
    cy >= scopeBounds.y &&
    cy <= scopeBounds.y + scopeBounds.height
  );
}
