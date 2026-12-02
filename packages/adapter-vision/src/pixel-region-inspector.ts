/**
 * Pure pixel-region invariants for screenshot ROI verification.
 *
 * Works directly on raw RGBA bitmap data so it can be used both from a Jimp
 * image and from any other RGBA source without extra dependencies.
 */

import { Jimp } from "jimp";

export interface PixelRegionBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PixelRegionStats {
  width: number;
  height: number;
  pixelCount: number;
  nonBlankRatio: number;
  uniqueBucketCount: number;
  meanLuma: number;
  lumaStdDev: number;
  minLuma: number;
  maxLuma: number;
  alphaMean: number;
  dominantRgbaHex: string;
  isBlank: boolean;
  isMonotone: boolean;
}

export interface PixelRegionInvariantRule {
  region?: PixelRegionBounds;
  minNonBlankRatio?: number;
  maxBlankRatio?: number;
  minLumaStdDev?: number;
  minUniqueBuckets?: number;
  expectedLumaRange?: [number, number];
}

export interface PixelRegionInspectionResult {
  passed: boolean;
  clampedRegion: PixelRegionBounds;
  stats: PixelRegionStats;
  violations: string[];
}

export type PixelBitmapData = Uint8Array | Uint8ClampedArray;

const ZERO_STATS: PixelRegionStats = {
  width: 0,
  height: 0,
  pixelCount: 0,
  nonBlankRatio: 0,
  uniqueBucketCount: 0,
  meanLuma: 0,
  lumaStdDev: 0,
  minLuma: 0,
  maxLuma: 0,
  alphaMean: 0,
  dominantRgbaHex: "#00000000",
  isBlank: true,
  isMonotone: true,
};

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Clamps an ROI into the image, returning an empty box when out of bounds. */
export function clampPixelRegionBounds(
  region: PixelRegionBounds | undefined,
  imgWidth: number,
  imgHeight: number,
): PixelRegionBounds {
  const width = Number.isFinite(imgWidth) ? Math.max(0, Math.floor(imgWidth)) : 0;
  const height = Number.isFinite(imgHeight) ? Math.max(0, Math.floor(imgHeight)) : 0;
  if (!region) return { x: 0, y: 0, width, height };
  const x = clampInt(region.x, 0, width);
  const y = clampInt(region.y, 0, height);
  return {
    x,
    y,
    width: clampInt(region.width, 0, width - x),
    height: clampInt(region.height, 0, height - y),
  };
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
}

/** Computes luminance / bucket / blankness statistics over a clamped ROI. */
export function computePixelRegionStats(
  bitmapData: PixelBitmapData,
  imgWidth: number,
  imgHeight: number,
  region?: PixelRegionBounds,
): PixelRegionStats {
  const clamped = clampPixelRegionBounds(region, imgWidth, imgHeight);
  if (clamped.width <= 0 || clamped.height <= 0) return { ...ZERO_STATS };

  let lumaSum = 0;
  let lumaSqSum = 0;
  let minLuma = Number.POSITIVE_INFINITY;
  let maxLuma = Number.NEGATIVE_INFINITY;
  let alphaSum = 0;
  let pixelCount = 0;

  const bucketCounts = new Map<number, number>();
  const bucketColors = new Map<number, [number, number, number, number]>();

  for (let y = clamped.y; y < clamped.y + clamped.height; y += 1) {
    for (let x = clamped.x; x < clamped.x + clamped.width; x += 1) {
      const idx = (y * imgWidth + x) * 4;
      if (idx < 0 || idx + 3 >= bitmapData.length) continue;
      const r = bitmapData[idx] ?? 0;
      const g = bitmapData[idx + 1] ?? 0;
      const b = bitmapData[idx + 2] ?? 0;
      const a = bitmapData[idx + 3] ?? 0;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;

      lumaSum += luma;
      lumaSqSum += luma * luma;
      minLuma = Math.min(minLuma, luma);
      maxLuma = Math.max(maxLuma, luma);
      alphaSum += a;
      pixelCount += 1;

      // Four bits per channel => 16-bit bucket key.
      const bucket =
        ((r >> 4) << 12) | ((g >> 4) << 8) | ((b >> 4) << 4) | (a >> 4);
      bucketCounts.set(bucket, (bucketCounts.get(bucket) ?? 0) + 1);
      if (!bucketColors.has(bucket)) bucketColors.set(bucket, [r, g, b, a]);
    }
  }

  if (pixelCount === 0) return { ...ZERO_STATS };

  let dominantBucket = -1;
  let dominantCount = 0;
  for (const [bucket, count] of bucketCounts.entries()) {
    if (count > dominantCount) {
      dominantBucket = bucket;
      dominantCount = count;
    }
  }
  const dominantColor = bucketColors.get(dominantBucket) ?? [0, 0, 0, 0];
  const nonBlankPixels = pixelCount - dominantCount;

  const meanLuma = lumaSum / pixelCount;
  const variance = Math.max(0, lumaSqSum / pixelCount - meanLuma * meanLuma);
  const lumaStdDev = Math.sqrt(variance);
  const nonBlankRatio = nonBlankPixels / pixelCount;
  const uniqueBucketCount = bucketCounts.size;

  return {
    width: clamped.width,
    height: clamped.height,
    pixelCount,
    nonBlankRatio,
    uniqueBucketCount,
    meanLuma,
    lumaStdDev,
    minLuma,
    maxLuma,
    alphaMean: alphaSum / pixelCount,
    dominantRgbaHex: `#${toHexByte(dominantColor[0])}${toHexByte(dominantColor[1])}${toHexByte(dominantColor[2])}${toHexByte(dominantColor[3])}`,
    isBlank: nonBlankRatio === 0 || (lumaStdDev < 1 && uniqueBucketCount <= 1),
    isMonotone: uniqueBucketCount <= 1,
  };
}

/** Reads an image and validates the requested ROI invariants. */
export async function inspectPixelRegion(
  imagePathOrBuffer: string | Buffer,
  rule: PixelRegionInvariantRule = {},
): Promise<PixelRegionInspectionResult> {
  const image = await Jimp.read(imagePathOrBuffer);
  const clampedRegion = clampPixelRegionBounds(
    rule.region,
    image.bitmap.width,
    image.bitmap.height,
  );
  const stats = computePixelRegionStats(
    image.bitmap.data,
    image.bitmap.width,
    image.bitmap.height,
    clampedRegion,
  );
  const violations: string[] = [];

  if (rule.minNonBlankRatio !== undefined && stats.nonBlankRatio < rule.minNonBlankRatio) {
    violations.push(
      `nonBlankRatio ${stats.nonBlankRatio.toFixed(3)} is below minimum ${rule.minNonBlankRatio}.`,
    );
  }
  if (rule.maxBlankRatio !== undefined && 1 - stats.nonBlankRatio > rule.maxBlankRatio) {
    violations.push(
      `blankRatio ${(1 - stats.nonBlankRatio).toFixed(3)} exceeds maximum ${rule.maxBlankRatio}.`,
    );
  }
  if (rule.minLumaStdDev !== undefined && stats.lumaStdDev < rule.minLumaStdDev) {
    violations.push(
      `lumaStdDev ${stats.lumaStdDev.toFixed(3)} is below minimum ${rule.minLumaStdDev}.`,
    );
  }
  if (rule.minUniqueBuckets !== undefined && stats.uniqueBucketCount < rule.minUniqueBuckets) {
    violations.push(
      `uniqueBucketCount ${stats.uniqueBucketCount} is below minimum ${rule.minUniqueBuckets}.`,
    );
  }
  if (rule.expectedLumaRange) {
    const [min, max] = rule.expectedLumaRange;
    if (stats.meanLuma < min || stats.meanLuma > max) {
      violations.push(
        `meanLuma ${stats.meanLuma.toFixed(2)} is outside expected range [${min}, ${max}].`,
      );
    }
  }

  return {
    passed: violations.length === 0,
    clampedRegion,
    stats,
    violations,
  };
}
