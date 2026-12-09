import type {
  DecisionInputBlock,
  VisualCheckQuestion,
  VisualCheckVerdict,
  VisualJudgeInput,
  VisualJudgeOutput,
} from "@mobile-e2e-mcp/contracts";
import {
  DEFAULT_GEMINI_DECISION_ENDPOINT,
  DEFAULT_GEMINI_DECISION_MODEL,
  DEFAULT_SCORE_RUBRIC_CRITERIA,
  DecisionProviderError,
  GeminiDecisionEngine,
} from "@mobile-e2e-mcp/core";
import { VisionProviderError, type VisualJudgeProvider, type VisionFetchFn } from "../types.js";

export interface GeminiDecisionsJudgeProviderOptions {
  apiKey?: string;
  model?: string;
  endpointUrl?: string;
  timeoutMs?: number;
  minConfidence?: number;
  fetchFn?: VisionFetchFn;
  providerName?: string;
}

export const DEFAULT_GEMINI_DECISIONS_MODEL = DEFAULT_GEMINI_DECISION_MODEL;
export const DEFAULT_GEMINI_DECISIONS_ENDPOINT = DEFAULT_GEMINI_DECISION_ENDPOINT;
export { DEFAULT_SCORE_RUBRIC_CRITERIA };

function wrapDecisionError(error: unknown): never {
  if (error instanceof VisionProviderError) {
    throw error;
  }
  if (error instanceof DecisionProviderError) {
    throw new VisionProviderError(error.code, error.message, error.cause ?? error);
  }
  throw new VisionProviderError(
    "execution_failed",
    error instanceof Error ? error.message : String(error),
    error,
  );
}

export class GeminiDecisionsJudgeProvider implements VisualJudgeProvider {
  readonly providerName: string;
  readonly engineName = "gemini";
  readonly model: string;
  readonly supportsNativeVideo = true;
  private readonly engine: GeminiDecisionEngine;

  constructor(options: GeminiDecisionsJudgeProviderOptions = {}) {
    try {
      this.engine = new GeminiDecisionEngine({
        apiKey: options.apiKey,
        model: options.model,
        endpointUrl: options.endpointUrl,
        timeoutMs: options.timeoutMs,
        minConfidence: options.minConfidence,
        fetchFn: options.fetchFn,
        providerName: options.providerName ?? "gemini-decisions-judge",
      });
    } catch (error) {
      wrapDecisionError(error);
    }
    this.providerName = this.engine.providerName;
    this.model = this.engine.model;
  }

  async judgeScreenshot(input: VisualJudgeInput): Promise<VisualJudgeOutput> {
    const blocks: DecisionInputBlock[] = [
      {
        type: "text",
        text: [
          input.baselineScreenshotPath
            ? "Compare the baseline screenshot (first image) against the current screenshot (second image)."
            : "Evaluate the attached UI screenshot.",
          ...(input.context ? [`Context: ${input.context}`] : []),
        ].join(" "),
      },
      ...(input.baselineScreenshotPath
        ? [
            { type: "image" as const, path: input.baselineScreenshotPath },
            { type: "image" as const, path: input.screenshotPath },
          ]
        : [{ type: "image" as const, path: input.screenshotPath }]),
    ];

    try {
      const response = await this.engine.decide({
        input: blocks,
        questions: input.questions,
      });
      return {
        provider: response.provider,
        engine: response.engine,
        model: response.model,
        durationMs: response.durationMs,
        screenshotPath: input.screenshotPath,
        capturedAt: response.capturedAt,
        verdicts: response.verdicts as Record<string, VisualCheckVerdict>,
        allPassed: response.allPassed,
        failedIds: response.failedIds,
        lowConfidenceIds: response.lowConfidenceIds,
      };
    } catch (error) {
      wrapDecisionError(error);
    }
  }

  /** Native multimodal video judging (Decisions API video block or generateContent inlineData). */
  async judgeVideo(input: {
    videoPath: string;
    questions: VisualCheckQuestion[];
    context?: string;
  }): Promise<VisualJudgeOutput> {
    const blocks: DecisionInputBlock[] = [
      {
        type: "text",
        text: input.context
          ? `Evaluate this UI video recording. Context: ${input.context}`
          : "Evaluate the attached UI video recording across its full timeline.",
      },
      { type: "video", path: input.videoPath },
    ];

    try {
      const response = await this.engine.decide({
        input: blocks,
        questions: input.questions,
      });
      return {
        provider: response.provider,
        engine: response.engine,
        model: response.model,
        durationMs: response.durationMs,
        screenshotPath: input.videoPath,
        capturedAt: response.capturedAt,
        verdicts: response.verdicts as Record<string, VisualCheckVerdict>,
        allPassed: response.allPassed,
        failedIds: response.failedIds,
        lowConfidenceIds: response.lowConfidenceIds,
      };
    } catch (error) {
      wrapDecisionError(error);
    }
  }
}
