import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { copyFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { compareImagesWithMask, type IgnoreRect, type MaskedPixelDiffResult } from "@mobile-e2e-mcp/adapter-vision";

const execFileAsync = promisify(execFile);
const DEFAULT_WIPE_DURATION_SEC = 1.2;
const DEFAULT_HOLD_DURATION_SEC = 0.9;

export type DiffMode = "auto" | "explorer" | "visual" | "matrix";

export const AX_DIFF_METRICS = [
  "edgeClipping",
  "siblingOverlaps",
  "severeSmallTargets",
  "missingA11yId",
  "duplicateA11yIds",
  "rawI18nKeys",
  "zeroSize",
] as const;

export type AxDiffMetricKey = (typeof AX_DIFF_METRICS)[number];

export type AxSurfaceMetricCounts = Record<AxDiffMetricKey, number>;

export interface VisualSurfaceDiffEntry {
  surface: string;
  status: "matched" | "missing_in_head" | "added_in_head";
  beforePngPath?: string;
  afterPngPath?: string;
  diffPngPath?: string;
  stripPngPath?: string;
  wipeVideoPath?: string;
  pixelDiff?: MaskedPixelDiffResult;
  axBefore?: AxSurfaceMetricCounts;
  axAfter?: AxSurfaceMetricCounts;
  axRegressions: Array<{
    metric: AxDiffMetricKey;
    before: number;
    after: number;
    delta: number;
  }>;
  needsReview: boolean;
}

export type GenerateWipeVideoFn = (params: {
  beforePath: string;
  afterPath: string;
  outputPath: string;
  width: number;
  height: number;
  holdDurationSec: number;
  wipeDurationSec: number;
}) => Promise<{ ok: boolean; outputPath?: string; warning?: string }>;

export type ConcatWipeVideosFn = (
  clipPaths: string[],
  outputPath: string,
) => Promise<{ ok: boolean; outputPath?: string; warning?: string }>;

export interface VisualDiffOptions {
  threshold?: number;
  noiseFloorPct?: number;
  ignoreTopPx?: number;
  ignoreBottomPx?: number;
  ignoreRects?: IgnoreRect[];
  ignoreStatusBar?: boolean;
  onlyChanged?: boolean;
  diffDir?: string;
  stripDir?: string;
  wipeVideo?: boolean;
  wipeVideoDir?: string;
  wipeDurationSec?: number;
  holdDurationSec?: number;
  skipWipeReel?: boolean;
  generateWipeVideoFn?: GenerateWipeVideoFn;
  concatWipeVideosFn?: ConcatWipeVideosFn;
  target?: string | null;
  scale?: string | number;
}

export interface VisualRunComparison {
  mode: "visual";
  baseDir: string;
  headDir: string;
  target?: string;
  threshold: number;
  noiseFloorPct: number;
  ignoreStatusBar: boolean;
  layer1Passed: boolean;
  layer1Failures: string[];
  hasRegressions: boolean;
  wipeReelPath?: string;
  wipeVideoWarnings?: string[];
  surfaces: VisualSurfaceDiffEntry[];
  reviewQueue: VisualSurfaceDiffEntry[];
  summary: {
    totalSurfaces: number;
    matchedSurfaces: number;
    missingSurfaces: number;
    addedSurfaces: number;
    changedSurfaces: number;
    reviewQueueCount: number;
    axRegressions: number;
  };
}

export interface MatrixTargetVisualComparison {
  target: string;
  status: "matched" | "missing_in_head" | "added_in_head";
  comparison?: VisualRunComparison;
}

export interface MatrixVisualComparison {
  mode: "matrix";
  baseDir: string;
  headDir: string;
  threshold: number;
  noiseFloorPct: number;
  ignoreStatusBar: boolean;
  layer1Passed: boolean;
  layer1Failures: string[];
  hasRegressions: boolean;
  wipeReelPath?: string;
  wipeVideoWarnings?: string[];
  targets: MatrixTargetVisualComparison[];
  reviewQueue: Array<VisualSurfaceDiffEntry & { target: string }>;
  summary: {
    totalTargets: number;
    matchedTargets: number;
    missingTargets: number;
    addedTargets: number;
    totalSurfaces: number;
    changedSurfaces: number;
    reviewQueueCount: number;
    axRegressions: number;
  };
}

export interface ExportMediaBundleItem {
  kind: "screenshot" | "video";
  name: string;
  target: string;
  mode: string;
  locale: string;
  appearance: string;
  sourcePath: string;
  destRelPath: string;
  width?: number;
  height?: number;
  sizeBytes: number;
}

export interface ExportMediaBundleManifest {
  schemaVersion: "e2e-media-bundle/v1";
  generatedAt: string;
  flat: boolean;
  totalItems: number;
  screenshots: number;
  videos: number;
  items: ExportMediaBundleItem[];
}

export interface ExportMediaBundleResult {
  outDir: string;
  manifestPath: string;
  manifest: ExportMediaBundleManifest;
}

/** Reads `{ width, height }` directly from a PNG file's 24-byte IHDR header without loading pixel buffers. */
export function readPngDimensions(filePath: string): { width: number; height: number } | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const header = Buffer.alloc(24);
    const bytesRead = readSync(fd, header, 0, 24, 0);
    if (bytesRead < 24) return undefined;
    if (
      header[0] !== 0x89 ||
      header[1] !== 0x50 ||
      header[2] !== 0x4e ||
      header[3] !== 0x47 ||
      header[4] !== 0x0d ||
      header[5] !== 0x0a ||
      header[6] !== 0x1a ||
      header[7] !== 0x0a
    ) {
      return undefined;
    }
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
  }
}

/** Generates a Before->After left-to-right wipe comparison MP4 via `ffmpeg`, degrading cleanly to a warning on error. */
export const generateWipeComparisonVideo: GenerateWipeVideoFn = async ({
  beforePath,
  afterPath,
  outputPath,
  width,
  height,
  holdDurationSec,
  wipeDurationSec,
}) => {
  try {
    await mkdir(path.dirname(outputPath), { recursive: true });
    const evenW = Math.max(2, Math.ceil(width / 2) * 2);
    const evenH = Math.max(2, Math.ceil(height / 2) * 2);
    const beforeDur = (holdDurationSec + wipeDurationSec + 0.25).toFixed(3);
    const afterDur = (holdDurationSec + wipeDurationSec + holdDurationSec).toFixed(3);
    const filter = [
      `[0:v]scale=${evenW}:${evenH}:flags=lanczos,setsar=1,format=yuv420p[b]`,
      `[1:v]scale=${evenW}:${evenH}:flags=lanczos,setsar=1,format=yuv420p[a]`,
      `[b][a]xfade=transition=wiperight:duration=${wipeDurationSec.toFixed(3)}:offset=${holdDurationSec.toFixed(3)}`,
    ].join(";");
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-loop",
        "1",
        "-t",
        beforeDur,
        "-r",
        "30",
        "-i",
        beforePath,
        "-loop",
        "1",
        "-t",
        afterDur,
        "-r",
        "30",
        "-i",
        afterPath,
        "-filter_complex",
        filter,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        outputPath,
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    return { ok: true, outputPath };
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException | undefined;
    const message =
      nodeErr?.code === "ENOENT"
        ? "ffmpeg binary not found in PATH; skipped wipe video generation."
        : `ffmpeg wipe video failed for ${path.basename(outputPath)}: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, warning: message };
  }
};

/** Concatenates wipe comparison MP4 clips into a single reel MP4 via `ffmpeg concat` demuxer. */
export const concatWipeVideos: ConcatWipeVideosFn = async (clipPaths, outputPath) => {
  if (clipPaths.length === 0) {
    return { ok: false, warning: "No wipe clips provided to concatenate." };
  }
  await mkdir(path.dirname(outputPath), { recursive: true });
  const listPath = path.join(path.dirname(outputPath), `.concat-${process.pid}-${Date.now()}.txt`);
  try {
    const content = clipPaths.map((p) => `file '${p.replaceAll("'", "'\\''")}'`).join("\n");
    await writeFile(listPath, `${content}\n`, "utf8");
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-v",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        outputPath,
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    return { ok: true, outputPath };
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException | undefined;
    const message =
      nodeErr?.code === "ENOENT"
        ? "ffmpeg binary not found in PATH; skipped wipe reel concatenation."
        : `ffmpeg concat reel failed: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, warning: message };
  } finally {
    await rm(listPath, { force: true }).catch(() => undefined);
  }
};

function emptyAxCounts(): AxSurfaceMetricCounts {
  return {
    edgeClipping: 0,
    siblingOverlaps: 0,
    severeSmallTargets: 0,
    missingA11yId: 0,
    duplicateA11yIds: 0,
    rawI18nKeys: 0,
    zeroSize: 0,
  };
}

function isExplorerRunDir(dir: string): boolean {
  const summaryPath = path.join(dir, "summary.json");
  if (!existsSync(summaryPath)) {
    return false;
  }
  try {
    const parsed = JSON.parse(readFileSync(summaryPath, "utf-8")) as Record<string, unknown>;
    return Boolean(parsed && (parsed.stateGraph !== undefined || Array.isArray(parsed.pages)));
  } catch {
    return false;
  }
}

function listTargetSubdirsWithScreenshots(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const matrixSummaryPath = path.join(dir, "matrix-summary.json");
  if (existsSync(matrixSummaryPath)) {
    try {
      const parsed = JSON.parse(readFileSync(matrixSummaryPath, "utf-8")) as {
        targets?: string[];
        results?: Array<{ target?: string }>;
      };
      const listed = new Set<string>();
      for (const t of parsed.targets ?? []) {
        if (typeof t === "string" && t.trim()) listed.add(t.trim());
      }
      for (const r of parsed.results ?? []) {
        if (typeof r.target === "string" && r.target.trim()) listed.add(r.target.trim());
      }
      if (listed.size > 0) {
        return [...listed].sort();
      }
    } catch {
      // Fall back to filesystem scan.
    }
  }

  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(path.join(dir, entry.name, "screenshots")))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** Auto-detects whether two run directories represent a matrix visual run, single visual run, or Explorer run. */
export function detectDiffRunKind(baseDir: string, headDir: string): "matrix" | "visual" | "explorer" {
  const baseMatrixTargets = listTargetSubdirsWithScreenshots(baseDir);
  const headMatrixTargets = listTargetSubdirsWithScreenshots(headDir);
  if (
    existsSync(path.join(baseDir, "matrix-summary.json")) ||
    existsSync(path.join(headDir, "matrix-summary.json")) ||
    baseMatrixTargets.length > 0 ||
    headMatrixTargets.length > 0
  ) {
    return "matrix";
  }

  const baseHasVisual =
    existsSync(path.join(baseDir, "screenshots")) || existsSync(path.join(baseDir, "ax-audit.json"));
  const headHasVisual =
    existsSync(path.join(headDir, "screenshots")) || existsSync(path.join(headDir, "ax-audit.json"));
  if (baseHasVisual && headHasVisual && !isExplorerRunDir(baseDir) && !isExplorerRunDir(headDir)) {
    return "visual";
  }

  return "explorer";
}

function loadAxSurfaceCountsMap(runDir: string): Map<string, AxSurfaceMetricCounts> {
  const map = new Map<string, AxSurfaceMetricCounts>();

  const axAuditPath = path.join(runDir, "ax-audit.json");
  if (existsSync(axAuditPath)) {
    try {
      const doc = JSON.parse(readFileSync(axAuditPath, "utf-8")) as {
        surfaces?: Array<{
          surface?: string;
          surfaceName?: string;
          counts?: Record<string, unknown>;
        }>;
      };
      for (const s of doc.surfaces ?? []) {
        const name = s.surface ?? s.surfaceName;
        if (!name) continue;
        const c = s.counts ?? {};
        map.set(name, {
          edgeClipping: Number(c.edgeClipping ?? 0) || 0,
          siblingOverlaps: Number(c.siblingOverlaps ?? 0) || 0,
          severeSmallTargets: Number(c.severeSmallTargets ?? c["<36pt"] ?? 0) || 0,
          missingA11yId: Number(c.missingA11yId ?? c.missingAxUniqueId ?? 0) || 0,
          duplicateA11yIds: Number(c.duplicateA11yIds ?? c.duplicateAxUniqueId ?? 0) || 0,
          rawI18nKeys: Number(c.rawI18nKeys ?? 0) || 0,
          zeroSize: Number(c.zeroSize ?? 0) || 0,
        });
      }
      return map;
    } catch {
      // Fall through to summary.json check.
    }
  }

  const summaryPath = path.join(runDir, "summary.json");
  if (existsSync(summaryPath)) {
    try {
      const doc = JSON.parse(readFileSync(summaryPath, "utf-8")) as {
        surfaces?: Array<Record<string, unknown>>;
      };
      for (const s of doc.surfaces ?? []) {
        const name = String(s.surface ?? s.surfaceName ?? "");
        if (!name) continue;
        const issueCounts = (s.issueCounts ?? {}) as Record<string, unknown>;
        const arrLen = (k: string) => (Array.isArray(s[k]) ? (s[k] as unknown[]).length : 0);
        const smallTargets = Array.isArray(s.smallTargets)
          ? (s.smallTargets as Array<{ severity?: string }>).filter(
              (t) => t.severity === "severe" || t.severity === "severe(<36pt)",
            ).length
          : 0;
        map.set(name, {
          edgeClipping: Number(issueCounts.edgeClipping ?? arrLen("edgeClipping")) || 0,
          siblingOverlaps: Number(issueCounts.siblingOverlaps ?? arrLen("siblingOverlaps")) || 0,
          severeSmallTargets: Number(issueCounts.severeSmallTargets ?? smallTargets) || 0,
          missingA11yId: Number(issueCounts.missingA11yId ?? arrLen("missingA11yId")) || 0,
          duplicateA11yIds: Number(issueCounts.duplicateA11yIds ?? arrLen("duplicateA11yIds")) || 0,
          rawI18nKeys: Number(issueCounts.rawI18nKeys ?? arrLen("rawI18nKeys")) || 0,
          zeroSize: Number(issueCounts.zeroSize ?? arrLen("zeroSize")) || 0,
        });
      }
    } catch {
      // Ignore malformed summary.
    }
  }

  return map;
}

function listSurfacePngs(runDir: string): Map<string, string> {
  const shotsDir = path.join(runDir, "screenshots");
  const out = new Map<string, string>();
  if (!existsSync(shotsDir)) {
    return out;
  }
  for (const entry of readdirSync(shotsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".png")) {
      continue;
    }
    const surface = entry.name.slice(0, -4);
    out.set(surface, path.join(shotsDir, entry.name));
  }
  return out;
}

/** Computes a dual-layer AX (Layer 1) + status-bar-masked pixel diff (Layer 2) comparison for two capture/verify dirs. */
export async function computeVisualDirDiff(
  baseDir: string,
  headDir: string,
  options: VisualDiffOptions = {},
): Promise<VisualRunComparison> {
  const threshold = options.threshold ?? 3;
  const noiseFloorPct = options.noiseFloorPct ?? 0.2;
  const ignoreStatusBar = options.ignoreStatusBar ?? true;

  const basePngs = listSurfacePngs(baseDir);
  const headPngs = listSurfacePngs(headDir);
  const baseAx = loadAxSurfaceCountsMap(baseDir);
  const headAx = loadAxSurfaceCountsMap(headDir);

  const allSurfaces = [...new Set([...basePngs.keys(), ...headPngs.keys(), ...baseAx.keys(), ...headAx.keys()])].sort();
  const layer1Failures: string[] = [];
  const surfaces: VisualSurfaceDiffEntry[] = [];

  let matchedSurfaces = 0;
  let missingSurfaces = 0;
  let addedSurfaces = 0;
  let changedSurfaces = 0;
  let axRegressionsCount = 0;
  const generatedWipeClips: string[] = [];
  const wipeWarnings: string[] = [];
  const effectiveWipeDir = options.wipeVideo
    ? (options.wipeVideoDir ?? (options.diffDir ? path.join(options.diffDir, "wipe-videos") : path.join(headDir, "wipe-videos")))
    : undefined;
  const wipeGenFn = options.generateWipeVideoFn ?? generateWipeComparisonVideo;
  const wipeConcatFn = options.concatWipeVideosFn ?? concatWipeVideos;
  const wipeDurationSec = options.wipeDurationSec ?? DEFAULT_WIPE_DURATION_SEC;
  const holdDurationSec = options.holdDurationSec ?? DEFAULT_HOLD_DURATION_SEC;

  for (const surface of allSurfaces) {
    const beforePngPath = basePngs.get(surface);
    const afterPngPath = headPngs.get(surface);
    const axBefore = baseAx.get(surface);
    const axAfter = headAx.get(surface);

    const axRegressions: VisualSurfaceDiffEntry["axRegressions"] = [];
    if (axBefore && axAfter) {
      for (const metric of AX_DIFF_METRICS) {
        const beforeVal = axBefore[metric] ?? 0;
        const afterVal = axAfter[metric] ?? 0;
        if (afterVal > beforeVal) {
          const delta = afterVal - beforeVal;
          axRegressions.push({ metric, before: beforeVal, after: afterVal, delta });
          axRegressionsCount += 1;
          layer1Failures.push(
            `[AX] Surface '${surface}' regressed ${metric}: ${beforeVal} -> ${afterVal} (+${delta})`,
          );
        }
      }
    }

    if (beforePngPath && !afterPngPath) {
      missingSurfaces += 1;
      layer1Failures.push(`[Surface] Missing screenshot in head for '${surface}'`);
      surfaces.push({
        surface,
        status: "missing_in_head",
        beforePngPath,
        ...(axBefore ? { axBefore } : {}),
        ...(axAfter ? { axAfter } : {}),
        axRegressions,
        needsReview: true,
      });
      continue;
    }

    if (!beforePngPath && afterPngPath) {
      addedSurfaces += 1;
      surfaces.push({
        surface,
        status: "added_in_head",
        afterPngPath,
        ...(axBefore ? { axBefore } : {}),
        ...(axAfter ? { axAfter } : {}),
        axRegressions,
        needsReview: true,
      });
      continue;
    }

    if (!beforePngPath || !afterPngPath) {
      surfaces.push({
        surface,
        status: "matched",
        ...(axBefore ? { axBefore } : {}),
        ...(axAfter ? { axAfter } : {}),
        axRegressions,
        needsReview: axRegressions.length > 0,
      });
      continue;
    }

    matchedSurfaces += 1;
    const prefix = options.target ? `${options.target}__` : "";
    const diffPngPath = options.diffDir
      ? path.join(options.diffDir, "diffs", `${prefix}${surface}.png`)
      : undefined;
    const effectiveStripDir = options.stripDir ?? (options.diffDir ? path.join(options.diffDir, "strips") : undefined);
    const stripPngPath = effectiveStripDir
      ? path.join(effectiveStripDir, `${prefix}${surface}-strip.png`)
      : undefined;
    const pixelDiff = await compareImagesWithMask({
      beforePath: beforePngPath,
      afterPath: afterPngPath,
      diffOutputPath: diffPngPath,
      stripOutputPath: stripPngPath,
      threshold,
      ignoreTopPx: options.ignoreTopPx,
      ignoreBottomPx: options.ignoreBottomPx,
      ignoreRects: options.ignoreRects,
      ignoreStatusBar,
      target: options.target,
      scale: options.scale,
    });

    if (pixelDiff.dimensionMismatch) {
      layer1Failures.push(
        `[Dimension] Surface '${surface}' dimensions changed: ${pixelDiff.beforeWidth}x${pixelDiff.beforeHeight} -> ${pixelDiff.afterWidth}x${pixelDiff.afterHeight}`,
      );
    }

    if (pixelDiff.diffPixels > 0) {
      changedSurfaces += 1;
    }
    const needsReview = pixelDiff.diffPercent >= noiseFloorPct || pixelDiff.dimensionMismatch || axRegressions.length > 0;
    const includedSurface = !options.onlyChanged || pixelDiff.diffPixels > 0 || axRegressions.length > 0;

    let wipeVideoPath: string | undefined;
    if (options.wipeVideo && effectiveWipeDir && includedSurface) {
      const clipAbs = path.join(effectiveWipeDir, `${prefix}${surface}-wipe.mp4`);
      const wipeRes = await wipeGenFn({
        beforePath: beforePngPath,
        afterPath: afterPngPath,
        outputPath: clipAbs,
        width: pixelDiff.beforeWidth,
        height: pixelDiff.beforeHeight,
        holdDurationSec,
        wipeDurationSec,
      });
      if (wipeRes.ok && wipeRes.outputPath) {
        wipeVideoPath = wipeRes.outputPath;
        generatedWipeClips.push(wipeRes.outputPath);
      } else if (wipeRes.warning) {
        wipeWarnings.push(wipeRes.warning);
      }
    }

    surfaces.push({
      surface,
      status: "matched",
      beforePngPath,
      afterPngPath,
      ...(pixelDiff.diffOutputPath ? { diffPngPath: pixelDiff.diffOutputPath } : {}),
      ...(pixelDiff.stripOutputPath ? { stripPngPath: pixelDiff.stripOutputPath } : {}),
      ...(wipeVideoPath ? { wipeVideoPath } : {}),
      pixelDiff,
      ...(axBefore ? { axBefore } : {}),
      ...(axAfter ? { axAfter } : {}),
      axRegressions,
      needsReview,
    });
  }

  let wipeReelPath: string | undefined;
  if (options.wipeVideo && !options.skipWipeReel && effectiveWipeDir && generatedWipeClips.length > 0) {
    const reelRes = await wipeConcatFn(generatedWipeClips, path.join(effectiveWipeDir, "reel_all_wipes.mp4"));
    if (reelRes.ok && reelRes.outputPath) {
      wipeReelPath = reelRes.outputPath;
    } else if (reelRes.warning) {
      wipeWarnings.push(reelRes.warning);
    }
  }

  const reviewQueue = surfaces
    .filter((item) => item.needsReview)
    .sort((a, b) => (b.pixelDiff?.diffPercent ?? 100) - (a.pixelDiff?.diffPercent ?? 100));

  const filteredSurfaces = options.onlyChanged
    ? surfaces.filter((s) => s.status !== "matched" || (s.pixelDiff?.diffPixels ?? 0) > 0 || s.axRegressions.length > 0)
    : surfaces;

  const layer1Passed = layer1Failures.length === 0;
  return {
    mode: "visual",
    baseDir,
    headDir,
    ...(options.target ? { target: options.target } : {}),
    threshold,
    noiseFloorPct,
    ignoreStatusBar,
    layer1Passed,
    layer1Failures,
    hasRegressions: !layer1Passed,
    ...(wipeReelPath ? { wipeReelPath } : {}),
    ...(wipeWarnings.length > 0 ? { wipeVideoWarnings: [...new Set(wipeWarnings)] } : {}),
    surfaces: filteredSurfaces,
    reviewQueue,
    summary: {
      totalSurfaces: allSurfaces.length,
      matchedSurfaces,
      missingSurfaces,
      addedSurfaces,
      changedSurfaces,
      reviewQueueCount: reviewQueue.length,
      axRegressions: axRegressionsCount,
    },
  };
}

/** Computes a cross-target matrix visual + AX comparison across subdirectories like `ipad/` and `iphone/`. */
export async function computeMatrixDirDiff(
  baseDir: string,
  headDir: string,
  options: VisualDiffOptions = {},
): Promise<MatrixVisualComparison> {
  const threshold = options.threshold ?? 3;
  const noiseFloorPct = options.noiseFloorPct ?? 0.2;
  const ignoreStatusBar = options.ignoreStatusBar ?? true;

  const baseTargets = new Set(listTargetSubdirsWithScreenshots(baseDir));
  const headTargets = new Set(listTargetSubdirsWithScreenshots(headDir));
  const allTargets = [...new Set([...baseTargets, ...headTargets])].sort();

  const layer1Failures: string[] = [];
  const targets: MatrixTargetVisualComparison[] = [];
  const reviewQueue: Array<VisualSurfaceDiffEntry & { target: string }> = [];

  let matchedTargets = 0;
  let missingTargets = 0;
  let addedTargets = 0;
  let totalSurfaces = 0;
  let changedSurfaces = 0;
  let axRegressions = 0;
  const allMatrixWipeClips: string[] = [];
  const allMatrixWipeWarnings: string[] = [];

  for (const target of allTargets) {
    const inBase = baseTargets.has(target);
    const inHead = headTargets.has(target);
    if (inBase && !inHead) {
      missingTargets += 1;
      layer1Failures.push(`[Matrix] Target '${target}' missing in head directory`);
      targets.push({ target, status: "missing_in_head" });
      continue;
    }
    if (!inBase && inHead) {
      addedTargets += 1;
      targets.push({ target, status: "added_in_head" });
      continue;
    }

    matchedTargets += 1;
    const comp = await computeVisualDirDiff(path.join(baseDir, target), path.join(headDir, target), {
      ...options,
      skipWipeReel: true,
      target,
    });
    for (const s of comp.surfaces) {
      if (s.wipeVideoPath) allMatrixWipeClips.push(s.wipeVideoPath);
    }
    if (comp.wipeVideoWarnings) {
      allMatrixWipeWarnings.push(...comp.wipeVideoWarnings);
    }
    for (const failure of comp.layer1Failures) {
      layer1Failures.push(`[${target}] ${failure}`);
    }
    totalSurfaces += comp.summary.totalSurfaces;
    changedSurfaces += comp.summary.changedSurfaces;
    axRegressions += comp.summary.axRegressions;
    for (const item of comp.reviewQueue) {
      reviewQueue.push({ ...item, target });
    }
    targets.push({ target, status: "matched", comparison: comp });
  }

  let wipeReelPath: string | undefined;
  const effectiveWipeDir = options.wipeVideo
    ? (options.wipeVideoDir ?? (options.diffDir ? path.join(options.diffDir, "wipe-videos") : path.join(headDir, "wipe-videos")))
    : undefined;
  if (options.wipeVideo && effectiveWipeDir && allMatrixWipeClips.length > 0) {
    const concatFn = options.concatWipeVideosFn ?? concatWipeVideos;
    const reelRes = await concatFn(allMatrixWipeClips, path.join(effectiveWipeDir, "reel_all_wipes.mp4"));
    if (reelRes.ok && reelRes.outputPath) {
      wipeReelPath = reelRes.outputPath;
    } else if (reelRes.warning) {
      allMatrixWipeWarnings.push(reelRes.warning);
    }
  }

  reviewQueue.sort((a, b) => (b.pixelDiff?.diffPercent ?? 100) - (a.pixelDiff?.diffPercent ?? 100));
  const layer1Passed = layer1Failures.length === 0;
  return {
    mode: "matrix",
    baseDir,
    headDir,
    threshold,
    noiseFloorPct,
    ignoreStatusBar,
    layer1Passed,
    layer1Failures,
    hasRegressions: !layer1Passed,
    ...(wipeReelPath ? { wipeReelPath } : {}),
    ...(allMatrixWipeWarnings.length > 0 ? { wipeVideoWarnings: [...new Set(allMatrixWipeWarnings)] } : {}),
    targets,
    reviewQueue,
    summary: {
      totalTargets: allTargets.length,
      matchedTargets,
      missingTargets,
      addedTargets,
      totalSurfaces,
      changedSurfaces,
      reviewQueueCount: reviewQueue.length,
      axRegressions,
    },
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Formats a visual or matrix dual-layer comparison as PR-ready Markdown. */
export function formatVisualDiffMarkdown(comparison: VisualRunComparison | MatrixVisualComparison): string {
  const lines: string[] = [];
  if (comparison.mode === "matrix") {
    lines.push("# Matrix Visual & AX Diff");
    lines.push("");
    lines.push(`- Layer 1 Structural Gate: **${comparison.layer1Passed ? "PASS" : "FAIL"}**`);
    lines.push(`- Targets: matched=${comparison.summary.matchedTargets}, missing=${comparison.summary.missingTargets}, added=${comparison.summary.addedTargets}`);
    lines.push(`- Surfaces: total=${comparison.summary.totalSurfaces}, changed=${comparison.summary.changedSurfaces}, reviewQueue (>= ${comparison.noiseFloorPct}%)=${comparison.summary.reviewQueueCount}`);
    lines.push(`- AX Regressions: ${comparison.summary.axRegressions}`);
  } else {
    lines.push("# Visual & AX Diff");
    lines.push("");
    lines.push(`- Layer 1 Structural Gate: **${comparison.layer1Passed ? "PASS" : "FAIL"}**`);
    lines.push(`- Surfaces: total=${comparison.summary.totalSurfaces}, matched=${comparison.summary.matchedSurfaces}, missing=${comparison.summary.missingSurfaces}, added=${comparison.summary.addedSurfaces}`);
    lines.push(`- Pixel Review Queue (>= ${comparison.noiseFloorPct}%, statusBarMasked=${comparison.ignoreStatusBar}): ${comparison.summary.reviewQueueCount}`);
    lines.push(`- AX Regressions: ${comparison.summary.axRegressions}`);
  }

  if (comparison.layer1Failures.length > 0) {
    lines.push("", "## Layer 1 Blocking Failures", "");
    for (const failure of comparison.layer1Failures) {
      lines.push(`- ${failure}`);
    }
  }

  lines.push("", "## Layer 2 Visual Review Queue", "");
  if (comparison.reviewQueue.length === 0) {
    lines.push("- No surfaces exceeded review threshold.");
  } else {
    lines.push("| Surface | Status | Diff % | Top Mask | AX Regressions |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const item of comparison.reviewQueue) {
      const label = "target" in item ? `${item.target}/${item.surface}` : item.surface;
      const diffPct = item.pixelDiff ? `${item.pixelDiff.diffPercent.toFixed(3)}%` : "—";
      const mask = item.pixelDiff ? `${item.pixelDiff.topIgnorePx}px` : "—";
      const axSummary =
        item.axRegressions.length > 0
          ? item.axRegressions.map((r) => `${r.metric}:+${r.delta}`).join(", ")
          : "0";
      lines.push(`| \`${label}\` | ${item.status} | ${diffPct} | ${mask} | ${axSummary} |`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function relHref(fromDir: string, targetPath?: string): string | undefined {
  if (!targetPath) return undefined;
  return path.relative(fromDir, targetPath).split(path.sep).join("/");
}

/** Formats a self-contained zero-CDN HTML report for visual or matrix diffs. */
export function formatVisualDiffHtml(
  comparison: VisualRunComparison | MatrixVisualComparison,
  options: { outputPath?: string } = {},
): string {
  const htmlDir = options.outputPath ? path.dirname(options.outputPath) : comparison.headDir;
  const rows: Array<{ label: string; entry: VisualSurfaceDiffEntry }> =
    comparison.mode === "matrix"
      ? comparison.targets.flatMap((t) =>
          (t.comparison?.surfaces ?? []).map((entry) => ({ label: `${t.target}/${entry.surface}`, entry })),
        )
      : comparison.surfaces.map((entry) => ({ label: entry.surface, entry }));

  const cards = rows
    .map(({ label, entry }, index) => {
      const beforeHref = relHref(htmlDir, entry.beforePngPath);
      const afterHref = relHref(htmlDir, entry.afterPngPath);
      const diffHref = relHref(htmlDir, entry.diffPngPath);
      const stripHref = relHref(htmlDir, entry.stripPngPath);
      const wipeVideoHref = relHref(htmlDir, entry.wipeVideoPath);
      const diffPct = entry.pixelDiff ? `${entry.pixelDiff.diffPercent.toFixed(3)}%` : "—";
      const isChanged =
        entry.status !== "matched" ||
        (entry.pixelDiff?.diffPixels ?? 0) > 0 ||
        entry.axRegressions.length > 0;
      const badgeClass = entry.axRegressions.length > 0 || entry.status === "missing_in_head" || entry.pixelDiff?.dimensionMismatch
        ? "fail"
        : entry.needsReview
          ? "warn"
          : "pass";
      const interactiveCompare =
        beforeHref && afterHref
          ? `<div class="compare-toolbar">
      <button type="button" class="mode-btn active" data-card="${index}" data-mode="grid">Side-by-Side</button>
      <button type="button" class="mode-btn" data-card="${index}" data-mode="wipe">Curtain Wipe</button>
      <button type="button" class="mode-btn" data-card="${index}" data-mode="blink">Blink</button>
      ${wipeVideoHref ? `<button type="button" class="mode-btn" data-card="${index}" data-mode="video">Wipe Video</button>` : ""}
      ${stripHref ? `<a class="strip-link" href="${escapeHtml(stripHref)}">Composite Strip PNG</a>` : ""}
    </div>
    <div class="wipe-wrap" data-card-view="${index}" data-view="wipe" hidden>
      <div class="wipe-stage">
        <img src="${escapeHtml(beforeHref)}" alt="Before" loading="lazy" />
        <img class="wipe-after" src="${escapeHtml(afterHref)}" alt="After" loading="lazy" style="clip-path: inset(0 50% 0 0);" />
      </div>
      <label class="wipe-slider-label">Curtain split: <input type="range" min="0" max="100" value="50" data-wipe-card="${index}" /></label>
    </div>
    <div class="blink-wrap" data-card-view="${index}" data-view="blink" hidden>
      <button type="button" class="blink-toggle" data-blink-card="${index}" data-showing="after">Showing: After (click to toggle Before)</button>
      <img class="blink-img-before" src="${escapeHtml(beforeHref)}" loading="lazy" hidden />
      <img class="blink-img-after" src="${escapeHtml(afterHref)}" loading="lazy" />
    </div>
    ${
      wipeVideoHref
        ? `<div class="video-wrap" data-card-view="${index}" data-view="video" hidden>
      <video controls muted loop playsinline src="${escapeHtml(wipeVideoHref)}"></video>
    </div>`
        : ""
    }`
          : "";
      return `<section class="card" data-card-id="${index}" data-review="${entry.needsReview ? "1" : "0"}" data-ax="${entry.axRegressions.length > 0 ? "1" : "0"}" data-changed="${isChanged ? "1" : "0"}">
  <header>
    <h3>${escapeHtml(label)}</h3>
    <span class="badge ${badgeClass}">${escapeHtml(entry.status)} · diff ${escapeHtml(diffPct)}</span>
  </header>
  ${
    entry.axRegressions.length > 0
      ? `<p class="ax-warn">AX regressions: ${entry.axRegressions.map((r) => `${escapeHtml(r.metric)} ${r.before}->${r.after}`).join(", ")}</p>`
      : ""
  }
  ${interactiveCompare}
  <div class="grid" data-card-view="${index}" data-view="grid">
    ${beforeHref ? `<figure><figcaption>Before</figcaption><img src="${escapeHtml(beforeHref)}" loading="lazy" /></figure>` : ""}
    ${afterHref ? `<figure><figcaption>After</figcaption><img src="${escapeHtml(afterHref)}" loading="lazy" /></figure>` : ""}
    ${diffHref ? `<figure><figcaption>Diff (4x)</figcaption><img src="${escapeHtml(diffHref)}" loading="lazy" /></figure>` : ""}
  </div>
</section>`;
    })
    .join("\n");

  const gateStatus = comparison.layer1Passed ? "PASS" : "FAIL";
  const failureItems = comparison.layer1Failures.map((f) => `<li>${escapeHtml(f)}</li>`).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>mobile-e2e-mcp Visual & AX Diff</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 24px; background: #0f172a; color: #e2e8f0; }
  .banner { padding: 16px; border-radius: 10px; background: #1e293b; margin-bottom: 20px; border: 1px solid #334155; }
  .badge { padding: 3px 8px; border-radius: 6px; font-size: 12px; font-weight: 600; }
  .pass { background: #14532d; color: #bbf7d0; }
  .warn { background: #78350f; color: #fde68a; }
  .fail { background: #7f1d1d; color: #fecaca; }
  .filter-bar, .compare-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 10px 0 14px; }
  .filter-btn, .mode-btn, .blink-toggle { background: #0f172a; color: #cbd5e1; border: 1px solid #475569; border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
  .filter-btn.active, .mode-btn.active { background: #2563eb; border-color: #3b82f6; color: #fff; }
  .strip-link { font-size: 12px; color: #93c5fd; margin-left: auto; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 14px; margin-bottom: 16px; }
  .card[hidden] { display: none; }
  .card header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
  .card h3 { margin: 0; font-size: 15px; }
  .ax-warn { color: #fca5a5; font-size: 13px; margin: 4px 0 10px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
  .wipe-stage { position: relative; max-width: 720px; overflow: hidden; border-radius: 6px; }
  .wipe-stage img { width: 100%; height: auto; display: block; }
  .wipe-stage .wipe-after { position: absolute; inset: 0; }
  .wipe-slider-label { display: flex; gap: 10px; align-items: center; font-size: 12px; margin-top: 8px; color: #cbd5e1; }
  .blink-wrap img, .video-wrap video { max-width: 720px; width: 100%; height: auto; border-radius: 6px; margin-top: 8px; }
  figure { margin: 0; background: #0b1220; padding: 8px; border-radius: 8px; }
  figcaption { font-size: 12px; color: #94a3b8; margin-bottom: 6px; }
  img { width: 100%; height: auto; border-radius: 4px; display: block; }
</style>
</head>
<body>
  <div class="banner">
    <h2>Visual & AX Diff (${escapeHtml(comparison.mode)}) <span class="badge ${comparison.layer1Passed ? "pass" : "fail"}">Layer 1: ${gateStatus}</span></h2>
    <p>Base: <code>${escapeHtml(comparison.baseDir)}</code> · Head: <code>${escapeHtml(comparison.headDir)}</code></p>
    <p>Threshold: ${comparison.threshold} · Noise Floor: ${comparison.noiseFloorPct}% · Status Bar Masked: ${String(comparison.ignoreStatusBar)}</p>
    ${comparison.wipeReelPath ? `<p>Wipe Reel MP4: <a class="strip-link" href="${escapeHtml(relHref(htmlDir, comparison.wipeReelPath) ?? comparison.wipeReelPath)}">${escapeHtml(path.basename(comparison.wipeReelPath))}</a></p>` : ""}
    ${failureItems ? `<ul>${failureItems}</ul>` : ""}
    <div class="filter-bar">
      <button type="button" class="filter-btn active" data-filter="all">All (${rows.length})</button>
      <button type="button" class="filter-btn" data-filter="review">Needs Review</button>
      <button type="button" class="filter-btn" data-filter="ax">AX Regressions</button>
      <button type="button" class="filter-btn" data-filter="changed">Changed</button>
    </div>
  </div>
  ${cards || "<p>No changed surfaces to display.</p>"}
  <script>
    (function () {
      document.querySelectorAll('.filter-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          document.querySelectorAll('.filter-btn').forEach(function (b) { b.classList.remove('active'); });
          btn.classList.add('active');
          var mode = btn.getAttribute('data-filter');
          document.querySelectorAll('.card').forEach(function (card) {
            if (mode === 'all') { card.hidden = false; return; }
            if (mode === 'review') { card.hidden = card.getAttribute('data-review') !== '1'; return; }
            if (mode === 'ax') { card.hidden = card.getAttribute('data-ax') !== '1'; return; }
            if (mode === 'changed') { card.hidden = card.getAttribute('data-changed') !== '1'; return; }
          });
        });
      });
      document.querySelectorAll('.mode-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var cardId = btn.getAttribute('data-card');
          var mode = btn.getAttribute('data-mode');
          document.querySelectorAll('.mode-btn[data-card="' + cardId + '"]').forEach(function (b) { b.classList.remove('active'); });
          btn.classList.add('active');
          document.querySelectorAll('[data-card-view="' + cardId + '"]').forEach(function (pane) {
            pane.hidden = pane.getAttribute('data-view') !== mode;
          });
        });
      });
      document.querySelectorAll('input[data-wipe-card]').forEach(function (slider) {
        slider.addEventListener('input', function () {
          var cardId = slider.getAttribute('data-wipe-card');
          var pct = Number(slider.value);
          var card = document.querySelector('.card[data-card-id="' + cardId + '"]');
          var afterImg = card && card.querySelector('.wipe-after');
          if (afterImg) {
            afterImg.style.clipPath = 'inset(0 ' + (100 - pct) + '% 0 0)';
          }
        });
      });
      document.querySelectorAll('.blink-toggle').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var wrap = btn.closest('.blink-wrap');
          var beforeImg = wrap && wrap.querySelector('.blink-img-before');
          var afterImg = wrap && wrap.querySelector('.blink-img-after');
          var showingBefore = btn.getAttribute('data-showing') === 'before';
          if (showingBefore) {
            btn.setAttribute('data-showing', 'after');
            btn.textContent = 'Showing: After (click to toggle Before)';
            if (beforeImg) beforeImg.hidden = true;
            if (afterImg) afterImg.hidden = false;
          } else {
            btn.setAttribute('data-showing', 'before');
            btn.textContent = 'Showing: Before (click to toggle After)';
            if (beforeImg) beforeImg.hidden = false;
            if (afterImg) afterImg.hidden = true;
          }
        });
      });
    })();
  </script>
</body>
</html>
`;
}

/** Keeps unused helper check quiet if ax counts helper is needed externally. */
export { emptyAxCounts };

function readRunBundleMetadata(runDir: string): {
  target: string;
  mode: string;
  locale: string;
  appearance: string;
} {
  const defaults = { target: "unknown", mode: "run", locale: "en", appearance: "default" };
  for (const fileName of ["summary.json", "ax-audit.json"]) {
    const filePath = path.join(runDir, fileName);
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
      return {
        target: typeof parsed.target === "string" && parsed.target.trim() ? parsed.target.trim() : defaults.target,
        mode: typeof parsed.mode === "string" && parsed.mode.trim() ? parsed.mode.trim() : defaults.mode,
        locale: typeof parsed.locale === "string" && parsed.locale.trim() ? parsed.locale.trim() : defaults.locale,
        appearance: typeof parsed.appearance === "string" && parsed.appearance.trim() ? parsed.appearance.trim() : defaults.appearance,
      };
    } catch {
      // Ignore malformed optional metadata JSON.
    }
  }
  return defaults;
}

async function listMediaFilesByExt(
  runDir: string,
  subDirName: string,
  ext: ".png" | ".mp4",
): Promise<Array<{ name: string; filePath: string }>> {
  const sub = path.join(runDir, subDirName);
  const candidateDir = existsSync(sub) ? sub : runDir;
  if (!existsSync(candidateDir)) return [];
  const entries = await readdir(candidateDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && entry.name.toLowerCase().endsWith(ext))
    .map((entry) => ({
      name: entry.name.slice(0, -ext.length),
      filePath: path.join(candidateDir, entry.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Exports screenshots (`.png`) and videos (`.mp4`) from one or more capture/verify/Explorer run directories
 * into either a nested `<target>/<mode>/<locale>-<appearance>/` layout or a `--flat` bundle with `manifest.json`.
 */
export async function exportMediaBundle(params: {
  runDirs: string[];
  outDir: string;
  flat?: boolean;
  cwd?: string;
}): Promise<ExportMediaBundleResult> {
  if (!Array.isArray(params.runDirs) || params.runDirs.length === 0) {
    throw new Error("exportMediaBundle requires at least one run directory.");
  }
  const cwd = params.cwd ?? process.cwd();
  const outAbs = path.resolve(cwd, params.outDir);
  const flat = Boolean(params.flat);
  await mkdir(outAbs, { recursive: true });

  const items: ExportMediaBundleItem[] = [];
  const usedFlatNames = new Set<string>();

  for (let idx = 0; idx < params.runDirs.length; idx += 1) {
    const runAbs = path.resolve(cwd, params.runDirs[idx]!);
    if (!existsSync(runAbs)) {
      throw new Error(`Run directory not found: ${runAbs}`);
    }
    const meta = readRunBundleMetadata(runAbs);
    const bucketKey = `${meta.target}_${meta.mode}_${meta.locale}_${meta.appearance}`;
    const pngs = await listMediaFilesByExt(runAbs, "screenshots", ".png");
    const mp4s = await listMediaFilesByExt(runAbs, "videos", ".mp4");

    for (const png of pngs) {
      let relDest: string;
      if (flat) {
        let baseName = `${bucketKey}__${png.name}.png`;
        if (usedFlatNames.has(baseName)) {
          baseName = `${bucketKey}_${idx + 1}__${png.name}.png`;
        }
        usedFlatNames.add(baseName);
        relDest = path.posix.join("screenshots", baseName);
      } else {
        relDest = path.posix.join(meta.target, meta.mode, `${meta.locale}-${meta.appearance}`, "screenshots", `${png.name}.png`);
      }
      const absDest = path.join(outAbs, ...relDest.split("/"));
      await mkdir(path.dirname(absDest), { recursive: true });
      await copyFile(png.filePath, absDest);
      const st = await stat(absDest);
      const dims = readPngDimensions(absDest);
      items.push({
        kind: "screenshot",
        name: png.name,
        target: meta.target,
        mode: meta.mode,
        locale: meta.locale,
        appearance: meta.appearance,
        sourcePath: path.relative(cwd, png.filePath).split(path.sep).join("/"),
        destRelPath: relDest,
        ...(dims ? { width: dims.width, height: dims.height } : {}),
        sizeBytes: st.size,
      });
    }

    for (const mp4 of mp4s) {
      let relDest: string;
      if (flat) {
        let baseName = `${bucketKey}__${mp4.name}.mp4`;
        if (usedFlatNames.has(baseName)) {
          baseName = `${bucketKey}_${idx + 1}__${mp4.name}.mp4`;
        }
        usedFlatNames.add(baseName);
        relDest = path.posix.join("videos", baseName);
      } else {
        relDest = path.posix.join(meta.target, meta.mode, `${meta.locale}-${meta.appearance}`, "videos", `${mp4.name}.mp4`);
      }
      const absDest = path.join(outAbs, ...relDest.split("/"));
      await mkdir(path.dirname(absDest), { recursive: true });
      await copyFile(mp4.filePath, absDest);
      const st = await stat(absDest);
      items.push({
        kind: "video",
        name: mp4.name,
        target: meta.target,
        mode: meta.mode,
        locale: meta.locale,
        appearance: meta.appearance,
        sourcePath: path.relative(cwd, mp4.filePath).split(path.sep).join("/"),
        destRelPath: relDest,
        sizeBytes: st.size,
      });
    }
  }

  const manifest: ExportMediaBundleManifest = {
    schemaVersion: "e2e-media-bundle/v1",
    generatedAt: new Date().toISOString(),
    flat,
    totalItems: items.length,
    screenshots: items.filter((item) => item.kind === "screenshot").length,
    videos: items.filter((item) => item.kind === "video").length,
    items,
  };
  const manifestPath = path.join(outAbs, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return { outDir: outAbs, manifestPath, manifest };
}
