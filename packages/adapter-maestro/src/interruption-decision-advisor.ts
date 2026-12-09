import type {
  DecisionInputBlock,
  InterruptionClassification,
  InterruptionDecisionAdvisory,
  InterruptionSignal,
  InterruptionType,
  StateSummary,
} from "@mobile-e2e-mcp/contracts";
import {
  DecisionService,
  resolveDecisionEngine,
  type DecisionEngineProvider,
  type ResolveDecisionEngineOptions,
} from "@mobile-e2e-mcp/core";

export const DEFAULT_INTERRUPTION_DECISION_MIN_CONFIDENCE = 0.85;

const INTERRUPTION_TYPE_CHOICES: InterruptionType[] = [
  "permission_prompt",
  "system_alert",
  "action_sheet",
  "app_modal",
  "overlay",
  "keyboard_blocking",
  "unknown",
];

const SAFE_ACTION_CHOICES = ["allow", "dismiss", "handoff_to_human"] as const;

export interface AdviseInterruptionClassificationParams {
  deterministic: InterruptionClassification;
  signals: InterruptionSignal[];
  stateSummary?: StateSummary;
  screenshotPath?: string;
  enabled?: boolean;
  force?: boolean;
  minConfidence?: number;
  decisionEngine?: DecisionEngineProvider;
  resolveOptions?: ResolveDecisionEngineOptions;
}

export interface AdviseInterruptionClassificationResult {
  classification: InterruptionClassification;
  advisory: InterruptionDecisionAdvisory;
}

/**
 * Strictly optional, deterministic-first interruption advisor (ADR-010).
 * Never throws; always preserves the deterministic classification unless opted
 * into, deterministic output is uncertain, engine succeeds cleanly, and
 * confidence meets `minConfidence`.
 */
export async function adviseInterruptionClassificationWithDecision(
  params: AdviseInterruptionClassificationParams,
): Promise<AdviseInterruptionClassificationResult> {
  const minConfidence = params.minConfidence ?? DEFAULT_INTERRUPTION_DECISION_MIN_CONFIDENCE;
  const enabled = params.enabled ?? params.decisionEngine !== undefined;
  if (!enabled) {
    return {
      classification: params.deterministic,
      advisory: {
        applied: false,
        status: "disabled",
        reason: "Interruption decision advisory is disabled (opt-in only).",
      },
    };
  }

  if (
    !params.force &&
    params.deterministic.type !== "unknown" &&
    params.deterministic.confidence >= minConfidence
  ) {
    return {
      classification: params.deterministic,
      advisory: {
        applied: false,
        status: "deterministic_sufficient",
        reason: `Deterministic interruption classification (${params.deterministic.type}, confidence=${params.deterministic.confidence}) already meets threshold ${minConfidence}.`,
      },
    };
  }

  const engine = params.decisionEngine ?? resolveDecisionEngine(params.resolveOptions);
  if (!engine) {
    return {
      classification: params.deterministic,
      advisory: {
        applied: false,
        status: "not_configured",
        reason: "No DecisionEngineProvider configured; preserved deterministic interruption classification.",
      },
    };
  }

  const inputBlocks: DecisionInputBlock[] = [
    {
      type: "json",
      label: "interruption_signals",
      data: {
        deterministic: {
          type: params.deterministic.type,
          confidence: params.deterministic.confidence,
        },
        stateSummary: params.stateSummary,
        signals: params.signals.slice(0, 30),
      },
    },
    ...(params.screenshotPath ? [{ type: "image" as const, path: params.screenshotPath }] : []),
  ];

  const service = new DecisionService({ provider: engine });
  const result = await service.tryDecide({
    input: inputBlocks,
    context: "Classify the mobile/desktop UI interruption and recommend the safest recovery policy.",
    minConfidence,
    questions: [
      {
        id: "interruption_type",
        prompt:
          "Which canonical interruption category best describes this blocking UI surface? Use unknown if not an interruption or unclear.",
        kind: "choice",
        choices: INTERRUPTION_TYPE_CHOICES,
        minConfidence,
      },
      {
        id: "safe_action",
        prompt:
          "Which bounded resolution action is safest for unattended E2E execution (handoff_to_human for login, OTP, CAPTCHA, payment, or unclear modals)?",
        kind: "choice",
        choices: [...SAFE_ACTION_CHOICES],
        minConfidence,
      },
      {
        id: "requires_human_handoff",
        prompt:
          "Does this interruption require human intervention (login, OTP, CAPTCHA, biometric, privacy/payment consent, or irreversible system prompt)?",
        kind: "boolean",
        minConfidence,
      },
    ],
  });

  if (!result.ok) {
    return {
      classification: params.deterministic,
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
  const typeVerdict = response.verdicts.interruption_type;
  const actionVerdict = response.verdicts.safe_action;
  const handoffVerdict = response.verdicts.requires_human_handoff;

  const rawSuggestedType =
    typeof typeVerdict?.answer === "string" &&
    INTERRUPTION_TYPE_CHOICES.includes(typeVerdict.answer as InterruptionType)
      ? (typeVerdict.answer as InterruptionType)
      : undefined;
  const rawAction =
    typeof actionVerdict?.answer === "string" &&
    (SAFE_ACTION_CHOICES as readonly string[]).includes(actionVerdict.answer)
      ? (actionVerdict.answer as (typeof SAFE_ACTION_CHOICES)[number])
      : undefined;
  const conservativeHandoff =
    handoffVerdict?.answer === true && handoffVerdict.confidence >= minConfidence;

  const typeConfident =
    typeVerdict !== undefined &&
    typeVerdict.confidence >= minConfidence &&
    rawSuggestedType !== undefined &&
    rawSuggestedType !== "unknown";

  if (!typeConfident) {
    return {
      classification: params.deterministic,
      advisory: {
        applied: false,
        status: "low_confidence",
        provider: response.provider,
        model: response.model,
        durationMs: response.durationMs,
        confidence: typeVerdict?.confidence,
        ...(rawSuggestedType ? { suggestedType: rawSuggestedType } : {}),
        ...(rawAction ? { suggestedAction: rawAction } : {}),
        ...(conservativeHandoff ? { requiresHumanHandoff: true } : {}),
        reason: `Decision interruption classification (${rawSuggestedType ?? "missing"}, confidence=${typeVerdict?.confidence ?? 0}) did not meet threshold ${minConfidence}; preserved deterministic output.`,
        verdicts: response.verdicts,
      },
    };
  }

  const requiresHumanHandoff = conservativeHandoff || rawAction === "handoff_to_human";
  const enriched: InterruptionClassification = {
    ...params.deterministic,
    type: rawSuggestedType,
    confidence: Math.max(params.deterministic.confidence, typeVerdict.confidence),
    rationale: [
      ...params.deterministic.rationale,
      `Decision advisory (${response.provider}/${response.model}) classified interruption as ${rawSuggestedType} (confidence=${typeVerdict.confidence.toFixed(3)}).`,
    ],
  };

  return {
    classification: enriched,
    advisory: {
      applied: true,
      status: "applied",
      provider: response.provider,
      model: response.model,
      durationMs: response.durationMs,
      confidence: typeVerdict.confidence,
      suggestedType: rawSuggestedType,
      ...(rawAction && actionVerdict && actionVerdict.confidence >= minConfidence
        ? { suggestedAction: rawAction }
        : {}),
      requiresHumanHandoff,
      reason: `Applied Decision advisory (${rawSuggestedType}, confidence=${typeVerdict.confidence.toFixed(3)}) for uncertain deterministic interruption.`,
      verdicts: response.verdicts,
    },
  };
}
