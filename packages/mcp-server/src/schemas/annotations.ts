import type { MinimalGatewayToolName } from "@mobile-e2e-mcp/contracts";
import type { ToolPolicyRequirement } from "../constants/policy-scopes.js";

/** MCP tool annotations (see SDK ToolAnnotationsSchema). */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolPolicyMetadata {
  requiredScopes: readonly ToolPolicyRequirement[];
  sessionRequired: boolean;
}

/** Internal tools whose write effects can destroy data or terminate work. */
const DESTRUCTIVE_TOOL_NAMES = new Set([
  "reset_app_state",
  "terminate_app",
  "install_app",
  "end_session",
  "cancel_record_session",
  "request_manual_handoff",
]);

/** Write tools that are safe to replay with the same arguments. */
const IDEMPOTENT_WRITE_TOOL_NAMES = new Set([
  "launch_app",
  "terminate_app",
  "end_session",
  "cancel_record_session",
]);

const OPEN_WORLD_TOOL_NAMES = new Set([
  "probe_network_readiness",
  "diagnose_network_failure",
  "inspect_network_policy",
  "list_js_debug_targets",
  "capture_js_console_logs",
  "capture_js_network_events",
  "collect_debug_evidence",
]);

/**
 * Derive MCP annotations from policy metadata: read/diagnostics scopes are
 * read-only, write scopes are mutations, interrupt-high-risk is destructive.
 */
export function deriveToolAnnotations(
  toolName: string,
  metadata: ToolPolicyMetadata,
): ToolAnnotations {
  const scopes = metadata.requiredScopes;
  const hasScope = (scope: ToolPolicyRequirement): boolean => scopes.includes(scope);
  const isReadLike = hasScope("read") || hasScope("diagnostics") || hasScope("none");
  const destructive =
    hasScope("interrupt-high-risk") || DESTRUCTIVE_TOOL_NAMES.has(toolName);

  return {
    readOnlyHint: isReadLike && !destructive && toolName !== "start_session",
    destructiveHint: destructive,
    idempotentHint:
      isReadLike || IDEMPOTENT_WRITE_TOOL_NAMES.has(toolName),
    openWorldHint: OPEN_WORLD_TOOL_NAMES.has(toolName),
  };
}

export const GATEWAY_TOOL_ANNOTATIONS: Record<MinimalGatewayToolName, ToolAnnotations> = {
  device_session: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  observe_ui: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  act_ui: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
  run_workflow: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  diagnose: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  advanced_capability: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
};
