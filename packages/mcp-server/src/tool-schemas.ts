/**
 * Real JSON schemas + MCP annotations for MCP tool discovery.
 * Internal 69-tool schemas and 6 gateway facade schemas live under
 * `./schemas/`; this module is the public barrel for the stdio server,
 * gateway dispatch, and SDK consumers.
 */
export {
  GATEWAY_TOOL_ANNOTATIONS,
  deriveToolAnnotations,
  type ToolAnnotations,
  type ToolPolicyMetadata,
} from "./schemas/annotations.js";
export {
  GATEWAY_TOOL_DESCRIPTIONS,
  GATEWAY_TOOL_SCHEMAS,
  isGatewayToolName,
} from "./schemas/gateway-schemas.js";
export { INTERNAL_TOOL_SCHEMAS } from "./schemas/internal-schemas.js";
export {
  validateToolInput,
  type JsonSchemaObject,
  type JsonSchemaProperty,
  type ToolInputValidationResult,
} from "./schemas/json-schema.js";
