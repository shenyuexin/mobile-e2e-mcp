import assert from "node:assert/strict";
import test from "node:test";
import type {
  InspectUiNode,
  UiAuditContainmentRule,
  UiBounds,
} from "@mobile-e2e-mcp/contracts";
import {
  detectContainmentViolations,
  detectFloatingChromeOcclusions,
  detectHitTargetBites,
  detectTruncatedTextNodes,
  type IndexedInteractiveAuditItem,
} from "../src/ui-audit-geometry.ts";
import { auditUiNodes, buildUiAuditNextSuggestions } from "../src/ui-audit-model.ts";
import { auditUiSurfaceWithMaestroTool } from "../src/ui-audit-tool.ts";

function makeBounds(left: number, top: number, right: number, bottom: number): UiBounds {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    center: {
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    },
  };
}

function makeNode(partial: Partial<InspectUiNode> = {}): InspectUiNode {
  return {
    clickable: false,
    enabled: true,
    scrollable: false,
    depth: 1,
    ...partial,
  };
}

function toInteractiveItem(index: number, node: InspectUiNode): IndexedInteractiveAuditItem {
  const raw = node.bounds ?? "[0,0][0,0]";
  const match = raw.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  assert.ok(match, `unexpected bounds fixture: ${raw}`);
  const [, l, t, r, b] = match;
  return {
    index,
    node,
    bounds: makeBounds(Number(l), Number(t), Number(r), Number(b)),
  };
}

const EMPTY_ANCESTORS: Array<Set<number>> = [new Set(), new Set()];

test("detectHitTargetBites flags sibling controls closer than minCenterDistancePt", () => {
  const a = toInteractiveItem(
    0,
    makeNode({ className: "Button", resourceId: "sample.action.one", contentDesc: "One", bounds: "[100,100][140,140]" }),
  );
  const b = toInteractiveItem(
    1,
    makeNode({ className: "Button", resourceId: "sample.action.two", contentDesc: "Two", bounds: "[108,108][148,148]" }),
  );

  const findings = detectHitTargetBites([a, b], EMPTY_ANCESTORS, 20);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.a.resourceId, "sample.action.one");
  assert.equal(findings[0]?.b.resourceId, "sample.action.two");
  assert.equal(findings[0]?.minRequiredDistancePt, 20);
  assert.ok((findings[0]?.centerDistancePt ?? 0) < 20);
  assert.ok((findings[0]?.overlapRatio ?? 0) > 0);
});

test("detectHitTargetBites passes spaced controls and honors ancestor exclusion", () => {
  const a = toInteractiveItem(
    0,
    makeNode({ className: "Button", resourceId: "sample.action.one", bounds: "[100,100][140,140]" }),
  );
  const b = toInteractiveItem(
    1,
    makeNode({ className: "Button", resourceId: "sample.action.two", bounds: "[300,300][340,340]" }),
  );

  assert.equal(detectHitTargetBites([a, b], EMPTY_ANCESTORS, 20).length, 0);

  const ancestorWithChild = [new Set<number>(), new Set<number>([0])];
  assert.equal(detectHitTargetBites([a, b], ancestorWithChild, 20).length, 0);

  assert.equal(detectHitTargetBites([a, b], EMPTY_ANCESTORS, 0).length, 0);
});

test("detectFloatingChromeOcclusions finds floating chrome overlapping content controls", () => {
  const nodes: InspectUiNode[] = [
    makeNode({
      resourceId: "sample.chrome.floatingBar",
      className: "View",
      contentDesc: "Floating bar",
      depth: 0,
      bounds: "[80,300][320,360]",
    }),
    makeNode({
      resourceId: "sample.content.saveButton",
      className: "Button",
      contentDesc: "Save",
      depth: 2,
      bounds: "[100,320][180,360]",
    }),
  ];
  const content = toInteractiveItem(1, nodes[1]!);

  const findings = detectFloatingChromeOcclusions(
    nodes,
    [content],
    [new Set(), new Set()],
    ["sample.chrome.*"],
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.floating.resourceId, "sample.chrome.floatingBar");
  assert.equal(findings[0]?.occluded.resourceId, "sample.content.saveButton");
  assert.ok((findings[0]?.overlapRatio ?? 0) >= 0.05);

  assert.equal(detectFloatingChromeOcclusions(nodes, [content], [new Set(), new Set()], []).length, 0);
});

test("detectFloatingChromeOcclusions skips chrome that shares an ancestor with the target", () => {
  const nodes: InspectUiNode[] = [
    makeNode({ resourceId: "sample.chrome.bar", className: "View", bounds: "[80,300][320,360]", depth: 1 }),
    makeNode({ resourceId: "sample.content.button", className: "Button", bounds: "[100,320][180,360]", depth: 2 }),
  ];
  const content = toInteractiveItem(1, nodes[1]!);
  const ancestors = [new Set<number>(), new Set<number>([0])];

  assert.equal(detectFloatingChromeOcclusions(nodes, [content], ancestors, ["sample.chrome.bar"]).length, 0);
});

test("detectContainmentViolations flags a child escaping its container rule box", () => {
  const nodes: InspectUiNode[] = [
    makeNode({ resourceId: "sample.container.pane", className: "View", bounds: "[40,40][240,240]", depth: 0 }),
    makeNode({ resourceId: "sample.container.action", className: "Button", contentDesc: "Act", bounds: "[250,100][310,140]", depth: 1 }),
    makeNode({ resourceId: "sample.container.inside", className: "Button", contentDesc: "Inside", bounds: "[60,60][100,100]", depth: 1 }),
  ];
  const rule: UiAuditContainmentRule = {
    targetIdPrefix: "sample.container.",
    containerId: "sample.container.pane",
    tolerancePt: 2,
  };

  const findings = detectContainmentViolations(nodes, [rule]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.ruleContainerId, "sample.container.pane");
  assert.equal(findings[0]?.target.resourceId, "sample.container.action");
  assert.equal(findings[0]?.reason, "outside_bounds");
  assert.deepEqual(findings[0]?.containerBounds, makeBounds(40, 40, 240, 240));

  assert.equal(detectContainmentViolations(nodes, []).length, 0);
});

test("detectContainmentViolations reports a missing container", () => {
  const nodes: InspectUiNode[] = [
    makeNode({ resourceId: "sample.pane.action", className: "Button", bounds: "[60,60][100,100]", depth: 0 }),
  ];
  const findings = detectContainmentViolations(nodes, [
    { targetIdPrefix: "sample.pane.", containerId: "sample.pane.root" },
  ]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.reason, "container_missing");
});

test("detectTruncatedTextNodes flags ellipsis labels and clean labels pass", () => {
  const nodes: InspectUiNode[] = [
    makeNode({ className: "StaticText", contentDesc: "A very long label that was truncated…", bounds: "[20,20][180,44]", depth: 1 }),
    makeNode({ className: "Button", contentDesc: "Read more...", bounds: "[20,60][180,104]", depth: 1 }),
    makeNode({ className: "StaticText", contentDesc: "Short label", bounds: "[20,120][180,144]", depth: 1 }),
  ];
  const screen = makeBounds(0, 0, 400, 800);

  const findings = detectTruncatedTextNodes(nodes, screen);
  assert.equal(findings.length, 2);
  assert.deepEqual(
    findings.map((finding) => finding.reason).sort(),
    ["ellipsis_suffix", "ellipsis_suffix"],
  );
  assert.ok(findings.some((finding) => finding.label === "A very long label that was truncated…"));
  assert.ok(findings.some((finding) => finding.label === "Read more..."));
  assert.ok(!findings.some((finding) => finding.label === "Short label"));

  assert.equal(detectTruncatedTextNodes([nodes[2]!], screen).length, 0);
});

test("detectTruncatedTextNodes ignores offscreen and zero-size nodes", () => {
  const nodes: InspectUiNode[] = [
    makeNode({ className: "StaticText", contentDesc: "Offscreen…", bounds: "[900,900][1000,940]", depth: 1 }),
    makeNode({ className: "StaticText", contentDesc: "Empty…", bounds: "[20,20][20,40]", depth: 1 }),
  ];
  assert.equal(detectTruncatedTextNodes(nodes, makeBounds(0, 0, 400, 800)).length, 0);
});

test("auditUiNodes exposes all four Geometry 2.0 fields as structured data", () => {
  const nodes: InspectUiNode[] = [
    makeNode({ resourceId: "sample.pane.root", className: "View", bounds: "[0,0][400,800]", depth: 0 }),
    makeNode({ resourceId: "sample.pane.one", className: "Button", contentDesc: "One", bounds: "[100,100][140,140]", depth: 1 }),
    makeNode({ resourceId: "sample.pane.two", className: "Button", contentDesc: "Two", bounds: "[108,108][148,148]", depth: 1 }),
    makeNode({ resourceId: "sample.chrome.bar", className: "View", contentDesc: "Bar", bounds: "[80,300][320,360]", depth: 1 }),
    makeNode({ resourceId: "sample.floating.action", className: "Button", contentDesc: "Floating action", bounds: "[100,320][180,360]", depth: 1 }),
    makeNode({ resourceId: "sample.pane.outside", className: "Button", contentDesc: "Outside", bounds: "[420,400][480,440]", depth: 1 }),
    makeNode({ className: "StaticText", contentDesc: "Overflowing label…", bounds: "[20,500][180,524]", depth: 1 }),
  ];

  const report = auditUiNodes(nodes, {
    platform: "android",
    surfaceName: "geometry_2_surface",
    screenWidth: 400,
    screenHeight: 800,
    minCenterDistancePt: 20,
    floatingChromeIds: ["sample.chrome.*"],
    containmentRules: [{ targetIdPrefix: "sample.pane.", containerId: "sample.pane.root" }],
    checkTextTruncation: true,
  });

  assert.ok((report.hitTargetBites?.length ?? 0) > 0);
  assert.ok((report.floatingOcclusions?.length ?? 0) > 0);
  assert.ok((report.containmentViolations?.length ?? 0) > 0);
  assert.ok((report.truncatedTexts?.length ?? 0) > 0);

  assert.equal(report.issueCounts.hitTargetBites, report.hitTargetBites?.length);
  assert.equal(report.issueCounts.floatingOcclusions, report.floatingOcclusions?.length);
  assert.equal(report.issueCounts.containmentViolations, report.containmentViolations?.length);
  assert.equal(report.issueCounts.truncatedTexts, report.truncatedTexts?.length);
  assert.equal(
    report.issueCounts.total,
    report.issueCounts.edgeClipping +
      report.issueCounts.siblingOverlaps +
      report.issueCounts.smallTargets +
      report.issueCounts.missingA11yId +
      report.issueCounts.duplicateA11yIds +
      report.issueCounts.rawI18nKeys +
      report.issueCounts.zeroSize +
      (report.issueCounts.hitTargetBites ?? 0) +
      (report.issueCounts.floatingOcclusions ?? 0) +
      (report.issueCounts.containmentViolations ?? 0) +
      (report.issueCounts.truncatedTexts ?? 0),
  );

  const suggestions = buildUiAuditNextSuggestions(report);
  assert.ok(suggestions.some((item) => item.includes("hit-target bite")));
  assert.ok(suggestions.some((item) => item.includes("occlusion")));
  assert.ok(suggestions.some((item) => item.includes("out-of-bounds")));
  assert.ok(suggestions.some((item) => item.includes("truncated")));
});

test("auditUiSurfaceWithMaestroTool forwards Geometry 2.0 fields through inline nodes and dryRun", async () => {
  const geometryInput = {
    minCenterDistancePt: 20,
    floatingChromeIds: ["sample.chrome.*"],
    containmentRules: [{ targetIdPrefix: "sample.pane.", containerId: "sample.pane.root" }],
    checkTextTruncation: true,
  };
  const nodes: InspectUiNode[] = [
    makeNode({ resourceId: "sample.pane.root", className: "View", bounds: "[0,0][400,800]", depth: 0 }),
    makeNode({ resourceId: "sample.pane.one", className: "Button", contentDesc: "One", bounds: "[100,100][140,140]", depth: 1 }),
    makeNode({ resourceId: "sample.pane.two", className: "Button", contentDesc: "Two", bounds: "[108,108][148,148]", depth: 1 }),
    makeNode({ resourceId: "sample.chrome.bar", className: "View", contentDesc: "Bar", bounds: "[80,300][320,360]", depth: 1 }),
    makeNode({ resourceId: "sample.floating.action", className: "Button", contentDesc: "Floating action", bounds: "[100,320][180,360]", depth: 1 }),
    makeNode({ className: "StaticText", contentDesc: "Overflowing label…", bounds: "[20,500][180,524]", depth: 1 }),
  ];

  const inlineResult = await auditUiSurfaceWithMaestroTool({
    sessionId: "geometry-inline",
    platform: "android",
    surfaceName: "geometry_inline",
    nodes,
    screenWidth: 400,
    screenHeight: 800,
    ...geometryInput,
  });
  assert.equal(inlineResult.status, "success");
  assert.ok((inlineResult.data.hitTargetBites?.length ?? 0) > 0);
  assert.ok((inlineResult.data.floatingOcclusions?.length ?? 0) > 0);
  assert.ok((inlineResult.data.truncatedTexts?.length ?? 0) > 0);
  assert.equal(inlineResult.data.issueCounts.hitTargetBites, inlineResult.data.hitTargetBites?.length);
  assert.equal(inlineResult.data.issueCounts.floatingOcclusions, inlineResult.data.floatingOcclusions?.length);
  assert.equal(inlineResult.data.issueCounts.truncatedTexts, inlineResult.data.truncatedTexts?.length);
  assert.ok(inlineResult.nextSuggestions.some((item) => item.includes("hit-target bite")));

  const dryRunResult = await auditUiSurfaceWithMaestroTool({
    sessionId: "geometry-dry-run",
    platform: "ios",
    dryRun: true,
    ...geometryInput,
  });
  assert.equal(dryRunResult.status, "success");
  assert.equal(dryRunResult.data.dryRun, true);
  assert.deepEqual(dryRunResult.data.hitTargetBites, []);
  assert.deepEqual(dryRunResult.data.floatingOcclusions, []);
  assert.deepEqual(dryRunResult.data.containmentViolations, []);
  assert.deepEqual(dryRunResult.data.truncatedTexts, []);
  assert.equal(dryRunResult.data.issueCounts.hitTargetBites, 0);
  assert.equal(dryRunResult.data.issueCounts.floatingOcclusions, 0);
  assert.equal(dryRunResult.data.issueCounts.containmentViolations, 0);
  assert.equal(dryRunResult.data.issueCounts.truncatedTexts, 0);
});
