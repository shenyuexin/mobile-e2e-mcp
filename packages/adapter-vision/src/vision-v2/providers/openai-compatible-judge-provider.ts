import type {
  VisualJudgeInput,
  VisualJudgeOutput,
} from "@mobile-e2e-mcp/contracts";
import { VisionProviderError, type VisualJudgeProvider, type VisionFetchFn } from "../types.js";
import { buildJudgePromptShared } from "./judge-prompt.js";
import {
  evaluateVerdicts,
  fetchJsonWithTimeout,
  readScreenshotAsBase64,
  type RawVerdict,
} from "./image-io.js";

export interface OpenAiCompatibleJudgeProviderOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  minConfidence?: number;
  fetchFn?: VisionFetchFn;
  providerName?: string;
}

function parseVerdictsPayload(payload: unknown): RawVerdict[] {
  const record = payload as {
    choices?: Array<{ message?: { content?: unknown } }>;
  } | undefined;
  const content = record?.choices?.[0]?.message?.content;
  let parsed: unknown = content;
  if (typeof content === "string") {
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new VisionProviderError("invalid_response", "Judge provider returned non-JSON verdict content.", error);
    }
  }
  const verdicts = (parsed as { verdicts?: unknown } | undefined)?.verdicts;
  if (!Array.isArray(verdicts)) {
    throw new VisionProviderError("invalid_response", "Judge provider response is missing a verdicts array.");
  }
  return verdicts as RawVerdict[];
}

export class OpenAiCompatibleJudgeProvider implements VisualJudgeProvider {
  readonly providerName: string;
  readonly engineName = "openai-compatible";
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly minConfidence: number;
  private readonly fetchFn: VisionFetchFn;

  constructor(options: OpenAiCompatibleJudgeProviderOptions) {
    if (!options.baseUrl?.trim()) {
      throw new VisionProviderError("provider_not_configured", "OpenAiCompatibleJudgeProvider requires a baseUrl.");
    }
    if (!options.model?.trim()) {
      throw new VisionProviderError("provider_not_configured", "OpenAiCompatibleJudgeProvider requires a model.");
    }
    this.providerName = options.providerName ?? "openai-compatible-judge";
    this.model = options.model;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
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
    const imageParts = [
      { type: "image_url", image_url: { url: `data:${screenshot.mimeType};base64,${screenshot.base64}` } },
      ...(baseline
        ? [{ type: "image_url", image_url: { url: `data:${baseline.mimeType};base64,${baseline.base64}` } }]
        : []),
    ];

    const payload = await fetchJsonWithTimeout(
      this.fetchFn,
      `${this.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.model,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: buildJudgePromptShared(input) }, ...imageParts],
            },
          ],
        }),
      },
      this.timeoutMs,
    );

    const evaluated = evaluateVerdicts(input.questions, parseVerdictsPayload(payload), this.minConfidence);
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
