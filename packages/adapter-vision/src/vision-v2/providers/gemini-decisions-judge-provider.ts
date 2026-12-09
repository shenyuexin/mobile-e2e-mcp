import type {
  VisualJudgeInput,
  VisualJudgeOutput,
} from "@mobile-e2e-mcp/contracts";
import { VisionProviderError, type VisualJudgeProvider, type VisionFetchFn } from "../types.js";
import {
  evaluateVerdicts,
  fetchJsonWithTimeout,
  readScreenshotAsBase64,
  type RawVerdict,
} from "./image-io.js";
import { buildJudgePromptShared } from "./judge-prompt.js";

export interface GeminiDecisionsJudgeProviderOptions {
  apiKey?: string;
  model?: string;
  endpointUrl?: string;
  timeoutMs?: number;
  minConfidence?: number;
  fetchFn?: VisionFetchFn;
  providerName?: string;
}

export const DEFAULT_GEMINI_DECISIONS_MODEL = "gemini-2.5-flash";

function defaultGeminiEndpoint(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

function parseGeminiVerdicts(payload: unknown): RawVerdict[] {
  const record = payload as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
  } | undefined;
  const text = record?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== "string") {
    throw new VisionProviderError("invalid_response", "Gemini judge response is missing candidate text.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new VisionProviderError("invalid_response", "Gemini judge returned non-JSON verdict content.", error);
  }
  const verdicts = (parsed as { verdicts?: unknown } | undefined)?.verdicts;
  if (!Array.isArray(verdicts)) {
    throw new VisionProviderError("invalid_response", "Gemini judge response is missing a verdicts array.");
  }
  return verdicts as RawVerdict[];
}

export class GeminiDecisionsJudgeProvider implements VisualJudgeProvider {
  readonly providerName: string;
  readonly engineName = "gemini";
  readonly model: string;
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;
  private readonly minConfidence: number;
  private readonly fetchFn: VisionFetchFn;

  constructor(options: GeminiDecisionsJudgeProviderOptions = {}) {
    const apiKey =
      options.apiKey ?? process.env.M2E_GEMINI_API_KEY ?? process.env.GEMINI_API_KEY ?? "";
    if (!apiKey.trim()) {
      throw new VisionProviderError(
        "provider_not_configured",
        "GeminiDecisionsJudgeProvider requires an API key (options.apiKey, M2E_GEMINI_API_KEY, or GEMINI_API_KEY).",
      );
    }
    this.providerName = options.providerName ?? "gemini-decisions-judge";
    this.model =
      options.model?.trim() ||
      process.env.M2E_GEMINI_DECISIONS_MODEL?.trim() ||
      DEFAULT_GEMINI_DECISIONS_MODEL;
    this.apiKey = apiKey;
    this.endpointUrl =
      options.endpointUrl?.trim() ||
      process.env.M2E_GEMINI_ENDPOINT_URL?.trim() ||
      defaultGeminiEndpoint(this.model);
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.minConfidence = options.minConfidence ?? 0.7;
    this.fetchFn = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  }

  async judgeScreenshot(input: VisualJudgeInput): Promise<VisualJudgeOutput> {
    const startedMs = Date.now();
    const [screenshot, baseline] = await Promise.all([
      readScreenshotAsBase64(input.screenshotPath),
      input.baselineScreenshotPath
        ? readScreenshotAsBase64(input.baselineScreenshotPath)
        : Promise.resolve(undefined),
    ]);

    const payload = await fetchJsonWithTimeout(
      this.fetchFn,
      this.endpointUrl,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                { text: buildJudgePromptShared(input) },
                ...(baseline
                  ? [
                      { inlineData: { mimeType: baseline.mimeType, data: baseline.base64 } },
                      { inlineData: { mimeType: screenshot.mimeType, data: screenshot.base64 } },
                    ]
                  : [{ inlineData: { mimeType: screenshot.mimeType, data: screenshot.base64 } }]),
              ],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "object",
              properties: {
                verdicts: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      answer: { type: "string" },
                      confidence: { type: "number" },
                      rationale: { type: "string" },
                    },
                    required: ["id", "answer", "confidence"],
                  },
                },
              },
              required: ["verdicts"],
            },
          },
        }),
      },
      this.timeoutMs,
    );

    const evaluated = evaluateVerdicts(input.questions, parseGeminiVerdicts(payload), this.minConfidence);
    return {
      provider: this.providerName,
      engine: this.engineName,
      model: this.model,
      durationMs: Math.max(0, Date.now() - startedMs),
      screenshotPath: input.screenshotPath,
      capturedAt: new Date().toISOString(),
      ...evaluated,
    };
  }
}
