import { execFile } from "node:child_process";
import {
  buildOcrBounds,
  clampOcrConfidence,
  intersectsOcrBounds,
  OcrProviderError,
} from "../types.js";
import type { OcrInput, OcrOutput, OcrProvider, OcrTextBlock } from "../types.js";

/**
 * Cross-platform OCR via the `tesseract` CLI (`tsv` output).
 * Zero native npm dependencies: the binary is resolved from PATH (or an
 * explicit `binaryPath`) and invoked with `execFile` (no shell).
 */

export type TesseractExecFileFn = (
  file: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string }>;

export interface TesseractCliOcrProviderOptions {
  binaryPath?: string;
  execFileFn?: TesseractExecFileFn;
  providerName?: string;
  engineName?: string;
  model?: string;
}

const DEFAULT_BINARY = "tesseract";

function defaultExecFile(file: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const enriched = error as Error & { stdout?: string; stderr?: string };
        enriched.stdout = typeof stdout === "string" ? stdout : "";
        enriched.stderr = typeof stderr === "string" ? stderr : "";
        reject(enriched);
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

interface TsvWord {
  text: string;
  confidence: number;
  left: number;
  top: number;
  width: number;
  height: number;
  lineKey: string;
}

/** Parse `tesseract ... tsv` output into word rows (level 5), grouped by line. */
export function parseTesseractTsv(tsv: string): TsvWord[] {
  const lines = tsv.split("\n").filter((line) => line.length > 0);
  if (lines.length === 0) {
    return [];
  }
  const header = (lines[0] ?? "").split("\t");
  const column = (name: string): number => header.indexOf(name);
  const idx = {
    level: column("level"),
    page: column("page_num"),
    block: column("block_num"),
    par: column("par_num"),
    line: column("line_num"),
    word: column("word_num"),
    left: column("left"),
    top: column("top"),
    width: column("width"),
    height: column("height"),
    conf: column("conf"),
    text: column("text"),
  };
  if (idx.text < 0 || idx.conf < 0 || idx.left < 0) {
    throw new OcrProviderError(
      "invalid_response",
      "Tesseract TSV output is missing required columns (level/left/top/width/height/conf/text).",
    );
  }
  const words: TsvWord[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split("\t");
    const level = Number(cells[idx.level]);
    if (level !== 5) {
      continue;
    }
    const text = (cells[idx.text] ?? "").trim();
    const conf = Number(cells[idx.conf]);
    if (!text || !Number.isFinite(conf) || conf < 0) {
      continue;
    }
    words.push({
      text,
      confidence: conf,
      left: Number(cells[idx.left]) || 0,
      top: Number(cells[idx.top]) || 0,
      width: Number(cells[idx.width]) || 0,
      height: Number(cells[idx.height]) || 0,
      lineKey: `${cells[idx.page] ?? ""}.${cells[idx.block] ?? ""}.${cells[idx.par] ?? ""}.${cells[idx.line] ?? ""}`,
    });
  }
  return words;
}

function wordsToBlocks(words: TsvWord[]): OcrTextBlock[] {
  const lines = new Map<string, TsvWord[]>();
  for (const word of words) {
    const bucket = lines.get(word.lineKey) ?? [];
    bucket.push(word);
    lines.set(word.lineKey, bucket);
  }
  const blocks: OcrTextBlock[] = [];
  for (const lineWords of lines.values()) {
    const left = Math.min(...lineWords.map((w) => w.left));
    const top = Math.min(...lineWords.map((w) => w.top));
    const right = Math.max(...lineWords.map((w) => w.left + w.width));
    const bottom = Math.max(...lineWords.map((w) => w.top + w.height));
    const avgConf = lineWords.reduce((sum, w) => sum + w.confidence, 0) / lineWords.length;
    blocks.push({
      text: lineWords.map((w) => w.text).join(" "),
      confidence: clampOcrConfidence(avgConf / 100),
      bounds: buildOcrBounds({ left, top, right, bottom }),
    });
  }
  blocks.sort((a, b) => a.bounds.top - b.bounds.top || a.bounds.left - b.bounds.left);
  return blocks;
}

export class TesseractCliOcrProvider implements OcrProvider {
  readonly providerName: string;
  readonly engineName: string;
  readonly model?: string;
  private readonly binaryPath: string;
  private readonly execFileFn: TesseractExecFileFn;

  constructor(options: TesseractCliOcrProviderOptions = {}) {
    this.providerName = options.providerName ?? "tesseract-cli";
    this.engineName = options.engineName ?? "tesseract";
    this.model = options.model ?? "tesseract-oem3-psm6";
    this.binaryPath = options.binaryPath ?? DEFAULT_BINARY;
    this.execFileFn = options.execFileFn ?? defaultExecFile;
  }

  async extractTextRegions(input: OcrInput): Promise<OcrOutput> {
    const args = [input.screenshotPath, "stdout", "--oem", "3", "--psm", "6"];
    if (input.languageHints && input.languageHints.length > 0) {
      args.push("-l", input.languageHints.join("+"));
    }
    args.push("tsv");

    const startedMs = Date.now();
    let stdout: string;
    try {
      const result = await this.execFileFn(this.binaryPath, args);
      stdout = result.stdout;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        throw new OcrProviderError(
          "execution_failed",
          `Tesseract OCR binary not found: ${this.binaryPath}. Install Tesseract (e.g. brew install tesseract / apt-get install tesseract) or set the binary path explicitly.`,
          error,
        );
      }
      const stderrText =
        (error as { stderr?: string } | undefined)?.stderr?.trim() ||
        (error instanceof Error ? error.message : String(error));
      throw new OcrProviderError("execution_failed", `Tesseract OCR failed: ${stderrText}`, error);
    }

    const durationMs = Math.max(0, Date.now() - startedMs);
    const words = parseTesseractTsv(stdout);
    let blocks = wordsToBlocks(words);
    if (input.crop) {
      blocks = blocks.filter((block) => intersectsOcrBounds(block.bounds, input.crop!));
    }
    return {
      provider: this.providerName,
      engine: this.engineName,
      model: this.model,
      durationMs,
      screenshotPath: input.screenshotPath,
      capturedAt: new Date().toISOString(),
      blocks,
    };
  }
}
