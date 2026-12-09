import {
  REASON_CODES,
  type MinimalGatewayToolName,
  type ToolResult,
} from "@mobile-e2e-mcp/contracts";
import {
  GATEWAY_TOOL_ANNOTATIONS,
  GATEWAY_TOOL_SCHEMAS,
  INTERNAL_TOOL_SCHEMAS,
  validateToolInput,
  type JsonSchemaObject,
  type ToolAnnotations,
} from "./tool-schemas.js";
import type { MobileE2EMcpServer } from "./server.js";

export interface GatewayCatalogEntry {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
  annotations: ToolAnnotations;
}

type GatewayRuntime = Pick<MobileE2EMcpServer, "invoke">;

const DEVICE_SESSION_ROUTES: Record<string, string> = {
  doctor: "doctor",
  list_devices: "list_devices",
  start: "start_session",
  end: "end_session",
  state: "get_session_state",
  launch: "launch_app",
  terminate: "terminate_app",
  reset: "reset_app_state",
};

const OBSERVE_UI_ROUTES: Record<string, string> = {
  inspect: "inspect_ui",
  query: "query_ui",
  wait: "wait_for_ui",
  audit: "audit_ui_surface",
  screenshot: "take_screenshot",
  logs: "get_logs",
  crashes: "get_crash_signals",
};

const RUN_WORKFLOW_ROUTES: Record<string, string> = {
  flow: "run_flow",
  validate_flow: "validate_flow",
  record_screen: "record_screen",
};

const DIAGNOSE_ROUTES: Record<string, string> = {
  explain_failure: "explain_last_failure",
  remediation: "suggest_known_remediation",
  network_policy: "inspect_network_policy",
  diagnose_network: "diagnose_network_failure",
  visual_baseline: "compare_visual_baseline",
};

function gatewayError(
  toolName: string,
  args: Record<string, unknown>,
  message: string,
  suggestions: string[],
): ToolResult<Record<string, unknown>> {
  return {
    status: "failed",
    reasonCode: REASON_CODES.configurationError,
    sessionId:
      typeof args.sessionId === "string" ? args.sessionId : "gateway",
    durationMs: 0,
    attempts: 1,
    artifacts: [],
    data: { toolName, message },
    nextSuggestions: suggestions,
  };
}

function gatewaySuccess(
  args: Record<string, unknown>,
  data: Record<string, unknown>,
): ToolResult<Record<string, unknown>> {
  return {
    status: "success",
    reasonCode: REASON_CODES.ok,
    sessionId:
      typeof args.sessionId === "string" ? args.sessionId : "gateway",
    durationMs: 0,
    attempts: 1,
    artifacts: [],
    data,
    nextSuggestions: [],
  };
}

async function invokeInternal(
  runtime: GatewayRuntime,
  internalTool: string,
  input: Record<string, unknown>,
): Promise<ToolResult<unknown>> {
  const schema = (INTERNAL_TOOL_SCHEMAS as Record<string, JsonSchemaObject>)[internalTool];
  if (schema) {
    const validation = validateToolInput(schema, input);
    if (!validation.valid) {
      return gatewayError(
        internalTool,
        input,
        `Invalid input for ${internalTool}: ${validation.errors.join("; ")}`,
        validation.errors.map((error) => `Fix field: ${error}`),
      );
    }
  }
  return runtime.invoke(internalTool as never, input as never);
}

function splitDiscriminator(
  args: Record<string, unknown>,
  key: "action" | "mode",
): { value: string | undefined; rest: Record<string, unknown> } {
  const { [key]: raw, ...rest } = args;
  return { value: typeof raw === "string" ? raw : undefined, rest };
}

function routeOrError(
  routes: Record<string, string>,
  value: string | undefined,
  gatewayTool: string,
  args: Record<string, unknown>,
  label: string,
): string | ToolResult<Record<string, unknown>> {
  if (!value || !(value in routes)) {
    return gatewayError(
      gatewayTool,
      args,
      `Invalid ${label} "${value ?? ""}".`,
      [`Expected one of: ${Object.keys(routes).join(", ")}.`],
    );
  }
  return routes[value];
}

/** act_ui tap/type routing per ADR-004 (coordinate vs element targets). */
function resolveActUiTarget(action: string, rest: Record<string, unknown>): string {
  if (action === "tap") {
    return typeof rest.x === "number" && typeof rest.y === "number" ? "tap" : "tap_element";
  }
  if (action === "type") {
    const hasSelector =
      typeof rest.value === "string" ||
      "resourceId" in rest ||
      "contentDesc" in rest ||
      "className" in rest;
    return hasSelector ? "type_into_element" : "type_text";
  }
  if (action === "key") return "press_key";
  if (action === "scroll") return "scroll_only";
  if (action === "gesture") return "perform_gesture";
  return "navigate_back";
}

const ACT_UI_ACTIONS = new Set(["tap", "type", "key", "scroll", "gesture", "back"]);

async function dispatchAdvancedCapability(
  runtime: GatewayRuntime,
  args: Record<string, unknown>,
  catalog: readonly GatewayCatalogEntry[],
): Promise<ToolResult<unknown>> {
  const { value: action, rest } = splitDiscriminator(args, "action");
  if (action === "list") {
    return gatewaySuccess(args, {
      count: catalog.length,
      tools: catalog.map((entry) => ({
        name: entry.name,
        description: entry.description,
        annotations: entry.annotations,
      })),
    });
  }
  if (action === "schema") {
    const target = typeof rest.tool === "string" ? rest.tool : undefined;
    const entry = catalog.find((candidate) => candidate.name === target);
    if (entry) {
      return gatewaySuccess(args, {
        tool: entry.name,
        inputSchema: entry.inputSchema,
        annotations: entry.annotations,
      });
    }
    if (target && target in GATEWAY_TOOL_SCHEMAS) {
      const gatewayName = target as MinimalGatewayToolName;
      return gatewaySuccess(args, {
        tool: gatewayName,
        inputSchema: GATEWAY_TOOL_SCHEMAS[gatewayName],
        annotations: GATEWAY_TOOL_ANNOTATIONS[gatewayName],
      });
    }
    return gatewayError(
      "advanced_capability",
      args,
      `Unknown tool "${target ?? ""}" for schema lookup.`,
      ["Use advanced_capability with action \"list\" to discover tool names."],
    );
  }
  if (action === "invoke") {
    const target = typeof rest.tool === "string" ? rest.tool : undefined;
    const input =
      rest.input && typeof rest.input === "object" && !Array.isArray(rest.input)
        ? (rest.input as Record<string, unknown>)
        : {};
    if (!target) {
      return gatewayError(
        "advanced_capability",
        args,
        "advanced_capability invoke requires a tool name.",
        ["Pass { action: \"invoke\", tool: \"<internal_tool>\", input: { ... } }."],
      );
    }
    if (target in GATEWAY_TOOL_SCHEMAS) {
      return gatewayError(
        "advanced_capability",
        args,
        `Gateway tool "${target}" cannot be invoked via advanced_capability.`,
        ["Call the gateway tool directly, or invoke an internal tool by name."],
      );
    }
    const schema = (INTERNAL_TOOL_SCHEMAS as Record<string, JsonSchemaObject>)[target];
    if (!schema) {
      return gatewayError(
        "advanced_capability",
        args,
        `Unknown internal tool "${target}".`,
        ["Use advanced_capability with action \"list\" to discover tool names."],
      );
    }
    const validation = validateToolInput(schema, input);
    if (!validation.valid) {
      return gatewayError(
        "advanced_capability",
        args,
        `Invalid input for ${target}: ${validation.errors.join("; ")}`,
        validation.errors.map((error) => `Fix field: ${error}`),
      );
    }
    return invokeInternal(runtime, target, input);
  }
  return gatewayError(
    "advanced_capability",
    args,
    `Invalid action "${action ?? ""}".`,
    ["Expected one of: list, schema, invoke."],
  );
}

/**
 * Dispatch a `minimal` gateway facade call. Every internal execution goes
 * through `runtime.invoke(...)` so policy/session/audit enforcement in the
 * composed handlers always applies (zero bypass paths).
 */
export async function dispatchGatewayTool(
  runtime: GatewayRuntime,
  toolName: MinimalGatewayToolName,
  args: Record<string, unknown>,
  catalog: readonly GatewayCatalogEntry[],
): Promise<ToolResult<unknown>> {
  if (toolName === "advanced_capability") {
    return dispatchAdvancedCapability(runtime, args, catalog);
  }

  if (toolName === "device_session") {
    const { value, rest } = splitDiscriminator(args, "action");
    const target = routeOrError(DEVICE_SESSION_ROUTES, value, toolName, args, "action");
    return typeof target === "string" ? invokeInternal(runtime, target, rest) : target;
  }

  if (toolName === "observe_ui") {
    const { value, rest } = splitDiscriminator(args, "mode");
    const target = routeOrError(OBSERVE_UI_ROUTES, value, toolName, args, "mode");
    return typeof target === "string" ? invokeInternal(runtime, target, rest) : target;
  }

  if (toolName === "run_workflow") {
    const { value, rest } = splitDiscriminator(args, "mode");
    const target = routeOrError(RUN_WORKFLOW_ROUTES, value, toolName, args, "mode");
    if (typeof target !== "string") return target;
    const input = { ...rest };
    if (typeof input.recordMode === "string") {
      input.mode = input.recordMode;
    }
    delete input.recordMode;
    return invokeInternal(runtime, target, input);
  }

  if (toolName === "diagnose") {
    const { value, rest } = splitDiscriminator(args, "mode");
    const target = routeOrError(DIAGNOSE_ROUTES, value, toolName, args, "mode");
    return typeof target === "string" ? invokeInternal(runtime, target, rest) : target;
  }

  // act_ui
  const { value, rest } = splitDiscriminator(args, "action");
  if (!value || !ACT_UI_ACTIONS.has(value)) {
    return gatewayError(
      toolName,
      args,
      `Invalid action "${value ?? ""}".`,
      [`Expected one of: ${[...ACT_UI_ACTIONS].join(", ")}.`],
    );
  }
  return invokeInternal(runtime, resolveActUiTarget(value, rest), rest);
}
