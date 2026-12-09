import { parseCliPlatform } from "./types.js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  isSupportedRunnerProfile,
  isToolSetName,
  SUPPORTED_RUNNER_PROFILES,
  type Platform,
  type RunnerProfile,
  type ToolSetName,
  type UiAuditContainmentRule,
} from "@mobile-e2e-mcp/contracts";

export const DEFAULT_PROJECT_CONFIG_PATH = ".e2e/config.yaml";

export interface ProjectE2EHooksConfig {
  healthUrl?: string;
  logsUrl?: string;
  cleanupUrl?: string;
}

export interface ProjectE2EExplorerConfig {
  mode?: "smoke" | "scoped" | "full";
  maxDepth?: number;
  output?: string;
  seedFlow?: string;
  seedUrl?: string;
  seedTapIds?: string[];
  scopeContainerId?: string;
  scopeBounds?: { x: number; y: number; width: number; height: number };
}

export interface ProjectE2EAuditConfig {
  baselinePath?: string;
  baselineMode?: "compare" | "update";
  output?: string;
  failOnRegression?: boolean;
  minCenterDistancePt?: number;
  floatingChromeIds?: string[];
  containmentRules?: UiAuditContainmentRule[];
  checkTextTruncation?: boolean;
  checkWrappedChips?: boolean;
}

export interface ProjectE2EVerifyConfig {
  flows?: string[];
  audit?: boolean;
  explore?: boolean;
  recordOnFailure?: boolean;
  suggestHeal?: boolean;
  failFast?: boolean;
  output?: string;
  probeConfig?: string;
  matrixConfig?: string;
  /** Programmatic journey files (`.mjs` / `.js` / `.ts`). */
  journeys?: string[];
  /** Directory scanned for `*.journey.*` files. */
  journeySuite?: string;
  /** Concurrent matrix workers, clamped to 1..8. */
  concurrency?: number;
  /** Optional cap on simultaneously claimed targets/devices. */
  claimCeiling?: number;
  /** Changed-file pattern -> flows/journeys mapping for `--plan-from-diff`. */
  impactMap?: Array<{ pattern: string; flows?: string[]; journeys?: string[] }>;
}

export interface ProjectE2EConfig {
  version: 1;
  appId?: string;
  appBundlePath?: string;
  platform?: Platform;
  deviceId?: string;
  runnerProfile?: RunnerProfile;
  /** Detected project build command (informational; not executed by init). */
  buildCommand?: string;
  policyProfile?: string;
  harnessConfigPath?: string;
  flowPath?: string;
  toolset?: ToolSetName;
  launchEnv?: Record<string, string>;
  hooks?: ProjectE2EHooksConfig;
  explorer?: ProjectE2EExplorerConfig;
  audit?: ProjectE2EAuditConfig;
  verify?: ProjectE2EVerifyConfig;
}

const VALID_RUNNER_PROFILES = new Set<string>(SUPPORTED_RUNNER_PROFILES);

const VALID_EXPLORER_MODES = new Set(["smoke", "scoped", "full"]);

function formatYamlScalar(value: string): string {
  if (/^[A-Za-z0-9_./-]+$/.test(value)) {
    return value;
  }
  return JSON.stringify(value);
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1] ?? "")) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function parseKeyValueLine(raw: string): { key: string; value: string } | undefined {
  const colonIdx = raw.indexOf(":");
  if (colonIdx <= 0) {
    return undefined;
  }
  const key = unquoteYamlScalar(raw.slice(0, colonIdx).trim());
  const value = raw.slice(colonIdx + 1).trim();
  return { key, value };
}

function parseStringListValue(raw: unknown): string[] | undefined {
  if (Array.isArray(raw)) {
    const items = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
    return items.length > 0 ? items : undefined;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parseStringListValue(parsed);
        }
      } catch {
        // Fall back to comma-separated parsing.
      }
    }
    const items = trimmed.split(",").map((item) => item.trim()).filter(Boolean);
    return items.length > 0 ? items : undefined;
  }
  return undefined;
}

function parseContainmentRuleToken(token: string): UiAuditContainmentRule | undefined {
  const parts = token.split(":");
  const targetIdPrefix = parts[0]?.trim() ?? "";
  const containerId = parts[1]?.trim() ?? "";
  const toleranceRaw = parts[2]?.trim();
  if (!targetIdPrefix || !containerId) {
    return undefined;
  }
  const tolerancePt = toleranceRaw ? Number(toleranceRaw) : undefined;
  if (toleranceRaw && (!Number.isFinite(tolerancePt) || (tolerancePt ?? 0) < 0)) {
    return undefined;
  }
  return {
    targetIdPrefix,
    containerId,
    ...(tolerancePt !== undefined ? { tolerancePt } : {}),
  };
}

function parseContainmentRulesValue(raw: unknown): UiAuditContainmentRule[] | undefined {
  const candidate =
    typeof raw === "string" && raw.trim().startsWith("[")
      ? (() => {
          try {
            return JSON.parse(raw);
          } catch {
            return raw;
          }
        })()
      : raw;
  if (Array.isArray(candidate)) {
    const rules: UiAuditContainmentRule[] = [];
    for (const item of candidate) {
      if (typeof item === "string") {
        const parsed = parseContainmentRuleToken(item);
        if (parsed) rules.push(parsed);
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const obj = item as Record<string, unknown>;
        const targetIdPrefix = typeof obj.targetIdPrefix === "string" ? obj.targetIdPrefix.trim() : "";
        const containerId = typeof obj.containerId === "string" ? obj.containerId.trim() : "";
        const toleranceRaw = obj.tolerancePt;
        const tolerancePt = typeof toleranceRaw === "string" ? Number(toleranceRaw) : toleranceRaw;
        if (
          targetIdPrefix &&
          containerId &&
          (tolerancePt === undefined || (typeof tolerancePt === "number" && Number.isFinite(tolerancePt) && tolerancePt >= 0))
        ) {
          rules.push({
            targetIdPrefix,
            containerId,
            ...(tolerancePt !== undefined ? { tolerancePt } : {}),
          });
        }
      }
    }
    return rules.length > 0 ? rules : undefined;
  }
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    const rules = candidate
      .split(",")
      .map((token) => parseContainmentRuleToken(token.trim()))
      .filter((rule): rule is UiAuditContainmentRule => Boolean(rule));
    return rules.length > 0 ? rules : undefined;
  }
  return undefined;
}

function coerceParsedRecord(rawObj: Record<string, unknown>): ProjectE2EConfig {
  const config: ProjectE2EConfig = { version: 1 };
  if (typeof rawObj.appId === "string" && rawObj.appId.length > 0) config.appId = rawObj.appId;
  if (typeof rawObj.appBundlePath === "string" && rawObj.appBundlePath.length > 0) {
    config.appBundlePath = rawObj.appBundlePath;
  }
  const parsedPlatform = typeof rawObj.platform === "string" ? parseCliPlatform(rawObj.platform) : undefined;
  if (parsedPlatform) config.platform = parsedPlatform;
  if (typeof rawObj.deviceId === "string" && rawObj.deviceId.length > 0) config.deviceId = rawObj.deviceId;
  if (typeof rawObj.runnerProfile === "string" && isSupportedRunnerProfile(rawObj.runnerProfile)) {
    config.runnerProfile = rawObj.runnerProfile as RunnerProfile;
  }
  if (typeof rawObj.buildCommand === "string" && rawObj.buildCommand.length > 0) {
    config.buildCommand = rawObj.buildCommand;
  }
  if (typeof rawObj.policyProfile === "string" && rawObj.policyProfile.length > 0) config.policyProfile = rawObj.policyProfile;
  if (typeof rawObj.harnessConfigPath === "string" && rawObj.harnessConfigPath.length > 0) {
    config.harnessConfigPath = rawObj.harnessConfigPath;
  }
  if (typeof rawObj.flowPath === "string" && rawObj.flowPath.length > 0) config.flowPath = rawObj.flowPath;
  if (isToolSetName(rawObj.toolset)) config.toolset = rawObj.toolset;

  if (rawObj.launchEnv && typeof rawObj.launchEnv === "object" && !Array.isArray(rawObj.launchEnv)) {
    const entries = Object.entries(rawObj.launchEnv as Record<string, unknown>)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string" || typeof entry[1] === "number" || typeof entry[1] === "boolean")
      .map(([k, v]) => [k, String(v)] as const);
    if (entries.length > 0) {
      config.launchEnv = Object.fromEntries(entries);
    }
  }

  if (rawObj.hooks && typeof rawObj.hooks === "object" && !Array.isArray(rawObj.hooks)) {
    const hooksObj = rawObj.hooks as Record<string, unknown>;
    const hooks: ProjectE2EHooksConfig = {};
    if (typeof hooksObj.healthUrl === "string" && hooksObj.healthUrl.length > 0) hooks.healthUrl = hooksObj.healthUrl;
    if (typeof hooksObj.logsUrl === "string" && hooksObj.logsUrl.length > 0) hooks.logsUrl = hooksObj.logsUrl;
    if (typeof hooksObj.cleanupUrl === "string" && hooksObj.cleanupUrl.length > 0) hooks.cleanupUrl = hooksObj.cleanupUrl;
    if (Object.keys(hooks).length > 0) config.hooks = hooks;
  }

  if (rawObj.explorer && typeof rawObj.explorer === "object" && !Array.isArray(rawObj.explorer)) {
    const expObj = rawObj.explorer as Record<string, unknown>;
    const explorer: ProjectE2EExplorerConfig = {};
    if (typeof expObj.mode === "string" && VALID_EXPLORER_MODES.has(expObj.mode)) {
      explorer.mode = expObj.mode as "smoke" | "scoped" | "full";
    }
    if (typeof expObj.maxDepth === "number" && Number.isFinite(expObj.maxDepth) && expObj.maxDepth > 0) {
      explorer.maxDepth = Math.floor(expObj.maxDepth);
    }
    if (typeof expObj.output === "string" && expObj.output.length > 0) explorer.output = expObj.output;
    if (typeof expObj.seedFlow === "string" && expObj.seedFlow.length > 0) explorer.seedFlow = expObj.seedFlow;
    if (typeof expObj.seedUrl === "string" && expObj.seedUrl.length > 0) explorer.seedUrl = expObj.seedUrl;
    if (typeof expObj.scopeContainerId === "string" && expObj.scopeContainerId.length > 0) {
      explorer.scopeContainerId = expObj.scopeContainerId;
    }
    if (Array.isArray(expObj.seedTapIds)) {
      const ids = expObj.seedTapIds.filter((id): id is string => typeof id === "string" && id.length > 0);
      if (ids.length > 0) explorer.seedTapIds = ids;
    } else if (typeof expObj.seedTapIds === "string" && expObj.seedTapIds.length > 0) {
      const ids = expObj.seedTapIds.split(",").map((id) => id.trim()).filter(Boolean);
      if (ids.length > 0) explorer.seedTapIds = ids;
    }
    if (typeof expObj.scopeBounds === "string") {
      const parts = expObj.scopeBounds.split(",").map((part) => Number(part.trim()));
      if (
        parts.length === 4 &&
        parts.every((part) => Number.isFinite(part)) &&
        parts[2]! > 0 &&
        parts[3]! > 0
      ) {
        explorer.scopeBounds = { x: parts[0]!, y: parts[1]!, width: parts[2]!, height: parts[3]! };
      }
    }
    if (Object.keys(explorer).length > 0) config.explorer = explorer;
  }

  if (rawObj.audit && typeof rawObj.audit === "object" && !Array.isArray(rawObj.audit)) {
    const auditObj = rawObj.audit as Record<string, unknown>;
    const audit: ProjectE2EAuditConfig = {};
    if (typeof auditObj.baselinePath === "string" && auditObj.baselinePath.length > 0) {
      audit.baselinePath = auditObj.baselinePath;
    }
    if (auditObj.baselineMode === "compare" || auditObj.baselineMode === "update") {
      audit.baselineMode = auditObj.baselineMode;
    }
    if (typeof auditObj.output === "string" && auditObj.output.length > 0) {
      audit.output = auditObj.output;
    }
    if (typeof auditObj.failOnRegression === "boolean") {
      audit.failOnRegression = auditObj.failOnRegression;
    } else if (auditObj.failOnRegression === "true" || auditObj.failOnRegression === "false") {
      audit.failOnRegression = auditObj.failOnRegression === "true";
    }
    const rawDistance =
      typeof auditObj.minCenterDistancePt === "string"
        ? Number(auditObj.minCenterDistancePt)
        : auditObj.minCenterDistancePt;
    if (typeof rawDistance === "number" && Number.isFinite(rawDistance) && rawDistance > 0) {
      audit.minCenterDistancePt = rawDistance;
    }
    const floatingChromeIds = parseStringListValue(auditObj.floatingChromeIds);
    if (floatingChromeIds) {
      audit.floatingChromeIds = floatingChromeIds;
    }
    const containmentRules = parseContainmentRulesValue(auditObj.containmentRules);
    if (containmentRules) {
      audit.containmentRules = containmentRules;
    }
    if (typeof auditObj.checkTextTruncation === "boolean") {
      audit.checkTextTruncation = auditObj.checkTextTruncation;
    } else if (auditObj.checkTextTruncation === "true" || auditObj.checkTextTruncation === "false") {
      audit.checkTextTruncation = auditObj.checkTextTruncation === "true";
    }
    if (typeof auditObj.checkWrappedChips === "boolean") {
      audit.checkWrappedChips = auditObj.checkWrappedChips;
    } else if (auditObj.checkWrappedChips === "true" || auditObj.checkWrappedChips === "false") {
      audit.checkWrappedChips = auditObj.checkWrappedChips === "true";
    }
    if (Object.keys(audit).length > 0) config.audit = audit;
  }

  if (rawObj.verify && typeof rawObj.verify === "object" && !Array.isArray(rawObj.verify)) {
    const verifyObj = rawObj.verify as Record<string, unknown>;
    const verify: ProjectE2EVerifyConfig = {};
    if (Array.isArray(verifyObj.flows)) {
      const flows = verifyObj.flows
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim());
      if (flows.length > 0) verify.flows = flows;
    }
    const readBool = (val: unknown): boolean | undefined => {
      if (typeof val === "boolean") return val;
      if (val === "true") return true;
      if (val === "false") return false;
      return undefined;
    };
    const auditFlag = readBool(verifyObj.audit);
    if (auditFlag !== undefined) verify.audit = auditFlag;
    const exploreFlag = readBool(verifyObj.explore);
    if (exploreFlag !== undefined) verify.explore = exploreFlag;
    const recFlag = readBool(verifyObj.recordOnFailure);
    if (recFlag !== undefined) verify.recordOnFailure = recFlag;
    const healFlag = readBool(verifyObj.suggestHeal);
    if (healFlag !== undefined) verify.suggestHeal = healFlag;
    const failFastFlag = readBool(verifyObj.failFast);
    if (failFastFlag !== undefined) verify.failFast = failFastFlag;
    if (typeof verifyObj.output === "string" && verifyObj.output.length > 0) {
      verify.output = verifyObj.output;
    }
    if (typeof verifyObj.probeConfig === "string" && verifyObj.probeConfig.length > 0) {
      verify.probeConfig = verifyObj.probeConfig;
    }
    if (typeof verifyObj.matrixConfig === "string" && verifyObj.matrixConfig.length > 0) {
      verify.matrixConfig = verifyObj.matrixConfig;
    }
    if (Array.isArray(verifyObj.journeys)) {
      const journeys = verifyObj.journeys
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim());
      if (journeys.length > 0) verify.journeys = journeys;
    }
    if (typeof verifyObj.journeySuite === "string" && verifyObj.journeySuite.length > 0) {
      verify.journeySuite = verifyObj.journeySuite;
    }
    const readPositiveInt = (value: unknown): number | undefined => {
      const num = typeof value === "string" ? Number(value) : value;
      return typeof num === "number" && Number.isFinite(num) ? Math.floor(num) : undefined;
    };
    const concurrency = readPositiveInt(verifyObj.concurrency);
    if (concurrency !== undefined) verify.concurrency = Math.max(1, Math.min(8, concurrency));
    const claimCeiling = readPositiveInt(verifyObj.claimCeiling);
    if (claimCeiling !== undefined && claimCeiling >= 1) verify.claimCeiling = claimCeiling;
    const rawImpactMap = typeof verifyObj.impactMap === "string"
      ? (() => { try { return JSON.parse(verifyObj.impactMap); } catch { return undefined; } })()
      : verifyObj.impactMap;
    if (Array.isArray(rawImpactMap)) {
      const impactMap = rawImpactMap
        .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry))
        .map((entry) => {
          const normalized: { pattern: string; flows?: string[]; journeys?: string[] } = {
            pattern: typeof entry.pattern === "string" ? entry.pattern.trim() : "",
          };
          const readList = (value: unknown): string[] | undefined =>
            Array.isArray(value)
              ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
              : undefined;
          const flows = readList(entry.flows);
          const journeys = readList(entry.journeys);
          if (flows) normalized.flows = flows;
          if (journeys) normalized.journeys = journeys;
          return normalized;
        })
        .filter((entry) => entry.pattern.length > 0);
      if (impactMap.length > 0) verify.impactMap = impactMap;
    }
    if (Object.keys(verify).length > 0) config.verify = verify;
  }

  return config;
}

export function serializeProjectConfigYaml(config: ProjectE2EConfig): string {
  const lines: string[] = [
    "# mobile-e2e-mcp project configuration",
    "# Generated by `mobile-e2e-mcp init`",
    `version: ${config.version ?? 1}`,
  ];

  if (config.platform) lines.push(`platform: ${config.platform}`);
  if (config.appId) lines.push(`appId: ${formatYamlScalar(config.appId)}`);
  if (config.appBundlePath) lines.push(`appBundlePath: ${formatYamlScalar(config.appBundlePath)}`);
  if (config.deviceId) lines.push(`deviceId: ${formatYamlScalar(config.deviceId)}`);
  if (config.runnerProfile) lines.push(`runnerProfile: ${config.runnerProfile}`);
  if (config.buildCommand) lines.push(`buildCommand: ${formatYamlScalar(config.buildCommand)}`);
  if (config.policyProfile) lines.push(`policyProfile: ${formatYamlScalar(config.policyProfile)}`);
  if (config.harnessConfigPath) lines.push(`harnessConfigPath: ${formatYamlScalar(config.harnessConfigPath)}`);
  if (config.flowPath) lines.push(`flowPath: ${formatYamlScalar(config.flowPath)}`);
  if (config.toolset) lines.push(`toolset: ${config.toolset}`);

  const launchEnvEntries = Object.entries(config.launchEnv ?? {});
  if (launchEnvEntries.length > 0) {
    lines.push("launchEnv:");
    for (const [key, value] of launchEnvEntries) {
      lines.push(`  ${key}: ${formatYamlScalar(value)}`);
    }
  } else {
    lines.push("# launchEnv:");
    lines.push("#   UITEST_MODE: \"1\"");
  }

  if (config.hooks && Object.keys(config.hooks).length > 0) {
    lines.push("hooks:");
    if (config.hooks.healthUrl) lines.push(`  healthUrl: ${formatYamlScalar(config.hooks.healthUrl)}`);
    if (config.hooks.logsUrl) lines.push(`  logsUrl: ${formatYamlScalar(config.hooks.logsUrl)}`);
    if (config.hooks.cleanupUrl) lines.push(`  cleanupUrl: ${formatYamlScalar(config.hooks.cleanupUrl)}`);
  } else {
    lines.push("# hooks:");
    lines.push("#   healthUrl: http://127.0.0.1:8080/health");
  }

  if (config.explorer && Object.keys(config.explorer).length > 0) {
    lines.push("explorer:");
    if (config.explorer.mode) lines.push(`  mode: ${config.explorer.mode}`);
    if (config.explorer.maxDepth !== undefined) lines.push(`  maxDepth: ${config.explorer.maxDepth}`);
    if (config.explorer.output) lines.push(`  output: ${formatYamlScalar(config.explorer.output)}`);
    if (config.explorer.seedFlow) lines.push(`  seedFlow: ${formatYamlScalar(config.explorer.seedFlow)}`);
    if (config.explorer.seedUrl) lines.push(`  seedUrl: ${formatYamlScalar(config.explorer.seedUrl)}`);
    if (config.explorer.seedTapIds?.length) {
      lines.push(`  seedTapIds: ${formatYamlScalar(config.explorer.seedTapIds.join(","))}`);
    }
    if (config.explorer.scopeContainerId) {
      lines.push(`  scopeContainerId: ${formatYamlScalar(config.explorer.scopeContainerId)}`);
    }
    if (config.explorer.scopeBounds) {
      const b = config.explorer.scopeBounds;
      lines.push(`  scopeBounds: ${b.x},${b.y},${b.width},${b.height}`);
    }
  } else {
    lines.push("explorer:");
    lines.push("  mode: scoped");
    lines.push("  output: ./explorer-reports");
  }

  if (config.audit && Object.keys(config.audit).length > 0) {
    lines.push("audit:");
    if (config.audit.baselinePath) lines.push(`  baselinePath: ${formatYamlScalar(config.audit.baselinePath)}`);
    if (config.audit.baselineMode) lines.push(`  baselineMode: ${config.audit.baselineMode}`);
    if (config.audit.output) lines.push(`  output: ${formatYamlScalar(config.audit.output)}`);
    if (config.audit.failOnRegression !== undefined) {
      lines.push(`  failOnRegression: ${config.audit.failOnRegression}`);
    }
    if (config.audit.minCenterDistancePt !== undefined) {
      lines.push(`  minCenterDistancePt: ${config.audit.minCenterDistancePt}`);
    }
    if (config.audit.floatingChromeIds && config.audit.floatingChromeIds.length > 0) {
      lines.push(`  floatingChromeIds: ${formatYamlScalar(config.audit.floatingChromeIds.join(","))}`);
    }
    if (config.audit.containmentRules && config.audit.containmentRules.length > 0) {
      lines.push(`  containmentRules: ${JSON.stringify(config.audit.containmentRules)}`);
    }
    if (config.audit.checkTextTruncation !== undefined) {
      lines.push(`  checkTextTruncation: ${config.audit.checkTextTruncation}`);
    }
  }

  if (config.verify && Object.keys(config.verify).length > 0) {
    lines.push("verify:");
    if (config.verify.flows && config.verify.flows.length > 0) {
      lines.push("  flows:");
      for (const flowItem of config.verify.flows) {
        lines.push(`    - ${formatYamlScalar(flowItem)}`);
      }
    }
    if (config.verify.audit !== undefined) lines.push(`  audit: ${config.verify.audit}`);
    if (config.verify.explore !== undefined) lines.push(`  explore: ${config.verify.explore}`);
    if (config.verify.recordOnFailure !== undefined) lines.push(`  recordOnFailure: ${config.verify.recordOnFailure}`);
    if (config.verify.suggestHeal !== undefined) lines.push(`  suggestHeal: ${config.verify.suggestHeal}`);
    if (config.verify.failFast !== undefined) lines.push(`  failFast: ${config.verify.failFast}`);
    if (config.verify.output) lines.push(`  output: ${formatYamlScalar(config.verify.output)}`);
    if (config.verify.probeConfig) lines.push(`  probeConfig: ${formatYamlScalar(config.verify.probeConfig)}`);
    if (config.verify.matrixConfig) lines.push(`  matrixConfig: ${formatYamlScalar(config.verify.matrixConfig)}`);
    if (config.verify.journeys && config.verify.journeys.length > 0) {
      lines.push("  journeys:");
      for (const journey of config.verify.journeys) {
        lines.push(`    - ${formatYamlScalar(journey)}`);
      }
    }
    if (config.verify.journeySuite) lines.push(`  journeySuite: ${formatYamlScalar(config.verify.journeySuite)}`);
    if (config.verify.concurrency !== undefined) lines.push(`  concurrency: ${config.verify.concurrency}`);
    if (config.verify.claimCeiling !== undefined) lines.push(`  claimCeiling: ${config.verify.claimCeiling}`);
    if (config.verify.impactMap && config.verify.impactMap.length > 0) {
      lines.push(`  impactMap: ${JSON.stringify(config.verify.impactMap)}`);
    }
  }

  lines.push("");
  return lines.join("\n");
}

export function parseProjectConfigYaml(raw: string): ProjectE2EConfig {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { version: 1 };
  }
  if (trimmed.startsWith("{")) {
    const parsedJson = JSON.parse(trimmed) as Record<string, unknown>;
    return coerceParsedRecord(parsedJson);
  }

  const root: Record<string, unknown> = { version: 1 };
  let activeSection: "launchEnv" | "hooks" | "explorer" | "audit" | "verify" | undefined;
  let activeVerifyListKey: "flows" | "journeys" | undefined;

  for (const rawLine of raw.split(/\r?\n/)) {
    const withoutComment = stripInlineComment(rawLine);
    if (!withoutComment.trim()) {
      continue;
    }

    const indent = withoutComment.length - withoutComment.trimStart().length;
    const content = withoutComment.trim();

    if (indent > 0 && activeSection === "verify" && activeVerifyListKey && content.startsWith("- ")) {
      const verifyObj = (root.verify as Record<string, unknown>) ?? {};
      const list = Array.isArray(verifyObj[activeVerifyListKey])
        ? (verifyObj[activeVerifyListKey] as string[])
        : [];
      const item = unquoteYamlScalar(content.slice(2));
      if (item.length > 0) {
        list.push(item);
      }
      verifyObj[activeVerifyListKey] = list;
      root.verify = verifyObj;
      continue;
    }

    const kv = parseKeyValueLine(content);
    if (!kv) {
      continue;
    }

    if (indent === 0) {
      activeSection = undefined;
      activeVerifyListKey = undefined;
      if (kv.value.length === 0) {
        if (
          kv.key === "launchEnv" ||
          kv.key === "hooks" ||
          kv.key === "explorer" ||
          kv.key === "audit" ||
          kv.key === "verify"
        ) {
          activeSection = kv.key;
          if (!root[kv.key]) {
            root[kv.key] = {};
          }
        }
        continue;
      }
      const unquoted = unquoteYamlScalar(kv.value);
      if (kv.key === "version") {
        const num = Number(unquoted);
        root.version = Number.isFinite(num) ? num : 1;
      } else {
        root[kv.key] = unquoted;
      }
      continue;
    }

    if (indent > 0 && activeSection) {
      const sectionObj = (root[activeSection] as Record<string, unknown>) ?? {};
      if (
        activeSection === "verify" &&
        (kv.key === "flows" || kv.key === "journeys") &&
        kv.value.length === 0
      ) {
        activeVerifyListKey = kv.key;
        if (!Array.isArray(sectionObj[kv.key])) {
          sectionObj[kv.key] = [];
        }
        root.verify = sectionObj;
        continue;
      }
      activeVerifyListKey = undefined;
      if (kv.value.length > 0) {
        const unquoted = unquoteYamlScalar(kv.value);
        if (activeSection === "explorer" && kv.key === "maxDepth") {
          const parsedDepth = Number(unquoted);
          if (Number.isFinite(parsedDepth) && parsedDepth > 0) {
            sectionObj.maxDepth = Math.floor(parsedDepth);
          }
        } else if (
          (activeSection === "audit" &&
            (kv.key === "failOnRegression" || kv.key === "checkTextTruncation")) ||
          (activeSection === "verify" &&
            (kv.key === "audit" ||
              kv.key === "explore" ||
              kv.key === "recordOnFailure" ||
              kv.key === "suggestHeal" ||
              kv.key === "failFast"))
        ) {
          sectionObj[kv.key] = unquoted === "true";
        } else {
          sectionObj[kv.key] = unquoted;
        }
        root[activeSection] = sectionObj;
      }
    }
  }

  return coerceParsedRecord(root);
}

export async function loadProjectConfig(
  cwd: string = process.cwd(),
  explicitPath?: string,
): Promise<{ path: string; config: ProjectE2EConfig } | undefined> {
  const targetPath = path.resolve(cwd, explicitPath ?? DEFAULT_PROJECT_CONFIG_PATH);
  if (!existsSync(targetPath)) {
    if (explicitPath) {
      throw new Error(`Project E2E config not found: ${targetPath}`);
    }
    return undefined;
  }

  const content = await readFile(targetPath, "utf8");
  return {
    path: targetPath,
    config: parseProjectConfigYaml(content),
  };
}
