import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_USER_VISION_ENV_RELATIVE_PATH = path.join(
  ".config",
  "mobile-e2e-mcp",
  "vision.env",
);
export const DEFAULT_PROJECT_VISION_ENV_RELATIVE_PATH = path.join(".e2e", ".env");

const ALLOWED_KEY_PREFIXES = ["M2E_VISUAL_", "M2E_VISION_", "M2E_GEMINI_"] as const;
const ALLOWED_EXACT_KEYS = new Set(["GEMINI_API_KEY"]);

/** Allowlist prevents unrelated user secrets in a .env file from entering Vision config. */
export function isAllowedVisionEnvKey(key: string): boolean {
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
export function parseVisionEnvFile(content: string): Record<string, string> {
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
    if (!isAllowedVisionEnvKey(key)) {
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

function readVisionEnvFileSafe(filePath: string): Record<string, string> {
  try {
    return parseVisionEnvFile(readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
}

export interface LoadVisionEnvOptions {
  baseEnv?: Record<string, string | undefined>;
  cwd?: string;
  homeDir?: string;
  loadFiles?: boolean;
}

/**
 * Load allowlisted Vision 2.0 settings into an in-memory env object without
 * mutating `process.env`. Precedence: `baseEnv` > `<cwd>/.e2e/.env` >
 * `<homeDir>/.config/mobile-e2e-mcp/vision.env`.
 */
export function loadVisionEnv(
  options: LoadVisionEnvOptions = {},
): Record<string, string | undefined> {
  const baseEnv = options.baseEnv ?? process.env;
  const merged: Record<string, string | undefined> = {};

  if (options.loadFiles !== false) {
    const userPath = path.join(
      options.homeDir ?? os.homedir(),
      DEFAULT_USER_VISION_ENV_RELATIVE_PATH,
    );
    const projectPath = path.join(
      options.cwd ?? process.cwd(),
      DEFAULT_PROJECT_VISION_ENV_RELATIVE_PATH,
    );
    Object.assign(merged, readVisionEnvFileSafe(userPath), readVisionEnvFileSafe(projectPath));
  }

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && value !== "") {
      merged[key] = value;
    }
  }
  return merged;
}
