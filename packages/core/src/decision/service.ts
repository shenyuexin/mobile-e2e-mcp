import type { DecisionRequest, DecisionResponse } from "@mobile-e2e-mcp/contracts";
import { loadDecisionEnv } from "./env-loader.js";
import { GeminiDecisionEngine } from "./gemini-decision-engine.js";
import { OpenAiCompatibleDecisionEngine } from "./openai-compatible-decision-engine.js";
import {
  DecisionProviderError,
  type DecisionEngineProvider,
  type DecisionFetchFn,
} from "./types.js";

export interface ResolveDecisionEngineOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: DecisionFetchFn;
  cwd?: string;
  homeDir?: string;
  loadEnvFiles?: boolean;
}

function resolveEffectiveDecisionEnv(
  options: ResolveDecisionEngineOptions,
): Record<string, string | undefined> {
  const shouldLoadFiles = options.loadEnvFiles ?? options.env === undefined;
  if (!shouldLoadFiles) {
    return options.env ?? process.env;
  }
  return loadDecisionEnv({
    baseEnv: options.env ?? process.env,
    cwd: options.cwd,
    homeDir: options.homeDir,
    loadFiles: true,
  });
}

/**
 * Strict opt-in control-plane Decision Engine resolution: returns `undefined`
 * unless explicitly configured via env or E2E `.env` / `decision.env` / `vision.env`
 * files (zero unexpected network calls, never mutates `process.env`).
 */
export function resolveDecisionEngine(
  options: ResolveDecisionEngineOptions = {},
): DecisionEngineProvider | undefined {
  const env = resolveEffectiveDecisionEnv(options);
  const selection = (env.M2E_DECISION_PROVIDER ?? env.M2E_VISUAL_JUDGE_PROVIDER)
    ?.trim()
    .toLowerCase();
  if (selection === "gemini") {
    const apiKey = env.M2E_DECISION_API_KEY ?? env.M2E_GEMINI_API_KEY ?? env.GEMINI_API_KEY;
    if (!apiKey?.trim()) {
      return undefined;
    }
    return new GeminiDecisionEngine({
      apiKey,
      model: env.M2E_DECISION_MODEL ?? env.M2E_GEMINI_DECISIONS_MODEL,
      endpointUrl: env.M2E_DECISION_ENDPOINT_URL ?? env.M2E_GEMINI_ENDPOINT_URL,
      fetchFn: options.fetchFn,
    });
  }
  if (selection === "openai-compatible" || selection === "local") {
    const baseUrl =
      env.M2E_DECISION_BASE_URL ??
      env.M2E_VISUAL_JUDGE_BASE_URL ??
      env.M2E_VISION_BASE_URL;
    const model =
      env.M2E_DECISION_MODEL ??
      env.M2E_VISUAL_JUDGE_MODEL ??
      env.M2E_VISION_MODEL;
    if (!baseUrl?.trim() || !model?.trim()) {
      return undefined;
    }
    return new OpenAiCompatibleDecisionEngine({
      baseUrl,
      model,
      apiKey:
        env.M2E_DECISION_API_KEY ??
        env.M2E_VISUAL_JUDGE_API_KEY ??
        env.M2E_VISION_API_KEY,
      fetchFn: options.fetchFn,
    });
  }
  return undefined;
}

export interface DecisionServiceOptions {
  provider?: DecisionEngineProvider;
}

export type TryDecideResult =
  | { ok: true; response: DecisionResponse }
  | { ok: false; status: "not_configured" | "error"; reason: string };

/**
 * Control-plane facade for System-1 multimodal decisions.
 * Callers that can operate without Decision should prefer `tryDecide(...)`,
 * which guarantees non-throwing degradation.
 */
export class DecisionService {
  readonly provider?: DecisionEngineProvider;

  constructor(options: DecisionServiceOptions = {}) {
    this.provider = options.provider;
  }

  isConfigured(): boolean {
    return this.provider !== undefined;
  }

  async decide(request: DecisionRequest): Promise<DecisionResponse> {
    if (!this.provider) {
      throw new DecisionProviderError(
        "provider_not_configured",
        "DecisionService has no provider configured; set M2E_DECISION_PROVIDER (or M2E_VISUAL_JUDGE_PROVIDER) or pass a provider explicitly.",
      );
    }
    return this.provider.decide(request);
  }

  async tryDecide(request: DecisionRequest): Promise<TryDecideResult> {
    if (!this.provider) {
      return {
        ok: false,
        status: "not_configured",
        reason: "No decision engine provider configured.",
      };
    }
    try {
      const response = await this.provider.decide(request);
      return { ok: true, response };
    } catch (error) {
      return {
        ok: false,
        status: "error",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
