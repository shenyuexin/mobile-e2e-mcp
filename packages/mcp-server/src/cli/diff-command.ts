import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import { dirname, resolve } from "node:path";
import {
  computeRunDiff,
  formatDiffMarkdown,
  generateHtmlReport,
  type HtmlReportOptions,
  type RunComparison,
} from "@mobile-e2e-mcp/explorer";
import { requireCliFlagValue } from "./cli-args.js";

import {
  computeMatrixDirDiff,
  computeVisualDirDiff,
  detectDiffRunKind,
  exportMediaBundle,
  formatVisualDiffHtml,
  formatVisualDiffMarkdown,
  type DiffMode,
  type ExportMediaBundleResult,
  type MatrixVisualComparison,
  type VisualDiffOptions,
  type VisualRunComparison,
} from "./visual-diff.js";

export interface DiffCommandOptions {
  subcommand: "compare" | "export";
  baseDir?: string;
  headDir?: string;
  exportRunDirs: string[];
  outDir?: string;
  flat: boolean;
  mode: DiffMode;
  threshold?: number;
  noiseFloorPct?: number;
  ignoreTopPx?: number;
  ignoreBottomPx?: number;
  ignoreStatusBar: boolean;
  onlyChanged: boolean;
  diffDir?: string;
  stripDir?: string;
  wipeVideo: boolean;
  wipeDir?: string;
  wipeDurationSec?: number;
  holdDurationSec?: number;
  markdown?: string;
  html?: string;
  json: boolean;
  failOnRegression: boolean;
  help: boolean;
  error?: string;
}

export interface DiffCommandDependencies {
  computeRunDiff: (baseDir: string, headDir: string) => RunComparison | Promise<RunComparison>;
  formatDiffMarkdown: (comparison: RunComparison) => string;
  generateHtmlReport: (comparison: RunComparison, options?: HtmlReportOptions) => string;
  computeVisualDirDiff: (
    baseDir: string,
    headDir: string,
    options?: VisualDiffOptions,
  ) => Promise<VisualRunComparison>;
  computeMatrixDirDiff: (
    baseDir: string,
    headDir: string,
    options?: VisualDiffOptions,
  ) => Promise<MatrixVisualComparison>;
  detectDiffRunKind: (baseDir: string, headDir: string) => "matrix" | "visual" | "explorer";
  exportMediaBundle: (params: {
    runDirs: string[];
    outDir: string;
    flat?: boolean;
    cwd?: string;
  }) => Promise<ExportMediaBundleResult>;
  generateWipeVideoFn?: VisualDiffOptions["generateWipeVideoFn"];
  concatWipeVideosFn?: VisualDiffOptions["concatWipeVideosFn"];
  writeFile: (filePath: string, data: string) => void;
}

function printDiffHelp(): void {
  console.log(`Usage:
  mobile-e2e-mcp diff <baseDir> <headDir> [options]
  mobile-e2e-mcp diff export <runDir...> --out <dir> [--flat] [--json]

Compare two run directories (Explorer, capture, verify, or cross-target matrix)
and render PR-ready Markdown + self-contained HTML reports, or package run media into a clean bundle.

Compare Options:
  --mode <auto|explorer|visual|matrix>  Diff engine mode (default: auto)
  --threshold <0..255>                  Per-channel RGB delta threshold (default: 3)
  --noise-floor <pct>                   Layer 2 visual review threshold % (default: 0.2)
  --ignore-top-px <px>                  Override top status-bar mask height in pixels
  --ignore-bottom-px <px>               Override bottom Home Indicator mask height in pixels
  --no-ignore-status-bar                Disable automatic top status-bar ignore mask
  --only-changed                        Exclude 0%-diff unchanged surfaces
  --diff-dir <dir>                      Write 4x diff PNGs, strips, and diff-summary.json here
  --strip-dir <dir>                     Write side-by-side Before/After/Diff composite strip PNGs here
  --wipe-video                          Generate Before -> After wiperight MP4 clips + reel_all_wipes.mp4 (requires ffmpeg)
  --wipe-dir <dir>                      Directory for generated wipe MP4 clips and reel
  --wipe-duration <sec>                 Wipe transition duration in seconds (default: 1.2)
  --hold-duration <sec>                 Before/After hold duration in seconds (default: 0.9)
  --markdown <path>                     Write the Markdown summary to this path
  --html <path>                         Write the self-contained HTML report to this path
  --json                                Print the structured comparison as JSON
  --fail-on-regression                  Exit non-zero when hasRegressions is true

Export Options:
  --out <dir>                           Destination bundle directory for screenshots/videos + manifest.json
  --flat                                Place all assets into <out>/screenshots and <out>/videos with prefixed names
  --help, -h                            Show this help message`);
}

export function parseDiffArgs(argv: string[]): DiffCommandOptions {
  if (argv[0] === "export") {
    const exportOpts: DiffCommandOptions = {
      subcommand: "export",
      exportRunDirs: [],
      flat: false,
      mode: "auto",
      ignoreStatusBar: true,
      onlyChanged: false,
      wipeVideo: false,
      json: false,
      failOnRegression: false,
      help: false,
    };

    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i] ?? "";
      const next = argv[i + 1];
      if (arg === "--help" || arg === "-h") {
        exportOpts.help = true;
      } else if (arg === "--flat") {
        exportOpts.flat = true;
      } else if (arg === "--json") {
        exportOpts.json = true;
      } else if (arg === "--out") {
        const missing = requireCliFlagValue(arg, next);
        if (missing) {
          exportOpts.error = missing;
          return exportOpts;
        }
        exportOpts.outDir = next;
        i += 1;
      } else if (arg.startsWith("-")) {
        exportOpts.error = `Unknown option "${arg}". Run "mobile-e2e-mcp diff --help" for usage.`;
        return exportOpts;
      } else {
        exportOpts.exportRunDirs.push(arg);
      }
    }
    return exportOpts;
  }

  const options: DiffCommandOptions = {
    subcommand: "compare",
    exportRunDirs: [],
    flat: false,
    mode: "auto",
    ignoreStatusBar: true,
    onlyChanged: false,
    wipeVideo: false,
    json: false,
    failOnRegression: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const next = argv[i + 1];

    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--fail-on-regression") {
      options.failOnRegression = true;
    } else if (arg === "--no-ignore-status-bar") {
      options.ignoreStatusBar = false;
    } else if (arg === "--only-changed") {
      options.onlyChanged = true;
    } else if (arg === "--wipe-video") {
      options.wipeVideo = true;
    } else if (arg === "--wipe-dir") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.wipeDir = next;
      i += 1;
    } else if (arg === "--wipe-duration") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) {
        options.error = `Invalid --wipe-duration "${next}". Expected positive seconds.`;
        return options;
      }
      options.wipeDurationSec = val;
      i += 1;
    } else if (arg === "--hold-duration") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const val = Number(next);
      if (!Number.isFinite(val) || val < 0) {
        options.error = `Invalid --hold-duration "${next}". Expected non-negative seconds.`;
        return options;
      }
      options.holdDurationSec = val;
      i += 1;
    } else if (arg === "--mode") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      if (next !== "auto" && next !== "explorer" && next !== "visual" && next !== "matrix") {
        options.error = `Invalid --mode "${next}". Expected auto, explorer, visual, or matrix.`;
        return options;
      }
      options.mode = next;
      i += 1;
    } else if (arg === "--threshold") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const val = Number(next);
      if (!Number.isInteger(val) || val < 0 || val > 255) {
        options.error = `Invalid --threshold "${next}". Expected integer 0..255.`;
        return options;
      }
      options.threshold = val;
      i += 1;
    } else if (arg === "--noise-floor") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const val = Number(next);
      if (!Number.isFinite(val) || val < 0 || val > 100) {
        options.error = `Invalid --noise-floor "${next}". Expected 0..100.`;
        return options;
      }
      options.noiseFloorPct = val;
      i += 1;
    } else if (arg === "--ignore-top-px") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const val = Number(next);
      if (!Number.isInteger(val) || val < 0) {
        options.error = `Invalid --ignore-top-px "${next}". Expected non-negative integer.`;
        return options;
      }
      options.ignoreTopPx = val;
      i += 1;
    } else if (arg === "--ignore-bottom-px") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      const val = Number(next);
      if (!Number.isInteger(val) || val < 0) {
        options.error = `Invalid --ignore-bottom-px "${next}". Expected non-negative integer.`;
        return options;
      }
      options.ignoreBottomPx = val;
      i += 1;
    } else if (arg === "--diff-dir") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.diffDir = next;
      i += 1;
    } else if (arg === "--strip-dir") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.stripDir = next;
      i += 1;
    } else if (arg === "--markdown") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.markdown = next;
      i += 1;
    } else if (arg === "--html") {
      const missing = requireCliFlagValue(arg, next);
      if (missing) {
        options.error = missing;
        return options;
      }
      options.html = next;
      i += 1;
    } else if (arg.startsWith("-")) {
      options.error = `Unknown option "${arg}". Run "mobile-e2e-mcp diff --help" for usage.`;
      return options;
    } else if (!options.baseDir) {
      options.baseDir = arg;
    } else if (!options.headDir) {
      options.headDir = arg;
    } else {
      options.error = `Unexpected argument "${arg}". Run "mobile-e2e-mcp diff --help" for usage.`;
      return options;
    }
  }

  return options;
}

const defaultDeps: DiffCommandDependencies = {
  computeRunDiff,
  formatDiffMarkdown,
  generateHtmlReport,
  computeVisualDirDiff,
  computeMatrixDirDiff,
  detectDiffRunKind,
  exportMediaBundle,
  writeFile: (filePath, data) => {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, data, "utf-8");
  },
};

export async function executeDiff(
  argv: string[],
  deps: Partial<DiffCommandDependencies> = {},
  cwd: string = process.cwd(),
): Promise<number> {
  const resolvedDeps: DiffCommandDependencies = { ...defaultDeps, ...deps };
  const options = parseDiffArgs(argv);
  if (options.help) {
    printDiffHelp();
    return 0;
  }
  if (options.error) {
    console.error(options.error);
    return 2;
  }
  if (options.subcommand === "export") {
    if (options.exportRunDirs.length === 0 || !options.outDir) {
      console.error("Usage: mobile-e2e-mcp diff export <runDir...> --out <dir> [--flat] [--json]");
      return 2;
    }
    const result = await resolvedDeps.exportMediaBundle({
      runDirs: options.exportRunDirs,
      outDir: options.outDir,
      flat: options.flat,
      cwd,
    });
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Exported ${result.manifest.screenshots} screenshot(s) and ${result.manifest.videos} video(s) -> ${result.outDir}`,
      );
    }
    return 0;
  }
  if (!options.baseDir || !options.headDir) {
    console.error("Usage: mobile-e2e-mcp diff <baseDir> <headDir> [--markdown <path>] [--html <path>] [--json] [--fail-on-regression]");
    return 2;
  }

  const baseDir = resolve(cwd, options.baseDir);
  const headDir = resolve(cwd, options.headDir);
  const resolvedMode =
    options.mode === "auto"
      ? resolvedDeps.detectDiffRunKind(baseDir, headDir)
      : options.mode;

  const htmlPath = options.html ? resolve(cwd, options.html) : undefined;
  const markdownPath = options.markdown ? resolve(cwd, options.markdown) : undefined;

  if (resolvedMode === "visual" || resolvedMode === "matrix") {
    const diffDir = options.diffDir ? resolve(cwd, options.diffDir) : undefined;
    const stripDir = options.stripDir ? resolve(cwd, options.stripDir) : undefined;
    const wipeVideoDir = options.wipeDir ? resolve(cwd, options.wipeDir) : undefined;
    const visualOpts: VisualDiffOptions = {
      threshold: options.threshold,
      noiseFloorPct: options.noiseFloorPct,
      ignoreTopPx: options.ignoreTopPx,
      ignoreBottomPx: options.ignoreBottomPx,
      ignoreStatusBar: options.ignoreStatusBar,
      onlyChanged: options.onlyChanged,
      diffDir,
      stripDir,
      wipeVideo: options.wipeVideo,
      wipeVideoDir,
      wipeDurationSec: options.wipeDurationSec,
      holdDurationSec: options.holdDurationSec,
      generateWipeVideoFn: resolvedDeps.generateWipeVideoFn,
      concatWipeVideosFn: resolvedDeps.concatWipeVideosFn,
    };
    const comparison =
      resolvedMode === "matrix"
        ? await resolvedDeps.computeMatrixDirDiff(baseDir, headDir, visualOpts)
        : await resolvedDeps.computeVisualDirDiff(baseDir, headDir, visualOpts);
    const markdown = formatVisualDiffMarkdown(comparison);

    if (diffDir) {
      resolvedDeps.writeFile(
        resolve(diffDir, "diff-summary.json"),
        `${JSON.stringify(comparison, null, 2)}\n`,
      );
    }
    if (markdownPath) {
      resolvedDeps.writeFile(markdownPath, markdown);
    }
    if (htmlPath) {
      resolvedDeps.writeFile(htmlPath, formatVisualDiffHtml(comparison, { outputPath: htmlPath }));
    }
    if (options.json) {
      console.log(JSON.stringify(comparison, null, 2));
    } else {
      console.log(markdown);
    }
    return options.failOnRegression && comparison.hasRegressions ? 1 : 0;
  }

  const comparison = await resolvedDeps.computeRunDiff(baseDir, headDir);
  const markdown = resolvedDeps.formatDiffMarkdown(comparison);

  if (markdownPath) {
    resolvedDeps.writeFile(markdownPath, markdown);
  }
  if (htmlPath) {
    const html = resolvedDeps.generateHtmlReport(comparison, {
      artifactDir: headDir,
      outputPath: htmlPath,
    });
    resolvedDeps.writeFile(htmlPath, html);
  }

  if (options.json) {
    console.log(JSON.stringify(comparison, null, 2));
  } else {
    console.log(markdown);
  }

  return options.failOnRegression && comparison.hasRegressions ? 1 : 0;
}
