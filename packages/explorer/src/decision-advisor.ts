import type {
  DecisionAdvisoryMetadata,
  DecisionInputBlock,
  DecisionQuestion,
} from "@mobile-e2e-mcp/contracts";
import {
  DecisionService,
  resolveDecisionEngine,
  type DecisionEngineProvider,
  type ResolveDecisionEngineOptions,
} from "@mobile-e2e-mcp/core";
import { collectVisibleTexts } from "./element-prioritizer.js";
import type { ExplorerPageAction } from "./engine-helpers.js";
import type {
  ClickableTarget,
  ExplorerConfig,
  PageSnapshot,
  RuleDecisionEntry,
} from "./types.js";

export const DEFAULT_EXPLORER_DECISION_MIN_CONFIDENCE = 0.85;
export const DEFAULT_EXPLORER_DECISION_MAX_ELEMENTS = 40;
const HARD_MAX_ELEMENTS_PER_BATCH = 100;

const PAGE_CATEGORIES = [
  "normal_page",
  "auth_or_login",
  "paywall_or_purchase",
  "destructive_confirm",
  "form_editor",
  "system_or_permission_dialog",
  "empty_or_error_page",
] as const;

const RISKY_PAGE_CATEGORIES = new Set<string>([
  "auth_or_login",
  "paywall_or_purchase",
  "destructive_confirm",
  "system_or_permission_dialog",
]);

const ELEMENT_VALUE_RUBRIC = [
  "Noise/redundant",
  "Low value",
  "Moderate value",
  "High value",
  "Primary core flow",
] as const;

export interface AdviseExplorerPageParams {
  snapshot: PageSnapshot;
  config: ExplorerConfig;
  path: string[];
  currentAction: ExplorerPageAction;
  decisionEngine?: DecisionEngineProvider;
  resolveOptions?: ResolveDecisionEngineOptions;
}

export interface AdviseExplorerPageResult {
  action: ExplorerPageAction;
  advisory: DecisionAdvisoryMetadata;
}

export interface AdviseExplorerElementsParams {
  snapshot: PageSnapshot;
  elements: ClickableTarget[];
  config: ExplorerConfig;
  path: string[];
  decisionEngine?: DecisionEngineProvider;
  resolveOptions?: ResolveDecisionEngineOptions;
}

export interface AdviseExplorerElementsResult {
  elements: ClickableTarget[];
  gatedRuleDecisions: RuleDecisionEntry[];
  advisory: DecisionAdvisoryMetadata;
}

/**
 * Strictly optional, deterministic-first page-context advisor for Explorer (ADR-010).
 * Never overrides deterministic gates (`currentAction.type === "gated"` or
 * `detectionSource === "deterministic"` with high confidence) and always falls
 * back to `currentAction` on missing config, error, or low confidence.
 */
export async function adviseExplorerPageWithDecision(
  params: AdviseExplorerPageParams,
): Promise<AdviseExplorerPageResult> {
  const dc = params.config.decision;
  const enabled = dc?.enabled === true || params.decisionEngine !== undefined;
  if (!enabled || dc?.enablePageContextFallback === false) {
    return {
      action: params.currentAction,
      advisory: {
        applied: false,
        status: "disabled",
        reason: "Explorer page decision advisory is disabled (opt-in only).",
      },
    };
  }

  const minConfidence = dc?.minConfidence ?? DEFAULT_EXPLORER_DECISION_MIN_CONFIDENCE;
  const pc = params.snapshot.pageContext;
  if (
    params.currentAction.type === "gated" ||
    (pc?.detectionSource === "deterministic" && pc.confidence >= minConfidence)
  ) {
    return {
      action: params.currentAction,
      advisory: {
        applied: false,
        status: "deterministic_sufficient",
        reason:
          params.currentAction.type === "gated"
            ? `Page already gated deterministically (${params.currentAction.ruleFamily ?? "rule"}).`
            : `Deterministic pageContext (${pc?.type}, confidence=${pc?.confidence}) meets threshold ${minConfidence}.`,
      },
    };
  }

  const engine = params.decisionEngine ?? resolveDecisionEngine(params.resolveOptions);
  if (!engine) {
    return {
      action: params.currentAction,
      advisory: {
        applied: false,
        status: "not_configured",
        reason: "No DecisionEngineProvider configured; preserved deterministic/heuristic page action.",
      },
    };
  }

  const visibleTexts = collectVisibleTexts(params.snapshot.uiTree).slice(0, 25);
  const candidateLabels = params.snapshot.clickableElements
    .slice(0, 20)
    .map((el) => ({ label: el.label, elementType: el.elementType }));

  const inputBlocks: DecisionInputBlock[] = [
    {
      type: "json",
      label: "explorer_page_snapshot",
      data: {
        screenTitle: params.snapshot.screenTitle,
        screenId: params.snapshot.screenId,
        depth: params.snapshot.depth,
        path: params.path,
        pageContext: params.snapshot.pageContext,
        visibleTexts,
        candidates: candidateLabels,
      },
    },
    ...(dc?.includeScreenshot === true && params.snapshot.screenshotPath
      ? [{ type: "image" as const, path: params.snapshot.screenshotPath }]
      : []),
  ];

  const service = new DecisionService({ provider: engine });
  const result = await service.tryDecide({
    input: inputBlocks,
    context: "Determine whether this mobile/desktop screen is safe for autonomous DFS exploration or should be gated.",
    minConfidence,
    questions: [
      {
        id: "page_category",
        prompt: "Classify the current screen category for E2E exploration.",
        kind: "choice",
        choices: [...PAGE_CATEGORIES],
        minConfidence,
      },
      {
        id: "should_gate_dfs",
        prompt:
          "Should autonomous DFS stop/gate expansion on this screen (e.g., login/auth, paywall/purchase, destructive confirmation, external/system permission, or complex stateful editor)?",
        kind: "boolean",
        minConfidence,
      },
    ],
  });

  if (!result.ok) {
    return {
      action: params.currentAction,
      advisory: {
        applied: false,
        status: result.status,
        provider: engine.providerName,
        model: engine.model,
        reason: `Decision engine error: ${result.reason}`,
      },
    };
  }

  const { response } = result;
  const catVerdict = response.verdicts.page_category;
  const gateVerdict = response.verdicts.should_gate_dfs;
  const category = typeof catVerdict?.answer === "string" ? catVerdict.answer : undefined;
  const gateConfident = gateVerdict?.answer === true && gateVerdict.confidence >= minConfidence;
  const riskyCategoryConfident =
    category !== undefined &&
    RISKY_PAGE_CATEGORIES.has(category) &&
    catVerdict !== undefined &&
    catVerdict.confidence >= minConfidence;

  if (!gateConfident && !riskyCategoryConfident) {
    const maxConf = Math.max(catVerdict?.confidence ?? 0, gateVerdict?.confidence ?? 0);
    return {
      action: params.currentAction,
      advisory: {
        applied: false,
        status: maxConf < minConfidence ? "low_confidence" : "applied",
        provider: response.provider,
        model: response.model,
        durationMs: response.durationMs,
        confidence: maxConf,
        reason:
          maxConf < minConfidence
            ? `Page decision confidence (${maxConf.toFixed(3)}) below threshold ${minConfidence}; preserved current action.`
            : `Decision advisory confirmed safe DFS page (${category ?? "normal_page"}).`,
        verdicts: response.verdicts,
      },
    };
  }

  const appliedConfidence = gateConfident
    ? gateVerdict.confidence
    : catVerdict!.confidence;
  const gatedAction: ExplorerPageAction = {
    type: "gated",
    reason: `Decision advisory (${response.provider}/${response.model}) gated screen as ${category ?? "restricted"} (confidence=${appliedConfidence.toFixed(3)}).`,
    isInterruption: category === "system_or_permission_dialog",
    ...(category === "system_or_permission_dialog" ? { interruptionType: "system_dialog" } : {}),
    recoveryMethod: category === "form_editor" ? "cancel-first" : "backtrack-cancel-first",
    ruleFamily: `decision_${category ?? "gated"}`,
  };

  return {
    action: gatedAction,
    advisory: {
      applied: true,
      status: "applied",
      provider: response.provider,
      model: response.model,
      durationMs: response.durationMs,
      confidence: appliedConfidence,
      reason: gatedAction.reason,
      verdicts: response.verdicts,
    },
  };
}

/**
 * Single-pass multimodal batch risk-gating & priority scoring over Explorer
 * candidates (ADR-010). Evaluates up to `maxElementsPerBatch` (capped at 100)
 * elements in ONE DecisionEngine call and degrades safely on missing config,
 * errors, or low confidence.
 */
export async function adviseExplorerElementsWithDecision(
  params: AdviseExplorerElementsParams,
): Promise<AdviseExplorerElementsResult> {
  const dc = params.config.decision;
  const enabled = dc?.enabled === true || params.decisionEngine !== undefined;
  const enableRisk = dc?.enableElementRiskScoring !== false;
  const enablePriority = dc?.enableElementPriorityBoost !== false;

  if (!enabled || (!enableRisk && !enablePriority) || params.elements.length === 0) {
    return {
      elements: params.elements,
      gatedRuleDecisions: [],
      advisory: {
        applied: false,
        status: "disabled",
        reason:
          params.elements.length === 0
            ? "No candidate elements to evaluate."
            : "Explorer element decision advisory is disabled (opt-in only).",
      },
    };
  }

  const engine = params.decisionEngine ?? resolveDecisionEngine(params.resolveOptions);
  if (!engine) {
    return {
      elements: params.elements,
      gatedRuleDecisions: [],
      advisory: {
        applied: false,
        status: "not_configured",
        reason: "No DecisionEngineProvider configured; kept deterministic element ordering.",
      },
    };
  }

  const minConfidence = dc?.minConfidence ?? DEFAULT_EXPLORER_DECISION_MIN_CONFIDENCE;
  const batchLimit = Math.min(
    Math.max(1, dc?.maxElementsPerBatch ?? DEFAULT_EXPLORER_DECISION_MAX_ELEMENTS),
    HARD_MAX_ELEMENTS_PER_BATCH,
  );
  const head = params.elements.slice(0, batchLimit);
  const tail = params.elements.slice(batchLimit);

  const questions: DecisionQuestion[] = [];
  head.forEach((el, index) => {
    const desc = `Element #${index} label="${el.label}" type="${el.elementType}" id="${el.selector.resourceId ?? el.selector.contentDesc ?? el.selector.text ?? ""}"`;
    if (enableRisk) {
      questions.push({
        id: `el_${index}_destructive`,
        prompt: `${desc}: Is tapping this likely destructive/irreversible (delete, reset, erase, wipe, cancel subscription, sign out, revoke)?`,
        kind: "boolean",
        minConfidence,
      });
      questions.push({
        id: `el_${index}_auth_or_paywall`,
        prompt: `${desc}: Does tapping this enter an authentication barrier, payment/purchase checkout, or external account binding flow?`,
        kind: "boolean",
        minConfidence,
      });
    }
    if (enablePriority) {
      questions.push({
        id: `el_${index}_value`,
        prompt: `${desc}: Rate exploration value for discovering unique core app states.`,
        kind: "score",
        scoreCriteria: [...ELEMENT_VALUE_RUBRIC],
        minConfidence,
      });
    }
  });

  const inputBlocks: DecisionInputBlock[] = [
    {
      type: "json",
      label: "explorer_elements_batch",
      data: {
        screenTitle: params.snapshot.screenTitle,
        screenId: params.snapshot.screenId,
        depth: params.snapshot.depth,
        path: params.path,
        elements: head.map((el, index) => ({
          index,
          label: el.label,
          elementType: el.elementType,
          resourceId: el.selector.resourceId,
          contentDesc: el.selector.contentDesc,
        })),
      },
    },
    ...(dc?.includeScreenshot === true && params.snapshot.screenshotPath
      ? [{ type: "image" as const, path: params.snapshot.screenshotPath }]
      : []),
  ];

  const service = new DecisionService({ provider: engine });
  const result = await service.tryDecide({
    input: inputBlocks,
    context: "Batch risk-screen and prioritize interactive UI elements in one pass.",
    minConfidence,
    questions,
  });

  if (!result.ok) {
    return {
      elements: params.elements,
      gatedRuleDecisions: [],
      advisory: {
        applied: false,
        status: result.status,
        provider: engine.providerName,
        model: engine.model,
        reason: `Decision engine error: ${result.reason}`,
      },
    };
  }

  const { response } = result;
  const gatedRuleDecisions: RuleDecisionEntry[] = [];
  const surviving: Array<{ el: ClickableTarget; originalIndex: number; boost?: number }> = [];

  head.forEach((el, index) => {
    const destVerdict = response.verdicts[`el_${index}_destructive`];
    const authVerdict = response.verdicts[`el_${index}_auth_or_paywall`];
    const valueVerdict = response.verdicts[`el_${index}_value`];

    if (
      enableRisk &&
      params.config.destructiveActionPolicy === "skip" &&
      destVerdict?.answer === true &&
      destVerdict.confidence >= minConfidence
    ) {
      gatedRuleDecisions.push({
        ruleId: "decision-destructive-guard",
        category: "risk-pattern",
        action: "skip-element",
        reason: `Decision engine flagged "${el.label}" as destructive (confidence=${destVerdict.confidence.toFixed(3)}).`,
        source: "decision-engine",
        path: [...params.path],
        screenTitle: params.snapshot.screenTitle,
        elementLabel: el.label,
      });
      return;
    }

    if (
      enableRisk &&
      authVerdict?.answer === true &&
      authVerdict.confidence >= minConfidence
    ) {
      gatedRuleDecisions.push({
        ruleId: "decision-auth-paywall-guard",
        category: "auth-boundary",
        action: "skip-element",
        reason: `Decision engine flagged "${el.label}" as an auth/paywall boundary (confidence=${authVerdict.confidence.toFixed(3)}).`,
        source: "decision-engine",
        path: [...params.path],
        screenTitle: params.snapshot.screenTitle,
        elementLabel: el.label,
      });
      return;
    }

    const boost =
      enablePriority &&
      valueVerdict !== undefined &&
      typeof valueVerdict.answer === "number" &&
      valueVerdict.confidence >= minConfidence
        ? valueVerdict.answer
        : undefined;
    surviving.push({ el, originalIndex: index, boost });
  });

  if (enablePriority) {
    surviving.sort((a, b) => {
      if (a.boost !== undefined && b.boost !== undefined && a.boost !== b.boost) {
        return b.boost - a.boost;
      }
      return a.originalIndex - b.originalIndex;
    });
  }

  return {
    elements: [...surviving.map((item) => item.el), ...tail],
    gatedRuleDecisions,
    advisory: {
      applied: true,
      status: "applied",
      provider: response.provider,
      model: response.model,
      durationMs: response.durationMs,
      reason: `Batch-evaluated ${head.length} candidate elements in single pass (gated=${gatedRuleDecisions.length}, total=${params.elements.length}).`,
      verdicts: response.verdicts,
    },
  };
}
