import { SUPPORTED_RUNNER_PROFILES } from "@mobile-e2e-mcp/contracts";
import type { MobileE2EMcpToolName } from "../server.js";
import type { JsonSchemaObject, JsonSchemaProperty } from "./json-schema.js";

/**
 * Real input schemas for all 69 internal tools, written as a compact field
 * DSL (`name*` = required) and expanded to JSON Schema at module load.
 * Field types/enums are inferred from shared maps mirroring the contracts
 * input interfaces; no schema is a bare `{ type: "object" }`.
 */

const ENUM_FIELDS: Record<string, readonly string[]> = {
  platform: ["android", "ios", "macos"],
  runnerProfile: SUPPORTED_RUNNER_PROFILES,
  waitUntil: ["visible", "gone", "unique"],
  iosStrategy: ["selector_tap", "edge_swipe"],
  target: ["app", "system"],
  button: ["left", "right", "middle"],
  preset: ["general", "startup", "interaction", "scroll"],
  template: ["time-profiler", "animation-hitches", "memory"],
  baselineMode: ["compare", "update"],
  minLogLevel: ["V", "D", "I", "W", "E", "F"],
  strategy: ["clear_data", "uninstall_reinstall", "keychain_reset"],
  reason: [
    "otp_required",
    "captcha_required",
    "consent_required",
    "protected_page",
    "secure_input_required",
    "unknown",
  ],
  mode: ["fixed", "start", "stop"],
  actionType: [
    "tap_element",
    "type_into_element",
    "wait_for_ui",
    "launch_app",
    "terminate_app",
    "swipe",
  ],
  swipeDirection: ["up", "down", "left", "right"],
  preferredSlot: ["primary", "secondary", "cancel", "destructive"],
};

const INTEGER_FIELDS = new Set([
  "limit", "maxNodes", "lines", "repeat", "clickCount", "count", "maxSteps",
  "runCount", "consecutiveStable", "maxLogs", "maxEvents", "fromStep",
]);

const NUMBER_FIELDS = new Set([
  "x", "y", "timeoutMs", "intervalMs", "sinceSeconds", "durationMs",
  "bitrateMbps", "scale", "fps", "maxSwipes", "swipeDurationMs",
  "settleDelayMs", "screenWidth", "screenHeight", "minTouchTargetPt",
  "severeTouchTargetPt", "maxOverlapRatio", "minVisibleRatio", "maxChipHeightPt", "maxChipWidthPt",
  "minCenterDistancePt", "threshold", "cropPadding", "focusSettleDelayMs",
  "jsInspectorTimeoutMs", "logLines", "verificationTimeoutMs",
]);

const BOOLEAN_FIELDS = new Set([
  "dryRun", "compact", "interactiveOnly", "clickable", "includeUnavailable",
  "includeDebugSignals", "failuresOnly", "terminateRunning", "autoExport",
  "runReplayDryRun", "includeLaunchStep", "blocking", "checkTextTruncation",
  "ignoreBaselineMetadataMismatch", "autoRemediate", "stopOnFailure", "checkWrappedChips", "flagOversizedWidth",
  "preferHid", "clearBeforeType", "postBackWaitForStable", "discardOnStop",
  "includeDiagnostics", "includeJsInspector",
]);

const OBJECT_FIELDS = new Set([
  "gesture", "selector", "action", "checkpoint", "classification",
  "stateSummary", "env", "launchEnv", "androidReplayOptions",
  "baselineMetadata", "failedRequest",
]);

const ARRAY_OBJECT_FIELDS = new Set(["nodes", "steps", "events", "signals", "containmentRules"]);

const ARRAY_STRING_FIELDS = new Set([
  "launchArgs", "suggestedOperatorActions", "resumeHints", "artifactRefs",
  "urls", "domains", "floatingChromeIds", "i18nKeyPrefixes", "artifacts",
  "chipKeywords",
]);

function propertyFor(field: string): JsonSchemaProperty {
  const enumValues = ENUM_FIELDS[field];
  if (enumValues) {
    return { type: "string", enum: enumValues };
  }
  if (field === "modifiers") {
    return { type: "array", items: { type: "string", enum: ["cmd", "shift", "alt", "ctrl"] } };
  }
  if (field === "gesture") {
    return {
      type: "object",
      additionalProperties: true,
      properties: {
        type: { type: "string", enum: ["draw", "drag", "pinch", "double_tap", "two_finger_tap", "sequence"] },
      },
      required: ["type"],
    };
  }
  if (field === "selector") {
    return {
      type: "object",
      additionalProperties: true,
      properties: {
        text: { type: "string" },
        resourceId: { type: "string" },
        contentDesc: { type: "string" },
        role: { type: "string" },
      },
    };
  }
  if (ARRAY_OBJECT_FIELDS.has(field)) {
    return { type: "array", items: { type: "object", additionalProperties: true } };
  }
  if (ARRAY_STRING_FIELDS.has(field)) {
    return { type: "array", items: { type: "string" } };
  }
  if (OBJECT_FIELDS.has(field)) {
    return { type: "object", additionalProperties: true };
  }
  if (BOOLEAN_FIELDS.has(field)) {
    return { type: "boolean" };
  }
  if (INTEGER_FIELDS.has(field)) {
    return { type: "integer" };
  }
  if (NUMBER_FIELDS.has(field)) {
    return { type: "number" };
  }
  return { type: "string" };
}

function expandDsl(spec: string): JsonSchemaObject {
  const properties: Record<string, JsonSchemaProperty> = {};
  const required: string[] = [];
  for (const token of spec.split(/\s+/).filter(Boolean)) {
    const isRequired = token.endsWith("*");
    const field = isRequired ? token.slice(0, -1) : token;
    properties[field] = propertyFor(field);
    if (isRequired) {
      required.push(field);
    }
  }
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: true,
  };
}

const SESSION = "sessionId* platform runnerProfile harnessConfigPath deviceId appId";
const SESSION_DRY = `${SESSION} dryRun`;

/** Compile-time exhaustive: every internal tool must have a real schema. */
export const INTERNAL_TOOL_SCHEMAS: Record<MobileE2EMcpToolName, JsonSchemaObject> = {
  doctor: expandDsl("includeUnavailable platform"),
  list_devices: expandDsl("includeUnavailable"),
  describe_capabilities: expandDsl("platform* sessionId runnerProfile"),
  start_session: expandDsl(
    "platform* sessionId deviceId appId policyProfile phase profile sampleName artifactsRoot harnessConfigPath",
  ),
  end_session: expandDsl("sessionId* artifacts"),
  get_session_state: expandDsl(SESSION_DRY),
  launch_app: expandDsl(
    `${SESSION} launchUrl launchEnv launchArgs terminateRunning appBundlePath dryRun`,
  ),
  terminate_app: expandDsl(SESSION_DRY),
  install_app: expandDsl(
    "sessionId* platform runnerProfile harnessConfigPath artifactPath deviceId dryRun",
  ),
  reset_app_state: expandDsl(
    `${SESSION} artifactPath strategy isolatedDataRoot dryRun`,
  ),
  inspect_ui: expandDsl(
    `${SESSION} outputPath dryRun compact interactiveOnly idPrefix maxNodes`,
  ),
  query_ui: expandDsl(
    `${SESSION} outputPath dryRun compact interactiveOnly idPrefix maxNodes resourceId contentDesc text className clickable limit`,
  ),
  resolve_ui_target: expandDsl(
    `${SESSION} outputPath dryRun compact interactiveOnly idPrefix maxNodes resourceId contentDesc text className clickable limit`,
  ),
  wait_for_ui: expandDsl(
    `${SESSION} outputPath dryRun compact interactiveOnly idPrefix maxNodes resourceId contentDesc text className clickable limit timeoutMs intervalMs waitUntil`,
  ),
  wait_for_ui_stable: expandDsl(
    "sessionId* platform* runnerProfile deviceId appId timeoutMs intervalMs consecutiveStable",
  ),
  audit_ui_surface: expandDsl(
    `${SESSION} outputPath surfaceName screenWidth screenHeight minTouchTargetPt severeTouchTargetPt maxOverlapRatio minVisibleRatio minCenterDistancePt floatingChromeIds containmentRules checkTextTruncation checkWrappedChips flagOversizedWidth chipKeywords maxChipHeightPt maxChipWidthPt i18nKeyPrefixes nodes baselinePath baselineMode baselineMetadata ignoreBaselineMetadataMismatch dryRun`,
  ),
  get_screen_summary: expandDsl(`${SESSION} outputPath includeDebugSignals dryRun`),
  get_page_context: expandDsl(SESSION_DRY),
  get_logs: expandDsl(`${SESSION} outputPath lines sinceSeconds query minLogLevel dryRun`),
  get_crash_signals: expandDsl(`${SESSION} outputPath lines dryRun`),
  collect_diagnostics: expandDsl(
    "sessionId* platform runnerProfile harnessConfigPath deviceId outputPath dryRun",
  ),
  collect_debug_evidence: expandDsl(
    `${SESSION} metroBaseUrl outputPath logLines targetId webSocketDebuggerUrl includeJsInspector jsInspectorTimeoutMs sinceSeconds query includeDiagnostics dryRun`,
  ),
  take_screenshot: expandDsl(`${SESSION} outputPath dryRun`),
  capture_element_screenshot: expandDsl(
    `${SESSION} selector* outputPath cropPadding dryRun`,
  ),
  compare_visual_baseline: expandDsl(
    `${SESSION} selector baselinePath currentPath threshold dryRun`,
  ),
  tap: expandDsl(`${SESSION} x* y* button clickCount modifiers dryRun`),
  tap_element: expandDsl(
    `${SESSION} resourceId contentDesc text className clickable limit outputPath button clickCount modifiers dryRun`,
  ),
  type_text: expandDsl(`${SESSION} text* dryRun`),
  type_into_element: expandDsl(
    `${SESSION} value* resourceId contentDesc text className clickable limit outputPath dryRun compact interactiveOnly idPrefix maxNodes focusSettleDelayMs clearBeforeType preferHid`,
  ),
  press_key: expandDsl(`${SESSION} key modifiers combo repeat dryRun`),
  scroll_only: expandDsl(
    "sessionId* gesture* platform runnerProfile deviceId harnessConfigPath dryRun count swipeDurationMs settleDelayMs",
  ),
  scroll_and_resolve_ui_target: expandDsl(
    `${SESSION} resourceId contentDesc text className clickable limit maxSwipes swipeDirection swipeDurationMs outputPath dryRun compact interactiveOnly idPrefix maxNodes`,
  ),
  scroll_and_tap_element: expandDsl(
    `${SESSION} resourceId contentDesc text className clickable limit maxSwipes swipeDirection swipeDurationMs outputPath button clickCount modifiers dryRun compact interactiveOnly idPrefix maxNodes`,
  ),
  perform_gesture: expandDsl(`${SESSION} gesture* dryRun settleDelayMs`),
  navigate_back: expandDsl(
    `${SESSION} dryRun target iosStrategy selector postBackWaitForStable verificationTimeoutMs`,
  ),
  run_flow: expandDsl(
    `${SESSION} flowPath runnerScript runCount dryRun artifactRoot launchUrl env androidReplayOptions`,
  ),
  validate_flow: expandDsl(`${SESSION} flowPath dryRun`),
  record_screen: expandDsl(
    `${SESSION} outputPath durationMs bitrateMbps dryRun mode recordingId discardOnStop fps scale`,
  ),
  start_record_session: expandDsl(
    "sessionId* platform deviceId appId recordingProfile dryRun",
  ),
  get_record_session_status: expandDsl("recordSessionId*"),
  end_record_session: expandDsl(
    "recordSessionId* autoExport outputPath runReplayDryRun includeLaunchStep dryRun",
  ),
  cancel_record_session: expandDsl("recordSessionId* dryRun"),
  export_session_flow: expandDsl("sessionId* outputPath includeLaunchStep"),
  record_task_flow: expandDsl("sessionId* outputPath includeLaunchStep goal"),
  detect_interruption: expandDsl(`${SESSION} actionId dryRun`),
  classify_interruption: expandDsl(`${SESSION} actionId signals dryRun`),
  resolve_interruption: expandDsl(
    `${SESSION} actionId classification preferredSlot checkpoint dryRun`,
  ),
  resume_interrupted_action: expandDsl(`${SESSION} checkpoint dryRun`),
  request_manual_handoff: expandDsl(
    `${SESSION} reason* summary suggestedOperatorActions resumeHints blocking artifactRefs stateSummary dryRun`,
  ),
  perform_action_with_evidence: expandDsl(
    `${SESSION} action* backendUrl includeDebugSignals autoRemediate dryRun`,
  ),
  get_action_outcome: expandDsl("actionId* sessionId"),
  explain_last_failure: expandDsl("sessionId*"),
  rank_failure_candidates: expandDsl("sessionId*"),
  find_similar_failures: expandDsl("sessionId* actionId"),
  suggest_known_remediation: expandDsl("sessionId* actionId platform"),
  compare_against_baseline: expandDsl("sessionId* actionId"),
  recover_to_known_state: expandDsl(SESSION_DRY),
  replay_last_stable_path: expandDsl(SESSION_DRY),
  replay_checkpoint_chain: expandDsl(`${SESSION} fromStep maxSteps dryRun`),
  execute_intent: expandDsl(
    "sessionId* intent* actionType resourceId contentDesc text className clickable limit value appId launchUrl timeoutMs intervalMs waitUntil platform runnerProfile harnessConfigPath deviceId dryRun",
  ),
  complete_task: expandDsl(
    `${SESSION} goal* steps maxSteps stopOnFailure dryRun`,
  ),
  measure_android_performance: expandDsl(
    `${SESSION} durationMs preset outputPath dryRun`,
  ),
  measure_ios_performance: expandDsl(
    `${SESSION} durationMs template outputPath dryRun`,
  ),
  list_js_debug_targets: expandDsl("sessionId metroBaseUrl timeoutMs dryRun"),
  capture_js_console_logs: expandDsl(
    "sessionId metroBaseUrl targetId webSocketDebuggerUrl maxLogs timeoutMs dryRun",
  ),
  capture_js_network_events: expandDsl(
    "sessionId metroBaseUrl targetId webSocketDebuggerUrl maxEvents timeoutMs failuresOnly dryRun",
  ),
  probe_network_readiness: expandDsl(
    `${SESSION} backendUrl dryRun`,
  ),
  inspect_network_policy: expandDsl(
    "sessionId* platform* urls domains artifactPath androidManifestPath androidNetworkSecurityConfigPath iosInfoPlistPath dryRun",
  ),
  diagnose_network_failure: expandDsl(
    "platform* sessionId failedRequest events artifactPath androidManifestPath androidNetworkSecurityConfigPath iosInfoPlistPath releaseHint dryRun",
  ),
};
