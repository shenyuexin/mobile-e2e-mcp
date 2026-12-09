import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";

/** Minimal JSON-Schema object shape shared by gateway and internal tools. */
export interface JsonSchemaObject {
  type: "object";
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
}

export type JsonSchemaProperty =
  | { type: "string"; enum?: readonly string[] }
  | { type: "number" }
  | { type: "integer" }
  | { type: "boolean" }
  | { type: "object"; additionalProperties?: boolean; properties?: Record<string, JsonSchemaProperty>; required?: string[] }
  | { type: "array"; items?: JsonSchemaProperty };

const ajv = new Ajv({ allErrors: true, strict: false });
const compiledCache = new Map<JsonSchemaObject, ValidateFunction>();

export interface ToolInputValidationResult {
  valid: boolean;
  errors: string[];
}

function formatAjvError(error: ErrorObject): string {
  const where = error.instancePath ? `${error.instancePath} ` : "";
  return `${where}${error.message ?? "invalid value"}`.trim();
}

/**
 * Validate tool arguments against a real JSON schema via ajv.
 * Returns human-readable field errors (empty when valid).
 */
export function validateToolInput(
  schema: JsonSchemaObject,
  args: Record<string, unknown>,
): ToolInputValidationResult {
  let validate = compiledCache.get(schema);
  if (!validate) {
    validate = ajv.compile(schema as unknown as Record<string, unknown>);
    compiledCache.set(schema, validate);
  }
  const valid = validate(args) === true;
  return {
    valid,
    errors: valid ? [] : (validate.errors ?? []).map(formatAjvError),
  };
}
