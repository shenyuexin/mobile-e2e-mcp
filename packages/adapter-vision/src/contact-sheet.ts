/**
 * Generates a visual contact sheet from a set of screenshots using pure Jimp
 * operations — no external ffmpeg / ImageMagick binaries required.
 */

import { writeFileSync } from "node:fs";
import path from "node:path";
import { Jimp } from "jimp";

export interface ContactSheetTileInput {
  imagePath: string;
  label?: string;
  status?: "pass" | "fail" | "warn";
}

export interface ContactSheetOptions {
  outputPath: string;
  columns?: number;
  scale?: number;
  maxTileWidth?: number;
  paddingPx?: number;
  backgroundRgba?: number;
}

export interface ContactSheetTilePlacement {
  index: number;
  imagePath: string;
  label?: string;
  status?: "pass" | "fail" | "warn";
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContactSheetResult {
  outputPath: string;
  width: number;
  height: number;
  columns: number;
  tileCount: number;
  tiles: ContactSheetTilePlacement[];
}

const STATUS_BORDER_COLORS: Record<NonNullable<ContactSheetTileInput["status"]>, number> = {
  pass: 0x22c55eff,
  fail: 0xef4444ff,
  warn: 0xf59e0bff,
};
const BORDER_WIDTH_PX = 2;

// Jimp v1.6 instances carry large generic format lists; a loose local alias
// keeps the grid composition code readable without changing runtime behavior.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type JimpImage = any;

function positiveInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function drawBorder(
  canvas: JimpImage,
  x: number,
  y: number,
  width: number,
  height: number,
  color: number,
): void {
  for (let i = 0; i < BORDER_WIDTH_PX; i += 1) {
    for (let px = x + i; px < x + width - i; px += 1) {
      if (px >= 0 && px < canvas.bitmap.width) {
        if (y + i >= 0 && y + i < canvas.bitmap.height) canvas.setPixelColor(color, px, y + i);
        if (y + height - 1 - i >= 0 && y + height - 1 - i < canvas.bitmap.height) {
          canvas.setPixelColor(color, px, y + height - 1 - i);
        }
      }
    }
    for (let py = y + i; py < y + height - i; py += 1) {
      if (py >= 0 && py < canvas.bitmap.height) {
        if (x + i >= 0 && x + i < canvas.bitmap.width) canvas.setPixelColor(color, x + i, py);
        if (x + width - 1 - i >= 0 && x + width - 1 - i < canvas.bitmap.width) {
          canvas.setPixelColor(color, x + width - 1 - i, py);
        }
      }
    }
  }
}

/** Composes screenshots into a scaled grid PNG with optional status borders. */
export async function composeContactSheet(
  tiles: readonly ContactSheetTileInput[],
  options: ContactSheetOptions,
): Promise<ContactSheetResult> {
  if (tiles.length === 0) {
    throw new Error("Cannot compose a contact sheet with zero tiles.");
  }
  const outputPath = path.resolve(options.outputPath);
  if (path.extname(outputPath).toLowerCase() !== ".png") {
    throw new Error(`Contact sheet output must be a .png path (got '${outputPath}').`);
  }
  const columns = positiveInt(options.columns, 3);
  const scale = options.scale === undefined || !Number.isFinite(options.scale) || options.scale <= 0
    ? 0.5
    : options.scale;
  const padding = nonNegativeInt(options.paddingPx, 8);
  const background = options.backgroundRgba ?? 0x1e293bff;
  const maxTileWidth = options.maxTileWidth !== undefined && Number.isFinite(options.maxTileWidth) && options.maxTileWidth > 0
    ? Math.floor(options.maxTileWidth)
    : undefined;

  const sized: Array<{ tile: ContactSheetTileInput; image: JimpImage; width: number; height: number }> = [];
  for (const tile of tiles) {
    const image = await Jimp.read(tile.imagePath);
    let width = Math.max(1, Math.round(image.bitmap.width * scale));
    let height = Math.max(1, Math.round(image.bitmap.height * scale));
    if (maxTileWidth !== undefined && width > maxTileWidth) {
      const ratio = maxTileWidth / width;
      width = maxTileWidth;
      height = Math.max(1, Math.round(height * ratio));
    }
    image.resize({ w: width, h: height });
    sized.push({ tile, image, width, height });
  }

  const cellWidth = Math.max(...sized.map((item) => item.width));
  const cellHeight = Math.max(...sized.map((item) => item.height));
  const rows = Math.ceil(sized.length / columns);
  const sheetWidth = padding * 2 + columns * cellWidth + (columns - 1) * padding;
  const sheetHeight = padding * 2 + rows * cellHeight + (rows - 1) * padding;
  const canvas = new Jimp({ width: sheetWidth, height: sheetHeight, color: background });

  const placements: ContactSheetTilePlacement[] = [];
  for (let i = 0; i < sized.length; i += 1) {
    const item = sized[i]!;
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = padding + col * (cellWidth + padding);
    const y = padding + row * (cellHeight + padding);
    canvas.composite(item.image, x, y);
    if (item.tile.status) {
      drawBorder(canvas, x, y, item.width, item.height, STATUS_BORDER_COLORS[item.tile.status]);
    }
    placements.push({
      index: i,
      imagePath: item.tile.imagePath,
      ...(item.tile.label ? { label: item.tile.label } : {}),
      ...(item.tile.status ? { status: item.tile.status } : {}),
      x,
      y,
      width: item.width,
      height: item.height,
    });
  }

  const buffer = await canvas.getBuffer("image/png");
  writeFileSync(outputPath, buffer);

  return {
    outputPath,
    width: sheetWidth,
    height: sheetHeight,
    columns,
    tileCount: placements.length,
    tiles: placements,
  };
}
