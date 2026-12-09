import type {
  DecisionInputBlock,
  VisualCheckVerdict,
  VisualJudgeInput,
  VisualJudgeOutput,
} from "@mobile-e2e-mcp/contracts";
import {
  DecisionProviderError,
  OpenAiCompatibleDecisionEngine,
} from "@mobile-e2e-mcp/core";
import { VisionProviderError, type VisualJudgeProvider, type VisionFetchFn } from "../types.js";

export interface OpenAiCompatibleJudgeProviderOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  minConfidence?: number;
  fetchFn?: VisionFetchFn;
  providerName?: string;
}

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

export class OpenAiCompatibleJudgeProvider implements VisualJudgeProvider {
  readonly providerName: string;
  readonly engineName = "openai-compatible";
  readonly model: string;
  private readonly engine: OpenAiCompatibleDecisionEngine;

  constructor(options: OpenAiCompatibleJudgeProviderOptions) {
    try {
      this.engine = new OpenAiCompatibleDecisionEngine({
        baseUrl: options.baseUrl,
        model: options.model,
        apiKey: options.apiKey,
        timeoutMs: options.timeoutMs,
        minConfidence: options.minConfidence,
        fetchFn: options.fetchFn,
        providerName: options.providerName ?? "openai-compatible-judge",
      });
    } catch (error) {
      wrapDecisionError(error);
    }
    this.providerName = this.engine.providerName;
    this.model = this.engine.model;
  }

  async judgeScreenshot(input: VisualJudgeInput): Promise<VisualJudgeOutput> {
    const blocks: DecisionInputBlock[] = [
      { type: "image", path: input.screenshotPath },
      ...(input.baselineScreenshotPath
        ? [{ type: "image" as const, path: input.baselineScreenshotPath }]
        : []),
    ];

    try {
      const response = await this.engine.decide({
        input: blocks,
        questions: input.questions,
        context: input.context,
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
}
