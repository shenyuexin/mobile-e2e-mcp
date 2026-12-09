import type {
  DecisionInputBlock,
  DecisionRequest,
  DecisionResponse,
} from "@mobile-e2e-mcp/contracts";
import {
  buildStructuredDecisionPrompt,
  detectImageMimeType,
  evaluateDecisionVerdicts,
  fetchJsonWithTimeout,
  readFileAsBase64,
  type RawDecisionVerdict,
} from "./media-io.js";
import {
  DecisionProviderError,
  type DecisionEngineProvider,
  type DecisionFetchFn,
} from "./types.js";

export interface OpenAiCompatibleDecisionEngineOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  minConfidence?: number;
  fetchFn?: DecisionFetchFn;
  providerName?: string;
  maxJsonBlockChars?: number;
}

const DEFAULT_MAX_JSON_BLOCK_CHARS = 80_000;

function formatJsonBlock(label: string | undefined, data: unknown, maxChars: number): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(data, null, 2);
  } catch {
    serialized = String(data);
  }
  if (serialized.length > maxChars) {
    serialized = `${serialized.slice(0, maxChars)}\n... [truncated]`;
  }
  return label ? `[JSON: ${label}]\n${serialized}` : `[JSON]\n${serialized}`;
}

function parseVerdictsPayload(payload: unknown): RawDecisionVerdict[] {
  const record = payload as {
    choices?: Array<{ message?: { content?: unknown } }>;
  } | undefined;
  const content = record?.choices?.[0]?.message?.content;
  let parsed: unknown = content;
  if (typeof content === "string") {
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new DecisionProviderError(
        "invalid_response",
        "Decision provider returned non-JSON verdict content.",
        error,
      );
    }
  }
  const verdicts = (parsed as { verdicts?: unknown } | undefined)?.verdicts;
  if (!Array.isArray(verdicts)) {
    throw new DecisionProviderError(
      "invalid_response",
      "Decision provider response is missing a verdicts array.",
    );
  }
  return verdicts as RawDecisionVerdict[];
}

export class OpenAiCompatibleDecisionEngine implements DecisionEngineProvider {
  readonly providerName: string;
  readonly engineName = "openai-compatible";
  readonly model: string;
  readonly supportsNativeVideo = false;
  readonly supportsImages = true;
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly minConfidence: number;
  private readonly maxJsonBlockChars: number;
  private readonly fetchFn: DecisionFetchFn;

  constructor(options: OpenAiCompatibleDecisionEngineOptions) {
    if (!options.baseUrl?.trim()) {
      throw new DecisionProviderError(
        "provider_not_configured",
        "OpenAiCompatibleDecisionEngine requires a baseUrl.",
      );
    }
    if (!options.model?.trim()) {
      throw new DecisionProviderError(
        "provider_not_configured",
        "OpenAiCompatibleDecisionEngine requires a model.",
      );
    }
    this.providerName = options.providerName ?? "openai-compatible-decision-engine";
    this.model = options.model;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.minConfidence = options.minConfidence ?? 0.7;
    this.maxJsonBlockChars = options.maxJsonBlockChars ?? DEFAULT_MAX_JSON_BLOCK_CHARS;
    this.fetchFn = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  }

  private async encodeContentParts(
    request: DecisionRequest,
  ): Promise<Array<Record<string, unknown>>> {
    const parts: Array<Record<string, unknown>> = [
      { type: "text", text: buildStructuredDecisionPrompt(request.questions, request.context) },
    ];
    for (const block of request.input) {
      await this.appendInputBlock(parts, block);
    }
    return parts;
  }

  private async appendInputBlock(
    parts: Array<Record<string, unknown>>,
    block: DecisionInputBlock,
  ): Promise<void> {
    if (block.type === "video") {
      throw new DecisionProviderError(
        "execution_failed",
        `Provider ${this.providerName} does not support native video input blocks; extract keyframe images first.`,
      );
    }
    if (block.type === "text") {
      parts.push({ type: "text", text: block.text });
      return;
    }
    if (block.type === "json") {
      parts.push({
        type: "text",
        text: formatJsonBlock(block.label, block.data, this.maxJsonBlockChars),
      });
      return;
    }
    if (block.label) {
      parts.push({ type: "text", text: `[IMAGE: ${block.label}]` });
    }
    if (block.base64) {
      const mime =
        block.mimeType ?? (block.path ? detectImageMimeType(block.path) : "image/png");
      parts.push({
        type: "image_url",
        image_url: { url: `data:${mime};base64,${block.base64}` },
      });
      return;
    }
    if (block.path) {
      const encoded = await readFileAsBase64(block.path, detectImageMimeType);
      const mime = block.mimeType ?? encoded.mimeType;
      parts.push({
        type: "image_url",
        image_url: { url: `data:${mime};base64,${encoded.base64}` },
      });
      return;
    }
    throw new DecisionProviderError(
      "execution_failed",
      "Decision input image block requires either path or base64.",
    );
  }

  async decide(request: DecisionRequest): Promise<DecisionResponse> {
    const startedMs = Date.now();
    const contentParts = await this.encodeContentParts(request);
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
          messages: [{ role: "user", content: contentParts }],
        }),
      },
      this.timeoutMs,
    );

    const evaluated = evaluateDecisionVerdicts(
      request.questions,
      parseVerdictsPayload(payload),
      request.minConfidence ?? this.minConfidence,
    );
    return {
      provider: this.providerName,
      engine: this.engineName,
      model: this.model,
      durationMs: Math.max(0, Date.now() - startedMs),
      capturedAt: new Date().toISOString(),
      ...evaluated,
    };
  }
}
