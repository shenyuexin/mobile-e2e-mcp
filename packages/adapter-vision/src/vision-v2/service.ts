import type {
  VisualFallbackPolicy,
  VisualGroundingResolution,
  VisualJudgeInput,
  VisualJudgeOutput,
} from "@mobile-e2e-mcp/contracts";
import { loadVisionEnv } from "./env-loader.js";
import { GeminiDecisionsJudgeProvider } from "./providers/gemini-decisions-judge-provider.js";
import { OpenAiCompatibleGroundingProvider } from "./providers/openai-compatible-grounding-provider.js";
import { OpenAiCompatibleJudgeProvider } from "./providers/openai-compatible-judge-provider.js";
import {
  createVisualFallbackPolicy,
  shouldUseVisualGroundingFallback,
} from "./policy.js";
import {
  VisionProviderError,
  type VisualGroundingCoordinateScale,
  type VisualGroundingFallbackContext,
  type VisualGroundingProvider,
  type VisualJudgeProvider,
  type VisionFetchFn,
  type VisualDiffTriageInput,
} from "./types.js";

export interface ResolveVisualJudgeProviderOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: VisionFetchFn;
  cwd?: string;
  homeDir?: string;
  loadEnvFiles?: boolean;
}

function resolveEffectiveVisionEnv(
  options: ResolveVisualJudgeProviderOptions,
): Record<string, string | undefined> {
  const shouldLoadFiles = options.loadEnvFiles ?? options.env === undefined;
  if (!shouldLoadFiles) {
    return options.env ?? process.env;
  }
  return loadVisionEnv({
    baseEnv: options.env ?? process.env,
    cwd: options.cwd,
    homeDir: options.homeDir,
    loadFiles: true,
  });
}

/**
 * Strict opt-in judge resolution: returns undefined unless the operator
 * explicitly configured a provider via env or E2E vision.env files
 * (zero unexpected network calls, never mutates process.env).
 */
export function resolveVisualJudgeProvider(
  options: ResolveVisualJudgeProviderOptions = {},
): VisualJudgeProvider | undefined {
  const env = resolveEffectiveVisionEnv(options);
  const selection = env.M2E_VISUAL_JUDGE_PROVIDER?.trim().toLowerCase();
  if (selection === "gemini") {
    const apiKey = env.M2E_GEMINI_API_KEY ?? env.GEMINI_API_KEY;
    if (!apiKey?.trim()) {
      return undefined;
    }
    return new GeminiDecisionsJudgeProvider({
      apiKey,
      model: env.M2E_GEMINI_DECISIONS_MODEL,
      endpointUrl: env.M2E_GEMINI_ENDPOINT_URL,
      fetchFn: options.fetchFn,
    });
  }
  if (selection === "openai-compatible" || selection === "local") {
    const baseUrl = env.M2E_VISUAL_JUDGE_BASE_URL ?? env.M2E_VISION_BASE_URL;
    const model = env.M2E_VISUAL_JUDGE_MODEL ?? env.M2E_VISION_MODEL;
    if (!baseUrl?.trim() || !model?.trim()) {
      return undefined;
    }
    return new OpenAiCompatibleJudgeProvider({
      baseUrl,
      model,
      apiKey: env.M2E_VISUAL_JUDGE_API_KEY ?? env.M2E_VISION_API_KEY,
      fetchFn: options.fetchFn,
    });
  }
  return undefined;
}

const GROUNDING_SCALES: readonly VisualGroundingCoordinateScale[] = [
  "auto",
  "unit",
  "thousand",
  "pixels",
];

/** Strict opt-in grounding resolution (see resolveVisualJudgeProvider). */
export function resolveVisualGroundingProvider(
  options: ResolveVisualJudgeProviderOptions = {},
): VisualGroundingProvider | undefined {
  const env = resolveEffectiveVisionEnv(options);
  const selection = env.M2E_VISUAL_GROUNDING_PROVIDER?.trim().toLowerCase();
  if (selection !== "openai-compatible" && selection !== "local") {
    return undefined;
  }
  const baseUrl = env.M2E_VISUAL_GROUNDING_BASE_URL ?? env.M2E_VISION_BASE_URL;
  const model = env.M2E_VISUAL_GROUNDING_MODEL;
  if (!baseUrl?.trim() || !model?.trim()) {
    return undefined;
  }
  const rawScale = env.M2E_VISUAL_GROUNDING_SCALE?.trim().toLowerCase();
  const coordinateScale = GROUNDING_SCALES.includes(rawScale as VisualGroundingCoordinateScale)
    ? (rawScale as VisualGroundingCoordinateScale)
    : "auto";
  return new OpenAiCompatibleGroundingProvider({
    baseUrl,
    model,
    apiKey: env.M2E_VISUAL_GROUNDING_API_KEY ?? env.M2E_VISION_API_KEY,
    coordinateScale,
    fetchFn: options.fetchFn,
  });
}

export interface VisualJudgeServiceOptions {
  provider?: VisualJudgeProvider;
  policy?: Partial<VisualFallbackPolicy>;
}

export class VisualJudgeService {
  private readonly provider?: VisualJudgeProvider;
  readonly policy: VisualFallbackPolicy;

  constructor(options: VisualJudgeServiceOptions = {}) {
    this.provider = options.provider;
    this.policy = createVisualFallbackPolicy(options.policy);
  }

  isConfigured(): boolean {
    return this.provider !== undefined;
  }

  async assertVisualChecks(input: VisualJudgeInput): Promise<VisualJudgeOutput> {
    if (!this.provider) {
      throw new VisionProviderError(
        "provider_not_configured",
        "VisualJudgeService has no provider configured; set M2E_VISUAL_JUDGE_PROVIDER or pass a provider explicitly.",
      );
    }
    return this.provider.judgeScreenshot(input);
  }

  /** Canonical visual-diff triage: layout regression / overlap-clipping / cosmetic-only. */
  async triageVisualDiff(input: VisualDiffTriageInput): Promise<VisualJudgeOutput> {
    return this.assertVisualChecks({
      screenshotPath: input.screenshotPath,
      baselineScreenshotPath: input.baselineScreenshotPath,
      context: input.context,
      questions: [
        {
          id: "has_layout_regression",
          prompt: "Does the screenshot show a layout regression compared with the baseline (misaligned, shifted, or missing major UI regions)?",
          kind: "boolean",
          expectedAnswer: false,
        },
        {
          id: "has_visual_overlap_or_clipping",
          prompt: "Does the screenshot show overlapping or clipped UI elements?",
          kind: "boolean",
          expectedAnswer: false,
        },
        {
          id: "is_cosmetic_noise_only",
          prompt: "Are all differences from the baseline purely cosmetic noise (e.g. timestamps, clocks, animation frames) with no structural change?",
          kind: "boolean",
          expectedAnswer: true,
        },
      ],
    });
  }
}

export interface VisualGroundingServiceOptions {
  provider?: VisualGroundingProvider;
  policy?: Partial<VisualFallbackPolicy>;
}

export class VisualGroundingService {
  private readonly provider?: VisualGroundingProvider;
  readonly policy: VisualFallbackPolicy;

  constructor(options: VisualGroundingServiceOptions = {}) {
    this.provider = options.provider;
    this.policy = createVisualFallbackPolicy(options.policy);
  }

  isConfigured(): boolean {
    return this.provider !== undefined;
  }

  async resolveTarget(
    input: Parameters<VisualGroundingProvider["locateTarget"]>[0],
    context: VisualGroundingFallbackContext,
  ): Promise<VisualGroundingResolution> {
    const startedMs = Date.now();
    const decision = shouldUseVisualGroundingFallback(context, this.policy);
    if (!decision.allowed) {
      return {
        status: "blocked_by_policy",
        fallbackUsed: false,
        fallbackStrategy: "vlm_grounding",
        candidates: [],
        blockReasons: decision.reasons,
        durationMs: Math.max(0, Date.now() - startedMs),
        nextSuggestions: [
          "Visual grounding fallback is gated by ADR-001 boundedness (deterministic/semantic/OCR failure, allowed action, fresh screenshot); fix the earlier resolution stages or the policy inputs above.",
        ],
      };
    }

    if (!this.provider) {
      return {
        status: "provider_unavailable",
        fallbackUsed: false,
        fallbackStrategy: "vlm_grounding",
        candidates: [],
        blockReasons: ["provider_not_configured"],
        durationMs: Math.max(0, Date.now() - startedMs),
        nextSuggestions: [
          "Configure a grounding provider via M2E_VISUAL_GROUNDING_PROVIDER=openai-compatible plus M2E_VISUAL_GROUNDING_BASE_URL/MODEL, or pass a provider explicitly.",
        ],
      };
    }

    const output = await this.provider.locateTarget(input);
    const durationMs = Math.max(0, Date.now() - startedMs);
    const base = {
      fallbackUsed: true,
      fallbackStrategy: "vlm_grounding" as const,
      provider: output.provider,
      model: output.model,
      durationMs: output.durationMs > 0 ? output.durationMs : durationMs,
    };

    if (output.candidates.length === 0) {
      return {
        ...base,
        status: "no_match",
        candidates: [],
        blockReasons: [],
        nextSuggestions: [
          "No visual grounding candidate matched; refresh the screenshot or refine the target description.",
        ],
      };
    }

    if (output.candidates.length > this.policy.maxCandidatesBeforeFail) {
      return {
        ...base,
        status: "ambiguous",
        candidates: output.candidates,
        blockReasons: ["too_many_candidates"],
        confidence: output.candidates[0]?.confidence,
        nextSuggestions: [
          `Provider returned ${output.candidates.length} candidates (limit ${this.policy.maxCandidatesBeforeFail}); narrow the crop or description.`,
        ],
      };
    }

    const [top, second] = output.candidates;
    if (!top || top.confidence < decision.minimumConfidence) {
      return {
        ...base,
        status: "blocked_by_policy",
        candidates: output.candidates,
        blockReasons: ["low_confidence"],
        confidence: top?.confidence,
        nextSuggestions: [
          `Top grounding confidence ${top?.confidence ?? "none"} is below the ${decision.minimumConfidence} minimum for this action.`,
        ],
      };
    }

    if (second && top.confidence - second.confidence < this.policy.ambiguityMargin) {
      return {
        ...base,
        status: "ambiguous",
        candidates: output.candidates,
        blockReasons: ["ambiguous"],
        confidence: top.confidence,
        nextSuggestions: [
          "Top grounding candidates are within the ambiguity margin; refine the description or crop to disambiguate.",
        ],
      };
    }

    return {
      ...base,
      status: "matched",
      selected: top,
      candidates: output.candidates,
      blockReasons: [],
      confidence: top.confidence,
      nextSuggestions: [],
    };
  }
}
