import assert from "node:assert/strict";
import test from "node:test";
import type { DecisionEngineProvider } from "@mobile-e2e-mcp/core";
import {
  adviseExplorerElementsWithDecision,
  adviseExplorerPageWithDecision,
  type ClickableTarget,
  type ExplorerConfig,
  type PageSnapshot,
} from "../src/index.ts";

function makeConfig(overrides: Partial<ExplorerConfig> = {}): ExplorerConfig {
  return {
    mode: "smoke",
    auth: { type: "already-logged-in" },
    failureStrategy: "skip",
    maxDepth: 4,
    maxPages: 20,
    timeoutMs: 60_000,
    compareWith: null,
    platform: "ios-simulator",
    destructiveActionPolicy: "skip",
    appId: "com.example.app",
    reportDir: "/tmp/m2e-explorer-test",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    screenId: "scr-home",
    screenTitle: "Home",
    uiTree: { text: "Home", clickable: false, enabled: true, scrollable: false, children: [] },
    clickableElements: [],
    screenshotPath: "/tmp/screen.png",
    capturedAt: new Date().toISOString(),
    arrivedFrom: null,
    viaElement: null,
    depth: 1,
    loadTimeMs: 50,
    stabilityScore: 1,
    ...overrides,
  };
}

function makeElement(label: string, resourceId?: string): ClickableTarget {
  return {
    label,
    elementType: "Button",
    selector: { text: label, ...(resourceId ? { resourceId } : {}) },
  };
}

test("Explorer decision advisors are opt-in no-ops when disabled or unconfigured", async () => {
  const config = makeConfig(); // decision undefined
  const snapshot = makeSnapshot();
  const baseAction = { type: "dfs" as const, reason: "heuristic dfs" };

  const pageDisabled = await adviseExplorerPageWithDecision({
    snapshot,
    config,
    path: [],
    currentAction: baseAction,
    resolveOptions: { loadEnvFiles: false, env: {} },
  });
  assert.equal(pageDisabled.advisory.status, "disabled");
  assert.equal(pageDisabled.action, baseAction);

  const elements = [makeElement("Settings"), makeElement("Erase All")];
  const elemDisabled = await adviseExplorerElementsWithDecision({
    snapshot,
    elements,
    config,
    path: [],
    resolveOptions: { loadEnvFiles: false, env: {} },
  });
  assert.equal(elemDisabled.advisory.status, "disabled");
  assert.deepEqual(elemDisabled.elements, elements);

  const enabledConfig = makeConfig({ decision: { enabled: true } });
  const elemUnconfigured = await adviseExplorerElementsWithDecision({
    snapshot,
    elements,
    config: enabledConfig,
    path: [],
    resolveOptions: { loadEnvFiles: false, env: {} },
  });
  assert.equal(elemUnconfigured.advisory.status, "not_configured");
  assert.deepEqual(elemUnconfigured.elements, elements);
});

test("adviseExplorerPageWithDecision respects deterministic gates without calling DecisionEngine", async () => {
  let calls = 0;
  const mockEngine: DecisionEngineProvider = {
    providerName: "mock",
    engineName: "mock",
    model: "mock-1",
    async decide() {
      calls++;
      throw new Error("should not run on deterministic page");
    },
  };

  const config = makeConfig({ decision: { enabled: true } });
  const detSnapshot = makeSnapshot({
    pageContext: {
      type: "normal_page",
      platform: "ios-simulator",
      detectionSource: "deterministic",
      confidence: 0.95,
    },
  });

  const detRes = await adviseExplorerPageWithDecision({
    snapshot: detSnapshot,
    config,
    path: [],
    currentAction: { type: "dfs", reason: "normal_page" },
    decisionEngine: mockEngine,
  });
  assert.equal(calls, 0);
  assert.equal(detRes.advisory.status, "deterministic_sufficient");

  const alreadyGated = await adviseExplorerPageWithDecision({
    snapshot: makeSnapshot(),
    config,
    path: [],
    currentAction: { type: "gated", reason: "rule matched", ruleFamily: "auth-boundary" },
    decisionEngine: mockEngine,
  });
  assert.equal(calls, 0);
  assert.equal(alreadyGated.advisory.status, "deterministic_sufficient");
});

test("adviseExplorerPageWithDecision gates risky heuristic screens when confident and ignores low-confidence results", async () => {
  const highConfEngine: DecisionEngineProvider = {
    providerName: "gemini-decision-engine",
    engineName: "gemini",
    model: "gemini-decision-1",
    async decide() {
      return {
        provider: "gemini-decision-engine",
        engine: "gemini",
        model: "gemini-decision-1",
        durationMs: 14,
        capturedAt: new Date().toISOString(),
        allPassed: true,
        failedIds: [],
        lowConfidenceIds: [],
        verdicts: {
          page_category: { id: "page_category", answer: "paywall_or_purchase", confidence: 0.94, passed: true },
          should_gate_dfs: { id: "should_gate_dfs", answer: true, confidence: 0.95, passed: true },
        },
      };
    },
  };

  const baseAction = { type: "dfs" as const, reason: "heuristic" };
  const gated = await adviseExplorerPageWithDecision({
    snapshot: makeSnapshot({ screenTitle: "Upgrade Pro" }),
    config: makeConfig({ decision: { enabled: true } }),
    path: ["Settings"],
    currentAction: baseAction,
    decisionEngine: highConfEngine,
  });
  assert.equal(gated.advisory.applied, true);
  assert.equal(gated.action.type, "gated");
  assert.equal(gated.action.ruleFamily, "decision_paywall_or_purchase");

  const lowConfEngine: DecisionEngineProvider = {
    providerName: "mock",
    engineName: "mock",
    model: "mock-1",
    async decide() {
      return {
        provider: "mock",
        engine: "mock",
        model: "mock-1",
        durationMs: 8,
        capturedAt: new Date().toISOString(),
        allPassed: false,
        failedIds: ["page_category", "should_gate_dfs"],
        lowConfidenceIds: ["page_category", "should_gate_dfs"],
        verdicts: {
          page_category: { id: "page_category", answer: "paywall_or_purchase", confidence: 0.4, passed: false },
          should_gate_dfs: { id: "should_gate_dfs", answer: true, confidence: 0.45, passed: false },
        },
      };
    },
  };
  const preserved = await adviseExplorerPageWithDecision({
    snapshot: makeSnapshot({ screenTitle: "Notes" }),
    config: makeConfig({ decision: { enabled: true } }),
    path: [],
    currentAction: baseAction,
    decisionEngine: lowConfEngine,
  });
  assert.equal(preserved.advisory.applied, false);
  assert.equal(preserved.advisory.status, "low_confidence");
  assert.equal(preserved.action.type, "dfs");
});

test("adviseExplorerElementsWithDecision runs single-pass batch risk-gating and priority reordering", async () => {
  let decideCalls = 0;
  let capturedQuestionCount = 0;

  const batchEngine: DecisionEngineProvider = {
    providerName: "gemini-decision-engine",
    engineName: "gemini",
    model: "gemini-decision-1",
    async decide(req) {
      decideCalls++;
      capturedQuestionCount = req.questions.length;
      return {
        provider: "gemini-decision-engine",
        engine: "gemini",
        model: "gemini-decision-1",
        durationMs: 22,
        capturedAt: new Date().toISOString(),
        allPassed: true,
        failedIds: [],
        lowConfidenceIds: [],
        verdicts: {
          // 0: Remove Account -> destructive (confident)
          el_0_destructive: { id: "el_0_destructive", answer: true, confidence: 0.96, passed: true },
          el_0_auth_or_paywall: { id: "el_0_auth_or_paywall", answer: false, confidence: 0.9, passed: true },
          el_0_value: { id: "el_0_value", answer: 0.1, confidence: 0.9, passed: true },
          // 1: About -> safe, low value
          el_1_destructive: { id: "el_1_destructive", answer: false, confidence: 0.94, passed: true },
          el_1_auth_or_paywall: { id: "el_1_auth_or_paywall", answer: false, confidence: 0.93, passed: true },
          el_1_value: { id: "el_1_value", answer: 0.25, confidence: 0.91, passed: true },
          // 2: Upgrade Plan -> auth/paywall boundary (confident)
          el_2_destructive: { id: "el_2_destructive", answer: false, confidence: 0.9, passed: true },
          el_2_auth_or_paywall: { id: "el_2_auth_or_paywall", answer: true, confidence: 0.95, passed: true },
          el_2_value: { id: "el_2_value", answer: 0.3, confidence: 0.9, passed: true },
          // 3: Canvas Workspace -> safe, highest value -> should sort before About!
          el_3_destructive: { id: "el_3_destructive", answer: false, confidence: 0.97, passed: true },
          el_3_auth_or_paywall: { id: "el_3_auth_or_paywall", answer: false, confidence: 0.96, passed: true },
          el_3_value: { id: "el_3_value", answer: 0.95, confidence: 0.94, passed: true },
        },
      };
    },
  };

  const candidates = [
    makeElement("Close Account Forever"),
    makeElement("About"),
    makeElement("Go Pro"),
    makeElement("Open Canvas"),
  ];

  const result = await adviseExplorerElementsWithDecision({
    snapshot: makeSnapshot({ screenTitle: "Menu" }),
    elements: candidates,
    config: makeConfig({ decision: { enabled: true } }),
    path: ["Menu"],
    decisionEngine: batchEngine,
  });

  assert.equal(decideCalls, 1, "Must evaluate all candidates in ONE forward pass");
  assert.equal(capturedQuestionCount, 12);
  assert.equal(result.advisory.applied, true);
  assert.deepEqual(
    result.elements.map((e) => e.label),
    ["Open Canvas", "About"],
  );
  assert.equal(result.gatedRuleDecisions.length, 2);
  assert.equal(result.gatedRuleDecisions[0]?.ruleId, "decision-destructive-guard");
  assert.equal(result.gatedRuleDecisions[0]?.source, "decision-engine");
  assert.equal(result.gatedRuleDecisions[1]?.ruleId, "decision-auth-paywall-guard");
});

test("adviseExplorerElementsWithDecision degrades cleanly on errors, low-confidence verdicts, and tail overflow", async () => {
  const candidates = [
    makeElement("Alpha"),
    makeElement("Beta"),
    makeElement("GammaOverflow"),
  ];

  // (a) Provider error preserves candidates unchanged
  const errorRes = await adviseExplorerElementsWithDecision({
    snapshot: makeSnapshot({ screenTitle: "List" }),
    elements: candidates,
    config: makeConfig({ decision: { enabled: true } }),
    path: [],
    decisionEngine: {
      providerName: "err",
      engineName: "mock",
      model: "mock-1",
      async decide() {
        throw new Error("timeout");
      },
    },
  });
  assert.equal(errorRes.advisory.status, "error");
  assert.equal(errorRes.advisory.applied, false);
  assert.deepEqual(errorRes.elements, candidates);
  assert.deepEqual(errorRes.gatedRuleDecisions, []);

  // (b) Low-confidence destructive/auth flags do not block, and (c) tail > maxElementsPerBatch stays intact
  const lowConfAndTailRes = await adviseExplorerElementsWithDecision({
    snapshot: makeSnapshot({ screenTitle: "List" }),
    elements: candidates,
    config: makeConfig({ decision: { enabled: true, maxElementsPerBatch: 2 } }),
    path: [],
    decisionEngine: {
      providerName: "mock",
      engineName: "mock",
      model: "mock-1",
      async decide(req) {
        // Only Alpha & Beta (6 questions) should be evaluated; GammaOverflow is tail.
        assert.equal(req.questions.length, 6);
        return {
          provider: "mock",
          engine: "mock",
          model: "mock-1",
          durationMs: 10,
          capturedAt: new Date().toISOString(),
          allPassed: false,
          failedIds: ["el_0_destructive"],
          lowConfidenceIds: ["el_0_destructive"],
          verdicts: {
            el_0_destructive: { id: "el_0_destructive", answer: true, confidence: 0.42, passed: false },
            el_0_auth_or_paywall: { id: "el_0_auth_or_paywall", answer: false, confidence: 0.92, passed: true },
            el_0_value: { id: "el_0_value", answer: 0.25, confidence: 0.91, passed: true },
            el_1_destructive: { id: "el_1_destructive", answer: false, confidence: 0.95, passed: true },
            el_1_auth_or_paywall: { id: "el_1_auth_or_paywall", answer: false, confidence: 0.94, passed: true },
            el_1_value: { id: "el_1_value", answer: 0.9, confidence: 0.93, passed: true },
          },
        };
      },
    },
  });
  assert.equal(lowConfAndTailRes.advisory.applied, true);
  assert.deepEqual(lowConfAndTailRes.gatedRuleDecisions, []);
  assert.deepEqual(
    lowConfAndTailRes.elements.map((e) => e.label),
    ["Beta", "Alpha", "GammaOverflow"],
  );
});
