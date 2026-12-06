import assert from "node:assert/strict";
import test from "node:test";
import type { InspectUiNode, StateSummary } from "@mobile-e2e-mcp/contracts";
import {
  assertProperty,
  genArray,
  genBool,
  genInt,
  genOneOf,
  genString,
} from "../../../tests/lib/property-test.mts";
import { classifyInterruptionFromSignals } from "../src/interruption-classifier.ts";
import { detectInterruptionFromSummary } from "../src/interruption-detector.ts";
import { buildReplayPlanFromFlowYaml } from "../src/replay-step-planner.ts";
import {
  buildUiTargetResolution,
  computeSafeUiTargetPoint,
  extractIosEditableNodeValue,
  normalizeQueryUiSelector,
  parseAndroidUiHierarchyNodes,
  parseUiBounds,
  queryUiNodes,
} from "../src/ui-model.ts";

test("I-10: parseAndroidUiHierarchyNodes single-pass XML entity decoding never double-unescapes", () => {
  const tokenGen = genOneOf(["hello", "&amp;#10;", "&amp;#39;", "&amp;lt;", "&amp;quot;", "&lt;tag&gt;", "a &amp; b"] as const);
  assertProperty({
    name: "I-10 single-pass XML decoding",
    runs: 250,
    gen: genArray(tokenGen, { minLen: 1, maxLen: 6 }),
    predicate: (tokens) => {
      const encoded = tokens.join(" ");
      const xml = `<hierarchy><node index="0" text="${encoded}" clickable="true" enabled="true" bounds="[0,0][100,40]" /></hierarchy>`;
      const parsed = parseAndroidUiHierarchyNodes(xml);
      assert.equal(parsed.length, 1);
      const expected = encoded
        .replace(/&(quot|apos|lt|gt|amp|#10|#39);/g, (_, e: string) =>
          ({ quot: '"', apos: "'", lt: "<", gt: ">", amp: "&", "#10": "\n", "#39": "'" })[e] ?? `&${e};`,
        );
      assert.equal(parsed[0]?.text, expected);
      // Specifically, &amp;#10; must stay "&#10;" and never become "\n"
      if (encoded.includes("&amp;#10;")) {
        assert.ok(parsed[0]?.text?.includes("&#10;"));
      }
    },
  });
});

test("I-11: parseUiBounds geometry non-negativity, overlap bounds [0,1], and safe target point containment", () => {
  assertProperty({
    name: "I-11 valid bounds have non-negative dims and safe point inside bounds",
    runs: 250,
    gen: (rng) => {
      const x1 = genInt(-500, 1000)(rng);
      const y1 = genInt(-500, 1000)(rng);
      const w = genInt(0, 800)(rng);
      const h = genInt(0, 800)(rng);
      return { x1, y1, x2: x1 + w, y2: y1 + h };
    },
    predicate: ({ x1, y1, x2, y2 }) => {
      const parsed = parseUiBounds(`[${x1},${y1}][${x2},${y2}]`);
      assert.ok(parsed);
      assert.ok(parsed.width >= 0);
      assert.ok(parsed.height >= 0);
      const safe = computeSafeUiTargetPoint(parsed);
      assert.ok(safe.x >= parsed.left && safe.x <= parsed.right);
      assert.ok(safe.y >= parsed.top && safe.y <= parsed.bottom);
    },
  });

  assertProperty({
    name: "I-11 inverted bounds return undefined",
    runs: 200,
    gen: (rng) => {
      const x1 = genInt(0, 500)(rng);
      const y1 = genInt(0, 500)(rng);
      const dx = genInt(1, 200)(rng);
      const dy = genInt(1, 200)(rng);
      const invertX = genBool()(rng);
      return invertX
        ? `[${x1 + dx},${y1}][${x1},${y1 + dy}]`
        : `[${x1},${y1 + dy}][${x1 + dx},${y1}]`;
    },
    predicate: (raw) => {
      assert.equal(parseUiBounds(raw), undefined);
    },
  });

  assertProperty({
    name: "I-11 overlapPercentWithHigherRanked always lies in [0, 1]",
    runs: 200,
    gen: genArray((rng) => {
      const left = genInt(0, 800)(rng);
      const top = genInt(0, 1600)(rng);
      const width = genInt(10, 300)(rng);
      const height = genInt(10, 200)(rng);
      return `[${left},${top}][${left + width},${top + height}]`;
    }, { minLen: 2, maxLen: 8 }),
    predicate: (boundsList) => {
      const nodes: InspectUiNode[] = [
        { className: "FrameLayout", clickable: false, enabled: true, scrollable: false, bounds: "[0,0][1080,1920]" },
        ...boundsList.map((bounds, i) => ({
          text: "SharedTarget",
          resourceId: `id_${i}`,
          className: "Button",
          clickable: true,
          enabled: true,
          scrollable: false,
          bounds,
        })),
      ];
      const qr = queryUiNodes(nodes, { text: "SharedTarget" });
      for (const m of qr.matches) {
        if (m.overlapPercentWithHigherRanked !== undefined) {
          assert.ok(m.overlapPercentWithHigherRanked >= 0 && m.overlapPercentWithHigherRanked <= 1);
        }
      }
    },
  });
});

test("d4125ad / 4072e70 / 25f7230: off-screen, low-visibility, and disabled nodes never resolve as resolved", () => {
  assertProperty({
    name: "non-actionable targets never become resolved",
    runs: 200,
    gen: (rng) => ({
      mode: genOneOf(["off_screen", "low_vis", "disabled"] as const)(rng),
      offset: genInt(100, 1000)(rng),
    }),
    predicate: ({ mode, offset }) => {
      const viewportNode: InspectUiNode = {
        className: "Application",
        clickable: false,
        enabled: true,
        scrollable: false,
        bounds: "[0,0][400,800]",
      };
      const targetNode: InspectUiNode =
        mode === "off_screen"
          ? {
            text: "Target",
            resourceId: "target_id",
            className: "Button",
            clickable: true,
            enabled: true,
            scrollable: false,
            bounds: `[${400 + offset},100][${500 + offset},160]`,
          }
          : mode === "low_vis"
            ? {
              text: "Target",
              resourceId: "target_id",
              className: "Button",
              clickable: true,
              enabled: true,
              scrollable: false,
              // Only 10px out of 100px width inside viewport [0,0][400,800] => 10% < 25%
              bounds: "[390,100][490,160]",
            }
            : {
              text: "Target",
              resourceId: "target_id",
              className: "Button",
              clickable: true,
              enabled: false,
              scrollable: false,
              bounds: "[50,100][200,160]",
            };
      const qr = queryUiNodes([viewportNode, targetNode], { resourceId: "target_id" });
      const res = buildUiTargetResolution({ resourceId: "target_id" }, qr, "full");
      assert.notEqual(res.status, "resolved");
    },
  });
});

test("2f67648 / 005315b / 3e2d125: normalizeQueryUiSelector idempotence & exact resourceId dominance", () => {
  assertProperty({
    name: "normalizeQueryUiSelector is idempotent",
    runs: 200,
    gen: (rng) => ({
      resourceId: genBool()(rng) ? genString({ minLen: 0, maxLen: 10 })(rng) : undefined,
      text: genBool()(rng) ? genString({ minLen: 0, maxLen: 10 })(rng) : undefined,
      contentDesc: genBool()(rng) ? genString({ minLen: 0, maxLen: 10 })(rng) : undefined,
      className: genBool()(rng) ? "Button" : undefined,
      clickable: genBool()(rng) ? genBool()(rng) : undefined,
      limit: genOneOf([undefined, -1, 0, 1.9, 5, Number.NaN])(rng),
    }),
    predicate: (q) => {
      const once = normalizeQueryUiSelector(q);
      const twice = normalizeQueryUiSelector(once);
      assert.deepEqual(twice, once);
    },
  });

  assertProperty({
    name: "unique exact resourceId dominates substring sibling matches",
    runs: 200,
    gen: genString({ minLen: 3, maxLen: 10, alphabet: "abcdefghijklmnopqrstuvwxyz" }),
    predicate: (stem) => {
      const nodes: InspectUiNode[] = [
        { className: "Application", clickable: false, enabled: true, scrollable: false, bounds: "[0,0][400,800]" },
        { resourceId: `${stem}_secondary`, className: "Button", clickable: true, enabled: true, scrollable: false, bounds: "[20,40][200,90]" },
        { resourceId: stem, className: "Button", clickable: true, enabled: true, scrollable: false, bounds: "[20,120][200,170]" },
      ];
      const qr = queryUiNodes(nodes, { resourceId: stem });
      const res = buildUiTargetResolution({ resourceId: stem }, qr, "full");
      assert.equal(res.status, "resolved");
      assert.equal(res.matchedNode?.resourceId, stem);
    },
  });
});

test("7eeeac6: extractIosEditableNodeValue never leaks SecureTextField values", () => {
  assertProperty({
    name: "SecureTextField value is always redacted regardless of casing or text",
    runs: 200,
    gen: (rng) => ({
      className: genOneOf(["SecureTextField", "securetextfield", "SECURETEXTFIELD", "TextField", "TextView", "Button"] as const)(rng),
      text: genString({ minLen: 1, maxLen: 16 })(rng),
    }),
    predicate: ({ className, text }) => {
      const val = extractIosEditableNodeValue({
        className,
        text,
        clickable: true,
        enabled: true,
        scrollable: false,
      });
      if (className.toLowerCase() === "securetextfield" || className.toLowerCase() === "button") {
        assert.equal(val, undefined);
      } else {
        assert.equal(val, text);
      }
    },
  });
});

test("d8b238f: buildReplayPlanFromFlowYaml warns on coordinate taps and surfaces unsupported commands", () => {
  assertProperty({
    name: "coordinate taps warn and unsupported flow commands are never silently dropped",
    runs: 200,
    gen: (rng) => ({
      x: genInt(0, 2000)(rng),
      y: genInt(0, 3000)(rng),
      unknownCmd: genOneOf(["setLocation", "openLink", "extendedWaitUntil", "customUnknownCmd"] as const)(rng),
      cmdArg: genString({ minLen: 1, maxLen: 8, alphabet: "abcdefghijklmnopqrstuvwxyz0123456789" })(rng),
    }),
    predicate: ({ x, y, unknownCmd, cmdArg }) => {
      const yaml = [
        "appId: com.example.app",
        "---",
        "- launchApp:",
        "    appId: com.example.app",
        "- tapOn:",
        `    point: "${x},${y}"`,
        `- ${unknownCmd}:`,
        `    value: "${cmdArg}"`,
      ].join("\n");
      const plan = buildReplayPlanFromFlowYaml(yaml);
      assert.equal(plan.steps.length, 2);
      assert.equal(plan.steps[0]?.actionType, "launch_app");
      assert.equal(plan.steps[1]?.actionType, "tap");
      assert.ok(plan.steps[1]?.warnings.some((w) => w.toLowerCase().includes("coordinate")));
      assert.equal(plan.unsupportedCommands.length, 1);
      assert.equal(plan.unsupportedCommands[0]?.command, unknownCmd);
    },
  });
});

test("f9bb807: benign app text never triggers interruption false positives", () => {
  const benignWords = ["Spoken", "Bookmark", "Token", "Checkout", "Settings", "Explore", "Continue", "Profile", "Search"];
  assertProperty({
    name: "benign screens without interruption signals classify as unknown / non-interrupted",
    runs: 200,
    gen: genArray(genOneOf(benignWords), { minLen: 0, maxLen: 5 }),
    predicate: (topVisibleTexts) => {
      const stateSummary: StateSummary = {
        appPhase: "ready",
        readiness: "ready",
        blockingSignals: [],
        topVisibleTexts,
      };
      const detection = detectInterruptionFromSummary({
        platform: "ios",
        stateSummary,
        uiSummary: {
          totalNodes: 2,
          clickableNodes: 1,
          scrollableNodes: 0,
          textNodes: 1,
          sampleNodes: [
            { className: "View", text: topVisibleTexts[0] ?? "Home", clickable: false, enabled: true, scrollable: false },
          ],
        },
      });
      assert.equal(detection.detected, false);
      const classification = classifyInterruptionFromSignals([]);
      assert.equal(classification.type, "unknown");
      assert.equal(classification.confidence, 0);
    },
  });
});
