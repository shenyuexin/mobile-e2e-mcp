import assert from "node:assert/strict";
import test from "node:test";
import {
  MINIMAL_GATEWAY_TOOL_NAMES,
  TOOL_NAMES,
  TOOLSET_NAMES,
} from "@mobile-e2e-mcp/contracts";
import { dispatchGatewayTool, type GatewayCatalogEntry } from "../src/gateway.ts";
import {
  buildInternalToolCatalog,
  buildMcpToolList,
  createServer,
} from "../src/index.ts";
import {
  GATEWAY_TOOL_SCHEMAS,
  INTERNAL_TOOL_SCHEMAS,
  validateToolInput,
} from "../src/tool-schemas.ts";

function makeStubRuntime() {
  const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  const runtime = {
    invoke: async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input });
      return {
        status: "success" as const,
        reasonCode: "OK" as const,
        sessionId:
          typeof input.sessionId === "string" ? input.sessionId : "stub-session",
        durationMs: 1,
        attempts: 1,
        artifacts: [],
        data: { routedTo: name },
        nextSuggestions: [],
      };
    },
  };
  return { runtime: runtime as never, calls };
}

test("minimal tools/list exposes 6 gateway tools under 6000 bytes with schemas+annotations", () => {
  const tools = buildMcpToolList(TOOLSET_NAMES.minimal);
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [...MINIMAL_GATEWAY_TOOL_NAMES],
  );
  assert.ok(JSON.stringify(tools).length < 6000);
  for (const tool of tools) {
    assert.ok(Object.keys(tool.inputSchema.properties ?? {}).length > 0, tool.name);
    assert.equal(typeof tool.annotations.readOnlyHint, "boolean");
    assert.equal(typeof tool.annotations.destructiveHint, "boolean");
    assert.equal(typeof tool.annotations.idempotentHint, "boolean");
    assert.equal(typeof tool.annotations.openWorldHint, "boolean");
  }
});

test("internal catalog: 69 real schemas (none bare) with policy-derived annotations", () => {
  const catalog = buildInternalToolCatalog();
  assert.equal(catalog.length, 69);
  assert.equal(Object.keys(INTERNAL_TOOL_SCHEMAS).length, 69);
  assert.deepEqual(
    catalog.map((entry) => entry.name).sort(),
    createServer().listTools().sort(),
  );
  for (const entry of catalog) {
    const properties = entry.inputSchema.properties ?? {};
    assert.ok(Object.keys(properties).length > 0, `${entry.name} schema must declare properties`);
    assert.equal(typeof entry.annotations.readOnlyHint, "boolean", entry.name);
  }
  const byName = new Map(catalog.map((entry) => [entry.name, entry]));
  assert.equal(byName.get(TOOL_NAMES.doctor)?.annotations.readOnlyHint, true);
  assert.equal(byName.get(TOOL_NAMES.tapElement)?.annotations.readOnlyHint, false);
  assert.equal(byName.get(TOOL_NAMES.resetAppState)?.annotations.destructiveHint, true);
  assert.equal(byName.get(TOOL_NAMES.inspectUi)?.annotations.readOnlyHint, true);
});

test("gateway dispatch routes every facade mode/action through runtime.invoke", async () => {
  const catalog: GatewayCatalogEntry[] = buildInternalToolCatalog();
  const cases: Array<{
    gateway: (typeof MINIMAL_GATEWAY_TOOL_NAMES)[number];
    args: Record<string, unknown>;
    expected: string;
  }> = [
    { gateway: "device_session", args: { action: "doctor" }, expected: "doctor" },
    { gateway: "device_session", args: { action: "list_devices" }, expected: "list_devices" },
    { gateway: "device_session", args: { action: "start", sessionId: "s1", platform: "ios" }, expected: "start_session" },
    { gateway: "device_session", args: { action: "end", sessionId: "s1" }, expected: "end_session" },
    { gateway: "device_session", args: { action: "state", sessionId: "s1" }, expected: "get_session_state" },
    { gateway: "device_session", args: { action: "launch", sessionId: "s1", appId: "com.example.app" }, expected: "launch_app" },
    { gateway: "device_session", args: { action: "terminate", sessionId: "s1", appId: "com.example.app" }, expected: "terminate_app" },
    { gateway: "device_session", args: { action: "reset", sessionId: "s1" }, expected: "reset_app_state" },
    { gateway: "observe_ui", args: { mode: "inspect", sessionId: "s1" }, expected: "inspect_ui" },
    { gateway: "observe_ui", args: { mode: "query", sessionId: "s1", text: "OK" }, expected: "query_ui" },
    { gateway: "observe_ui", args: { mode: "wait", sessionId: "s1", text: "OK" }, expected: "wait_for_ui" },
    { gateway: "observe_ui", args: { mode: "audit", sessionId: "s1" }, expected: "audit_ui_surface" },
    { gateway: "observe_ui", args: { mode: "screenshot", sessionId: "s1" }, expected: "take_screenshot" },
    { gateway: "observe_ui", args: { mode: "logs", sessionId: "s1" }, expected: "get_logs" },
    { gateway: "observe_ui", args: { mode: "crashes", sessionId: "s1" }, expected: "get_crash_signals" },
    { gateway: "act_ui", args: { action: "tap", sessionId: "s1", x: 10, y: 20 }, expected: "tap" },
    { gateway: "act_ui", args: { action: "tap", sessionId: "s1", text: "OK" }, expected: "tap_element" },
    { gateway: "act_ui", args: { action: "type", sessionId: "s1", text: "hello" }, expected: "type_text" },
    { gateway: "act_ui", args: { action: "type", sessionId: "s1", value: "hello", text: "OK" }, expected: "type_into_element" },
    { gateway: "act_ui", args: { action: "key", sessionId: "s1", combo: "cmd+r" }, expected: "press_key" },
    { gateway: "act_ui", args: { action: "scroll", sessionId: "s1", gesture: { type: "draw", points: [] } }, expected: "scroll_only" },
    { gateway: "act_ui", args: { action: "gesture", sessionId: "s1", gesture: { type: "draw", points: [] } }, expected: "perform_gesture" },
    { gateway: "act_ui", args: { action: "back", sessionId: "s1" }, expected: "navigate_back" },
    { gateway: "run_workflow", args: { mode: "flow", sessionId: "s1", flowPath: "f.yaml" }, expected: "run_flow" },
    { gateway: "run_workflow", args: { mode: "validate_flow", sessionId: "s1" }, expected: "validate_flow" },
    { gateway: "run_workflow", args: { mode: "record_screen", sessionId: "s1", durationMs: 1000 }, expected: "record_screen" },
    { gateway: "diagnose", args: { mode: "explain_failure", sessionId: "s1" }, expected: "explain_last_failure" },
    { gateway: "diagnose", args: { mode: "remediation", sessionId: "s1" }, expected: "suggest_known_remediation" },
    { gateway: "diagnose", args: { mode: "network_policy", sessionId: "s1", platform: "ios" }, expected: "inspect_network_policy" },
    { gateway: "diagnose", args: { mode: "diagnose_network", platform: "android" }, expected: "diagnose_network_failure" },
    { gateway: "diagnose", args: { mode: "visual_baseline", sessionId: "s1" }, expected: "compare_visual_baseline" },
  ];

  for (const testCase of cases) {
    const { runtime, calls } = makeStubRuntime();
    const result = await dispatchGatewayTool(runtime, testCase.gateway, testCase.args, catalog);
    assert.equal(result.status, "success", `${testCase.gateway} ${JSON.stringify(testCase.args)}`);
    assert.equal(calls.length, 1, `${testCase.gateway} must dispatch exactly once`);
    assert.equal(calls[0]?.name, testCase.expected);
    assert.equal("action" in (calls[0]?.input ?? {}), false, "discriminator must be stripped");
    assert.equal("mode" in (calls[0]?.input ?? {}), false, "discriminator must be stripped");
  }
});

test("advanced_capability progressive disclosure: list, schema, and guarded invoke", async () => {
  const catalog: GatewayCatalogEntry[] = buildInternalToolCatalog();
  const { runtime, calls } = makeStubRuntime();

  const list = await dispatchGatewayTool(runtime, "advanced_capability", { action: "list" }, catalog);
  assert.equal(list.status, "success");
  const listData = list.data as { count: number; tools: Array<{ name: string; inputSchema?: unknown }> };
  assert.equal(listData.count, 69);
  assert.equal(listData.tools.length, 69);
  assert.equal(listData.tools[0]?.inputSchema, undefined, "compact catalog must omit full schemas");

  const schema = await dispatchGatewayTool(
    runtime,
    "advanced_capability",
    { action: "schema", tool: "tap_element" },
    catalog,
  );
  assert.equal(schema.status, "success");
  const schemaData = schema.data as {
    tool: string;
    inputSchema: { properties?: Record<string, unknown> };
    annotations: { readOnlyHint: boolean };
  };
  assert.equal(schemaData.tool, "tap_element");
  assert.ok(schemaData.inputSchema.properties?.sessionId);
  assert.equal(schemaData.annotations.readOnlyHint, false);

  const unknownSchema = await dispatchGatewayTool(
    runtime,
    "advanced_capability",
    { action: "schema", tool: "not_a_tool" },
    catalog,
  );
  assert.equal(unknownSchema.status, "failed");
  assert.equal(unknownSchema.reasonCode, "CONFIGURATION_ERROR");

  const invoked = await dispatchGatewayTool(
    runtime,
    "advanced_capability",
    { action: "invoke", tool: "list_devices", input: {} },
    catalog,
  );
  assert.equal(invoked.status, "success");
  assert.equal(calls[calls.length - 1]?.name, "list_devices");

  const invalidInvoke = await dispatchGatewayTool(
    runtime,
    "advanced_capability",
    { action: "invoke", tool: "tap", input: { sessionId: "s1" } },
    catalog,
  );
  assert.equal(invalidInvoke.status, "failed");
  assert.equal(invalidInvoke.reasonCode, "CONFIGURATION_ERROR");
});

test("ajv validation rejects missing required fields and bad enums", () => {
  assert.equal(validateToolInput(GATEWAY_TOOL_SCHEMAS.observe_ui, {}).valid, false);
  assert.equal(
    validateToolInput(GATEWAY_TOOL_SCHEMAS.observe_ui, { mode: "bogus" }).valid,
    false,
  );
  assert.equal(
    validateToolInput(GATEWAY_TOOL_SCHEMAS.observe_ui, { mode: "inspect", sessionId: "s1" }).valid,
    true,
  );
  assert.equal(
    validateToolInput(INTERNAL_TOOL_SCHEMAS.tap, { sessionId: "s1", x: 1 }).valid,
    false,
    "tap requires y",
  );
  assert.equal(
    validateToolInput(INTERNAL_TOOL_SCHEMAS.tap, { sessionId: "s1", x: 1, y: 2 }).valid,
    true,
  );
});

test("verify failure packet elevates AXe HID quarantine to structured fields", async () => {
  const { buildVerifyFailurePacket } = await import("../src/cli/verify-report.ts");
  const packet = buildVerifyFailurePacket({
    runId: "run-quarantine",
    completedAt: "2026-12-09T00:00:00.000Z",
    platform: "ios",
    appId: "com.example.app",
    deviceId: "SIM-UDID-1",
    overallStatus: "failed",
    dryRun: false,
    durationMs: 100,
    flows: {
      enabled: true,
      status: "failed",
      entries: [
        {
          flowPath: "flows/smoke.yaml",
          status: "failed",
          reasonCode: "ACTION_TAP_FAILED",
          durationMs: 5,
          nextSuggestions: ["DTUHID initial guest barrier timed out"],
        },
      ],
    },
    audit: { enabled: false, status: "skipped", nextSuggestions: [] },
    explorer: { enabled: false, status: "skipped" },
    probes: { entries: [] },
    matrix: { targets: [] },
    nextSuggestions: [],
  } as never);
  assert.equal(packet.quarantined, true);
  assert.match(packet.recoveryHint ?? "", /simctl shutdown SIM-UDID-1 && xcrun simctl boot SIM-UDID-1/);
});

test("gateway dispatch works end-to-end through the real runtime (advanced invoke list_devices)", async () => {
  const runtime = createServer();
  const catalog: GatewayCatalogEntry[] = buildInternalToolCatalog();
  const result = await dispatchGatewayTool(runtime, "advanced_capability", {
    action: "invoke",
    tool: "list_devices",
    input: {},
  }, catalog);
  assert.equal(typeof result.status, "string");
});

test("audit_ui_surface schema types containmentRules as an array of objects", () => {
  const result = validateToolInput(INTERNAL_TOOL_SCHEMAS.audit_ui_surface, {
    sessionId: "s1",
    containmentRules: [{ targetIdPrefix: "a.", containerId: "b", tolerancePt: 4 }],
  });
  assert.equal(result.valid, true, result.errors.join("; "));
  const invalid = validateToolInput(INTERNAL_TOOL_SCHEMAS.audit_ui_surface, {
    sessionId: "s1",
    containmentRules: { targetIdPrefix: "a." },
  });
  assert.equal(invalid.valid, false);
});

test("gateway facades validate inner inputs before invoking (observe_ui audit bad numeric)", async () => {
  const catalog: GatewayCatalogEntry[] = buildInternalToolCatalog();
  const { runtime, calls } = makeStubRuntime();
  const result = await dispatchGatewayTool(
    runtime,
    "observe_ui",
    { mode: "audit", sessionId: "s1", maxChipHeightPt: "bad" },
    catalog,
  );
  assert.equal(result.status, "failed");
  assert.equal(result.reasonCode, "CONFIGURATION_ERROR");
  assert.equal(calls.length, 0);
});
