/**
 * Deterministic evidence redaction helpers for Explorer reports (`--redact`).
 * Protects emails, auth tokens/JWTs, phone numbers, UUIDs/simulator UDIDs,
 * local user filesystem paths, IPv4 addresses, and custom regex patterns.
 */

export interface ExplorerRedactionConfig {
  enabled: boolean;
  /** Extra regex pattern strings (applied globally) redacted as `[REDACTED:CUSTOM]`. */
  patterns?: string[];
  /** Redact email addresses (default: true when enabled). */
  emails?: boolean;
  /** Redact Bearer/JWT/API tokens (default: true when enabled). */
  tokens?: boolean;
  /** Redact phone numbers (default: true when enabled). */
  phones?: boolean;
  /** Redact UUIDs / simulator UDIDs (default: true when enabled). */
  deviceIds?: boolean;
  /** Redact macOS/Linux/Windows local user paths (default: true when enabled). */
  localPaths?: boolean;
  /** Redact IPv4 addresses (default: true when enabled). */
  ipAddresses?: boolean;
}

export interface ExplorerRedactionSummary {
  enabled: boolean;
  totalRedactions: number;
  countsByCategory: Record<string, number>;
}

const DEFAULT_SKIP_KEYS = new Set<string>([
  'configPath',
  'summaryPath',
  'htmlReportPath',
  'reportHtmlPath',
  'reportMdPath',
  'summaryJsonPath',
  'failureReviewJsonPath',
  'indexJsonPath',
  'screenshotPath',
  'runDir',
  'reportDir',
  'runId',
  'id',
  'screenId',
  'arrivedFrom',
]);

interface RedactionRule {
  category: string;
  regex: RegExp;
  replacement: string | ((match: string) => string);
}

function buildBuiltinRules(config: ExplorerRedactionConfig): RedactionRule[] {
  const rules: RedactionRule[] = [];

  if (config.tokens !== false) {
    rules.push(
      {
        category: 'tokens',
        regex: /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
        replacement: 'Bearer [REDACTED:TOKEN]',
      },
      {
        category: 'tokens',
        regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
        replacement: '[REDACTED:TOKEN]',
      },
      {
        category: 'tokens',
        regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})\b/g,
        replacement: '[REDACTED:TOKEN]',
      },
    );
  }

  if (config.emails !== false) {
    rules.push({
      category: 'emails',
      regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      replacement: '[REDACTED:EMAIL]',
    });
  }

  if (config.deviceIds !== false) {
    rules.push({
      category: 'deviceIds',
      regex: /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
      replacement: '[REDACTED:UDID]',
    });
  }

  if (config.localPaths !== false) {
    rules.push(
      {
        category: 'localPaths',
        regex: /\/(Users|home)\/[^/\s"'`<>]+/g,
        replacement: (m) => (m.startsWith('/home/') ? '/home/[REDACTED:USER]' : '/Users/[REDACTED:USER]'),
      },
      {
        category: 'localPaths',
        regex: /[A-Za-z]:\\Users\\[^\\\s"'`<>]+/g,
        replacement: (m) => `${m.slice(0, 2)}\\Users\\[REDACTED:USER]`,
      },
    );
  }

  if (config.ipAddresses !== false) {
    rules.push({
      category: 'ipAddresses',
      regex: /(?<![\dv.])(?:(?:25[0-5]|2[0-4]\d|1?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|1?\d\d?)(?![\d.])/g,
      replacement: '[REDACTED:IP]',
    });
  }

  if (config.phones !== false) {
    rules.push({
      category: 'phones',
      regex: /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}(?!\w)/g,
      replacement: '[REDACTED:PHONE]',
    });
  }

  for (const rawPattern of config.patterns ?? []) {
    const trimmed = rawPattern.trim();
    if (!trimmed) continue;
    try {
      rules.push({
        category: 'custom',
        regex: new RegExp(trimmed, 'g'),
        replacement: '[REDACTED:CUSTOM]',
      });
    } catch {
      // Invalid regex patterns are caught at CLI/config parse time; ignore safely here.
    }
  }

  return rules;
}

/**
 * Deterministically redacts sensitive text tokens from a string when `config.enabled` is true.
 */
export function redactText(
  text: string,
  config?: ExplorerRedactionConfig,
  accumulator?: Record<string, number>,
): string {
  if (!config?.enabled || !text) {
    return text;
  }

  let output = text;
  const rules = buildBuiltinRules(config);
  for (const rule of rules) {
    output = output.replace(rule.regex, (match) => {
      if (accumulator) {
        accumulator[rule.category] = (accumulator[rule.category] ?? 0) + 1;
      }
      return typeof rule.replacement === 'function' ? rule.replacement(match) : rule.replacement;
    });
  }
  return output;
}

/**
 * Recursively clones and redacts all string values in an Explorer JSON structure without
 * mutating the input or corrupting structural artifact keys/IDs.
 */
export function redactJsonValue<T>(
  value: T,
  config?: ExplorerRedactionConfig,
  accumulator?: Record<string, number>,
  skipKeys: ReadonlySet<string> = DEFAULT_SKIP_KEYS,
  currentKey?: string,
): T {
  if (!config?.enabled || value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    if (currentKey && skipKeys.has(currentKey)) {
      return value;
    }
    return redactText(value, config, accumulator) as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, config, accumulator, skipKeys)) as T;
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = redactJsonValue(val, config, accumulator, skipKeys, key);
    }
    return out as T;
  }

  return value;
}

/** Aggregates per-category redaction counters into a summary record. */
export function createRedactionSummary(
  enabled: boolean,
  countsByCategory: Record<string, number>,
): ExplorerRedactionSummary {
  const totalRedactions = Object.values(countsByCategory).reduce((sum, n) => sum + n, 0);
  return {
    enabled,
    totalRedactions,
    countsByCategory: { ...countsByCategory },
  };
}
