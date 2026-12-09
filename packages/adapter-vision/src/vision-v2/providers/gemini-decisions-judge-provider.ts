import type {
  VisualCheckQuestion,
  VisualJudgeInput,
  VisualJudgeOutput,
} from "@mobile-e2e-mcp/contracts";
import { clampOcrConfidence } from "../../ocr/types.js";
import { VisionProviderError, type VisualJudgeProvider, type VisionFetchFn } from "../types.js";
import {
  evaluateVerdicts,
  fetchJsonWithTimeout,
  readScreenshotAsBase64,
  readVideoAsBase64,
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

export const DEFAULT_GEMINI_DECISIONS_MODEL = "gemini-decision-1";
export const DEFAULT_GEMINI_DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";
export const DEFAULT_SCORE_RUBRIC_CRITERIA = [
  "Very poor (0.0)",
  "Poor (0.25)",
  "Acceptable (0.5)",
  "Good (0.75)",
  "Excellent (1.0)",
] as const;

function defaultGeminiEndpoint(model: string): string {
  if (model.startsWith("gemini-decision")) {
    return DEFAULT_GEMINI_DECISIONS_ENDPOINT;
  }
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

function isDecisionsEndpoint(model: string, endpointUrl: string): boolean {
  return model.startsWith("gemini-decision") || endpointUrl.replace(/\/+$/, "").endsWith("/decisions");
}

function buildDecisionsQuestions(
  questions: readonly VisualCheckQuestion[],
): {
  payloadQuestions: Record<string, Record<string, unknown>>;
  scoreMaxById: Map<string, number>;
} {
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
        throw new VisionProviderError(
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
  questions: readonly VisualCheckQuestion[],
  scoreMaxById: Map<string, number>,
): RawVerdict[] {
  const answers = (payload as { answers?: unknown } | undefined)?.answers;
  if (!answers || typeof answers !== "object" || Array.isArray(answers)) {
    throw new VisionProviderError(
      "invalid_response",
      "Gemini Decisions API response is missing an answers map.",
    );
  }
  const map = answers as Record<string, Record<string, unknown> | undefined>;
  const verdicts: RawVerdict[] = [];

  for (const question of questions) {
    const entry = map[question.id];
    if (!entry) continue;
    const confidence = clampOcrConfidence(
      typeof entry.confidence === "number" ? entry.confidence : 0,
    );
    if (entry.type === "noul" || typeof entry.noul === "number") {
      const prob = typeof entry.noul === "number" ? entry.noul : 0;
      verdicts.push({
        id: question.id,
        answer: prob >= 0.5,
        confidence,
        rationale: `noul=${prob.toFixed(3)}`,
      });
    } else if (entry.type === "choice" || typeof entry.choice === "string") {
      const choice = typeof entry.choice === "string" ? entry.choice : "";
      verdicts.push({
        id: question.id,
        answer: choice,
        confidence,
        rationale: `choice=${choice} (p=${confidence.toFixed(3)})`,
      });
    } else if (entry.type === "score" || typeof entry.score === "number") {
      const rawScore = typeof entry.score === "number" ? entry.score : 0;
      const denom = scoreMaxById.get(question.id) ?? 1;
      verdicts.push({
        id: question.id,
        answer: clampOcrConfidence(rawScore / denom),
        confidence,
        rationale: `score=${rawScore.toFixed(2)}/${denom}`,
      });
    }
  }
  return verdicts;
}

function parseGenerateContentVerdicts(payload: unknown): RawVerdict[] {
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
  readonly supportsNativeVideo = true;
  private readonly apiKey: string;
  private readonly endpointUrl: string;
  private readonly useDecisionsApi: boolean;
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
    this.useDecisionsApi = isDecisionsEndpoint(this.model, this.endpointUrl);
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.minConfidence = options.minConfidence ?? 0.7;
    this.fetchFn = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  }

  async judgeScreenshot(input: VisualJudgeInput): Promise<VisualJudgeOutput> {
    const [screenshot, baseline] = await Promise.all([
      readScreenshotAsBase64(input.screenshotPath),
      input.baselineScreenshotPath
        ? readScreenshotAsBase64(input.baselineScreenshotPath)
        : Promise.resolve(undefined),
    ]);

    if (this.useDecisionsApi) {
      const blocks: Array<Record<string, unknown>> = [
        {
          type: "text",
          text: [
            baseline
              ? "Compare the baseline screenshot (first image) against the current screenshot (second image)."
              : "Evaluate the attached UI screenshot.",
            ...(input.context ? [`Context: ${input.context}`] : []),
          ].join(" "),
        },
        ...(baseline
          ? [
              { type: "image", data: baseline.base64, mime_type: baseline.mimeType },
              { type: "image", data: screenshot.base64, mime_type: screenshot.mimeType },
            ]
          : [{ type: "image", data: screenshot.base64, mime_type: screenshot.mimeType }]),
      ];
      return this.executeDecisionsApi(input.questions, input.screenshotPath, blocks);
    }

    const parts = [
      { text: buildJudgePromptShared(input) },
      ...(baseline
        ? [
            { inlineData: { mimeType: baseline.mimeType, data: baseline.base64 } },
            { inlineData: { mimeType: screenshot.mimeType, data: screenshot.base64 } },
          ]
        : [{ inlineData: { mimeType: screenshot.mimeType, data: screenshot.base64 } }]),
    ];
    return this.executeGeminiGenerateContent(input.questions, input.screenshotPath, parts);
  }

  /** Native multimodal video judging (Decisions API video block or generateContent inlineData). */
  async judgeVideo(input: {
    videoPath: string;
    questions: VisualCheckQuestion[];
    context?: string;
  }): Promise<VisualJudgeOutput> {
    const video = await readVideoAsBase64(input.videoPath);

    if (this.useDecisionsApi) {
      const blocks: Array<Record<string, unknown>> = [
        {
          type: "text",
          text: input.context
            ? `Evaluate this UI video recording. Context: ${input.context}`
            : "Evaluate the attached UI video recording across its full timeline.",
        },
        { type: "video", data: video.base64, mime_type: video.mimeType },
      ];
      return this.executeDecisionsApi(input.questions, input.videoPath, blocks);
    }

    const prompt = buildJudgePromptShared({
      screenshotPath: input.videoPath,
      questions: input.questions,
      context: input.context
        ? `[Video clip] ${input.context}`
        : "[Video clip] Evaluate the temporal video recording as a whole.",
    });
    return this.executeGeminiGenerateContent(input.questions, input.videoPath, [
      { text: prompt },
      { inlineData: { mimeType: video.mimeType, data: video.base64 } },
    ]);
  }

  private async executeDecisionsApi(
    questions: VisualCheckQuestion[],
    sourcePath: string,
    inputBlocks: Array<Record<string, unknown>>,
  ): Promise<VisualJudgeOutput> {
    const startedMs = Date.now();
    const { payloadQuestions, scoreMaxById } = buildDecisionsQuestions(questions);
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

    const rawVerdicts = parseDecisionsAnswers(payload, questions, scoreMaxById);
    const evaluated = evaluateVerdicts(questions, rawVerdicts, this.minConfidence);
    return {
      provider: this.providerName,
      engine: this.engineName,
      model: this.model,
      durationMs: Math.max(0, Date.now() - startedMs),
      screenshotPath: sourcePath,
      capturedAt: new Date().toISOString(),
      ...evaluated,
    };
  }

  private async executeGeminiGenerateContent(
    questions: VisualCheckQuestion[],
    sourcePath: string,
    parts: Array<Record<string, unknown>>,
  ): Promise<VisualJudgeOutput> {
    const startedMs = Date.now();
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

    const evaluated = evaluateVerdicts(
      questions,
      parseGenerateContentVerdicts(payload),
      this.minConfidence,
    );
    return {
      provider: this.providerName,
      engine: this.engineName,
      model: this.model,
      durationMs: Math.max(0, Date.now() - startedMs),
      screenshotPath: sourcePath,
      capturedAt: new Date().toISOString(),
      ...evaluated,
    };
  }
}
