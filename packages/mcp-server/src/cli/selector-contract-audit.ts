/**
 * Static selector contract audit: compares selector literals referenced by
 * flows/journeys with identifiers declared in app source, without executing
 * any device or build commands.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface SelectorAuditInput {
  flowsDir: string;
  appSourceDir?: string;
}

export interface SelectorAuditResult {
  flowsScanned: string[];
  sourceFilesScanned: string[];
  totalSelectorsReferenced: number;
  matchedSelectors: string[];
  missingInAppSource: string[];
  dynamicSelectorsSkipped: string[];
  passed: boolean;
}

const FLOW_FILE_RE = /\.(ya?ml)$/i;
const JOURNEY_FILE_RE = /\.journey\.(mjs|js|ts)$/i;
const SOURCE_FILE_RE = /\.(swift|js|jsx|ts|tsx|dart|xml|kt)$/i;

const SOURCE_PATTERNS: Record<string, RegExp[]> = {
  swift: [
    /\.accessibilityIdentifier\(\s*["']([^"']+)["']\s*\)/g,
    /accessibilityIdentifier\s*=\s*["']([^"']+)["']/g,
  ],
  js: [/\b(?:testID|nativeID)\s*[=:]\s*["']([^"']+)["']/g],
  ts: [/\b(?:testID|nativeID)\s*[=:]\s*["']([^"']+)["']/g],
  tsx: [/\b(?:testID|nativeID)\s*[=:]\s*["']([^"']+)["']/g],
  dart: [
    /ValueKey\(\s*["']([^"']+)["']\s*\)/g,
    /\bidentifier\s*:\s*["']([^"']+)["']/g,
  ],
  xml: [/@\+id\/([A-Za-z0-9_.-]+)/g],
  kt: [/testTag\(\s*["']([^"']+)["']\s*\)/g],
};

function listFilesRecursive(dir: string, accept: (name: string) => boolean): string[] {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && accept(entry.name)) {
        out.push(abs);
      }
    }
  };
  walk(dir);
  return out.sort((a, b) => a.localeCompare(b));
}

function unquote(value: string): string {
  const trimmed = value.trim().replace(/[,}\]]+$/, "").trim();
  const match = trimmed.match(/^(['"`])([\s\S]*)\1$/);
  return match ? match[2]! : trimmed;
}

function isDynamicSelector(value: string): boolean {
  return (
    value.includes("${") ||
    value.startsWith("/") ||
    value.includes(".*") ||
    value.includes("\\") ||
    /^\^.*\$$/.test(value)
  );
}

function extractFlowSelectors(content: string, fileName: string, dynamic: string[]): string[] {
  const selectors: string[] = [];
  const isJourney = JOURNEY_FILE_RE.test(fileName);
  if (isJourney) {
    const literalRe = /(['"`])([^'"`\n]{2,200})\1/g;
    for (const match of content.matchAll(literalRe)) {
      const value = match[2] ?? "";
      if (!value.includes(".") && !value.includes("/") && !value.includes("_")) continue;
      if (isDynamicSelector(value)) {
        dynamic.push(value);
        continue;
      }
      selectors.push(value);
    }
    return selectors;
  }
  const lineRe = /^\s*(?:-\s*)?(?:id|resourceId)\s*:\s*(.+)$/gm;
  for (const match of content.matchAll(lineRe)) {
    const value = unquote(match[1] ?? "");
    if (!value) continue;
    if (isDynamicSelector(value)) {
      dynamic.push(value);
      continue;
    }
    selectors.push(value);
  }
  return selectors;
}

function extractSourceSelectors(content: string, fileName: string): string[] {
  const ext = path.extname(fileName).slice(1).toLowerCase();
  const patterns = SOURCE_PATTERNS[ext];
  if (!patterns) return [];
  const selectors: string[] = [];
  for (const pattern of patterns) {
    for (const match of content.matchAll(pattern)) {
      const value = match[1];
      if (value) selectors.push(value);
    }
  }
  return selectors;
}

/** Audits flow/journey selector references against app-source declarations. */
export function auditSelectorContracts(input: SelectorAuditInput): SelectorAuditResult {
  const flowFiles = listFilesRecursive(
    input.flowsDir,
    (name) => FLOW_FILE_RE.test(name) || JOURNEY_FILE_RE.test(name),
  );
  const dynamicSelectorsSkipped: string[] = [];
  const referenced = new Set<string>();
  for (const filePath of flowFiles) {
    const content = readFileSync(filePath, "utf8");
    for (const selector of extractFlowSelectors(content, path.basename(filePath), dynamicSelectorsSkipped)) {
      referenced.add(selector);
    }
  }

  const sourceFiles = input.appSourceDir
    ? listFilesRecursive(input.appSourceDir, (name) => SOURCE_FILE_RE.test(name))
    : [];
  const declared = new Set<string>();
  for (const filePath of sourceFiles) {
    const content = readFileSync(filePath, "utf8");
    for (const selector of extractSourceSelectors(content, path.basename(filePath))) {
      declared.add(selector);
    }
  }

  const all = Array.from(referenced).sort((a, b) => a.localeCompare(b));
  const matchedSelectors = input.appSourceDir ? all.filter((selector) => declared.has(selector)) : all;
  const missingInAppSource = input.appSourceDir ? all.filter((selector) => !declared.has(selector)) : [];
  const dynamicUnique = Array.from(new Set(dynamicSelectorsSkipped)).sort((a, b) => a.localeCompare(b));

  return {
    flowsScanned: flowFiles,
    sourceFilesScanned: sourceFiles,
    totalSelectorsReferenced: all.length,
    matchedSelectors,
    missingInAppSource,
    dynamicSelectorsSkipped: dynamicUnique,
    passed: missingInAppSource.length === 0,
  };
}
