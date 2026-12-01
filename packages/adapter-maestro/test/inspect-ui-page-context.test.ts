import assert from "node:assert/strict";
import test from "node:test";
import { REASON_CODES } from "@mobile-e2e-mcp/contracts";
import { inspectUiWithMaestroTool } from "../src/ui-inspection-tools.ts";
import { filterCompactInspectNodes } from "../src/ui-model.ts";

test("inspectUiWithMaestroTool exposes pageContext when summary is available", async () => {
  const result = await inspectUiWithMaestroTool(
    {
      sessionId: "inspect-ui-page-context",
      platform: "android",
      dryRun: false,
    },
    {
      loadHarnessSelection: async () => ({ deviceId: "android-emulator-1" }),
      captureAndroidUiSnapshot: async () => ({
        absoluteOutputPath: "/tmp/inspect-ui-page-context.xml",
        relativeOutputPath: "output/evidence/ui-dumps/inspect-ui-page-context.xml",
        readCommand: ["fixture", "read"],
        dumpCommand: ["fixture", "dump"],
        readExecution: { exitCode: 0, stdout: "<hierarchy />", stderr: "" },
      }),
      parseInspectUiSummary: () => ({
        totalNodes: 4,
        clickableNodes: 2,
        scrollableNodes: 0,
        nodesWithText: 2,
        nodesWithContentDesc: 0,
        sampleNodes: [
          { clickable: false, enabled: true, scrollable: false, text: "Allow", className: "Dialog", packageName: "com.example.app" },
        ],
      }),
    },
  );

  assert.equal(result.status, "success");
  assert.equal(result.reasonCode, REASON_CODES.ok);
  assert.equal(result.data.pageContext?.type, "app_dialog");
  assert.equal(result.data.pageContext?.platform, "android");
});

test("inspectUiWithMaestroTool supports compact filtered output without altering default mode", async () => {
  const iosNodesPayload = JSON.stringify([
    {
      type: "Application",
      identifier: "app.root",
      label: "Root",
      frame: { x: 0, y: 0, width: 390, height: 844 },
      children: [
        {
          type: "StaticText",
          identifier: "reader.title",
          label: "Document Title",
          frame: { x: 16, y: 80, width: 200, height: 24 },
        },
        {
          type: "Button",
          identifier: "reader.toolbar.save",
          label: "Save",
          frame: { x: 300, y: 80, width: 60, height: 36 },
        },
        {
          type: "Button",
          identifier: "other.dismiss",
          label: "Dismiss",
          frame: { x: 16, y: 80, width: 60, height: 36 },
        },
      ],
    },
  ]);

  const compactResult = await inspectUiWithMaestroTool(
    {
      sessionId: "compact-ios",
      platform: "ios",
      compact: true,
      interactiveOnly: true,
      idPrefix: "reader.",
      maxNodes: 5,
    },
    {
      loadHarnessSelection: async () => ({ deviceId: "IOS-SIM-1" }),
      captureIosUiSnapshot: async () => ({
        execution: { exitCode: 0, stdout: iosNodesPayload, stderr: "" },
        command: ["axe", "describe-ui"],
        relativeOutputPath: "artifacts/ui.json",
        absoluteOutputPath: "/tmp/ui.json",
      }),
    },
  );

  assert.equal(compactResult.status, "success");
  assert.equal(compactResult.data.content, undefined);
  assert.equal(compactResult.data.totalNodeCount, 4);
  assert.equal(compactResult.data.returnedNodeCount, 1);
  assert.deepEqual(compactResult.data.compactNodes?.map((n) => n.id), ["reader.toolbar.save"]);

  const capped = filterCompactInspectNodes(
    [
      { resourceId: "a.1", className: "Button", text: "A", clickable: true, enabled: true, scrollable: false },
      { resourceId: "a.2", className: "StaticText", text: "B", clickable: false, enabled: true, scrollable: false },
      { resourceId: "a.3", className: "Button", text: "C", clickable: true, enabled: true, scrollable: false },
    ],
    { interactiveOnly: true, maxNodes: 1 },
  );
  assert.equal(capped.length, 1);
  assert.equal(capped[0]?.id, "a.1");
});
