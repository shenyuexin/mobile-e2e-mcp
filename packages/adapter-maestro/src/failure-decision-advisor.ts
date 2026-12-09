import type {
  ActionOutcomeSummary,
  AffectedLayer,
  DecisionInputBlock,
  DiagnosisPacket,
  EvidenceDeltaSummary,
  FailureAttribution,
  FailureDecisionAdvisory,
  FailureRootCauseCategory,
  SessionTimelineEvent,
} from "@mobile-e2e-mcp/contracts";
import {
  DecisionService,
  resolveDecisionEngine,
  type DecisionEngineProvider,
  type ResolveDecisionEngineOptions,
} from "@mobile-e2e-mcp/core";

export const DEFAULT_FAILURE_DECISION_MIN_CONFIDENCE = 0.75;

const AFFECTED_LAYER_CHOICES: AffectedLayer[] = [
  "ui_locator",
  "ui_state",
  "interruption",
  "network",
  "backend",
  "runtime",
  "crash",
  "performance",
  "environment",
  "test_logic",
  "unknown",
];

const ROOT_CAUSE_CHOICES: FailureRootCauseCategory[] = [
  "app_bug",
  "selector_drift",
  "timing_settle_issue",
  "infra_or_hid_flake",
  "env_or_network",
  "test_data_issue",
  "unknown",
];

const SEVERITY_RUBRIC = [
  "Negligible",
  "Low",
  "Moderate",
  "High",
  "Critical",
] as const;

export interface AdviseFailureAttributionParams {
  outcome: ActionOutcomeSummary;
  attribution: FailureAttribution;
  diagnosisPacket?: DiagnosisPacket;
  evidenceDelta?: EvidenceDeltaSummary;
  surroundingEvents?: SessionTimelineEvent[];
  screenshotPath?: string;
  videoPath?: string;
  enabled?: boolean;
  force?: boolean;
  minConfidence?: number;
  decisionEngine?: DecisionEngineProvider;
  resolveOptions?: ResolveDecisionEngineOptions;
}

export interface AdviseFailureAttributionResult {
  attribution: FailureAttribution;
  advisory: FailureDecisionAdvisory;
}

/**
 * Strictly optional, deterministic-first failure attribution & flake advisor (ADR-010).
 * Short-circuits with zero network calls when disabled, unconfigured, or when
 * deterministic diagnosis already has strong non-unknown attribution.
 */
export async function adviseFailureAttributionWithDecision(
  params: AdviseFailureAttributionParams,
): Promise<AdviseFailureAttributionResult> {
  const minConfidence = params.minConfidence ?? DEFAULT_FAILURE_DECISION_MIN_CONFIDENCE;
  const enabled = params.enabled ?? params.decisionEngine !== undefined;
  if (!enabled) {
    return {
      attribution: params.attribution,
      advisory: {
        applied: false,
        status: "disabled",
        reason: "Failure attribution decision advisory is disabled (opt-in only).",
      },
    };
  }

  if (
    !params.force &&
    params.attribution.affectedLayer !== "unknown" &&
    params.diagnosisPacket?.confidence === "strong"
  ) {
    return {
      attribution: params.attribution,
      advisory: {
        applied: false,
        status: "deterministic_sufficient",
        reason: `Deterministic diagnosis (${params.attribution.affectedLayer}) already has strong confidence.`,
      },
    };
  }

  const engine = params.decisionEngine ?? resolveDecisionEngine(params.resolveOptions);
  if (!engine) {
    return {
      attribution: params.attribution,
      advisory: {
        applied: false,
        status: "not_configured",
        reason: "No DecisionEngineProvider configured; preserved deterministic failure attribution.",
      },
    };
  }

  const inputBlocks: DecisionInputBlock[] = [
    {
      type: "json",
      label: "failure_context",
      data: {
        outcome: params.outcome,
        deterministicAttribution: params.attribution,
        diagnosisConfidence: params.diagnosisPacket?.confidence,
        evidenceDelta: params.evidenceDelta,
        surroundingEvents: (params.surroundingEvents ?? []).slice(-10),
      },
    },
    ...(params.screenshotPath
      ? [{ type: "image" as const, path: params.screenshotPath, label: "failure_screenshot" }]
      : []),
    ...(params.videoPath && engine.supportsNativeVideo
      ? [{ type: "video" as const, path: params.videoPath, label: "failure_recording" }]
      : []),
  ];

  const service = new DecisionService({ provider: engine });
  const result = await service.tryDecide({
    input: inputBlocks,
    context: "Triage a mobile/desktop E2E action failure across logs, state delta, and optional media.",
    minConfidence,
    questions: [
      {
        id: "affected_layer",
        prompt: "Which system layer is most responsible for this failure?",
        kind: "choice",
        choices: AFFECTED_LAYER_CHOICES,
        minConfidence,
      },
      {
        id: "root_cause_category",
        prompt:
          "Classify the failure triage category: true app bug, selector drift, timing settle gap, infra/HID flake, network/env, test data, or unknown.",
        kind: "choice",
        choices: ROOT_CAUSE_CHOICES,
        minConfidence,
      },
      {
        id: "is_retryable",
        prompt: "Is an automatic bounded retry likely to recover without human code/data fixes?",
        kind: "boolean",
        minConfidence,
      },
      {
        id: "needs_human_triage",
        prompt: "Does this failure likely require developer or human inspection before continuing?",
        kind: "boolean",
        minConfidence,
      },
      {
        id: "severity",
        prompt: "Rate failure severity from Negligible (0) to Critical (4).",
        kind: "score",
        scoreCriteria: [...SEVERITY_RUBRIC],
        minConfidence,
      },
    ],
  });

  if (!result.ok) {
    return {
      attribution: params.attribution,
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
  const layerVerdict = response.verdicts.affected_layer;
  const causeVerdict = response.verdicts.root_cause_category;
  const retryVerdict = response.verdicts.is_retryable;
  const triageVerdict = response.verdicts.needs_human_triage;
  const severityVerdict = response.verdicts.severity;

  const suggestedLayer =
    typeof layerVerdict?.answer === "string" &&
    AFFECTED_LAYER_CHOICES.includes(layerVerdict.answer as AffectedLayer)
      ? (layerVerdict.answer as AffectedLayer)
      : undefined;
  const rootCauseCategory =
    typeof causeVerdict?.answer === "string" &&
    ROOT_CAUSE_CHOICES.includes(causeVerdict.answer as FailureRootCauseCategory)
      ? (causeVerdict.answer as FailureRootCauseCategory)
      : undefined;

  const primaryConfidence = Math.max(
    layerVerdict?.confidence ?? 0,
    causeVerdict?.confidence ?? 0,
  );
  const layerConfident =
    layerVerdict !== undefined &&
    layerVerdict.confidence >= minConfidence &&
    suggestedLayer !== undefined &&
    suggestedLayer !== "unknown";
  const causeConfident =
    causeVerdict !== undefined &&
    causeVerdict.confidence >= minConfidence &&
    rootCauseCategory !== undefined &&
    rootCauseCategory !== "unknown";

  if (!layerConfident && !causeConfident) {
    return {
      attribution: params.attribution,
      advisory: {
        applied: false,
        status: "low_confidence",
        provider: response.provider,
        model: response.model,
        durationMs: response.durationMs,
        confidence: primaryConfidence,
        ...(suggestedLayer ? { suggestedLayer } : {}),
        ...(rootCauseCategory ? { rootCauseCategory } : {}),
        reason: `Decision failure triage did not meet confidence threshold ${minConfidence}; preserved deterministic attribution.`,
        verdicts: response.verdicts,
      },
    };
  }

  const isRetryable =
    retryVerdict !== undefined && retryVerdict.confidence >= minConfidence
      ? retryVerdict.answer === true
      : undefined;
  const needsHumanTriage =
    triageVerdict !== undefined && triageVerdict.confidence >= minConfidence
      ? triageVerdict.answer === true
      : undefined;
  const severityScore =
    severityVerdict !== undefined &&
    typeof severityVerdict.answer === "number" &&
    severityVerdict.confidence >= minConfidence
      ? severityVerdict.answer
      : undefined;

  const resolvedLayer =
    params.attribution.affectedLayer === "unknown" && layerConfident
      ? suggestedLayer
      : params.attribution.affectedLayer;
  const causeSummary = `Decision triage (${response.provider}/${response.model}): category=${causeConfident ? rootCauseCategory : "unconfirmed"}, layer=${layerConfident ? suggestedLayer : params.attribution.affectedLayer}${isRetryable !== undefined ? `, retryable=${isRetryable}` : ""}.`;
  const recommendedRecovery =
    params.attribution.recommendedRecovery ??
    (isRetryable === true
      ? "Run one bounded retry after settling UI/device state."
      : needsHumanTriage === true
        ? "Inspect captured evidence/logs before rerunning; decision advisory flagged non-transient failure."
        : undefined);

  const enriched: FailureAttribution = {
    ...params.attribution,
    affectedLayer: resolvedLayer,
    candidateCauses: [...params.attribution.candidateCauses, causeSummary],
    ...(recommendedRecovery ? { recommendedRecovery } : {}),
  };

  return {
    attribution: enriched,
    advisory: {
      applied: true,
      status: "applied",
      provider: response.provider,
      model: response.model,
      durationMs: response.durationMs,
      confidence: primaryConfidence,
      ...(layerConfident ? { suggestedLayer } : {}),
      ...(causeConfident ? { rootCauseCategory } : {}),
      ...(isRetryable !== undefined ? { isRetryable } : {}),
      ...(needsHumanTriage !== undefined ? { needsHumanTriage } : {}),
      ...(severityScore !== undefined ? { severityScore } : {}),
      reason: causeSummary,
      verdicts: response.verdicts,
    },
  };
}
