/**
 * Tests for seeded subtree entry and container scoping.
 *
 * Covers CLI flag parsing, scoped UI subtree resolution, clickable-element
 * filtering, and the engine running seed steps before the root snapshot.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ToolResult } from "@mobile-e2e-mcp/contracts";
import { parseExploreFlags } from "../src/cli.js";
import { findClickableElements } from "../src/element-prioritizer.js";
import { explore } from "../src/engine.js";
import {
  executeSeedEntry,
  isElementWithinScopeBounds,
  resolveScopedUiSubtree,
} from "../src/seed-entry.js";
import type { ExplorerConfig, McpToolInterface, UiHierarchy } from "../src/types.js";

function okResult<T>(data: T): ToolResult<T> {
  return {
    status: "success",
    reasonCode: "OK",
    sessionId: "test-session",
    durationMs: 1,
    attempts: 1,
    artifacts: [],
    data,
    nextSuggestions: [],
  } as ToolResult<T>;
}

function failedResult<T>(reasonCode = "ACTION_FAILED"): ToolResult<T> {
  return {
    status: "failed",
    reasonCode,
    sessionId: "test-session",
    durationMs: 1,
    attempts: 1,
    artifacts: [],
    data: {} as T,
    nextSuggestions: [],
  } as ToolResult<T>;
}

function makeConfig(overrides: Partial<ExplorerConfig> = {}): ExplorerConfig {
  return {
    mode: "smoke",
    auth: { type: "skip-auth" },
    failureStrategy: "skip",
    maxDepth: 2,
    maxPages: 4,
    timeoutMs: 10_000,
    compareWith: null,
    platform: "android-emulator",
    destructiveActionPolicy: "skip",
    appId: "com.example.app",
    reportDir: "/tmp/explorer-seed-test",
    ...overrides,
  };
}

function makeScopedTree(): UiHierarchy {
  return {
    className: "Application",
    packageName: "com.example.app",
    clickable: false,
    enabled: true,
    scrollable: false,
    children: [
      {
        resourceId: "scope.container",
        className: "android.view.ViewGroup",
        clickable: false,
        enabled: true,
        scrollable: false,
        frame: { x: 0, y: 0, width: 200, height: 200 },
        children: [
          {
            resourceId: "inside.a",
            className: "android.widget.Button",
            contentDesc: "Inside",
            clickable: true,
            enabled: true,
            scrollable: false,
            frame: { x: 10, y: 10, width: 30, height: 30 },
            children: [],
          },
          {
            resourceId: "inside.far",
            className: "android.widget.Button",
            contentDesc: "Far inside",
            clickable: true,
            enabled: true,
            scrollable: false,
            frame: { x: 150, y: 150, width: 30, height: 30 },
            children: [],
          },
        ],
      },
      {
        resourceId: "outside.a",
        className: "android.widget.Button",
        contentDesc: "Outside",
        clickable: true,
        enabled: true,
        scrollable: false,
        frame: { x: 300, y: 300, width: 30, height: 30 },
        children: [],
      },
    ],
  };
}

function withDefaultMcp(
  overrides: Partial<McpToolInterface>,
): McpToolInterface {
  return {
    launchApp: async () => okResult({}),
    terminateApp: async () => okResult({}),
    waitForUiStable: async () => okResult({ stable: true }),
    inspectUi: async () => okResult({ content: makeScopedTree() }),
    tapElement: async () => okResult({ tapped: true }),
    navigateBack: async () => okResult({ navigated: true }),
    takeScreenshot: async () => okResult({ outputPath: "/tmp/mock.png" }),
    recoverToKnownState: async () => okResult({ recovered: true }),
    resetAppState: async () => okResult({ reset: true }),
    requestManualHandoff: async () => okResult({ handedOff: true }),
    getScreenSummary: async () =>
      okResult({
        title: "mock",
        screenId: "mock-screen",
        backAffordance: { hasBackAffordance: false },
      } as never),
    tap: async () => okResult({ tapped: true } as never),
    scrollOnly: async () => okResult({ swipesPerformed: 1 } as never),
    ...overrides,
  } as McpToolInterface;
}

describe("seed and scope CLI flags", () => {
  it("parses --seed-flow, --seed-url, repeatable --seed-tap-id and scoping flags", () => {
    const flags = parseExploreFlags([
      "--seed-flow", "flows/seed.yaml",
      "--seed-url", "sampleapp://seeded",
      "--seed-tap-id", "seed.a",
      "--seed-tap-id", "seed.b",
      "--scope-container-id", "scope.container",
      "--scope-bounds", "0,0,200,200",
    ]);
    assert.equal(flags.error, undefined);
    assert.equal(flags.seedFlow, "flows/seed.yaml");
    assert.equal(flags.seedUrl, "sampleapp://seeded");
    assert.deepEqual(flags.seedTapIds, ["seed.a", "seed.b"]);
    assert.equal(flags.scopeContainerId, "scope.container");
    assert.deepEqual(flags.scopeBounds, { x: 0, y: 0, width: 200, height: 200 });
  });

  it("rejects malformed --scope-bounds cleanly", () => {
    for (const raw of ["0,0,abc,200", "0,0,200", "0,0,0,200", "0,0,200,-5"]) {
      const flags = parseExploreFlags(["--scope-bounds", raw]);
      assert.ok(flags.error, `expected error for ${raw}`);
      assert.equal(flags.scopeBounds, undefined);
    }
  });
});

describe("scoped UI subtree resolution", () => {
  it("returns the matching container and its descendants", () => {
    const scoped = resolveScopedUiSubtree(makeScopedTree(), "scope.container");
    assert.ok(scoped);
    assert.equal(scoped.resourceId, "scope.container");
    assert.deepEqual(
      scoped.children?.map((child) => child.resourceId),
      ["inside.a", "inside.far"],
    );
  });

  it("returns null when the container is missing", () => {
    assert.equal(resolveScopedUiSubtree(makeScopedTree(), "missing"), null);
  });

  it("returns the original tree when no scope is set", () => {
    const tree = makeScopedTree();
    assert.equal(resolveScopedUiSubtree(tree), tree);
  });

  it("filters elements by frame center within scope bounds", () => {
    const tree = makeScopedTree();
    const inside = tree.children![0]!.children![0]!;
    const far = tree.children![0]!.children![1]!;
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    assert.equal(isElementWithinScopeBounds(inside, bounds), true);
    assert.equal(isElementWithinScopeBounds(far, bounds), false);
    assert.equal(isElementWithinScopeBounds(far), true);
    assert.equal(isElementWithinScopeBounds({ clickable: true, enabled: true, scrollable: false }, bounds), false);
  });
});

describe("findClickableElements scoping", () => {
  it("only returns elements inside the scoped container", () => {
    const targets = findClickableElements(makeScopedTree(), makeConfig({
      scopeContainerId: "scope.container",
    }));
    assert.deepEqual(
      targets.map((target) => target.selector.resourceId),
      ["inside.a", "inside.far"],
    );
  });

  it("returns [] when the scoped container does not exist", () => {
    const targets = findClickableElements(makeScopedTree(), makeConfig({
      scopeContainerId: "missing",
    }));
    assert.deepEqual(targets, []);
  });

  it("filters elements outside scope bounds", () => {
    const targets = findClickableElements(makeScopedTree(), makeConfig({
      scopeBounds: { x: 0, y: 0, width: 100, height: 100 },
    }));
    assert.deepEqual(
      targets.map((target) => target.selector.resourceId),
      ["inside.a"],
    );
  });
});

describe("executeSeedEntry", () => {
  it("runs the flow then tap ids, waiting for stable UI after each", async () => {
    const calls: string[] = [];
    const mcp = withDefaultMcp({
      runFlow: async (args) => {
        calls.push(`flow:${args.flowPath}:${args.appId}`);
        return okResult({});
      },
      tapElement: async (args) => {
        calls.push(`tap:${args.resourceId}`);
        return okResult({ tapped: true });
      },
      waitForUiStable: async () => {
        calls.push("stable");
        return okResult({ stable: true });
      },
    });
    const result = await executeSeedEntry(makeConfig({
      seedFlow: "flows/seed.yaml",
      seedTapIds: ["seed.a", "seed.b"],
    }), mcp);
    assert.deepEqual(result, { ok: true, stepsExecuted: 3 });
    assert.deepEqual(calls, [
      "flow:flows/seed.yaml:com.example.app",
      "stable",
      "tap:seed.a",
      "stable",
      "tap:seed.b",
      "stable",
    ]);
  });

  it("fails clearly when runFlow is unavailable", async () => {
    const result = await executeSeedEntry(makeConfig({ seedFlow: "flows/seed.yaml" }), withDefaultMcp({}));
    assert.deepEqual(result, {
      ok: false,
      reason: "MCP adapter does not support runFlow for seedFlow",
      failedStep: "seedFlow",
    });
  });
});

describe("explore engine seed execution", () => {
  it("runs seedUrl, seedFlow and seedTapIds before the root snapshot", async () => {
    const calls: string[] = [];
    const mcp = withDefaultMcp({
      launchApp: async (args) => {
        calls.push(`launch:${args.launchUrl ?? "none"}`);
        return okResult({});
      },
      waitForUiStable: async () => {
        calls.push("stable");
        return okResult({ stable: true });
      },
      runFlow: async (args) => {
        calls.push(`flow:${args.flowPath}`);
        return okResult({});
      },
      tapElement: async (args) => {
        calls.push(`tap:${args.resourceId}`);
        return okResult({ tapped: true });
      },
      inspectUi: async () => {
        calls.push("inspect");
        return okResult({ content: { ...makeScopedTree(), children: [] } });
      },
    });

    await explore(makeConfig({
      seedUrl: "sampleapp://seeded",
      seedFlow: "flows/seed.yaml",
      seedTapIds: ["seed.a"],
    }), mcp, { skipReport: true });

    assert.equal(calls[0], "launch:sampleapp://seeded");
    assert.ok(calls.indexOf("flow:flows/seed.yaml") < calls.indexOf("inspect"));
    assert.ok(calls.indexOf("tap:seed.a") < calls.indexOf("inspect"));
  });

  it("aborts cleanly and records a failure when a seed step fails", async () => {
    const mcp = withDefaultMcp({
      runFlow: async () => failedResult("FLOW_FAILED"),
    });
    const result = await explore(makeConfig({ seedFlow: "flows/seed.yaml" }), mcp, {
      skipReport: true,
    });

    assert.equal(result.aborted, true);
    assert.equal(result.abortReason, "seedFlow 'flows/seed.yaml' failed: FLOW_FAILED");
    const entries = result.failed.getEntries();
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.pageScreenId, "seed-entry");
    assert.equal(entries[0]?.elementLabel, "seedFlow");
    assert.equal(entries[0]?.failureType, "TAP_FAILED");
  });
});
