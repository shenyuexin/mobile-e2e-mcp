import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Jimp } from "jimp";
import {
  clampPixelRegionBounds,
  composeContactSheet,
  computePixelRegionStats,
  inspectPixelRegion,
} from "../src/index.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function writePng(imagePath: string, drawStroke: boolean): Promise<void> {
  const image = new Jimp({ width: 40, height: 40, color: 0xffffffff });
  if (drawStroke) {
    for (let i = 0; i < 16; i += 1) {
      image.setPixelColor(0xff0000ff, 4 + i, 8);
    }
  }
  await image.write(imagePath as `${string}.png`);
}

test("computePixelRegionStats reports blank fills and drawn strokes distinctly", async () => {
  const dir = tempDir("m2e-pixel-blank-");
  try {
    const blankPath = path.join(dir, "blank.png");
    const strokePath = path.join(dir, "stroke.png");
    await writePng(blankPath, false);
    await writePng(strokePath, true);

    const blank = await inspectPixelRegion(blankPath);
    assert.equal(blank.passed, true);
    assert.equal(blank.stats.isBlank, true);
    assert.equal(blank.stats.isMonotone, true);
    assert.equal(blank.stats.nonBlankRatio, 0);
    assert.equal(blank.stats.uniqueBucketCount, 1);
    assert.equal(blank.stats.lumaStdDev, 0);
    assert.equal(blank.stats.dominantRgbaHex, "#ffffffff");
    assert.equal(blank.violations.length, 0);

    const stroke = await inspectPixelRegion(strokePath, {
      region: { x: 0, y: 0, width: 20, height: 20 },
      minNonBlankRatio: 0.01,
      minUniqueBuckets: 2,
    });
    assert.equal(stroke.passed, true);
    assert.equal(stroke.stats.isBlank, false);
    assert.ok(stroke.stats.nonBlankRatio > 0);
    assert.ok(stroke.stats.uniqueBucketCount >= 2);
    assert.ok(stroke.stats.lumaStdDev > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clampPixelRegionBounds clamps out-of-bounds ROI to empty and inside ROI safely", () => {
  assert.deepEqual(clampPixelRegionBounds({ x: 1000, y: 1000, width: 10, height: 10 }, 40, 40), {
    x: 40,
    y: 40,
    width: 0,
    height: 0,
  });
  assert.deepEqual(clampPixelRegionBounds({ x: 30, y: 30, width: 20, height: 20 }, 40, 40), {
    x: 30,
    y: 30,
    width: 10,
    height: 10,
  });
  assert.deepEqual(clampPixelRegionBounds(undefined, 40, 40), { x: 0, y: 0, width: 40, height: 40 });

  const empty = computePixelRegionStats(new Uint8Array(40 * 40 * 4), 40, 40, {
    x: 1000,
    y: 1000,
    width: 10,
    height: 10,
  });
  assert.equal(empty.isBlank, true);
  assert.equal(empty.isMonotone, true);
  assert.equal(empty.pixelCount, 0);
});

test("inspectPixelRegion reports threshold violations for blank ROIs", async () => {
  const dir = tempDir("m2e-pixel-rules-");
  try {
    const blankPath = path.join(dir, "blank.png");
    await writePng(blankPath, false);

    const result = await inspectPixelRegion(blankPath, {
      minNonBlankRatio: 0.1,
      maxBlankRatio: 0.5,
      minLumaStdDev: 5,
      minUniqueBuckets: 2,
      expectedLumaRange: [10, 100],
    });
    assert.equal(result.passed, false);
    assert.equal(result.violations.length, 5);
    assert.ok(result.violations.some((item) => item.includes("nonBlankRatio")));
    assert.ok(result.violations.some((item) => item.includes("blankRatio")));
    assert.ok(result.violations.some((item) => item.includes("lumaStdDev")));
    assert.ok(result.violations.some((item) => item.includes("uniqueBucketCount")));
    assert.ok(result.violations.some((item) => item.includes("meanLuma")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("composeContactSheet builds a 2x2 grid with expected placements and PNG signature", async () => {
  const dir = tempDir("m2e-contact-sheet-");
  try {
    const tiles = [];
    for (let i = 0; i < 4; i += 1) {
      const imagePath = path.join(dir, `tile-${i}.png`);
      await writePng(imagePath, i % 2 === 0);
      tiles.push({
        imagePath,
        label: `tile ${i}`,
        status: (i === 3 ? "fail" : "pass") as "pass" | "fail",
      });
    }
    const outputPath = path.join(dir, "contact-sheet.png");
    const result = await composeContactSheet(tiles, { outputPath, columns: 2, scale: 0.5 });

    assert.equal(result.columns, 2);
    assert.equal(result.tileCount, 4);
    // 40x40 * 0.5 => 20x20 cells; padding 8 => 8*2 + 2*20 + 8 = 64.
    assert.equal(result.width, 64);
    assert.equal(result.height, 64);
    assert.deepEqual(result.tiles.map((tile) => [tile.x, tile.y, tile.width, tile.height]), [
      [8, 8, 20, 20],
      [36, 8, 20, 20],
      [8, 36, 20, 20],
      [36, 36, 20, 20],
    ]);
    assert.equal(result.tiles[0]?.label, "tile 0");
    assert.equal(result.tiles[3]?.status, "fail");

    const bytes = readFileSync(outputPath);
    assert.deepEqual(Array.from(bytes.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("composeContactSheet rejects empty input and supports maxTileWidth", async () => {
  const dir = tempDir("m2e-contact-empty-");
  try {
    await assert.rejects(
      composeContactSheet([], { outputPath: path.join(dir, "empty.png") }),
      /zero tiles/,
    );

    const imagePath = path.join(dir, "wide.png");
    await writePng(imagePath, true);
    const result = await composeContactSheet(
      [{ imagePath }],
      { outputPath: path.join(dir, "capped.png"), scale: 2, maxTileWidth: 10, paddingPx: 2 },
    );
    assert.equal(result.tiles[0]?.width, 10);
    // Default 3-column grid: 2*2 + 3*10 + 2*2 = 38.
    assert.equal(result.width, 38);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
