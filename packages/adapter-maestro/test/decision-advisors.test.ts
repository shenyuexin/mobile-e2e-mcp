import assert from "node:assert/strict";
import test from "node:test";
import type {
  ActionOutcomeSummary,
  DiagnosisPacket,
  FailureAttribution,
  InterruptionClassification,
  InterruptionSignal,
} from "@mobile-e2e-mcp/contracts";
import type { DecisionEngineProvider } from "@mobile-e2e-mcp/core";
import {
  adviseFailureAttributionWithDecision,
  adviseInterruptionClassificationWithDecision,
} from "../src/index.ts";

function makeOutcome(overrides: Partial<ActionOutcomeSummary> = {}): ActionOutcomeSummary {
  return {
    actionId: "act-1",
    actionType: "tap_element",
    resolutionStrategy: "deterministic",
    stateChanged: false,
    fallbackUsed: false,
    retryCount: 0,
    outcome: "failed",
    progressMarker: "none",
    postconditionStatus: "not_met",
    failureCategory: "unknown",
    confidence: 0.4,
    networkReadinessClass: "unknown",
    targetQuality: "high",
    ...overrides,
  };
}

function makeFailureAttribution(overrides: Partial<FailureAttribution> = {}): FailureAttribution {
  return {
    affectedLayer: "unknown",
    mostLikelyCause: "No deterministic failure signal matched.",
    candidateCauses: [],
    missingEvidence: [],
    ...overrides,
  };
}

test("adviseInterruptionClassificationWithDecision is opt-in and degrades safely when unconfigured", async () => {
  const unknownDet: InterruptionClassification = {
    type: "unknown",
    confidence: 0.2,
    rationale: ["Fallback unknown."],
  };
  const signals: InterruptionSignal[] = [
    { source: "ui_tree", key: "visible_text", value: "Verify you are human", confidence: 0.8 },
  ];

  // Opt-out by default (enabled undefined, no engine) -> zero calls
  const disabled = await adviseInterruptionClassificationWithDecision({
    deterministic: unknownDet,
    signals,
    resolveOptions: { loadEnvFiles: false, env: {} },
  });
  assert.equal(disabled.advisory.status, "disabled");
  assert.equal(disabled.advisory.applied, false);
  assert.equal(disabled.classification, unknownDet);

  // Enabled=true but no provider configured -> zero calls, deterministic preserved
  const unconfigured = await adviseInterruptionClassificationWithDecision({
    deterministic: unknownDet,
    signals,
    enabled: true,
    resolveOptions: { loadEnvFiles: false, env: {} },
  });
  assert.equal(unconfigured.advisory.status, "not_configured");
  assert.equal(unconfigured.advisory.applied, false);
  assert.equal(unconfigured.classification, unknownDet);
});

test("adviseInterruptionClassificationWithDecision short-circuits high-confidence deterministic results", async () => {
  let calls = 0;
  const mockEngine: DecisionEngineProvider = {
    providerName: "mock",
    engineName: "mock",
    model: "mock-1",
    async decide() {
      calls++;
      throw new Error("should not be called");
    },
  };

  const deterministic: InterruptionClassification = {
    type: "permission_prompt",
    confidence: 0.92,
    rationale: ["OS permission dialog."],
  };
  const res = await adviseInterruptionClassificationWithDecision({
    deterministic,
    signals: [],
    enabled: true,
    decisionEngine: mockEngine,
  });
  assert.equal(calls, 0);
  assert.equal(res.advisory.status, "deterministic_sufficient");
  assert.equal(res.classification.type, "permission_prompt");
});

test("adviseInterruptionClassificationWithDecision enriches uncertain interruptions and flags human handoff", async () => {
  const mockEngine: DecisionEngineProvider = {
    providerName: "gemini-decision-engine",
    engineName: "gemini",
    model: "gemini-decision-1",
    async decide() {
      return {
        provider: "gemini-decision-engine",
        engine: "gemini",
        model: "gemini-decision-1",
        durationMs: 12,
        capturedAt: new Date().toISOString(),
        allPassed: true,
        failedIds: [],
        lowConfidenceIds: [],
        verdicts: {
          interruption_type: { id: "interruption_type", answer: "app_modal", confidence: 0.93, passed: true },
          safe_action: { id: "safe_action", answer: "handoff_to_human", confidence: 0.91, passed: true },
          requires_human_handoff: { id: "requires_human_handoff", answer: true, confidence: 0.95, passed: true },
        },
      };
    },
  };

  const res = await adviseInterruptionClassificationWithDecision({
    deterministic: { type: "unknown", confidence: 0.2, rationale: ["unknown"] },
    signals: [{ source: "ui_tree", key: "visible_text", value: "Enter 2FA code", confidence: 0.7 }],
    decisionEngine: mockEngine,
  });

  assert.equal(res.advisory.applied, true);
  assert.equal(res.advisory.status, "applied");
  assert.equal(res.advisory.requiresHumanHandoff, true);
  assert.equal(res.advisory.suggestedAction, "handoff_to_human");
  assert.equal(res.classification.type, "app_modal");
  assert.equal(res.classification.confidence, 0.93);
});

test("adviseInterruptionClassificationWithDecision isolates errors and low-confidence outputs", async () => {
  const errEngine: DecisionEngineProvider = {
    providerName: "mock",
    engineName: "mock",
    model: "mock-1",
    async decide() {
      throw new Error("network down");
    },
  };
  const baseDet: InterruptionClassification = { type: "unknown", confidence: 0.2, rationale: ["none"] };

  const errRes = await adviseInterruptionClassificationWithDecision({
    deterministic: baseDet,
    signals: [],
    decisionEngine: errEngine,
  });
  assert.equal(errRes.advisory.status, "error");
  assert.equal(errRes.advisory.applied, false);
  assert.equal(errRes.classification.type, "unknown");

  const lowConfEngine: DecisionEngineProvider = {
    providerName: "mock",
    engineName: "mock",
    model: "mock-1",
    async decide() {
      return {
        provider: "mock",
        engine: "mock",
        model: "mock-1",
        durationMs: 5,
        capturedAt: new Date().toISOString(),
        allPassed: false,
        failedIds: ["interruption_type"],
        lowConfidenceIds: ["interruption_type"],
        verdicts: {
          interruption_type: { id: "interruption_type", answer: "overlay", confidence: 0.55, passed: false },
          safe_action: { id: "safe_action", answer: "dismiss", confidence: 0.5, passed: false },
          requires_human_handoff: { id: "requires_human_handoff", answer: false, confidence: 0.6, passed: false },
        },
      };
    },
  };
  const lowRes = await adviseInterruptionClassificationWithDecision({
    deterministic: baseDet,
    signals: [],
    decisionEngine: lowConfEngine,
  });
  assert.equal(lowRes.advisory.status, "low_confidence");
  assert.equal(lowRes.advisory.applied, false);
  assert.equal(lowRes.classification.type, "unknown");
});

test("adviseFailureAttributionWithDecision short-circuits strong deterministic diagnosis and enriches unknown failures", async () => {
  let calls = 0;
  const mockEngine: DecisionEngineProvider = {
    providerName: "gemini-decision-engine",
    engineName: "gemini",
    model: "gemini-decision-1",
    async decide() {
      calls++;
      return {
        provider: "gemini-decision-engine",
        engine: "gemini",
        model: "gemini-decision-1",
        durationMs: 18,
        capturedAt: new Date().toISOString(),
        allPassed: true,
        failedIds: [],
        lowConfidenceIds: [],
        verdicts: {
          affected_layer: { id: "affected_layer", answer: "environment", confidence: 0.89, passed: true },
          root_cause_category: { id: "root_cause_category", answer: "infra_or_hid_flake", confidence: 0.91, passed: true },
          is_retryable: { id: "is_retryable", answer: true, confidence: 0.88, passed: true },
          needs_human_triage: { id: "needs_human_triage", answer: false, confidence: 0.85, passed: true },
          severity: { id: "severity", answer: 0.5, confidence: 0.82, passed: true },
        },
      };
    },
  };

  const strongPacket: DiagnosisPacket = {
    strongestSuspectLayer: "crash",
    strongestCausalSignal: "SIGSEGV",
    confidence: "strong",
    escalationThreshold: "if_symptom_repeats",
  };
  const strongResult = await adviseFailureAttributionWithDecision({
    outcome: makeOutcome(),
    attribution: makeFailureAttribution({ affectedLayer: "crash", mostLikelyCause: "Native crash" }),
    diagnosisPacket: strongPacket,
    decisionEngine: mockEngine,
  });
  assert.equal(calls, 0);
  assert.equal(strongResult.advisory.status, "deterministic_sufficient");

  const weakPacket: DiagnosisPacket = {
    strongestSuspectLayer: "unknown",
    strongestCausalSignal: "none",
    confidence: "weak",
    escalationThreshold: "if_symptom_repeats",
  };
  const enriched = await adviseFailureAttributionWithDecision({
    outcome: makeOutcome(),
    attribution: makeFailureAttribution(),
    diagnosisPacket: weakPacket,
    decisionEngine: mockEngine,
  });
  assert.equal(calls, 1);
  assert.equal(enriched.advisory.applied, true);
  assert.equal(enriched.advisory.status, "applied");
  assert.equal(enriched.advisory.rootCauseCategory, "infra_or_hid_flake");
  assert.equal(enriched.advisory.isRetryable, true);
  assert.equal(enriched.advisory.severityScore, 0.5);
  assert.equal(enriched.attribution.affectedLayer, "environment");
  assert.ok(enriched.attribution.recommendedRecovery?.includes("retry"));
});
