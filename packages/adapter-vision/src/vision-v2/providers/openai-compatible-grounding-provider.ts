import type {
  VisualGroundingCandidate,
  VisualGroundingInput,
  VisualGroundingOutput,
} from "@mobile-e2e-mcp/contracts";
import { clampOcrConfidence } from "../../ocr/types.js";
import {
  VisionProviderError,
  normalizeGroundingPoint,
  type VisualGroundingCoordinateScale,
  type VisualGroundingProvider,
  type VisionFetchFn,
} from "../types.js";
import { fetchJsonWithTimeout, readScreenshotAsBase64 } from "./image-io.js";

export interface OpenAiCompatibleGroundingProviderOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  coordinateScale?: VisualGroundingCoordinateScale;
  fetchFn?: VisionFetchFn;
  providerName?: string;
}

function buildGroundingPrompt(input: VisualGroundingInput): string {
  return [
    "You are a precise visual grounding model for UI screenshots.",
    `Locate the UI element described as: ${input.targetDescription}`,
    `Viewport size: ${input.viewport.width}x${input.viewport.height}.`,
    ...(input.crop
      ? [`Search region (pixels): left=${input.crop.left} top=${input.crop.top} right=${input.crop.right} bottom=${input.crop.bottom}.`]
      : []),
    "Return ONLY a JSON object: {\"candidates\":[{\"x\":<number>,\"y\":<number>,\"confidence\":<0..1>,\"label\":\"<short label>\"}]}.",
    "Coordinates must be click points. Return at most a few candidates sorted by confidence.",
  ].join("\n");
}

function parseCandidates(payload: unknown): Array<Record<string, unknown>> {
  const record = payload as {
    choices?: Array<{ message?: { content?: unknown } }>;
    candidates?: unknown;
  } | undefined;
  let parsed: unknown = record?.candidates !== undefined ? payload : record?.choices?.[0]?.message?.content;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch (error) {
      throw new VisionProviderError("invalid_response", "Grounding provider returned non-JSON candidate content.", error);
    }
  }
  const candidates = (parsed as { candidates?: unknown } | undefined)?.candidates;
  if (!Array.isArray(candidates)) {
    throw new VisionProviderError("invalid_response", "Grounding provider response is missing a candidates array.");
  }
  return candidates.filter(
    (candidate): candidate is Record<string, unknown> =>
      typeof candidate === "object" && candidate !== null,
  );
}

export class OpenAiCompatibleGroundingProvider implements VisualGroundingProvider {
  readonly providerName: string;
  readonly engineName = "openai-compatible";
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly coordinateScale: VisualGroundingCoordinateScale;
  private readonly fetchFn: VisionFetchFn;

  constructor(options: OpenAiCompatibleGroundingProviderOptions) {
    if (!options.baseUrl?.trim()) {
      throw new VisionProviderError("provider_not_configured", "OpenAiCompatibleGroundingProvider requires a baseUrl.");
    }
    if (!options.model?.trim()) {
      throw new VisionProviderError("provider_not_configured", "OpenAiCompatibleGroundingProvider requires a model.");
    }
    this.providerName = options.providerName ?? "openai-compatible-grounding";
    this.model = options.model;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.coordinateScale = options.coordinateScale ?? "auto";
    this.fetchFn = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  }

  async locateTarget(input: VisualGroundingInput): Promise<VisualGroundingOutput> {
    const startedMs = Date.now();
    const screenshot = await readScreenshotAsBase64(input.screenshotPath);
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
              content: [
                { type: "text", text: buildGroundingPrompt(input) },
                { type: "image_url", image_url: { url: `data:${screenshot.mimeType};base64,${screenshot.base64}` } },
              ],
            },
          ],
        }),
      },
      this.timeoutMs,
    );

    const coordinateScale = this.coordinateScale;
    const candidates: VisualGroundingCandidate[] = [];
    for (const raw of parseCandidates(payload)) {
      const rawX = typeof raw.x === "number" ? raw.x : Number(raw.x);
      const rawY = typeof raw.y === "number" ? raw.y : Number(raw.y);
      let point: ReturnType<typeof normalizeGroundingPoint>;
      try {
        point = normalizeGroundingPoint(rawX, rawY, input.viewport, coordinateScale);
      } catch {
        continue;
      }
      const box = raw.box as { left?: unknown; top?: unknown; right?: unknown; bottom?: unknown } | undefined;
      const hasBox =
        box &&
        typeof box.left === "number" &&
        typeof box.top === "number" &&
        typeof box.right === "number" &&
        typeof box.bottom === "number";
      candidates.push({
        x: point.x,
        y: point.y,
        normalizedX: point.normalizedX,
        normalizedY: point.normalizedY,
        confidence: clampOcrConfidence(typeof raw.confidence === "number" ? raw.confidence : 0),
        ...(hasBox
          ? { box: { left: box.left as number, top: box.top as number, right: box.right as number, bottom: box.bottom as number } }
          : {}),
        ...(typeof raw.label === "string" && raw.label ? { label: raw.label } : {}),
      });
    }
    candidates.sort((a, b) => b.confidence - a.confidence);
    const limited =
      input.maxCandidates !== undefined && input.maxCandidates >= 0
        ? candidates.slice(0, input.maxCandidates)
        : candidates;

    return {
      provider: this.providerName,
      engine: this.engineName,
      model: this.model,
      durationMs: Math.max(0, Date.now() - startedMs),
      screenshotPath: input.screenshotPath,
      capturedAt: new Date().toISOString(),
      targetDescription: input.targetDescription,
      candidates: limited,
    };
  }
}
