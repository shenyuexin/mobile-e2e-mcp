/**
 * Git-diff-driven verification planner. Narrows a verify suite to impacted
 * flows/journeys, falling back to the full suite whenever coverage is unsafe.
 */

import { execFileSync } from "node:child_process";
import path from "node:path";

export interface ImpactMapEntry {
  pattern: string;
  flows?: string[];
  journeys?: string[];
}

export interface DiffPlanInput {
  changedFiles: string[];
  availableFlows: readonly string[];
  availableJourneys: readonly string[];
  impactMap?: readonly ImpactMapEntry[];
  fullSuiteTriggers?: readonly string[];
}

export interface DiffPlanResult {
  fullSuiteFallback: boolean;
  fallbackReason?: string;
  changedFiles: string[];
  flows: string[];
  journeys: string[];
  matchedRules: string[];
}

const DEFAULT_FULL_SUITE_TRIGGERS = [
  "project.yaml",
  "project.yml",
  "package.json",
  "pnpm-lock.yaml",
  "navigation",
  "router",
  "app.",
  "theme",
];

function normalize(filePath: string): string {
  return filePath.split(path.sep).join("/").toLowerCase();
}

function stemsOf(filePath: string): string[] {
  return normalize(filePath)
    .split("/")
    .filter(Boolean)
    .flatMap((segment) =>
      segment
        .replace(/\.[^.]+$/, "")
        .split(/[._-]+/)
        .filter((token) => token.length > 2),
    )
    .map((token) => token.toLowerCase());
}

function matchesPattern(filePath: string, pattern: string): boolean {
  const target = normalize(filePath);
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("regex:")) {
    try {
      return new RegExp(trimmed.slice("regex:".length), "i").test(target);
    } catch {
      return false;
    }
  }
  return target.includes(normalize(trimmed));
}

function resolveAvailable(candidate: string, available: readonly string[]): string | undefined {
  const direct = available.find((item) => item === candidate);
  if (direct) return direct;
  const normalizedCandidate = normalize(candidate);
  return available.find((item) => normalize(item).endsWith(normalizedCandidate));
}

/** Plans the minimal safe subset of flows/journeys for a set of changed files. */
export function planVerificationFromDiff(input: DiffPlanInput): DiffPlanResult {
  const changed = Array.from(new Set(input.changedFiles.map((item) => item.trim()).filter(Boolean)));
  const base: DiffPlanResult = {
    fullSuiteFallback: false,
    changedFiles: changed,
    flows: [],
    journeys: [],
    matchedRules: [],
  };
  if (changed.length === 0) {
    return {
      ...base,
      fullSuiteFallback: true,
      fallbackReason: "No changed files were provided; running the full suite.",
    };
  }

  const triggers = input.fullSuiteTriggers ?? DEFAULT_FULL_SUITE_TRIGGERS;
  const sharedTrigger = changed.find((file) =>
    triggers.some((trigger) => matchesPattern(file, trigger)),
  );
  if (sharedTrigger) {
    return {
      ...base,
      fullSuiteFallback: true,
      fallbackReason: `Changed file '${sharedTrigger}' matches a shared config/routing/infrastructure trigger; running the full suite.`,
    };
  }

  const selectedFlows = new Set<string>();
  const selectedJourneys = new Set<string>();
  const matchedRules: string[] = [];

  for (const file of changed) {
    const normalized = normalize(file);
    const stems = stemsOf(file);
    let matched = false;

    const directFlow = input.availableFlows.find((flow) => normalize(flow).endsWith(normalized));
    if (directFlow) {
      selectedFlows.add(directFlow);
      matchedRules.push(`direct-flow:${file}`);
      matched = true;
    }
    const directJourney = input.availableJourneys.find((journey) => normalize(journey).endsWith(normalized));
    if (directJourney) {
      selectedJourneys.add(directJourney);
      matchedRules.push(`direct-journey:${file}`);
      matched = true;
    }

    for (const entry of input.impactMap ?? []) {
      if (!matchesPattern(file, entry.pattern)) continue;
      matched = true;
      matchedRules.push(`impact-map:${entry.pattern}`);
      for (const candidate of entry.flows ?? []) {
        const resolved = resolveAvailable(candidate, input.availableFlows);
        if (resolved) selectedFlows.add(resolved);
      }
      for (const candidate of entry.journeys ?? []) {
        const resolved = resolveAvailable(candidate, input.availableJourneys);
        if (resolved) selectedJourneys.add(resolved);
      }
    }

    if (!matched) {
      for (const stem of stems) {
        for (const flow of input.availableFlows) {
          if (normalize(flow).includes(stem)) {
            selectedFlows.add(flow);
            matchedRules.push(`stem:${stem}->${flow}`);
            matched = true;
          }
        }
        for (const journey of input.availableJourneys) {
          if (normalize(journey).includes(stem)) {
            selectedJourneys.add(journey);
            matchedRules.push(`stem:${stem}->${journey}`);
            matched = true;
          }
        }
      }
    }

    if (!matched) {
      return {
        ...base,
        fullSuiteFallback: true,
        fallbackReason: `Changed file '${file}' has no flow/journey mapping; running the full suite.`,
      };
    }
  }

  return {
    ...base,
    flows: Array.from(selectedFlows),
    journeys: Array.from(selectedJourneys),
    matchedRules,
  };
}

export interface GitDiffExecResult {
  stdout: string;
}

export type GitDiffExecFn = (args: string[]) => GitDiffExecResult;

const defaultExecFn: GitDiffExecFn = (args) => ({
  stdout: execFileSync("git", args, { encoding: "utf8" }),
});

/** Collects tracked modifications plus untracked files relative to `cwd`. */
export function collectChangedFilesFromGit(
  cwd: string,
  baseRef: string = "HEAD",
  execFn: GitDiffExecFn = defaultExecFn,
): string[] {
  const tracked = execFn(["-C", cwd, "diff", "--name-only", baseRef]).stdout;
  const untracked = execFn(["-C", cwd, "ls-files", "--others", "--exclude-standard"]).stdout;
  return Array.from(
    new Set(
      `${tracked}\n${untracked}`
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ).sort((a, b) => a.localeCompare(b));
}
