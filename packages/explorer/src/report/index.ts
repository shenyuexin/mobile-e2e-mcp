/**
 * Main entry point for report generation.
 *
 * Orchestrates module inference, summary JSON, Markdown report, Mermaid graph,
 * config snapshot, and index management.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ExplorerConfig,
  FailureEntry,
  PageEntry,
  StateGraphSummary,
  TransitionLifecycleSummary,
} from '../types.js';
import { generateAsciiTree } from './ascii.js';
import {
  attachFailureReviewVisualBaselineComparisons,
  generateFailureReviewJson,
  generateFailureReviewMarkdown,
} from './failure-review.js';
import { createRunComparison, loadRunArtifacts } from './diff-report.js';
import { generateHtmlReport } from './html-report.js';
import { updateIndex } from './index-manager.js';
import { generateMarkdown } from './markdown.js';
import { inferModules } from './modules.js';
import {
  createRedactionSummary,
  redactJsonValue,
  redactText,
  type ExplorerRedactionConfig,
  type ExplorerRedactionSummary,
} from './redaction.js';
import { generateSummaryJson, resolveRunId, type RunIndexEntry } from './summary.js';

/** Options for report generation. */
export interface ReportOpts {
  /** Whether the exploration was partial/aborted. */
  partial: boolean;
  /** Reason for abortion, if applicable. */
  abortReason?: string;
  /** Total duration in milliseconds. */
  durationMs: number;
  /** ISO timestamp when exploration started. */
  startedAt?: string;
  /** Sampling metadata for high-fanout collection pages. */
  sampling?: {
    appliedPages: string[];
    skippedChildren: number;
    details?: Record<string, {
      screenTitle?: string;
      totalChildren: number;
      exploredChildren: number;
      skippedChildren: number;
      exploredLabels: string[];
      skippedLabels: string[];
    }>;
  };
  /** Transition lifecycle counters from the engine. */
  transitionLifecycle?: TransitionLifecycleSummary;
  /** StateGraph aggregate counters from engine. */
  stateGraph?: StateGraphSummary;
  /** Precomputed run id so callers can create the run directory before report generation. */
  runId?: string;
}

/** Exact file paths produced by `generateReport`. */
export interface GeneratedReportPaths {
  runId: string;
  runDir: string;
  reportDir: string;
  summaryJsonPath: string;
  reportMdPath: string;
  reportHtmlPath: string;
  failureReviewJsonPath: string;
  failureReviewMdPath: string;
  treeTxtPath: string;
  configJsonPath: string;
  indexJsonPath: string;
  latestJsonPath: string;
}

/**
 * Generate a complete exploration report.
 *
 * Writes the following to the output directory:
 * - summary.json — structured run data
 * - report.md — human-readable Markdown report
 * - report.html — self-contained single-file HTML report (inline CSS/JS)
 * - failure-review.json / failure-review.md — focused failure diagnostics
 * - tree.txt — ASCII tree of discovered pages
 * - config.json — configuration snapshot
 * - Updates index.json and latest.json in the parent report directory
 *
 * @param pages - All visited page entries
 * @param failures - All failure entries
 * @param config - Explorer configuration
 * @param opts - Report generation options
 */
export async function generateReport(
  pages: PageEntry[],
  failures: FailureEntry[],
  config: ExplorerConfig,
  opts: ReportOpts,
): Promise<GeneratedReportPaths> {
  const redactionConfig = config.redaction;
  const redactEnabled = Boolean(redactionConfig?.enabled);
  const redactionCounts: Record<string, number> = {};

  const effectivePages = redactEnabled
    ? redactJsonValue(pages, redactionConfig, redactionCounts)
    : pages;
  const effectiveFailures = redactEnabled
    ? redactJsonValue(failures, redactionConfig, redactionCounts)
    : failures;
  const effectiveConfig = redactEnabled
    ? redactJsonValue(config, redactionConfig, redactionCounts)
    : config;
  const effectiveOpts = redactEnabled
    ? {
        ...opts,
        ...(opts.abortReason !== undefined
          ? { abortReason: redactText(opts.abortReason, redactionConfig, redactionCounts) }
          : {}),
        ...(opts.sampling !== undefined
          ? { sampling: redactJsonValue(opts.sampling, redactionConfig, redactionCounts) }
          : {}),
      }
    : opts;

  const modules = inferModules(effectivePages);
  const reportDir = config.reportDir;
  const runId = resolveRunId({
    runId: effectiveOpts.runId,
    startedAt: effectiveOpts.startedAt,
    envRunId: process.env.EXPLORER_RUN_ID,
  });
  const runDir = join(reportDir, runId);

  // Ensure output directory exists
  mkdirSync(runDir, { recursive: true });

  // Generate summary.json
  const summary = generateSummaryJson(effectivePages, effectiveFailures, modules, effectiveConfig, {
    ...effectiveOpts,
    runId,
  });

  // Generate report.md
  const markdown = generateMarkdown(effectivePages, effectiveFailures, modules, effectiveConfig, effectiveOpts);
  writeFileSync(join(runDir, 'report.md'), markdown, 'utf-8');

  // Generate failure-review artifacts as diagnostic companions to report.md.
  const logPath = join(runDir, 'log.txt');
  const rawLogText = existsSync(logPath) ? readFileSync(logPath, 'utf-8') : undefined;
  const effectiveLogText =
    rawLogText !== undefined && redactEnabled
      ? redactText(rawLogText, redactionConfig, redactionCounts)
      : rawLogText;
  const failureReview = generateFailureReviewJson(effectivePages, effectiveFailures, effectiveConfig, {
    ...effectiveOpts,
    runDir,
    ...(effectiveLogText !== undefined ? { logText: effectiveLogText } : {}),
  });
  await attachFailureReviewVisualBaselineComparisons(failureReview, effectivePages, effectiveConfig, {
    runDir,
  });
  writeFileSync(join(runDir, 'failure-review.json'), JSON.stringify(failureReview, null, 2), 'utf-8');
  writeFileSync(join(runDir, 'failure-review.md'), generateFailureReviewMarkdown(failureReview), 'utf-8');

  // Generate report.html as a self-contained companion to report.md. It reuses
  // the same diff/report renderer as the `diff` CLI with an empty baseline.
  const rawAudit = loadRunArtifacts(runDir).audit;
  const effectiveAudit = redactEnabled && rawAudit
    ? redactJsonValue(rawAudit, redactionConfig, redactionCounts)
    : rawAudit;
  const comparison = createRunComparison({
    runId,
    pages: effectivePages,
    failures: effectiveFailures,
    failureReview,
    audit: effectiveAudit,
    dir: runDir,
  });
  writeFileSync(
    join(runDir, 'report.html'),
    generateHtmlReport(comparison, {
      artifactDir: runDir,
      outputPath: join(runDir, 'report.html'),
    }),
    'utf-8',
  );

  // Generate tree.txt
  const asciiTree = generateAsciiTree(effectivePages, effectiveOpts.sampling?.details);
  writeFileSync(join(runDir, 'tree.txt'), asciiTree, 'utf-8');

  // Save config snapshot
  writeFileSync(join(runDir, 'config.json'), JSON.stringify(effectiveConfig, null, 2), 'utf-8');

  if (redactEnabled) {
    summary.redaction = createRedactionSummary(true, redactionCounts);
  }
  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf-8');

  // Update index.json
  const maxDepth = effectivePages.length > 0
    ? effectivePages.reduce((max, p) => Math.max(max, p.depth), 0)
    : 0;

  const indexEntry: RunIndexEntry = {
    id: runId,
    appId: effectiveConfig.appId,
    appVersion: 'unknown',
    platform: effectiveConfig.platform,
    mode: effectiveConfig.mode,
    pageCount: effectivePages.length,
    failureCount: effectiveFailures.length,
    durationMs: effectiveOpts.durationMs,
    maxDepthReached: maxDepth,
    configPath: join(runId, 'config.json'),
    summaryPath: join(runId, 'summary.json'),
    htmlReportPath: join(runId, 'report.html'),
    status: effectiveOpts.partial ? 'partial' : 'complete',
    ...(effectiveOpts.partial ? { aborted: true, abortReason: effectiveOpts.abortReason } : {}),
  };

  updateIndex(reportDir, indexEntry);

  const summaryJsonPath = join(runDir, 'summary.json');
  const reportMdPath = join(runDir, 'report.md');
  const reportHtmlPath = join(runDir, 'report.html');
  const failureReviewJsonPath = join(runDir, 'failure-review.json');
  const failureReviewMdPath = join(runDir, 'failure-review.md');
  const treeTxtPath = join(runDir, 'tree.txt');
  const configJsonPath = join(runDir, 'config.json');
  const indexJsonPath = join(reportDir, 'index.json');
  const latestJsonPath = join(reportDir, 'latest.json');

  writeFileSync(
    latestJsonPath,
    JSON.stringify(
      {
        runId,
        runDir,
        reportHtmlPath,
        reportMdPath,
        summaryJsonPath,
        failureReviewJsonPath,
        indexJsonPath,
        status: indexEntry.status,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf-8',
  );

  return {
    runId,
    runDir,
    reportDir,
    summaryJsonPath,
    reportMdPath,
    reportHtmlPath,
    failureReviewJsonPath,
    failureReviewMdPath,
    treeTxtPath,
    configJsonPath,
    indexJsonPath,
    latestJsonPath,
  };
}

export {
  createRedactionSummary,
  redactJsonValue,
  redactText,
  type ExplorerRedactionConfig,
  type ExplorerRedactionSummary,
} from './redaction.js';
export { inferModules } from './modules.js';
export type { ModuleGroup } from './modules.js';
export { generateSummaryJson, generateRunId, validateRunId, countUniquePaths } from './summary.js';
export type { RunSummary, RunIndexEntry } from './summary.js';
export { generateMarkdown } from './markdown.js';
export {
  generateFailureReviewJson,
  generateFailureReviewMarkdown,
  parseExplorerLogSignals,
} from './failure-review.js';
export type {
  ExplorerLogSignalExample,
  ExplorerLogSignals,
  FailureReview,
  FailureReviewCategory,
  FailureReviewOpts,
  FailureReviewPattern,
} from './failure-review.js';
export { generateMermaidGraph, generateMermaidGraphLargeApp, escapeMermaidLabel, isLargeApp } from './mermaid.js';
export { generateAsciiTree } from './ascii.js';
export { updateIndex, loadIndex, findRunById, computeDiff } from './index-manager.js';
export type { RunIndex, RunDiff } from './index-manager.js';
export {
  compareRunArtifacts,
  computeRunDiff,
  createRunComparison,
  formatDiffMarkdown,
  loadRunArtifacts,
  parseAuditArtifact,
} from './diff-report.js';
export type {
  AuditArtifactSnapshot,
  DiffFailureExample,
  FailurePatternDelta,
  RunArtifacts,
  RunComparison,
  UiAuditDelta,
} from './diff-report.js';
export { escapeHtml, formatHtmlReport, generateHtmlReport } from './html-report.js';
export type { HtmlReportOptions } from './html-report.js';
export {
  buildFlows,
  DEFAULT_LAUNCH_SETTLE_MS,
  DEFAULT_TAP_SETTLE_MS,
  exportFlows,
  exportFlowsFromSummary,
  formatFlowYaml,
  isExportablePage,
  selectExportPaths,
} from './flow-exporter.js';
export type {
  ExportedFlow,
  FlowExportOptions,
  FlowExportPage,
} from './flow-exporter.js';
