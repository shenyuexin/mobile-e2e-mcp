import type {
  DecisionInputBlock,
  DecisionQuestion,
  DecisionRequest,
  DecisionResponse,
  DecisionUsage,
} from "@mobile-e2e-mcp/contracts";
import {
  buildStructuredDecisionPrompt,
  clampDecisionConfidence,
  detectImageMimeType,
  detectVideoMimeType,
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

export interface GeminiDecisionEngineOptions {
  apiKey?: string;
  model?: string;
  endpointUrl?: string;
  timeoutMs?: number;
  minConfidence?: number;
  fetchFn?: DecisionFetchFn;
  providerName?: string;
  maxJsonBlockChars?: number;
}

export const DEFAULT_GEMINI_DECISION_MODEL = "gemini-decision-1";
export const DEFAULT_GEMINI_DECISION_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";
export const DEFAULT_SCORE_RUBRIC_CRITERIA = [
  "Very poor (0.0)",
  "Poor (0.25)",
  "Acceptable (0.5)",
  "Good (0.75)",
  "Excellent (1.0)",
] as const;
export const MAX_GEMINI_DECISIONS_QUESTIONS = 1000;
const DEFAULT_MAX_JSON_BLOCK_CHARS = 80_000;

function defaultGeminiEndpoint(model: string): string {
  if (model.startsWith("gemini-decision")) {
    return DEFAULT_GEMINI_DECISION_ENDPOINT;
  }
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

function isDecisionsEndpoint(model: string, endpointUrl: string): boolean {
  return model.startsWith("gemini-decision") || endpointUrl.replace(/\/+$/, "").endsWith("/decisions");
}

function formatJsonBlockText(label: string | undefined, data: unknown, maxChars: number): string {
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

function normalizeProbabilitiesMap(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = clampDecisionConfidence(val);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseDecisionsUsage(payload: unknown): DecisionUsage | undefined {
  const usage = (payload as { usage?: Record<string, unknown> } | undefined)?.usage;
  if (!usage || typeof usage !== "object") {
    return undefined;
  }
  const totalTokens = typeof usage.total_tokens === "number" ? usage.total_tokens : undefined;
  const totalInputTokens =
    typeof usage.total_input_tokens === "number" ? usage.total_input_tokens : undefined;
  const totalOutputTokens =
    typeof usage.total_output_tokens === "number" ? usage.total_output_tokens : undefined;
  if (
    totalTokens === undefined &&
    totalInputTokens === undefined &&
    totalOutputTokens === undefined
  ) {
    return undefined;
  }
  return { totalTokens, totalInputTokens, totalOutputTokens };
}

function buildDecisionsQuestions(questions: readonly DecisionQuestion[]): {
  payloadQuestions: Record<string, Record<string, unknown>>;
  scoreMaxById: Map<string, number>;
} {
  if (questions.length === 0) {
    throw new DecisionProviderError(
      "invalid_response",
      "DecisionRequest requires at least 1 question.",
    );
  }
  if (questions.length > MAX_GEMINI_DECISIONS_QUESTIONS) {
    throw new DecisionProviderError(
      "invalid_response",
      `Gemini Decisions API supports at most ${MAX_GEMINI_DECISIONS_QUESTIONS} questions per request (got ${questions.length}).`,
    );
  }

  const payloadQuestions: Record<string, Record<string, unknown>> = {};
  const scoreMaxById = new Map<string, number>();

  for (const question of questions) {
    if (question.kind === "boolean") {
      payloadQuestions[question.id] = {
        type: "noul",
        instructions: question.prompt,
      };
    } else if (question.kind === "choice") {
      const choices = question.choices ?? [];
      if (choices.length < 2) {
        throw new DecisionProviderError(
          "invalid_response",
          `Gemini Decisions API choice question "${question.id}" requires at least 2 choices.`,
        );
      }
      payloadQuestions[question.id] = {
        type: "choice",
        instructions: question.prompt,
        criteria: Object.fromEntries(choices.map((choice) => [choice, choice])),
      };
    } else {
      const rubric =
        question.scoreCriteria && question.scoreCriteria.length >= 2
          ? question.scoreCriteria
          : [...DEFAULT_SCORE_RUBRIC_CRITERIA];
      scoreMaxById.set(question.id, Math.max(1, rubric.length - 1));
      payloadQuestions[question.id] = {
        type: "score",
        instructions: question.prompt,
        criteria: rubric,
      };
    }
  }
  return { payloadQuestions, scoreMaxById };
}

function parseDecisionsAnswers(
  payload: unknown,
  questions: readonly DecisionQuestion[],
  scoreMaxById: Map<string, number>,
): RawDecisionVerdict[] {
  const answers = (payload as { answers?: unknown } | undefined)?.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
    throw new DecisionProviderError(
      "invalid_response",
      "Gemini Decisions API response is missing an answers map.",
    );
  }
  const map = answers as Record<string, Record<string, unknown> | undefined>;
  const verdicts: RawDecisionVerdict[] = [];

  for (const question of questions) {
    const entry = map[question.id];
    if (!entry) continue;
    const confidence = clampDecisionConfidence(
      typeof entry.confidence === "number" ? entry.confidence : 0,
    );
    if (entry.type === "noul" || typeof entry.noul === "number") {
      const prob = typeof entry.noul === "number" ? entry.noul : 0;
      verdicts.push({
        id: question.id,
        answer: prob >= 0.5,
        confidence,
        rawProbability: prob,
        rationale: `noul=${prob.toFixed(3)}`,
      });
    } else if (entry.type === "choice" || typeof entry.choice === "string") {
      const choice = typeof entry.choice === "string" ? entry.choice : "";
      const probabilities = normalizeProbabilitiesMap(entry.probabilities);
      verdicts.push({
        id: question.id,
        answer: choice,
        confidence,
        ...(probabilities?.[choice] !== undefined ? { rawProbability: probabilities[choice] } : {}),
        ...(probabilities ? { probabilities } : {}),
        rationale: `choice=${choice} (p=${confidence.toFixed(3)})`,
      });
    } else if (entry.type === "score" || typeof entry.score === "number") {
      const rawScore = typeof entry.score === "number" ? entry.score : 0;
      const denom = scoreMaxById.get(question.id) ?? 1;
      verdicts.push({
        id: question.id,
        answer: clampDecisionConfidence(rawScore / denom),
        confidence,
        rationale: `score=${rawScore.toFixed(2)}/${denom}`,
      });
    }
  }
  return verdicts;
}

function parseGenerateContentVerdicts(payload: unknown): RawDecisionVerdict[] {
  const record = payload as
    | { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> }
    | undefined;
  const text = record?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== "string") {
    throw new DecisionProviderError(
      "invalid_response",
      "Gemini decision fallback response is missing candidate text.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new DecisionProviderError(
      "invalid_response",
      "Gemini decision fallback returned non-JSON verdict content.",
      error,
    );
  }
  const verdicts = (parsed as { verdicts?: unknown } | undefined)?.verdicts;
  if (!Array.isArray(verdicts)) {
    throw new DecisionProviderError(
      "invalid_response",
      "Gemini decision fallback response is missing a verdicts array.",
    );
  }
  return verdicts as RawDecisionVerdict[];
}

export class GeminiDecisionEngine implements DecisionEngineProvider {
  readonly providerName: string;
  readonly engineName = "gemini";
  readonly model: string;
  readonly supportsNativeVideo = true;
  readonly supportsImages = true;
  readonly maxQuestionsPerRequest = MAX_GEMINI_DECISIONS_QUESTIONS;
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly useDecisionsApi: boolean;
  private readonly timeoutMs: number;
  private readonly minConfidence: number;
  private readonly maxJsonBlockChars: number;
  private readonly fetchFn: DecisionFetchFn;

  constructor(options: GeminiDecisionEngineOptions = {}) {
    const apiKey =
      options.apiKey ?? process.env.M2E_GEMINI_API_KEY ?? process.env.GEMINI_API_KEY ?? "";
    if (!apiKey.trim()) {
      throw new DecisionProviderError(
        "provider_not_configured",
        "GeminiDecisionEngine requires an API key (options.apiKey, M2E_GEMINI_API_KEY, or GEMINI_API_KEY).",
      );
    }
    this.providerName = options.providerName ?? "gemini-decision-engine";
    this.model =
      options.model?.trim() ||
      process.env.M2E_GEMINI_DECISIONS_MODEL?.trim() ||
      process.env.M2E_DECISION_MODEL?.trim() ||
      DEFAULT_GEMINI_DECISION_MODEL;
    this.apiKey = apiKey;
    this.endpointUrl =
      options.endpointUrl?.trim() ||
      process.env.M2E_GEMINI_ENDPOINT_URL?.trim() ||
      process.env.M2E_DECISION_ENDPOINT_URL?.trim() ||
      defaultGeminiEndpoint(this.model);
    this.useDecisionsApi = isDecisionsEndpoint(this.model, this.endpointUrl);
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.minConfidence = options.minConfidence ?? 0.7;
    this.maxJsonBlockChars = options.maxJsonBlockChars ?? DEFAULT_MAX_JSON_BLOCK_CHARS;
    this.fetchFn = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  }

  async decide(request: DecisionRequest): Promise<DecisionResponse> {
    if (this.useDecisionsApi) {
      return this.executeDecisionsApi(request);
    }
    return this.executeGeminiGenerateContent(request);
  }

  private async encodeMediaPayload(
    block: Extract<DecisionInputBlock, { type: "image" | "video" }>,
  ): Promise<{ base64: string; mimeType: string }> {
    const mimeDetector = block.type === "video" ? detectVideoMimeType : detectImageMimeType;
    if (block.base64) {
      return {
        base64: block.base64,
        mimeType:
          block.mimeType ??
          (block.path ? mimeDetector(block.path) : block.type === "video" ? "video/mp4" : "image/png"),
      };
    }
    if (block.path) {
      const encoded = await readFileAsBase64(block.path, mimeDetector);
      return {
        base64: encoded.base64,
        mimeType: block.mimeType ?? encoded.mimeType,
      };
    }
    throw new DecisionProviderError(
      "execution_failed",
      `Decision input ${block.type} block requires either path or base64.`,
    );
  }

  private async buildDecisionsInputBlocks(
    request: DecisionRequest,
  ): Promise<Array<Record<string, unknown>>> {
    const blocks: Array<Record<string, unknown>> = [];
    if (request.context) {
      blocks.push({ type: "text", text: `Context: ${request.context}` });
    }
    for (const item of request.input) {
      if (item.type === "text") {
        blocks.push({ type: "text", text: item.text });
      } else if (item.type === "json") {
        blocks.push({
          type: "text",
          text: formatJsonBlockText(item.label, item.data, this.maxJsonBlockChars),
        });
      } else {
        if (item.label) {
          blocks.push({ type: "text", text: `[${item.type.toUpperCase()}: ${item.label}]` });
        }
        const media = await this.encodeMediaPayload(item);
        blocks.push({ type: item.type, data: media.base64, mime_type: media.mimeType });
      }
    }
    if (blocks.length === 0) {
      throw new DecisionProviderError(
        "invalid_response",
        "DecisionRequest requires at least one input block.",
      );
    }
    return blocks;
  }

  private async buildGenerateContentParts(
    request: DecisionRequest,
  ): Promise<Array<Record<string, unknown>>> {
    const parts: Array<Record<string, unknown>> = [
      { text: buildStructuredDecisionPrompt(request.questions, request.context) },
    ];
    for (const item of request.input) {
      if (item.type === "text") {
        parts.push({ text: item.text });
      } else if (item.type === "json") {
        parts.push({
          text: formatJsonBlockText(item.label, item.data, this.maxJsonBlockChars),
        });
      } else {
        if (item.label) {
          parts.push({ text: `[${item.type.toUpperCase()}: ${item.label}]` });
        }
        const media = await this.encodeMediaPayload(item);
        parts.push({ inlineData: { mimeType: media.mimeType, data: media.base64 } });
      }
    }
    return parts;
  }

  private async executeDecisionsApi(request: DecisionRequest): Promise<DecisionResponse> {
    const startedMs = Date.now();
    const { payloadQuestions, scoreMaxById } = buildDecisionsQuestions(request.questions);
    const inputBlocks = await this.buildDecisionsInputBlocks(request);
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
          model: this.model,
          input: inputBlocks,
          questions: payloadQuestions,
        }),
      },
      this.timeoutMs,
    );

    const rawVerdicts = parseDecisionsAnswers(payload, request.questions, scoreMaxById);
    const evaluated = evaluateDecisionVerdicts(
      request.questions,
      rawVerdicts,
      request.minConfidence ?? this.minConfidence,
    );
    const usage = parseDecisionsUsage(payload);
    return {
      provider: this.providerName,
      engine: this.engineName,
      model: this.model,
      durationMs: Math.max(0, Date.now() - startedMs),
      capturedAt: new Date().toISOString(),
      ...evaluated,
      ...(usage ? { usage } : {}),
    };
  }

  private async executeGeminiGenerateContent(request: DecisionRequest): Promise<DecisionResponse> {
    const startedMs = Date.now();
    const parts = await this.buildGenerateContentParts(request);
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
          contents: [{ role: "user", parts }],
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

    const evaluated = evaluateDecisionVerdicts(
      request.questions,
      parseGenerateContentVerdicts(payload),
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
