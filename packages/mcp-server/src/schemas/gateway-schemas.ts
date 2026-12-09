import {
  MINIMAL_GATEWAY_TOOL_NAMES,
  type MinimalGatewayToolName,
} from "@mobile-e2e-mcp/contracts";
import type { JsonSchemaObject } from "./json-schema.js";

/** Short gateway descriptions (kept terse to bound tools/list size). */
export const GATEWAY_TOOL_DESCRIPTIONS: Record<MinimalGatewayToolName, string> = {
  device_session:
    "Device/session gateway: doctor, list, start/end, state, launch, terminate, reset.",
  observe_ui:
    "Read-only UI observation: inspect, query, wait, audit, screenshot, logs, crashes.",
  act_ui:
    "UI actions: tap, type, key, scroll, gesture, back.",
  run_workflow:
    "Workflows: run flow, validate flow, record screen.",
  diagnose:
    "Diagnosis: explain failure, remediation, network policy/diagnosis, visual baseline.",
  advanced_capability:
    "Progressive disclosure: list all 69 internal tools, fetch one tool's schema+annotations, or invoke any internal tool.",
};

const str = { type: "string" } as const;
const platform = { type: "string", enum: ["android", "ios", "macos"] } as const;
const runnerProfile = { type: "string" } as const;

function props(extra: JsonSchemaObject["properties"]): NonNullable<JsonSchemaObject["properties"]> {
  return {
    sessionId: str,
    platform,
    runnerProfile,
    deviceId: str,
    appId: str,
    dryRun: { type: "boolean" },
    ...extra,
  };
}

/** Compact facade schemas for the 6-tool `minimal` gateway. */
export const GATEWAY_TOOL_SCHEMAS: Record<MinimalGatewayToolName, JsonSchemaObject> = {
  device_session: {
    type: "object",
    properties: props({
      action: {
        type: "string",
        enum: ["doctor", "list_devices", "start", "end", "state", "launch", "terminate", "reset"],
      },
      includeUnavailable: { type: "boolean" },
      policyProfile: str,
      profile: str,
      artifactPath: str,
      strategy: { type: "string", enum: ["clear_data", "uninstall_reinstall", "keychain_reset"] },
      isolatedDataRoot: str,
      launchUrl: str,
      launchEnv: { type: "object", additionalProperties: true },
      launchArgs: { type: "array", items: { type: "string" } },
      terminateRunning: { type: "boolean" },
      appBundlePath: str,
    }),
    required: ["action"],
    additionalProperties: true,
  },
  observe_ui: {
    type: "object",
    properties: props({
      mode: {
        type: "string",
        enum: ["inspect", "query", "wait", "audit", "screenshot", "logs", "crashes"],
      },
      resourceId: str,
      contentDesc: str,
      text: str,
      className: str,
      clickable: { type: "boolean" },
      limit: { type: "integer" },
      timeoutMs: { type: "number" },
      intervalMs: { type: "number" },
      waitUntil: { type: "string", enum: ["visible", "gone", "unique"] },
      compact: { type: "boolean" },
      interactiveOnly: { type: "boolean" },
      maxNodes: { type: "integer" },
      outputPath: str,
      lines: { type: "integer" },
      sinceSeconds: { type: "number" },
      query: str,
      minLogLevel: { type: "string", enum: ["V", "D", "I", "W", "E", "F"] },
      baselinePath: str,
      baselineMode: { type: "string", enum: ["compare", "update"] },
    }),
    required: ["mode"],
    additionalProperties: true,
  },
  act_ui: {
    type: "object",
    properties: props({
      action: {
        type: "string",
        enum: ["tap", "type", "key", "scroll", "gesture", "back"],
      },
      x: { type: "number" },
      y: { type: "number" },
      text: str,
      value: str,
      resourceId: str,
      contentDesc: str,
      className: str,
      clickable: { type: "boolean" },
      button: { type: "string", enum: ["left", "right", "middle"] },
      modifiers: { type: "array", items: { type: "string", enum: ["cmd", "shift", "alt", "ctrl"] } },
      clickCount: { type: "integer" },
      key: str,
      combo: str,
      repeat: { type: "integer" },
      gesture: {
        type: "object",
        additionalProperties: true,
        properties: {
          type: { type: "string", enum: ["draw", "drag", "pinch", "double_tap", "two_finger_tap", "sequence"] },
        },
        required: ["type"],
      },
      target: { type: "string", enum: ["app", "system"] },
      iosStrategy: { type: "string", enum: ["selector_tap", "edge_swipe"] },
    }),
    required: ["action"],
    additionalProperties: true,
  },
  run_workflow: {
    type: "object",
    properties: props({
      mode: { type: "string", enum: ["flow", "validate_flow", "record_screen"] },
      flowPath: str,
      outputPath: str,
      durationMs: { type: "number" },
      recordMode: { type: "string", enum: ["fixed", "start", "stop"] },
      recordingId: str,
    }),
    required: ["mode"],
    additionalProperties: true,
  },
  diagnose: {
    type: "object",
    properties: props({
      mode: {
        type: "string",
        enum: ["explain_failure", "remediation", "network_policy", "diagnose_network", "visual_baseline"],
      },
      actionId: str,
      urls: { type: "array", items: { type: "string" } },
      artifactPath: str,
      baselinePath: str,
      threshold: { type: "number" },
    }),
    required: ["mode"],
    additionalProperties: true,
  },
  advanced_capability: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "schema", "invoke"] },
      tool: str,
      input: { type: "object", additionalProperties: true },
      sessionId: str,
    },
    required: ["action"],
    additionalProperties: true,
  },
};

export function isGatewayToolName(value: string): value is MinimalGatewayToolName {
  return (MINIMAL_GATEWAY_TOOL_NAMES as readonly string[]).includes(value);
}
