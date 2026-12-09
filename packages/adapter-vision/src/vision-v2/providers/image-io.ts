import { readFile } from "node:fs/promises";
import type { VisualCheckQuestion, VisualCheckVerdict } from "@mobile-e2e-mcp/contracts";
import { clampOcrConfidence } from "../../ocr/types.js";
import { VisionProviderError, type VisionFetchFn } from "../types.js";
import { detectVideoMimeType } from "../video-media.js";

export interface EncodedScreenshotImage {
  base64: string;
  mimeType: string;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function detectImageMimeType(screenshotPath: string): string {
  const lower = screenshotPath.toLowerCase();
  for (const [extension, mime] of Object.entries(MIME_BY_EXTENSION)) {
    if (lower.endsWith(extension)) {
      return mime;
    }
  }
  return "application/octet-stream";
}

/** Read a screenshot and return base64 + MIME type for provider payloads. */
export async function readScreenshotAsBase64(
  screenshotPath: string,
): Promise<EncodedScreenshotImage> {
  let buffer: Buffer;
  try {
    buffer = await readFile(screenshotPath);
  } catch (error) {
    throw new VisionProviderError(
      "execution_failed",
      `Failed to read screenshot at ${screenshotPath}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  return {
    base64: buffer.toString("base64"),
    mimeType: detectImageMimeType(screenshotPath),
  };
}

/** Read a video clip and return base64 + video MIME type for native video providers. */
export async function readVideoAsBase64(videoPath: string): Promise<EncodedScreenshotImage> {
  let buffer: Buffer;
  try {
    buffer = await readFile(videoPath);
  } catch (error) {
    throw new VisionProviderError(
      "execution_failed",
      `Failed to read video at ${videoPath}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  return {
    base64: buffer.toString("base64"),
    mimeType: detectVideoMimeType(videoPath),
  };
}

/** POST JSON with an AbortController timeout; map failures to VisionProviderError codes. */
export async function fetchJsonWithTimeout(
  fetchFn: VisionFetchFn,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  let response: Response;
  try {
    response = await fetchFn(url, { ...init, signal: controller.signal });
  } catch (error) {
    const name = (error as { name?: string } | undefined)?.name;
    if (name === "AbortError") {
      throw new VisionProviderError("timeout", `Vision provider request timed out after ${timeoutMs}ms.`, error);
    }
    throw new VisionProviderError(
      "execution_failed",
      `Vision provider request failed: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    let bodyText = "";
    try {
      bodyText = await response.text();
    } catch {
      bodyText = "";
    }
    throw new VisionProviderError(
      "http_error",
      `Vision provider HTTP ${response.status} ${response.statusText}: ${bodyText.slice(0, 300)}`,
    );
  }

  try {
    return await response.json();
  } catch (error) {
    throw new VisionProviderError("invalid_response", "Vision provider returned non-JSON response.", error);
  }
}

export interface RawVerdict {
  id?: unknown;
  answer?: unknown;
  confidence?: unknown;
  rationale?: unknown;
}

function normalizeAnswer(
  question: VisualCheckQuestion,
  rawAnswer: unknown,
): boolean | string | number {
  if (question.kind === "boolean") {
    if (typeof rawAnswer === "boolean") return rawAnswer;
    if (typeof rawAnswer === "string") {
      const lowered = rawAnswer.trim().toLowerCase();
      if (lowered === "true" || lowered === "yes") return true;
      if (lowered === "false" || lowered === "no") return false;
    }
    return Boolean(rawAnswer);
  }
  if (question.kind === "score") {
    const numeric = typeof rawAnswer === "number" ? rawAnswer : Number(rawAnswer);
    if (!Number.isFinite(numeric)) return 0;
    // Providers commonly report 0..100 scores; normalize >1 values to 0..1.
    return numeric > 1 ? clampOcrConfidence(numeric / 100) : clampOcrConfidence(numeric);
  }
  return typeof rawAnswer === "string" ? rawAnswer : String(rawAnswer ?? "");
}

/**
 * Normalize raw provider verdicts against the questions: clamps confidence,
 * applies expectedAnswer/minScore/choices/minConfidence, and computes
 * aggregate pass/fail + id lists.
 */
export function evaluateVerdicts(
  questions: readonly VisualCheckQuestion[],
  rawVerdicts: readonly RawVerdict[],
  minConfidenceDefault: number,
): {
  verdicts: Record<string, VisualCheckVerdict>;
  allPassed: boolean;
  failedIds: string[];
  lowConfidenceIds: string[];
} {
  const byId = new Map<string, RawVerdict>();
  for (const raw of rawVerdicts) {
    if (typeof raw?.id === "string") {
      byId.set(raw.id, raw);
    }
  }

  const verdicts: Record<string, VisualCheckVerdict> = {};
  const failedIds: string[] = [];
  const lowConfidenceIds: string[] = [];

  for (const question of questions) {
    const raw = byId.get(question.id);
    const confidence = clampOcrConfidence(
      typeof raw?.confidence === "number" ? raw.confidence : 0,
    );
    const answer = raw ? normalizeAnswer(question, raw.answer) : (question.kind === "boolean" ? false : question.kind === "score" ? 0 : "");
    const minConfidence = question.minConfidence ?? minConfidenceDefault;
    const lowConfidence = confidence < minConfidence;
    if (lowConfidence) {
      lowConfidenceIds.push(question.id);
    }

    let expectationMet: boolean;
    if (question.kind === "boolean") {
      expectationMet =
        question.expectedAnswer === undefined ? answer === true : answer === question.expectedAnswer;
    } else if (question.kind === "choice") {
      const choices = question.choices ?? [];
      const inChoices = choices.length === 0 || choices.includes(String(answer));
      expectationMet =
        inChoices && (question.expectedAnswer === undefined || String(answer) === String(question.expectedAnswer));
    } else {
      const minScore = question.minScore ?? (typeof question.expectedAnswer === "number" ? question.expectedAnswer : 0);
      expectationMet = typeof answer === "number" && answer >= minScore;
    }

    const passed = expectationMet && !lowConfidence && raw !== undefined;
    if (!passed) {
      failedIds.push(question.id);
    }
    verdicts[question.id] = {
      id: question.id,
      answer,
      confidence,
      passed,
      ...(typeof raw?.rationale === "string" && raw.rationale ? { rationale: raw.rationale } : {}),
    };
  }

  return {
    verdicts,
    allPassed: failedIds.length === 0 && questions.length > 0,
    failedIds,
    lowConfidenceIds,
  };
}
