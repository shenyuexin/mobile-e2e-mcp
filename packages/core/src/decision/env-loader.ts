import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_USER_DECISION_ENV_RELATIVE_PATH = path.join(
  ".config",
  "mobile-e2e-mcp",
  "decision.env",
);
export const DEFAULT_USER_VISION_ENV_RELATIVE_PATH = path.join(
  ".config",
  "mobile-e2e-mcp",
  "vision.env",
);
export const DEFAULT_PROJECT_DECISION_ENV_RELATIVE_PATH = path.join(".e2e", ".env");

const ALLOWED_KEY_PREFIXES = [
  "M2E_DECISION_",
  "M2E_VISUAL_",
  "M2E_VISION_",
  "M2E_GEMINI_",
] as const;
const ALLOWED_EXACT_KEYS = new Set(["GEMINI_API_KEY"]);

/** Allowlist prevents unrelated user secrets in a .env file from entering Decision/Vision config. */
export function isAllowedDecisionEnvKey(key: string): boolean {
  if (ALLOWED_EXACT_KEYS.has(key)) {
    return true;
  }
  return ALLOWED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function stripMatchingQuotes(rawValue: string): string {
  if (rawValue.length >= 2) {
    const first = rawValue[0];
    const last = rawValue[rawValue.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return rawValue.slice(1, -1);
    }
  }
  return rawValue;
}

/** Parse a POSIX .env snippet into an allowlisted key-value map. */
export function parseDecisionEnvFile(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const line = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trimStart()
      : trimmed;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    if (!isAllowedDecisionEnvKey(key)) {
      continue;
    }
    const rawValue = line.slice(eqIndex + 1).trim();
    const value = stripMatchingQuotes(rawValue);
    if (!value) {
      continue;
    }
    parsed[key] = value;
  }
  return parsed;
}

function readDecisionEnvFileSafe(filePath: string): Record<string, string> {
  try {
    return parseDecisionEnvFile(readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
}

export interface LoadDecisionEnvOptions {
  baseEnv?: Record<string, string | undefined>;
  cwd?: string;
  homeDir?: string;
  loadFiles?: boolean;
}

/**
 * Load allowlisted Decision / Vision settings into an in-memory env object without
 * mutating `process.env`. Precedence:
 * `baseEnv` > `<cwd>/.e2e/.env` > `<homeDir>/.config/mobile-e2e-mcp/decision.env`
 * > `<homeDir>/.config/mobile-e2e-mcp/vision.env`.
 */
export function loadDecisionEnv(
  options: LoadDecisionEnvOptions = {},
): Record<string, string | undefined> {
  const baseEnv = options.baseEnv ?? process.env;
  const merged: Record<string, string | undefined> = {};

  if (options.loadFiles !== false) {
    const homeDir = options.homeDir ?? os.homedir();
    const visionPath = path.join(homeDir, DEFAULT_USER_VISION_ENV_RELATIVE_PATH);
    const decisionPath = path.join(homeDir, DEFAULT_USER_DECISION_ENV_RELATIVE_PATH);
    const projectPath = path.join(
      options.cwd ?? process.cwd(),
      DEFAULT_PROJECT_DECISION_ENV_RELATIVE_PATH,
    );
    Object.assign(
      merged,
      readDecisionEnvFileSafe(visionPath),
      readDecisionEnvFileSafe(decisionPath),
      readDecisionEnvFileSafe(projectPath),
    );
  }

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && value !== "") {
      merged[key] = value;
    }
  }
  return merged;
}
