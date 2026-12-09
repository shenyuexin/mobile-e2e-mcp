import {
  DEFAULT_PROJECT_DECISION_ENV_RELATIVE_PATH,
  DEFAULT_USER_VISION_ENV_RELATIVE_PATH,
  isAllowedDecisionEnvKey,
  loadDecisionEnv,
  parseDecisionEnvFile,
  type LoadDecisionEnvOptions,
} from "@mobile-e2e-mcp/core";

export { DEFAULT_USER_VISION_ENV_RELATIVE_PATH };
export const DEFAULT_PROJECT_VISION_ENV_RELATIVE_PATH = DEFAULT_PROJECT_DECISION_ENV_RELATIVE_PATH;

export type LoadVisionEnvOptions = LoadDecisionEnvOptions;

/** Allowlist prevents unrelated user secrets in a .env file from entering Vision config. */
export function isAllowedVisionEnvKey(key: string): boolean {
  return isAllowedDecisionEnvKey(key);
}

/** Parse a POSIX .env snippet into an allowlisted key-value map. */
export function parseVisionEnvFile(content: string): Record<string, string> {
  return parseDecisionEnvFile(content);
}

/**
 * Load allowlisted Vision 2.0 / Decision settings into an in-memory env object without
 * mutating `process.env`. Precedence: `baseEnv` > `<cwd>/.e2e/.env` >
 * `<homeDir>/.config/mobile-e2e-mcp/decision.env` > `<homeDir>/.config/mobile-e2e-mcp/vision.env`.
 */
export function loadVisionEnv(
  options: LoadVisionEnvOptions = {},
): Record<string, string | undefined> {
  return loadDecisionEnv(options);
}
