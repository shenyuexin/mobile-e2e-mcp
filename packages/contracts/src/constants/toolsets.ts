import { TOOL_NAMES } from "./tool-names.js";

/**
 * Named MCP toolset presets controlling which tools are exposed over MCP stdio.
 * - "minimal": 6 gateway facade tools (default; progressive disclosure to all
 *   69 internal tools via `advanced_capability`, lowest schema context).
 * - "core": 21 high-frequency tools for daily automation (~71% less schema context).
 * - "full": all registered MCP tools (69 tools).
 */
export const TOOLSET_NAMES = {
  minimal: "minimal",
  core: "core",
  full: "full",
} as const;

/**
 * The 6 `minimal` gateway facade tools. Each dispatches to internal tools
 * through the policy/session/audit-guarded runtime; internal tool names stay
 * at 69 (`TOOL_NAMES`) and the `core` preset stays at 21 (`CORE_TOOL_NAMES`).
 */
export const MINIMAL_GATEWAY_TOOL_NAMES = [
  "device_session",
  "observe_ui",
  "act_ui",
  "run_workflow",
  "diagnose",
  "advanced_capability",
] as const;

export type MinimalGatewayToolName =
  (typeof MINIMAL_GATEWAY_TOOL_NAMES)[number];

export type ToolSetName = (typeof TOOLSET_NAMES)[keyof typeof TOOLSET_NAMES];

export const CORE_TOOL_NAMES = [
  TOOL_NAMES.doctor,
  TOOL_NAMES.listDevices,
  TOOL_NAMES.describeCapabilities,
  TOOL_NAMES.startSession,
  TOOL_NAMES.endSession,
  TOOL_NAMES.launchApp,
  TOOL_NAMES.terminateApp,
  TOOL_NAMES.inspectUi,
  TOOL_NAMES.queryUi,
  TOOL_NAMES.waitForUi,
  TOOL_NAMES.auditUiSurface,
  TOOL_NAMES.tapElement,
  TOOL_NAMES.tap,
  TOOL_NAMES.typeIntoElement,
  TOOL_NAMES.pressKey,
  TOOL_NAMES.scrollOnly,
  TOOL_NAMES.performGesture,
  TOOL_NAMES.navigateBack,
  TOOL_NAMES.takeScreenshot,
  TOOL_NAMES.recordScreen,
  TOOL_NAMES.getLogs,
] as const;

export function isToolSetName(value: unknown): value is ToolSetName {
  return (
    value === TOOLSET_NAMES.minimal ||
    value === TOOLSET_NAMES.core ||
    value === TOOLSET_NAMES.full
  );
}

export function isMinimalGatewayToolName(
  value: unknown,
): value is MinimalGatewayToolName {
  return (
    typeof value === "string" &&
    (MINIMAL_GATEWAY_TOOL_NAMES as readonly string[]).includes(value)
  );
}
