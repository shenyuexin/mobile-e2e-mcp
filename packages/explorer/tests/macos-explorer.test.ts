import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildDefaultConfig } from "../src/config.js";
import { findClickableElements } from "../src/element-prioritizer.js";
import { resolveExplorerPlatformHooks } from "../src/explorer-platform.js";
import type { InvokableServer } from "../src/mcp-adapter.js";
import { buildExplorerRuleRegistry } from "../src/rules/rule-registry.js";
import { evaluateElementRules } from "../src/rules/rule-evaluator.js";
import type { UiHierarchy } from "../src/types.js";
import { parseUiTreeFromInspectData } from "../src/ui-tree-parser.js";
import { runExplore } from "../src/runner.js";

function okResult(data: unknown = {}) {
  return {
    status: "success",
    reasonCode: "OK",
    sessionId: "macos-explorer",
    durationMs: 1,
    attempts: 1,
    artifacts: [],
    data,
    nextSuggestions: [],
  };
}

test("native macOS describe-ui JSON fields are not shadowed by empty AXLabel", () => {
  const tree = parseUiTreeFromInspectData(
    {
      content: [
        {
          className: "Window",
          title: "macOS E2E Fixture",
          AXLabel: "",
          identifier: "com.example.mac",
          bundleIdentifier: "com.example.mac",
          axPath: "w0",
          children: [
            {
              className: "Button",
              title: "Review Mode",
              AXLabel: "",
              identifier: "review-btn",
              AXUniqueId: "review-btn",
              axPath: "w0/review",
              value: "",
              clickable: true,
            },
          ],
        },
      ],
    },
    { fallbackToDataRoot: false },
  );
  assert.ok(tree);
  const window = tree.children?.[0];
  assert.equal(window?.text, "macOS E2E Fixture");
  assert.equal(window?.packageName, "com.example.mac");
  assert.equal(window?.axPath, "w0");
  const button = window?.children?.[0];
  assert.equal(button?.text, "Review Mode");
  assert.equal(button?.resourceId, "review-btn");
  assert.equal(button?.AXUniqueId, "review-btn");
  assert.equal(button?.contentDesc, "review-btn");
  assert.equal(button?.axPath, "w0/review");
});

test("macOS hooks strip menu bar nodes from parsed inspect data", () => {
  const hooks = resolveExplorerPlatformHooks("macos");
  const tree = hooks.parseInspectUi(
    {
      content: {
        className: "Application",
        children: [
          {
            className: "MenuBar",
            axPath: "menu",
            children: [
              { className: "MenuBarItem", axPath: "menu/quit", label: "Quit", clickable: true },
            ],
          },
          { className: "Window", title: "macOS E2E Fixture", axPath: "w0", children: [] },
        ],
      },
    },
    { fallbackToDataRoot: false },
  );
  assert.ok(tree);
  const labels: string[] = [];
  const visit = (node: UiHierarchy): void => {
    labels.push(node.label ?? node.text ?? node.className ?? "");
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  assert.equal(labels.some((label) => label === "Quit"), false);
  assert.equal(labels.some((label) => label === "MenuBar"), false);
  assert.equal(labels.includes("macOS E2E Fixture"), true);
});

test("default macOS rule skips window controls and Quit/Hide actions", () => {
  const rules = buildExplorerRuleRegistry(buildDefaultConfig({ platform: "macos" }));
  const evaluated = evaluateElementRules(rules, {
    path: [],
    depth: 0,
    mode: "smoke",
    platform: "macos",
    element: {
      label: "Quit SampleApp",
      selector: { text: "Quit SampleApp" },
      elementType: "MenuItem",
    },
  });
  assert.equal(evaluated.ruleId, "default.macos.window-controls.element-skip");
  assert.equal(evaluated.action, "skip-element");

  const mobile = evaluateElementRules(rules, {
    path: [],
    depth: 0,
    mode: "smoke",
    platform: "ios-simulator",
    element: {
      label: "Quit SampleApp",
      selector: { text: "Quit SampleApp" },
      elementType: "Button",
    },
  });
  assert.notEqual(mobile.ruleId, "default.macos.window-controls.element-skip");
});

test("findClickableElements keeps titled macOS buttons and drops AX chrome by role", () => {
  const tree = parseUiTreeFromInspectData(
    {
      content: [
        {
          className: "Window",
          title: "macOS E2E Fixture",
          identifier: "fixture-window",
          axPath: "w0",
          children: [
            {
              className: "Button",
              title: "Preferences",
              identifier: "",
              AXLabel: "",
              axPath: "w0/preferences",
              clickable: true,
            },
            {
              className: "WindowControl",
              AXLabel: "关闭按钮",
              identifier: "",
              axPath: "w0/close",
              clickable: true,
            },
            {
              className: "SortButton",
              title: "Field",
              identifier: "",
              AXLabel: "",
              axPath: "w0/sort",
              clickable: true,
            },
          ],
        },
      ],
    },
    { fallbackToDataRoot: false },
  );
  assert.ok(tree);
  const targets = findClickableElements(tree, buildDefaultConfig({ platform: "macos" }));
  assert.deepEqual(
    targets.map((target) => target.label),
    ["Preferences"],
  );
  assert.equal(targets[0].elementType, "Button");
});

test("runExplore traverses a multi-stage macOS fixture and terminates cleanly", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-macos-explorer-"));
  let stage: "ready" | "review" = "ready";
  let terminateCalls = 0;
  const tapped: string[] = [];

  const tree = () => ({
    className: "Application",
    accessibilityLabel: "com.example.mac",
    bundleIdentifier: "com.example.mac",
    clickable: false,
    enabled: true,
    scrollable: false,
    children: [
      {
        className: "MenuBar",
        axPath: "menu",
        clickable: false,
        enabled: true,
        scrollable: false,
        children: [
          { className: "MenuBarItem", axPath: "menu/quit", label: "Quit SampleApp", clickable: true, enabled: true, scrollable: false },
        ],
      },
      {
        className: "Window",
        title: "macOS E2E Fixture",
        axPath: "w0",
        clickable: false,
        enabled: true,
        scrollable: false,
        children: [
          {
            className: "StaticText",
            AXUniqueId: "stage-label",
            AXLabel: stage === "ready" ? "READY" : "REVIEW_STAGE_ACTIVE",
            clickable: false,
            enabled: true,
            scrollable: false,
          },
          {
            className: "Button",
            AXUniqueId: "review-btn",
            identifier: "review-btn",
            AXLabel: "Review Mode",
            clickable: true,
            enabled: true,
            scrollable: false,
          },
          ...(stage === "review"
            ? [{
                className: "Button",
                AXUniqueId: "back-btn",
                identifier: "back-btn",
                AXLabel: "Back",
                clickable: true,
                enabled: true,
                scrollable: false,
              }]
            : []),
        ],
      },
    ],
  });

  const server: InvokableServer = {
    invoke: async (toolName: string, input: unknown) => {
      const raw = JSON.stringify(input ?? {});
      if (toolName === "inspect_ui") return okResult({ content: tree() });
      if (toolName === "tap_element") {
        tapped.push(raw);
        if (raw.includes("review-btn")) stage = "review";
        if (raw.includes("back-btn")) stage = "ready";
        return okResult({ stateChanged: true });
      }
      if (toolName === "terminate_app") terminateCalls += 1;
      if (toolName === "take_screenshot") return okResult({ path: path.join(dir, "shot.png") });
      return okResult();
    },
  };

  try {
    const result = await runExplore(server, {
      appId: "com.example.mac",
      platform: "macos",
      appBundlePath: "/tmp/MacosFixtureApp.app",
      mode: "smoke",
      auth: { type: "already-logged-in" },
      reportDir: path.join(dir, "explore"),
      skipInterview: true,
      maxDepth: 2,
      maxPages: 4,
      timeoutMs: 15_000,
      quiet: true,
    });
    assert.equal(result.success, true, `runExplore failed: ${result.error}`);
    assert.ok(result.visitedPages >= 2, `expected >=2 pages, got ${result.visitedPages}`);
    assert.equal(result.failedCount, 0);
    assert.ok(tapped.some((call) => call.includes("review-btn")), "review button was not tapped");
    assert.equal(tapped.some((call) => call.includes("menu/quit")), false, "menu bar must never be tapped");
    assert.ok(terminateCalls > 0, "macOS app should be terminated during cleanup");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
