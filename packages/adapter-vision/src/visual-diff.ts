import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Jimp } from "jimp";
import type {
  VisualDiffData,
  VisualDiffInput,
  VisualStructuralDiff,
} from "@mobile-e2e-mcp/contracts";

const DEFAULT_THRESHOLD = 5.0;

interface PixelDiffResult {
  pixelDiffPercent: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  diffImage: any;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function computePixelDiff(baseline: any, current: any): PixelDiffResult {
  const width = Math.min(baseline.bitmap.width, current.bitmap.width);
  const height = Math.min(baseline.bitmap.height, current.bitmap.height);
  let diffPixels = 0;
  const totalPixels = width * height;

  const diffImage = new Jimp({ width, height, color: 0x000000ff });

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const baseColor = baseline.getPixelColor(x, y);
      const currentColor = current.getPixelColor(x, y);

      if (baseColor !== currentColor) {
        diffPixels++;
        diffImage.setPixelColor(0xff0000ff, x, y); // Red for diff
      }
    }
  }

  return {
    pixelDiffPercent: totalPixels > 0 ? (diffPixels / totalPixels) * 100 : 0,
    diffImage,
  };
}

async function computeStructuralDiff(
  baselineTree?: string,
  currentTree?: string,
): Promise<VisualStructuralDiff | undefined> {
  if (!baselineTree || !currentTree) return undefined;

  // Simple text-based structural diff on UI tree content
  const baselineLines = baselineTree.split("\n").filter(Boolean);
  const currentLines = currentTree.split("\n").filter(Boolean);

  const baselineSet = new Set(baselineLines);
  const currentSet = new Set(currentLines);

  const addedElements: string[] = [];
  const removedElements: string[] = [];
  const changedText: string[] = [];

  for (const line of currentLines) {
    if (!baselineSet.has(line)) {
      addedElements.push(line);
      // Heuristic: lines containing text attribute changes
      if (line.includes("text=")) {
        changedText.push(line);
      }
    }
  }

  for (const line of baselineLines) {
    if (!currentSet.has(line)) {
      removedElements.push(line);
    }
  }

  return { addedElements, removedElements, changedText };
}

export interface IgnoreRect {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
}

export interface ChromeIgnoreMaskResult {
  ignoreTopPx: number;
  ignoreBottomPx: number;
  rects: IgnoreRect[];
}

export interface MaskedPixelDiffResult {
  width: number;
  height: number;
  beforeWidth: number;
  beforeHeight: number;
  afterWidth: number;
  afterHeight: number;
  dimensionMismatch: boolean;
  topIgnorePx: number;
  ignoreBottomPx?: number;
  ignoreRects?: IgnoreRect[];
  maskedPixels?: number;
  meanAbsDiff?: number;
  threshold: number;
  comparedPixels: number;
  diffPixels: number;
  diffPercent: number;
  diffOutputPath?: string;
  stripOutputPath?: string;
}

/**
 * Computes top pixel height to mask out dynamic OS status-bar / Dynamic Island indicators
 * during visual screenshot comparisons.
 */
export function resolveTopIgnoreHeightPx({
  target = null,
  width = 0,
  height = 0,
  scale = "",
  ignoreTopPx = undefined,
  ignoreStatusBar = true,
}: {
  target?: string | null;
  width?: number;
  height?: number;
  scale?: string | number;
  ignoreTopPx?: number;
  ignoreStatusBar?: boolean;
} = {}): number {
  if (!Number.isFinite(height) || height <= 0) {
    return 0;
  }
  if (typeof ignoreTopPx === "number" && Number.isInteger(ignoreTopPx) && ignoreTopPx >= 0) {
    return Math.min(height, ignoreTopPx);
  }
  if (!ignoreStatusBar || height < 400) {
    return 0;
  }
  const scaleMatch = String(scale ?? "").match(/(\d+(?:\.\d+)?)/);
  const parsedScale = scaleMatch ? Number(scaleMatch[1]) : NaN;
  const numericScale =
    Number.isFinite(parsedScale) && parsedScale > 0
      ? parsedScale
      : target === "iphone" || target === "duo"
        ? 3
        : 2;

  let rawPx = 0;
  if (target === "iphone") {
    rawPx = Math.round(62 * numericScale);
  } else if (target === "duo") {
    rawPx = Math.round(36 * numericScale);
  } else if (target === "ipad" || target === "ipad-mini") {
    rawPx = Math.round(28 * numericScale);
  } else {
    rawPx = width < height && width <= 1400 ? Math.round(0.072 * height) : Math.round(0.025 * height);
  }
  return Math.max(0, Math.min(height, rawPx));
}

function parseNumericScale(scale: string | number | undefined, target?: string | null): number {
  const scaleMatch = String(scale ?? "").match(/(\d+(?:\.\d+)?)/);
  const parsedScale = scaleMatch ? Number(scaleMatch[1]) : NaN;
  if (Number.isFinite(parsedScale) && parsedScale > 0) {
    return parsedScale;
  }
  return target === "iphone" || target === "duo" ? 3 : 2;
}

function clampRectToBounds(rect: IgnoreRect, width: number, height: number): IgnoreRect | null {
  const x0 = Math.max(0, Math.min(width, Math.trunc(rect.x ?? 0)));
  const y0 = Math.max(0, Math.min(height, Math.trunc(rect.y ?? 0)));
  const x1 = Math.max(x0, Math.min(width, Math.trunc((rect.x ?? 0) + (rect.width ?? 0))));
  const y1 = Math.max(y0, Math.min(height, Math.trunc((rect.y ?? 0) + (rect.height ?? 0))));
  if (x1 <= x0 || y1 <= y0) return null;
  return {
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
    ...(rect.label ? { label: rect.label } : {}),
  };
}

function mergeXIntervals(spans: Array<[number, number]>): Array<[number, number]> {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  const first = sorted[0];
  if (!first) return [];
  const merged: Array<[number, number]> = [[first[0], first[1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1]!;
    const cur = sorted[i]!;
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1]);
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }
  return merged;
}

/**
 * Resolves OS chrome ignore masks (top status bar, explicit bottom band, and foldable
 * portrait right-rail status clock + bottom Home Indicator) without masking app content.
 */
export function resolveChromeIgnoreRects({
  target = null,
  width = 0,
  height = 0,
  scale = "",
  ignoreTopPx = undefined,
  ignoreBottomPx = undefined,
  ignoreStatusBar = true,
}: {
  target?: string | null;
  width?: number;
  height?: number;
  scale?: string | number;
  ignoreTopPx?: number;
  ignoreBottomPx?: number;
  ignoreStatusBar?: boolean;
} = {}): ChromeIgnoreMaskResult {
  const resolvedTopPx = resolveTopIgnoreHeightPx({
    target,
    width,
    height,
    scale,
    ignoreTopPx,
    ignoreStatusBar,
  });
  const explicitBottomPx =
    typeof ignoreBottomPx === "number" && Number.isInteger(ignoreBottomPx) && ignoreBottomPx >= 0
      ? Math.min(height, ignoreBottomPx)
      : 0;

  const rects: IgnoreRect[] = [];
  if (resolvedTopPx > 0 && width > 0 && height > 0) {
    const r = clampRectToBounds({ x: 0, y: 0, width, height: resolvedTopPx, label: "statusBarTop" }, width, height);
    if (r) rects.push(r);
  }
  if (explicitBottomPx > 0 && width > 0 && height > 0) {
    const r = clampRectToBounds(
      { x: 0, y: height - explicitBottomPx, width, height: explicitBottomPx, label: "bottomOverride" },
      width,
      height,
    );
    if (r) rects.push(r);
  }

  if (ignoreStatusBar !== false && ignoreTopPx === undefined && target === "duo" && width > 0 && height >= 400) {
    const numericScale = parseNumericScale(scale, target);
    if (width < height) {
      // Foldable portrait layout renders live clock + signal in the upper-right system rail (x >= 384pt).
      const railX = Math.min(width, Math.round(384 * numericScale));
      const railRect = clampRectToBounds(
        {
          x: railX,
          y: Math.round(76 * numericScale),
          width: width - railX,
          height: Math.round(84 * numericScale),
          label: "duoRightStatusRail",
        },
        width,
        height,
      );
      if (railRect) rects.push(railRect);
    }
    if (explicitBottomPx === 0) {
      const homeH = Math.round(16 * numericScale);
      const homeW = Math.round(width * 0.4);
      const homeRect = clampRectToBounds(
        {
          x: Math.round(width * 0.3),
          y: Math.max(0, height - homeH),
          width: homeW,
          height: homeH,
          label: "homeIndicator",
        },
        width,
        height,
      );
      if (homeRect) rects.push(homeRect);
    }
  }

  return {
    ignoreTopPx: resolvedTopPx,
    ignoreBottomPx: explicitBottomPx,
    rects,
  };
}

/**
 * Compares two PNG images using status-bar / arbitrary rect ignore masks and per-channel RGB threshold,
 * emitting a 4x-amplified diff PNG when pixel differences exist and `diffOutputPath` is provided.
 */
export async function compareImagesWithMask(options: {
  beforePath: string;
  afterPath: string;
  diffOutputPath?: string;
  stripOutputPath?: string;
  threshold?: number;
  ignoreTopPx?: number;
  ignoreBottomPx?: number;
  ignoreRects?: IgnoreRect[];
  ignoreStatusBar?: boolean;
  target?: string | null;
  scale?: string | number;
}): Promise<MaskedPixelDiffResult> {
  const threshold = options.threshold ?? 3;
  const before = await Jimp.read(options.beforePath);
  const after = await Jimp.read(options.afterPath);

  const beforeWidth = before.bitmap.width;
  const beforeHeight = before.bitmap.height;
  const afterWidth = after.bitmap.width;
  const afterHeight = after.bitmap.height;
  const dimensionMismatch = beforeWidth !== afterWidth || beforeHeight !== afterHeight;

  const width = Math.min(beforeWidth, afterWidth);
  const height = Math.min(beforeHeight, afterHeight);
  const chromeMask = resolveChromeIgnoreRects({
    target: options.target,
    width,
    height,
    scale: options.scale,
    ignoreTopPx: options.ignoreTopPx,
    ignoreBottomPx: options.ignoreBottomPx,
    ignoreStatusBar: options.ignoreStatusBar ?? true,
  });
  const topIgnorePx = chromeMask.ignoreTopPx;
  const bottomIgnorePx = chromeMask.ignoreBottomPx;

  const activeRects: IgnoreRect[] = [];
  if (topIgnorePx > 0) {
    activeRects.push({ x: 0, y: 0, width, height: topIgnorePx, label: "statusBarTop" });
  }
  if (bottomIgnorePx > 0) {
    activeRects.push({ x: 0, y: Math.max(0, height - bottomIgnorePx), width, height: bottomIgnorePx, label: "bottomOverride" });
  }
  const suppliedRects = options.ignoreRects !== undefined ? options.ignoreRects : chromeMask.rects;
  for (const rect of suppliedRects) {
    const clamped = clampRectToBounds(rect, width, height);
    if (clamped) activeRects.push(clamped);
  }

  const rowMaskSpans: Array<Array<[number, number]> | null> = new Array(height);
  for (let y = 0; y < height; y += 1) {
    const spans: Array<[number, number]> = [];
    for (const r of activeRects) {
      if (y >= r.y && y < r.y + r.height) {
        spans.push([r.x, r.x + r.width]);
      }
    }
    rowMaskSpans[y] = spans.length > 0 ? mergeXIntervals(spans) : null;
  }

  let maskedPixels = 0;
  let comparedPixels = 0;
  let diffPixels = 0;
  let absSum = 0;
  const needDiffBuffer = Boolean(options.diffOutputPath || options.stripOutputPath);
  const diffImg = needDiffBuffer ? new Jimp({ width, height, color: 0x000000ff }) : null;
  const beforeData = before.bitmap.data;
  const afterData = after.bitmap.data;
  const diffData = diffImg?.bitmap.data;

  for (let y = 0; y < height; y += 1) {
    const spans = rowMaskSpans[y];
    let spanIdx = 0;
    for (let x = 0; x < width; x += 1) {
      const idx = ((y * width) + x) * 4;
      const bIdx = ((y * beforeWidth) + x) * 4;
      const aIdx = ((y * afterWidth) + x) * 4;
      const r1 = beforeData[bIdx] ?? 0;
      const g1 = beforeData[bIdx + 1] ?? 0;
      const b1 = beforeData[bIdx + 2] ?? 0;
      const r2 = afterData[aIdx] ?? 0;
      const g2 = afterData[aIdx + 1] ?? 0;
      const b2 = afterData[aIdx + 2] ?? 0;

      let masked = false;
      if (spans) {
        while (spanIdx < spans.length && x >= spans[spanIdx]![1]) {
          spanIdx += 1;
        }
        if (spanIdx < spans.length && x >= spans[spanIdx]![0]) {
          masked = true;
        }
      }

      if (masked) {
        maskedPixels += 1;
        if (diffData) {
          const luma = Math.round((r2 * 0.299 + g2 * 0.587 + b2 * 0.114) * 0.35);
          diffData[idx] = luma;
          diffData[idx + 1] = luma;
          diffData[idx + 2] = Math.min(255, luma + 45);
          diffData[idx + 3] = 255;
        }
        continue;
      }

      comparedPixels += 1;
      const dr = Math.abs(r1 - r2);
      const dg = Math.abs(g1 - g2);
      const db = Math.abs(b1 - b2);
      absSum += dr + dg + db;
      const delta = Math.max(dr, dg, db);
      if (delta > threshold) {
        diffPixels += 1;
        if (diffData) {
          const amp = Math.min(255, Math.max(96, delta * 4));
          diffData[idx] = amp;
          diffData[idx + 1] = 24;
          diffData[idx + 2] = Math.min(255, Math.round(amp * 0.6));
          diffData[idx + 3] = 255;
        }
      } else if (diffData) {
        const luma = Math.round((r2 * 0.299 + g2 * 0.587 + b2 * 0.114) * 0.3);
        diffData[idx] = luma;
        diffData[idx + 1] = luma;
        diffData[idx + 2] = luma;
        diffData[idx + 3] = 255;
      }
    }
  }

  let savedDiffPath: string | undefined;
  if (diffImg && diffPixels > 0 && options.diffOutputPath) {
    await mkdir(path.dirname(options.diffOutputPath), { recursive: true });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await diffImg.write(options.diffOutputPath as any);
    savedDiffPath = options.diffOutputPath;
  }

  let savedStripPath: string | undefined;
  if (diffImg && options.stripOutputPath && (diffPixels > 0 || dimensionMismatch)) {
    const gutter = 8;
    const stripWidth = width * 3 + gutter * 2;
    const stripImg = new Jimp({ width: stripWidth, height, color: 0x1e293bff });
    const stripData = stripImg.bitmap.data;
    const rowBytes = width * 4;
    const beforeStride = beforeWidth * 4;
    const afterStride = afterWidth * 4;
    const diffStride = width * 4;
    const stripStride = stripWidth * 4;
    const xAfterOffset = (width + gutter) * 4;
    const xDiffOffset = (width * 2 + gutter * 2) * 4;

    for (let y = 0; y < height; y += 1) {
      const dstRow = y * stripStride;
      const bStart = y * beforeStride;
      const aStart = y * afterStride;
      const dStart = y * diffStride;
      stripData.set(beforeData.subarray(bStart, bStart + rowBytes), dstRow);
      stripData.set(afterData.subarray(aStart, aStart + rowBytes), dstRow + xAfterOffset);
      if (diffData) {
        stripData.set(diffData.subarray(dStart, dStart + rowBytes), dstRow + xDiffOffset);
      }
    }

    await mkdir(path.dirname(options.stripOutputPath), { recursive: true });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await stripImg.write(options.stripOutputPath as any);
    savedStripPath = options.stripOutputPath;
  }

  const diffPercent =
    comparedPixels > 0 ? Math.round((diffPixels / comparedPixels) * 100000) / 1000 : 0;
  const meanAbsDiff =
    comparedPixels > 0 ? Math.round((absSum / (comparedPixels * 3)) * 100) / 100 : 0;

  return {
    width,
    height,
    beforeWidth,
    beforeHeight,
    afterWidth,
    afterHeight,
    dimensionMismatch,
    topIgnorePx,
    ignoreBottomPx: bottomIgnorePx,
    ignoreRects: activeRects,
    maskedPixels,
    meanAbsDiff,
    threshold,
    comparedPixels,
    diffPixels,
    diffPercent,
    ...(savedDiffPath ? { diffOutputPath: savedDiffPath } : {}),
    ...(savedStripPath ? { stripOutputPath: savedStripPath } : {}),
  };
}

export async function compareVisualBaseline(
  input: VisualDiffInput,
): Promise<{ result: VisualDiffData; durationMs: number }> {
  const startTime = Date.now();
  const threshold = input.threshold ?? DEFAULT_THRESHOLD;

  // Validate input: need either (baselinePath + currentPath) or sessionId + selector
  if (!input.baselinePath && !input.currentPath) {
    if (!input.sessionId || !input.selector) {
      return {
        result: {
          baselinePath: "",
          currentPath: "",
          pixelDiffPercent: 0,
          threshold,
          passed: false,
        },
        durationMs: Date.now() - startTime,
      };
    }
    // When sessionId + selector is provided, the caller is expected to have
    // already captured the element screenshot. This function only does direct
    // image-to-image comparison. The MCP tool wrapper handles the orchestration.
  }

  const baselinePath = input.baselinePath ?? "";
  const currentPath = input.currentPath ?? "";

  if (!baselinePath || !currentPath) {
    return {
      result: {
        baselinePath,
        currentPath,
        pixelDiffPercent: 0,
        threshold,
        passed: false,
      },
      durationMs: Date.now() - startTime,
    };
  }

  // Load images
  const baseline = await Jimp.read(baselinePath);
  const current = await Jimp.read(currentPath);

  // Compute pixel diff
  const { pixelDiffPercent, diffImage } = computePixelDiff(baseline, current);

  const passed = pixelDiffPercent <= threshold;

  let diffPath: string | undefined;
  if (!passed && diffImage) {
    diffPath = input.baselinePath
      ? path.join(path.dirname(input.baselinePath), `diff-${Date.now()}.png`)
      : undefined;

    if (diffPath) {
      await mkdir(path.dirname(diffPath), { recursive: true });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await diffImage.write(diffPath as any);
    }
  }

  return {
    result: {
      baselinePath,
      currentPath,
      diffPath,
      pixelDiffPercent: Math.round(pixelDiffPercent * 100) / 100,
      threshold,
      passed,
    },
    durationMs: Date.now() - startTime,
  };
}
