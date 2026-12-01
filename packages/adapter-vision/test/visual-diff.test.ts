import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Jimp } from "jimp";
import { compareImagesWithMask, resolveChromeIgnoreRects, resolveTopIgnoreHeightPx } from "../src/visual-diff.js";

async function writeSolidPng(
  filePath: string,
  width: number,
  height: number,
  baseRgba: number,
  mutate?: (img: InstanceType<typeof Jimp>) => void,
): Promise<void> {
  const img = new Jimp({ width, height, color: baseRgba });
  mutate?.(img);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await img.write(filePath as any);
}

test("resolveTopIgnoreHeightPx handles target presets, explicit override, and disable flag", () => {
  assert.equal(resolveTopIgnoreHeightPx({ target: "iphone", width: 1206, height: 2622, scale: "@3x" }), 186);
  assert.equal(resolveTopIgnoreHeightPx({ target: "duo", width: 2853, height: 2007, scale: "@3x" }), 108);
  assert.equal(resolveTopIgnoreHeightPx({ target: "ipad", width: 2064, height: 2752, scale: "@2x" }), 56);
  assert.equal(resolveTopIgnoreHeightPx({ target: "iphone", height: 2622, ignoreTopPx: 40 }), 40);
  assert.equal(resolveTopIgnoreHeightPx({ target: "iphone", height: 2622, ignoreStatusBar: false }), 0);
  assert.equal(resolveTopIgnoreHeightPx({ target: "iphone", height: 200 }), 0);
});

test("compareImagesWithMask masks status-bar changes, detects body changes, emits 4x diff PNG, and flags dimension mismatch", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-vision-diff-"));
  try {
    const basePng = path.join(dir, "base.png");
    const statusBarOnlyPng = path.join(dir, "status-only.png");
    const bodyChangedPng = path.join(dir, "body-changed.png");
    const diffOutPng = path.join(dir, "diffs", "out.png");
    const smallerPng = path.join(dir, "smaller.png");

    await writeSolidPng(basePng, 120, 500, 0x102030ff);
    await writeSolidPng(statusBarOnlyPng, 120, 500, 0x102030ff, (img) => {
      // Modify only top 40px status bar region
      for (let y = 0; y < 40; y += 1) {
        for (let x = 0; x < 120; x += 1) {
          img.setPixelColor(0xffffffff, x, y);
        }
      }
    });

    const maskedRes = await compareImagesWithMask({
      beforePath: basePng,
      afterPath: statusBarOnlyPng,
      target: "ipad",
      scale: "@2x",
    });
    assert.equal(maskedRes.topIgnorePx, 56);
    assert.equal(maskedRes.diffPixels, 0);
    assert.equal(maskedRes.diffPercent, 0);
    assert.equal(maskedRes.dimensionMismatch, false);

    await writeSolidPng(bodyChangedPng, 120, 500, 0x102030ff, (img) => {
      for (let y = 100; y < 120; y += 1) {
        for (let x = 10; x < 40; x += 1) {
          img.setPixelColor(0xff0000ff, x, y);
        }
      }
    });

    const bodyRes = await compareImagesWithMask({
      beforePath: basePng,
      afterPath: bodyChangedPng,
      diffOutputPath: diffOutPng,
      stripOutputPath: path.join(dir, "strips", "body-strip.png"),
      target: "ipad",
      scale: "@2x",
    });
    assert.equal(bodyRes.diffPixels, 20 * 30);
    assert.ok(bodyRes.diffPercent > 0);
    assert.equal(bodyRes.diffOutputPath, diffOutPng);
    assert.equal(existsSync(diffOutPng), true);
    assert.equal(bodyRes.stripOutputPath, path.join(dir, "strips", "body-strip.png"));
    assert.equal(existsSync(path.join(dir, "strips", "body-strip.png")), true);
    const stripImg = await Jimp.read(path.join(dir, "strips", "body-strip.png"));
    assert.equal(stripImg.bitmap.width, 120 * 3 + 16);
    assert.equal(stripImg.bitmap.height, 500);

    await writeSolidPng(smallerPng, 100, 450, 0x102030ff);
    const mismatchRes = await compareImagesWithMask({
      beforePath: basePng,
      afterPath: smallerPng,
      ignoreStatusBar: false,
    });
    assert.equal(mismatchRes.dimensionMismatch, true);
    assert.equal(mismatchRes.beforeWidth, 120);
    assert.equal(mismatchRes.afterWidth, 100);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveChromeIgnoreRects and compareImagesWithMask ignore foldable portrait rail, bottom band, and arbitrary ignoreRects", async () => {
  const mask = resolveChromeIgnoreRects({
    target: "duo",
    width: 1398,
    height: 2034,
    scale: "@3x",
    ignoreStatusBar: true,
  });
  assert.equal(mask.ignoreTopPx, 108);
  assert.equal(mask.rects.some((r) => r.label === "duoRightStatusRail" && r.x >= 1150), true);
  assert.equal(mask.rects.some((r) => r.label === "homeIndicator" && r.y + r.height === 2034), true);

  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-vision-rects-"));
  try {
    const beforePng = path.join(dir, "before.png");
    const afterRectOnlyPng = path.join(dir, "after-rect-only.png");
    const afterBodyPng = path.join(dir, "after-body.png");

    await writeSolidPng(beforePng, 200, 420, 0x203040ff);
    await writeSolidPng(afterRectOnlyPng, 200, 420, 0x203040ff, (img) => {
      // Modify inside arbitrary rect and bottom strip
      for (let y = 100; y < 140; y += 1) {
        for (let x = 140; x < 190; x += 1) {
          img.setPixelColor(0xffffffff, x, y);
        }
      }
      for (let y = 395; y < 420; y += 1) {
        for (let x = 0; x < 200; x += 1) {
          img.setPixelColor(0x00ff00ff, x, y);
        }
      }
    });
    await writeSolidPng(afterBodyPng, 200, 420, 0x203040ff, (img) => {
      for (let y = 200; y < 220; y += 1) {
        for (let x = 20; x < 50; x += 1) {
          img.setPixelColor(0xff0000ff, x, y);
        }
      }
    });

    const maskedRes = await compareImagesWithMask({
      beforePath: beforePng,
      afterPath: afterRectOnlyPng,
      ignoreStatusBar: false,
      ignoreBottomPx: 30,
      ignoreRects: [{ x: 140, y: 100, width: 50, height: 40, label: "dynamicBadge" }],
    });
    assert.equal(maskedRes.ignoreBottomPx, 30);
    assert.equal(maskedRes.diffPixels, 0);
    assert.equal(maskedRes.diffPercent, 0);
    assert.equal((maskedRes.maskedPixels ?? 0) + maskedRes.comparedPixels, 200 * 420);

    const bodyRes = await compareImagesWithMask({
      beforePath: beforePng,
      afterPath: afterBodyPng,
      ignoreStatusBar: false,
      ignoreBottomPx: 30,
      ignoreRects: [{ x: 140, y: 100, width: 50, height: 40, label: "dynamicBadge" }],
    });
    assert.equal(bodyRes.diffPixels, 20 * 30);
    assert.ok((bodyRes.meanAbsDiff ?? 0) > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
