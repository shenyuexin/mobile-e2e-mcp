import { readFile } from "node:fs/promises";
import path from "node:path";
import type { DecisionQuestion, DecisionVerdict } from "@mobile-e2e-mcp/contracts";
import { DecisionProviderError, type DecisionFetchFn } from "./types.js";

export interface EncodedMediaPayload {
  base64: string;
  mimeType: string;
}

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
};

export function clampDecisionConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return Number(value.toFixed(4));
}

export function detectImageMimeType(imagePath: string): string {
  const lower = imagePath.toLowerCase();
  for (const [extension, mime] of Object.entries(IMAGE_MIME_BY_EXTENSION)) {
    if (lower.endsWith(extension)) {
      return mime;
    }
  }
  return "application/octet-stream";
}

export function detectVideoMimeType(videoPath: string): string {
  const ext = path.extname(videoPath).toLowerCase();
  return VIDEO_MIME_BY_EXTENSION[ext] ?? "video/mp4";
}

/** Read an image or video file as base64 with a deterministic MIME fallback. */
export async function readFileAsBase64(
  filePath: string,
  mimeDetector: (p: string) => string = detectImageMimeType,
): Promise<EncodedMediaPayload> {
  let buffer: Buffer;
  try {
    buffer = await readFile(filePath);
  } catch (error) {
    throw new DecisionProviderError(
      "execution_failed",
      `Failed to read media file at ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  return {
    base64: buffer.toString("base64"),
    mimeType: mimeDetector(filePath),
  };
}

/** POST JSON with an AbortController timeout; map failures to DecisionProviderError codes. */
export async function fetchJsonWithTimeout(
  fetchFn: DecisionFetchFn,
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
      throw new DecisionProviderError("timeout", `Decision provider request timed out after ${timeoutMs}ms.`, error);
    }
    throw new DecisionProviderError(
      "execution_failed",
      `Decision provider request failed: ${error instanceof Error ? error.message : String(error)}`,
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
    throw new DecisionProviderError(
      "http_error",
      `Decision provider HTTP ${response.status} ${response.statusText}: ${bodyText.slice(0, 300)}`,
    );
  }

  try {
    return await response.json();
  } catch (error) {
    throw new DecisionProviderError("invalid_response", "Decision provider returned non-JSON response.", error);
  }
}

export interface RawDecisionVerdict {
  id?: unknown;
  answer?: unknown;
  confidence?: unknown;
  rationale?: unknown;
  rawProbability?: number;
  probabilities?: Record<string, number>;
}

function normalizeAnswer(
  question: DecisionQuestion,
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
    return numeric > 1 ? clampDecisionConfidence(numeric / 100) : clampDecisionConfidence(numeric);
  }
  return typeof rawAnswer === "string" ? rawAnswer : String(rawAnswer ?? "");
}

/**
 * Normalize raw provider verdicts against questions: clamps confidence,
 * applies expectedAnswer/minScore/choices/minConfidence, and computes
 * aggregate pass/fail + id lists.
 */
export function evaluateDecisionVerdicts(
  questions: readonly DecisionQuestion[],
  rawVerdicts: readonly RawDecisionVerdict[],
  minConfidenceDefault: number,
): {
  verdicts: Record<string, DecisionVerdict>;
  allPassed: boolean;
  failedIds: string[];
  lowConfidenceIds: string[];
} {
  const byId = new Map<string, RawDecisionVerdict>();
  for (const raw of rawVerdicts) {
    if (typeof raw?.id === "string") {
      byId.set(raw.id, raw);
    }
  }

  const verdicts: Record<string, DecisionVerdict> = {};
  const failedIds: string[] = [];
  const lowConfidenceIds: string[] = [];

  for (const question of questions) {
    const raw = byId.get(question.id);
    const confidence = clampDecisionConfidence(
      typeof raw?.confidence === "number" ? raw.confidence : 0,
    );
    const answer = raw
      ? normalizeAnswer(question, raw.answer)
      : question.kind === "boolean"
        ? false
        : question.kind === "score"
          ? 0
          : "";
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
        inChoices &&
        (question.expectedAnswer === undefined || String(answer) === String(question.expectedAnswer));
    } else {
      const minScore =
        question.minScore ??
        (typeof question.expectedAnswer === "number" ? question.expectedAnswer : 0);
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
      ...(typeof raw?.rawProbability === "number" ? { rawProbability: raw.rawProbability } : {}),
      ...(raw?.probabilities ? { probabilities: raw.probabilities } : {}),
    };
  }

  return {
    verdicts,
    allPassed: failedIds.length === 0 && questions.length > 0,
    failedIds,
    lowConfidenceIds,
  };
}

/** Shared structured JSON prompt for generative-fallback decision engines. */
export function buildStructuredDecisionPrompt(
  questions: readonly DecisionQuestion[],
  context?: string,
): string {
  const questionLines = questions.map((question) => {
    const parts = [
      `- id: ${question.id}`,
      `kind: ${question.kind}`,
      `question: ${question.prompt}`,
    ];
    if (question.choices?.length) {
      parts.push(`choices: ${question.choices.join(", ")}`);
    }
    if (question.scoreCriteria?.length) {
      parts.push(`scoreCriteria: ${question.scoreCriteria.join(" | ")}`);
    }
    return parts.join("\n  ");
  });
  return [
    "You are a strict System-1 multimodal decision engine for mobile/desktop UI E2E harnesses.",
    "Answer every question strictly from the provided input blocks (text, JSON, screenshots, videos). Return ONLY a JSON object:",
    '{"verdicts":[{"id":"<question id>","answer":<boolean|string|number>,"confidence":<0..1>,"rationale":"<short reason>"}]}',
    "For boolean questions answer true/false. For choice questions answer one of the listed choices exactly.",
    "For score questions answer a number in [0..1].",
    ...(context ? [`Context: ${context}`] : []),
    "Questions:",
    ...questionLines,
  ].join("\n");
}
