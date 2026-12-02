import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  inspectExportedArtifact,
  resolveIosSimulatorAppDataPath,
} from "../src/cli/sandbox-artifact-inspector.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeArtifact(dir: string, name: string, buffer: Buffer): string {
  const filePath = path.join(dir, name);
  writeFileSync(filePath, buffer);
  return filePath;
}

function ascii(value: string): Buffer {
  return Buffer.from(value, "latin1");
}

function box(size: number, type: string): Buffer {
  const buffer = Buffer.alloc(size);
  buffer.writeUInt32BE(size, 0);
  buffer.write(type, 4, 4, "latin1");
  return buffer;
}

function makePdf(pageCount: number, includeEof: boolean): Buffer {
  const pages = Array.from({ length: pageCount }, (_, i) => `/Type /Page /Contents ${i}\n`).join("");
  const body = `%PDF-1.4\n/Type /Pages /Kids []\n${pages}`;
  return ascii(includeEof ? `${body}%%EOF\n` : body);
}

function makeWav(durationMs: number): Buffer {
  const sampleRate = 16000;
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const dataSize = Math.round((durationMs / 1000) * byteRate);
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, 4, "latin1");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, 4, "latin1");
  buffer.write("fmt ", 12, 4, "latin1");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36, 4, "latin1");
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

function makeMp4(brand: string, durationMs: number, includeMdat: boolean): Buffer {
  const ftyp = box(24, "ftyp");
  ftyp.write(brand, 8, 4, "latin1");
  const mvhd = box(32, "mvhd");
  mvhd.writeUInt8(0, 8);
  mvhd.writeUInt32BE(1000, 20);
  mvhd.writeUInt32BE(durationMs, 24);
  const moov = Buffer.concat([box(8 + mvhd.length, "moov"), mvhd]);
  const mdat = includeMdat ? Buffer.concat([box(24, "mdat"), Buffer.alloc(16, 0x7f)]) : Buffer.alloc(0);
  return Buffer.concat([ftyp, moov, mdat]);
}

function makePng(width: number, height: number, validSignature: boolean): Buffer {
  const header = validSignature
    ? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    : Buffer.alloc(8, 0x00);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(13, 0);
  const ihdr = Buffer.alloc(12);
  ihdr.write("IHDR", 0, 4, "latin1");
  ihdr.writeUInt32BE(width, 4);
  ihdr.writeUInt32BE(height, 8);
  return Buffer.concat([header, length, ihdr]);
}

test("inspectExportedArtifact validates two-page PDFs and rejects corrupted ones", () => {
  const dir = tempDir("m2e-artifact-pdf-");
  try {
    const valid = writeArtifact(dir, "report.pdf", makePdf(2, true));
    const result = inspectExportedArtifact(valid, { kind: "pdf", minPages: 2, maxPages: 2, minBytes: 10 });
    assert.equal(result.passed, true);
    assert.equal(result.exists, true);
    assert.equal(result.detectedKind, "pdf");
    assert.equal(result.metadata.pages, 2);
    assert.deepEqual(result.violations, []);

    const corrupted = writeArtifact(dir, "broken.pdf", makePdf(1, false));
    const failed = inspectExportedArtifact(corrupted, { kind: "pdf", minPages: 2 });
    assert.equal(failed.passed, false);
    assert.ok(failed.violations.some((item) => item.includes("%%EOF")));
    assert.ok(failed.violations.some((item) => item.includes("Page count")));

    const missing = inspectExportedArtifact(path.join(dir, "missing.pdf"));
    assert.equal(missing.exists, false);
    assert.equal(missing.passed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectExportedArtifact parses WAV duration and channels", () => {
  const dir = tempDir("m2e-artifact-wav-");
  try {
    const valid = writeArtifact(dir, "clip.wav", makeWav(1000));
    const result = inspectExportedArtifact(valid, { kind: "wav", minDurationMs: 900 });
    assert.equal(result.passed, true);
    assert.equal(result.metadata.durationMs, 1000);
    assert.equal(result.metadata.channels, 1);
    assert.equal(result.metadata.sampleRate, 16000);
    assert.equal(result.metadata.bitsPerSample, 16);
    assert.equal(result.metadata.byteRate, 32000);

    const short = writeArtifact(dir, "short.wav", makeWav(100));
    const failed = inspectExportedArtifact(short, { kind: "wav", minDurationMs: 500 });
    assert.equal(failed.passed, false);
    assert.ok(failed.violations.some((item) => item.includes("Duration")));

    const badMagic = writeArtifact(dir, "bad.wav", ascii("NOTWAV"));
    assert.equal(inspectExportedArtifact(badMagic, { kind: "wav" }).passed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectExportedArtifact parses MP4/M4A brands and moov timing", () => {
  const dir = tempDir("m2e-artifact-mp4-");
  try {
    const mp4 = writeArtifact(dir, "clip.mp4", makeMp4("isom", 2000, true));
    const result = inspectExportedArtifact(mp4, { kind: "mp4", minDurationMs: 1500 });
    assert.equal(result.passed, true);
    assert.equal(result.metadata.majorBrand, "isom");
    assert.equal(result.metadata.durationMs, 2000);

    const m4a = writeArtifact(dir, "clip.m4a", makeMp4("M4A ", 3000, true));
    const audioResult = inspectExportedArtifact(m4a, { kind: "m4a" });
    assert.equal(audioResult.passed, true);
    assert.equal(audioResult.detectedKind, "m4a");

    const noMdat = writeArtifact(dir, "empty.mp4", makeMp4("isom", 2000, false));
    const failed = inspectExportedArtifact(noMdat, { kind: "mp4" });
    assert.equal(failed.passed, false);
    assert.ok(failed.violations.some((item) => item.includes("mdat")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectExportedArtifact checks PNG and JPEG dimensions", () => {
  const dir = tempDir("m2e-artifact-image-");
  try {
    const png = writeArtifact(dir, "shot.png", makePng(640, 480, true));
    const pngResult = inspectExportedArtifact(png, { kind: "png", minWidth: 600, minHeight: 400 });
    assert.equal(pngResult.passed, true);
    assert.equal(pngResult.metadata.width, 640);
    assert.equal(pngResult.metadata.height, 480);

    const badPng = writeArtifact(dir, "bad.png", makePng(640, 480, false));
    assert.equal(inspectExportedArtifact(badPng, { kind: "png" }).passed, false);

    // Minimal JPEG with SOF0 dimensions 320x240.
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xf0, 0x01, 0x40]),
      Buffer.from([0xff, 0xd9]),
    ]);
    const jpegPath = writeArtifact(dir, "shot.jpg", jpeg);
    const jpegResult = inspectExportedArtifact(jpegPath, { kind: "jpeg", minWidth: 300 });
    assert.equal(jpegResult.passed, true);
    assert.equal(jpegResult.metadata.width, 320);
    assert.equal(jpegResult.metadata.height, 240);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveIosSimulatorAppDataPath uses injectable execFn", async () => {
  const calls: Array<{ command: string; args: string[] }> = [];
  const resolved = await resolveIosSimulatorAppDataPath(
    "SIM-1",
    "com.example.app",
    "data",
    async (command, args) => {
      calls.push({ command, args });
      return { stdout: "/tmp/sample-container/com.example.app\n", exitCode: 0 };
    },
  );
  assert.equal(resolved, "/tmp/sample-container/com.example.app");
  assert.deepEqual(calls, [{
    command: "xcrun",
    args: ["simctl", "get_app_container", "SIM-1", "com.example.app", "data"],
  }]);

  await assert.rejects(
    resolveIosSimulatorAppDataPath("SIM-1", "com.example.app", "data", async () => ({ stdout: "  " })),
    /Unable to resolve app container/,
  );
});
