#!/usr/bin/env tsx
import { performance } from "node:perf_hooks";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAccessProfile } from "../packages/core/src/policy-engine.ts";
import { parseHarnessConfig } from "../packages/adapter-maestro/src/harness-config.ts";
import {
  buildUiTargetResolution,
  parseAndroidUiHierarchyNodes,
  queryUiNodes,
} from "../packages/adapter-maestro/src/ui-model.ts";
import { PageRegistry } from "../packages/explorer/src/page-registry.ts";
import { buildExplorerRuleRegistry } from "../packages/explorer/src/rules/rule-registry.ts";
import {
  evaluateElementRules,
  evaluatePageRules,
} from "../packages/explorer/src/rules/rule-evaluator.ts";
import type {
  ExplorerConfig,
  PageSnapshot,
  UiHierarchy,
} from "../packages/explorer/src/types.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function buildAndroidXml(nodeCount: number): string {
  const nodes: string[] = [];
  for (let i = 0; i < nodeCount; i += 1) {
    const left = (i % 4) * 260;
    const top = Math.floor(i / 4) * 60;
    const right = left + 240;
    const bottom = top + 50;
    const clickable = i % 3 === 0 ? "true" : "false";
    nodes.push(
      `<node index="${i}" text="Action Item &amp; Label #${i % 25}" resource-id="com.example.app:id/item_${i % 20}" class="android.widget.Button" content-desc="Desc &quot;${i}&quot;" clickable="${clickable}" enabled="true" bounds="[${left},${top}][${right},${bottom}]" />`,
    );
  }
  return `<hierarchy rotation="0">${nodes.join("")}</hierarchy>`;
}

function buildUiTree(index: number): UiHierarchy {
  const children: UiHierarchy[] = [];
  for (let i = 0; i < 40; i += 1) {
    children.push({
      className: i % 2 === 0 ? "android.widget.Button" : "android.widget.TextView",
      text: `Page ${index} Item ${i}`,
      resourceId: `com.example:id/btn_${i}`,
      clickable: i % 2 === 0,
      enabled: true,
      scrollable: false,
    });
  }
  return {
    className: "android.widget.FrameLayout",
    clickable: false,
    enabled: true,
    scrollable: false,
    children,
  };
}

function buildPageSnapshot(index: number): PageSnapshot {
  const uiTree = buildUiTree(index);
  return {
    screenId: `screen-${index}`,
    screenTitle: `Settings Page ${index}`,
    uiTree,
    clickableElements: Array.from({ length: 20 }, (_, j) => ({
      label: j % 5 === 0 ? "Privacy" : `Open section ${j}`,
      selector: { text: `Open section ${j}`, resourceId: `com.example:id/item_${j}` },
      elementType: "Button",
    })),
    screenshotPath: `tmp/screen-${index}.png`,
    capturedAt: "2026-01-01T00:00:00.000Z",
    arrivedFrom: index === 0 ? null : `screen-${index - 1}`,
    viaElement: index === 0 ? null : `Open section ${index}`,
    depth: index % 5,
    loadTimeMs: 120,
    stabilityScore: 1,
    appId: "com.android.settings",
  };
}

async function bench(
  name: string,
  iterations: number,
  fn: () => void | Promise<void>,
): Promise<{ name: string; totalMs: number; opsPerSec: number }> {
  // Warmup
  for (let i = 0; i < Math.min(10, iterations); i += 1) {
    await fn();
  }
  const t0 = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    await fn();
  }
  const totalMs = performance.now() - t0;
  const opsPerSec = (iterations / totalMs) * 1000;
  return { name, totalMs, opsPerSec };
}

async function main(): Promise<void> {
  const xml250 = buildAndroidXml(250);
  const nodes250 = parseAndroidUiHierarchyNodes(xml250);

  const explorerConfig: ExplorerConfig = {
    mode: "smoke",
    auth: { type: "skip-auth" },
    failureStrategy: "skip",
    maxDepth: 5,
    maxPages: 50,
    timeoutMs: 60_000,
    compareWith: null,
    platform: "android-emulator",
    destructiveActionPolicy: "skip",
    appId: "com.android.settings",
    reportDir: "output/bench",
  };
  const registry = buildExplorerRuleRegistry(explorerConfig);
  const snapshots = Array.from({ length: 100 }, (_, i) => buildPageSnapshot(i));

  const results = [
    await bench("parseAndroidUiHierarchyNodes (250 nodes)", 300, () => {
      parseAndroidUiHierarchyNodes(xml250);
    }),
    await bench("queryUiNodes + buildUiTargetResolution (250 nodes)", 300, () => {
      const qr = queryUiNodes(nodes250, { text: "Action Item & Label #5" });
      buildUiTargetResolution({ text: "Action Item & Label #5" }, qr, "full");
    }),
    await bench("loadAccessProfile (200 reads)", 200, async () => {
      await loadAccessProfile(repoRoot, "interactive");
    }),
    await bench("parseHarnessConfig (200 reads)", 200, async () => {
      await parseHarnessConfig(repoRoot, "configs/harness/sample-harness.yaml");
    }),
    await bench("evaluatePageRules + evaluateElementRules (250 elems x 20)", 20, () => {
      const snap = snapshots[0];
      evaluatePageRules(registry, {
        platform: "android-emulator",
        mode: "smoke",
        depth: 1,
        path: ["Root"],
        snapshot: snap,
      });
      for (let i = 0; i < 250; i += 1) {
        evaluateElementRules(registry, {
          platform: "android-emulator",
          mode: "smoke",
          depth: 1,
          path: ["Root"],
          snapshot: snap,
          element: snap.clickableElements[i % snap.clickableElements.length],
        });
      }
    }),
    await bench("PageRegistry dedup + register + getEntry (100 pages)", 15, async () => {
      const pr = new PageRegistry();
      for (let i = 0; i < snapshots.length; i += 1) {
        const snap = snapshots[i];
        const pathSegs = ["Root", `p-${i}`];
        const res = await pr.dedup(snap, pathSegs);
        pr.register(res, snap, pathSegs);
      }
      for (let i = 1; i <= snapshots.length; i += 1) {
        pr.getEntry(`page-${String(i).padStart(3, "0")}`);
      }
    }),
  ];

  for (const r of results) {
    console.log(
      `${r.name.padEnd(55)} | ${r.totalMs.toFixed(1).padStart(8)} ms | ${r.opsPerSec.toFixed(1).padStart(9)} ops/s`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
