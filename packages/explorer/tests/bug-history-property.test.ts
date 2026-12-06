import assert from "node:assert/strict";
import test from "node:test";
import {
  assertProperty,
  genArray,
  genBool,
  genInt,
  genOneOf,
  genShuffled,
  genString,
} from "../../../tests/lib/property-test.mts";
import {
  createCircuitBreaker,
  isCircuitOpen,
  recordPageFailure,
  recordPageSuccess,
  resetCircuit,
  shouldSkipPage,
} from "../src/circuit-breaker.ts";
import { PageRegistry, hashVisibleTexts } from "../src/page-registry.ts";
import { evaluateElementRules, evaluatePageRules, evaluateSamplingRules } from "../src/rules/rule-evaluator.ts";
import type { ExplorerRuleRegistry } from "../src/rules/rule-registry.ts";
import type { ExplorerRule } from "../src/rules/rule-types.ts";
import { createStateGraph } from "../src/state-graph.ts";
import type { PageSnapshot, UiHierarchy } from "../src/types.ts";

function buildSyntheticSnapshot(id: string, texts: string[]): PageSnapshot {
  const uiTree: UiHierarchy = {
    className: "FrameLayout",
    clickable: false,
    enabled: true,
    scrollable: false,
    children: texts.map((t, idx) => ({
      className: "Button",
      text: t,
      resourceId: `id_${idx}`,
      clickable: true,
      enabled: true,
      scrollable: false,
    })),
  };
  return {
    screenId: id,
    screenTitle: `Screen ${id}`,
    uiTree,
    clickableElements: texts.map((t, idx) => ({
      label: t,
      selector: { text: t, resourceId: `id_${idx}` },
      elementType: "Button",
    })),
    screenshotPath: `tmp/${id}.png`,
    capturedAt: "2026-01-01T00:00:00.000Z",
    arrivedFrom: null,
    viaElement: null,
    depth: 1,
    loadTimeMs: 50,
    stabilityScore: 1,
  };
}

test("I-12 / 84ea152: circuit breaker threshold bounds and random action trace invariants", () => {
  assertProperty({
    name: "I-12 invalid thresholds clamp safely >= 1",
    runs: 100,
    gen: genOneOf([-10, -1, 0, Number.NaN, Number.POSITIVE_INFINITY, 0.5, 1, 2.9, 5]),
    predicate: (rawThreshold) => {
      const cb = createCircuitBreaker(rawThreshold);
      assert.ok(Number.isInteger(cb.threshold) && cb.threshold >= 1);
      assert.equal(shouldSkipPage(cb), false);
      assert.equal(isCircuitOpen(cb), false);
    },
  });

  assertProperty({
    name: "I-12 / 84ea152 random failure/success/reset traces preserve counter invariants",
    runs: 250,
    gen: (rng) => ({
      threshold: genInt(1, 5)(rng),
      ops: genArray(genOneOf(["fail", "success", "reset"] as const), { minLen: 1, maxLen: 25 })(rng),
    }),
    predicate: ({ threshold, ops }) => {
      const cb = createCircuitBreaker(threshold);
      for (const op of ops) {
        if (op === "fail") {
          const opened = recordPageFailure(cb);
          assert.equal(opened, cb.currentPageFailures >= cb.threshold);
        } else if (op === "success") {
          recordPageSuccess(cb);
          assert.equal(cb.currentPageFailures, 0);
          assert.equal(cb.consecutiveFailedPages, 0);
        } else {
          resetCircuit(cb);
          assert.equal(cb.currentPageFailures, 0);
          assert.equal(cb.consecutiveFailedPages, 0);
        }
        assert.equal(shouldSkipPage(cb), cb.currentPageFailures >= cb.threshold);
        assert.equal(isCircuitOpen(cb), cb.consecutiveFailedPages >= cb.threshold * 2);
      }
    },
  });
});

test("I-13: rule evaluator priority determinism, disabled exclusion, and invalid regex safety", () => {
  const rules: ExplorerRule[] = [
    {
      id: "disabled-high",
      category: "element-skip",
      action: "skip-element",
      reason: "disabled",
      source: "default",
      enabled: false,
      priority: 999,
      match: { elementLabel: "Settings" },
    },
    {
      id: "low-elem",
      category: "element-skip",
      action: "skip-element",
      reason: "low",
      source: "default",
      priority: 10,
      match: { elementLabel: "Settings" },
    },
    {
      id: "high-elem",
      category: "element-skip",
      action: "skip-element",
      reason: "high",
      source: "default",
      priority: 80,
      match: { elementLabel: "Settings" },
    },
    {
      id: "bad-regex-page",
      category: "page-skip",
      action: "skip-page",
      reason: "bad regex",
      source: "project-config",
      priority: 100,
      match: { screenTitlePattern: "[unclosed(" },
    },
    {
      id: "valid-sampling",
      category: "sampling",
      action: "sample-children",
      reason: "sample",
      source: "default",
      priority: 20,
      match: { screenTitle: "Fonts" },
    },
  ];

  assertProperty({
    name: "I-13 highest-priority enabled rule wins regardless of insertion order & invalid regex never throws",
    runs: 200,
    gen: genShuffled(rules),
    predicate: (shuffled) => {
      const registry: ExplorerRuleRegistry = { rules: shuffled, diagnostics: [] };
      const snap = buildSyntheticSnapshot("s1", ["Settings"]);
      snap.screenTitle = "Fonts";

      const elemMatch = evaluateElementRules(registry, {
        platform: "android-emulator",
        mode: "smoke",
        depth: 1,
        path: ["Root"],
        snapshot: snap,
        element: snap.clickableElements[0],
      });
      assert.equal(elemMatch.matched, true);
      assert.equal(elemMatch.ruleId, "high-elem");

      const pageMatch = evaluatePageRules(registry, {
        platform: "android-emulator",
        mode: "smoke",
        depth: 1,
        path: ["Root"],
        snapshot: snap,
      });
      assert.equal(pageMatch.matched, false);

      const sampleMatch = evaluateSamplingRules(registry, {
        platform: "android-emulator",
        mode: "smoke",
        depth: 1,
        path: ["Root"],
        snapshot: snap,
      });
      assert.equal(sampleMatch.matched, true);
      assert.equal(sampleMatch.ruleId, "valid-sampling");
    },
  });
});

test("I-14: PageRegistry hash permutation-invariance, index conservation, and StateGraph accounting", async () => {
  assertProperty({
    name: "I-14 hashVisibleTexts is permutation-invariant over visible text order",
    runs: 200,
    gen: (rng) => {
      const items = genArray(genString({ minLen: 1, maxLen: 10 }), { minLen: 1, maxLen: 12 })(rng);
      const shuffled = genShuffled(items)(rng);
      return { items, shuffled };
    },
    predicate: ({ items, shuffled }) => {
      const s1 = buildSyntheticSnapshot("p1", items);
      const s2 = buildSyntheticSnapshot("p2", shuffled);
      assert.equal(hashVisibleTexts(s1.uiTree), hashVisibleTexts(s2.uiTree));
    },
  });

  const pr = new PageRegistry();
  const s1 = buildSyntheticSnapshot("screen-a", ["Alpha", "Beta"]);
  const d1 = await pr.dedup(s1, ["Root", "A"]);
  assert.equal(d1.alreadyVisited, false);
  pr.register(d1, s1, ["Root", "A"]);
  assert.equal(pr.count, 1);
  assert.equal(pr.getEntries().length, 1);
  const entry1 = pr.getEntry("page-001");
  assert.ok(entry1);
  assert.equal(entry1.screenId, "screen-a");
  const d1Dup = await pr.dedup(s1, ["Root", "A"]);
  assert.equal(d1Dup.alreadyVisited, true);

  assertProperty({
    name: "I-14 StateGraph registerState idempotency and edge count conservation",
    runs: 200,
    gen: genArray(
      (rng) => ({
        committed: genBool()(rng),
        fromIdx: genInt(0, 3)(rng),
        toIdx: genInt(0, 3)(rng),
      }),
      { minLen: 1, maxLen: 20 },
    ),
    predicate: (transitions) => {
      const sg = createStateGraph();
      const snaps = [0, 1, 2, 3].map((i) => buildSyntheticSnapshot(`sg-${i}`, [`Btn ${i}`]));
      const nodes = snaps.map((s) => sg.registerState(s, `struct-${s.screenId}`));
      // Re-registering same state must be idempotent
      for (const s of snaps) {
        sg.registerState(s, `struct-${s.screenId}`);
      }
      let expectedCommitted = 0;
      let expectedRejected = 0;
      for (const tr of transitions) {
        sg.registerTransition({
          from: nodes[tr.fromIdx]!.id,
          to: nodes[tr.toIdx]!.id,
          kind: "forward",
          intentLabel: "tap",
          committed: tr.committed,
          attempts: 1,
        });
        if (tr.committed) expectedCommitted += 1;
        else expectedRejected += 1;
      }
      const summary = sg.getSummary();
      assert.equal(summary.nodeCount, 4);
      assert.equal(summary.edgeCount, expectedCommitted + expectedRejected);
      assert.equal(summary.committedEdgeCount, expectedCommitted);
      assert.equal(summary.rejectedEdgeCount, expectedRejected);
    },
  });
});
