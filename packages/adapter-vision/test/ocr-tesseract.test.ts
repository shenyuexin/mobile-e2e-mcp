import assert from "node:assert/strict";
import test from "node:test";
import {
  MacVisionOcrProvider,
  OcrProviderExecutionError,
  TesseractCliOcrProvider,
  parseTesseractTsv,
  resolveDefaultOcrProvider,
} from "../src/index.ts";

const SAMPLE_TSV = [
  "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
  "1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t",
  "2\t1\t1\t0\t0\t0\t40\t40\t400\t60\t-1\t",
  "3\t1\t1\t1\t0\t0\t40\t40\t400\t60\t-1\t",
  "4\t1\t1\t1\t1\t0\t40\t40\t400\t60\t-1\t",
  "5\t1\t1\t1\t1\t1\t40\t40\t100\t40\t92\tSign",
  "5\t1\t1\t1\t1\t2\t150\t40\t110\t40\t88\tIn",
  "5\t1\t1\t1\t2\t1\t40\t120\t200\t30\t0\tCancel",
  "5\t1\t1\t1\t2\t2\t250\t120\t80\t30\t-1\tNoise",
].join("\n");

test("parseTesseractTsv keeps level-5 words with non-negative confidence", () => {
  const words = parseTesseractTsv(SAMPLE_TSV);
  assert.equal(words.length, 3);
  assert.deepEqual(words.map((w) => w.text), ["Sign", "In", "Cancel"]);
  assert.equal(words[0]?.confidence, 92);
});

test("TesseractCliOcrProvider groups TSV words into line blocks with normalized confidence", async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const provider = new TesseractCliOcrProvider({
    execFileFn: async (file, args) => {
      calls.push({ file, args });
      return { stdout: SAMPLE_TSV, stderr: "" };
    },
  });
  const output = await provider.extractTextRegions({
    screenshotPath: "/tmp/screen.png",
    platform: "ios",
    languageHints: ["eng"],
  });
  assert.equal(output.provider, "tesseract-cli");
  assert.equal(output.engine, "tesseract");
  assert.equal(output.blocks.length, 2);
  assert.equal(output.blocks[0]?.text, "Sign In");
  assert.equal(output.blocks[0]?.confidence, 0.9);
  assert.deepEqual(output.blocks[0]?.bounds, { left: 40, top: 40, right: 260, bottom: 80 });
  assert.equal(output.blocks[1]?.text, "Cancel");
  assert.equal(output.blocks[1]?.confidence, 0);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.file, "tesseract");
  assert.deepEqual(calls[0]?.args, [
    "/tmp/screen.png",
    "stdout",
    "--oem", "3",
    "--psm", "6",
    "-l", "eng",
    "tsv",
  ]);
});

test("TesseractCliOcrProvider maps missing binary to a structured execution failure", async () => {
  const enoent = Object.assign(new Error("spawn tesseract ENOENT"), { code: "ENOENT" });
  const provider = new TesseractCliOcrProvider({
    execFileFn: async () => {
      throw enoent;
    },
  });
  await assert.rejects(
    () => provider.extractTextRegions({ screenshotPath: "/tmp/screen.png", platform: "ios" }),
    (error: unknown) => {
      assert.ok(error instanceof OcrProviderExecutionError);
      assert.match(error.message, /Tesseract OCR binary not found/);
      return true;
    },
  );
});

test("resolveDefaultOcrProvider selects by platform and M2E_OCR_PROVIDER override", () => {
  assert.ok(resolveDefaultOcrProvider({ platform: "darwin", env: {} }) instanceof MacVisionOcrProvider);
  assert.ok(
    resolveDefaultOcrProvider({ platform: "darwin", env: { M2E_OCR_PROVIDER: "tesseract" } }) instanceof
      TesseractCliOcrProvider,
  );
  assert.ok(resolveDefaultOcrProvider({ platform: "linux", env: {} }) instanceof TesseractCliOcrProvider);
  assert.ok(resolveDefaultOcrProvider({ platform: "win32", env: {} }) instanceof TesseractCliOcrProvider);
});
