import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { VisualCheckQuestion } from "@mobile-e2e-mcp/contracts";
import {
  GeminiDecisionsJudgeProvider,
  OpenAiCompatibleGroundingProvider,
  OpenAiCompatibleJudgeProvider,
  VisionProviderError,
  VisualGroundingService,
  VisualJudgeService,
  createVisualFallbackPolicy,
  isAllowedVisionEnvKey,
  loadVisionEnv,
  normalizeGroundingPoint,
  parseTesseractTsv,
  parseVisionEnvFile,
  resolveVisualGroundingProvider,
  resolveVisualJudgeProvider,
  shouldUseVisualGroundingFallback,
  type VisualGroundingProvider,
  type VisionFetchFn,
} from "../src/index.ts";

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);

async function withTempPng<T>(fn: (screenshotPath: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-vision2-"));
  const screenshotPath = path.join(dir, "screen.png");
  await writeFile(screenshotPath, PNG_BYTES);
  try {
    return await fn(screenshotPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const QUESTIONS: VisualCheckQuestion[] = [
  { id: "is_signed_in", prompt: "Is the user signed in?", kind: "boolean", expectedAnswer: true },
  { id: "primary_cta", prompt: "What is the primary CTA?", kind: "choice", choices: ["A", "B"], expectedAnswer: "B" },
  { id: "visual_quality", prompt: "Rate visual quality", kind: "score", minScore: 0.7 },
];

test("OpenAiCompatibleJudgeProvider parses boolean/choice/score verdicts and attaches baseline image", async () => {
  await withTempPng(async (screenshotPath) => {
    const bodies: string[] = [];
    const fetchFn: VisionFetchFn = async (_url, init) => {
      bodies.push(String(init.body ?? ""));
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                verdicts: [
                  { id: "is_signed_in", answer: true, confidence: 0.95 },
                  { id: "primary_cta", answer: "B", confidence: 0.9 },
                  { id: "visual_quality", answer: 0.88, confidence: 0.41 },
                ],
              }),
            },
          },
        ],
      });
    };
    const provider = new OpenAiCompatibleJudgeProvider({
      baseUrl: "http://localhost:11434/v1/",
      model: "test-vlm",
      fetchFn,
    });
    const output = await provider.judgeScreenshot({
      screenshotPath,
      baselineScreenshotPath: screenshotPath,
      questions: QUESTIONS,
    });
    assert.equal(output.provider, "openai-compatible-judge");
    assert.equal(output.verdicts.is_signed_in?.passed, true);
    assert.equal(output.verdicts.primary_cta?.passed, true);
    // visual_quality answer passes minScore but confidence 0.41 < default 0.7 => failed + low-confidence.
    assert.equal(output.verdicts.visual_quality?.passed, false);
    assert.deepEqual(output.failedIds, ["visual_quality"]);
    assert.deepEqual(output.lowConfidenceIds, ["visual_quality"]);
    assert.equal(output.allPassed, false);
    assert.ok(bodies[0]?.includes('"response_format":{"type":"json_object"}'));
    assert.equal((bodies[0]?.match(/data:image\/png;base64/g) ?? []).length, 2, "baseline + current images attached");
  });
});

test("GeminiDecisionsJudgeProvider parses structured JSON and requires an API key", async () => {
  assert.throws(
    () => new GeminiDecisionsJudgeProvider({ apiKey: "" }),
    (error: unknown) => error instanceof VisionProviderError && error.code === "provider_not_configured",
  );

  await withTempPng(async (screenshotPath) => {
    let calledUrl = "";
    let sentBody: Record<string, unknown> | undefined;
    const fetchFn: VisionFetchFn = async (url, init) => {
      calledUrl = url;
      sentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse({
        answers: {
          is_signed_in: { type: "noul", noul: 0.99, confidence: 0.99 },
          primary_cta: { type: "choice", choice: "B", confidence: 0.9 },
          visual_quality: { type: "score", score: 3.6, confidence: 0.9 },
        },
        usage: { total_tokens: 120, total_input_tokens: 120, total_output_tokens: 0 },
      });
    };
    const provider = new GeminiDecisionsJudgeProvider({ apiKey: "test-key", fetchFn });
    const output = await provider.judgeScreenshot({ screenshotPath, questions: QUESTIONS });
    assert.equal(provider.model, "gemini-decision-1");
    assert.equal(output.provider, "gemini-decisions-judge");
    assert.equal(output.model, "gemini-decision-1");
    assert.match(calledUrl, /\/v1beta\/decisions$/);
    assert.equal(sentBody?.model, "gemini-decision-1");
    assert.equal(output.allPassed, true);
    assert.equal(output.verdicts.visual_quality?.answer, 0.9);
    assert.deepEqual(output.failedIds, []);
  });
});

test("GeminiDecisionsJudgeProvider maps abort to VisionProviderError timeout", async () => {
  await withTempPng(async (screenshotPath) => {
    const fetchFn: VisionFetchFn = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
        setTimeout(() => reject(new Error("late")), 5000);
      });
    const provider = new GeminiDecisionsJudgeProvider({ apiKey: "test-key", timeoutMs: 20, fetchFn });
    await assert.rejects(
      () => provider.judgeScreenshot({ screenshotPath, questions: QUESTIONS }),
      (error: unknown) => error instanceof VisionProviderError && error.code === "timeout",
    );
  });
});

test("GeminiDecisionsJudgeProvider emits typed responseSchema nodes and normalizes stringified answers", async () => {
  await withTempPng(async (screenshotPath) => {
    let sentBody: Record<string, unknown> | undefined;
    const fetchFn: VisionFetchFn = async (_url, init) => {
      sentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    verdicts: [
                      { id: "is_signed_in", answer: "true", confidence: 0.99 },
                      { id: "primary_cta", answer: "B", confidence: 0.9 },
                      { id: "visual_quality", answer: "0.85", confidence: 0.9 },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      });
    };

    const provider = new GeminiDecisionsJudgeProvider({
      apiKey: "test-key",
      model: "gemini-3.5-flash-lite",
      fetchFn,
    });
    const output = await provider.judgeScreenshot({ screenshotPath, questions: QUESTIONS });

    assert.equal(output.allPassed, true);
    assert.equal(output.verdicts.is_signed_in?.answer, true);
    assert.equal(output.verdicts.primary_cta?.answer, "B");
    assert.equal(output.verdicts.visual_quality?.answer, 0.85);

    const generationConfig = sentBody?.generationConfig as { responseSchema?: unknown } | undefined;
    const assertEverySchemaTyped = (node: unknown, pathLabel: string): void => {
      assert.equal(typeof node === "object" && node !== null && !Array.isArray(node), true, pathLabel);
      const schema = node as Record<string, unknown>;
      assert.equal(typeof schema.type, "string", `${pathLabel}.type must be a string`);
      assert.ok((schema.type as string).length > 0, `${pathLabel}.type must be non-empty`);
      if (schema.items !== undefined) {
        assertEverySchemaTyped(schema.items, `${pathLabel}.items`);
      }
      if (schema.properties !== undefined) {
        const props = schema.properties as Record<string, unknown>;
        for (const [key, propSchema] of Object.entries(props)) {
          assertEverySchemaTyped(propSchema, `${pathLabel}.properties.${key}`);
        }
      }
    };
    assertEverySchemaTyped(generationConfig?.responseSchema, "responseSchema");
  });
});

test("normalizeGroundingPoint handles unit/thousand/pixels/auto and rejects invalid input", () => {
  const viewport = { width: 400, height: 800 };
  assert.deepEqual(normalizeGroundingPoint(0.5, 0.25, viewport, "unit"), {
    x: 200,
    y: 200,
    normalizedX: 0.5,
    normalizedY: 0.25,
  });
  assert.deepEqual(normalizeGroundingPoint(500, 250, viewport, "thousand"), {
    x: 200,
    y: 200,
    normalizedX: 0.5,
    normalizedY: 0.25,
  });
  assert.deepEqual(normalizeGroundingPoint(200, 200, viewport, "pixels"), {
    x: 200,
    y: 200,
    normalizedX: 0.5,
    normalizedY: 0.25,
  });
  // auto: fractions when both <= 1, pixels otherwise.
  assert.equal(normalizeGroundingPoint(0.5, 0.25, viewport).x, 200);
  assert.equal(normalizeGroundingPoint(200, 200, viewport).y, 200);
  // auto: out-of-viewport pixels are rejected (thousand-scale callers must opt in).
  assert.throws(() => normalizeGroundingPoint(500, 250, viewport), /invalid_response|exceed viewport/);
  assert.throws(() => normalizeGroundingPoint(Number.NaN, 10, viewport), VisionProviderError);
  assert.throws(() => normalizeGroundingPoint(-1, 10, viewport), VisionProviderError);
  assert.throws(() => normalizeGroundingPoint(1.5, 0.5, viewport, "unit"), VisionProviderError);
  assert.throws(() => normalizeGroundingPoint(10, 10, { width: 0, height: 100 }), VisionProviderError);
});

test("OpenAiCompatibleGroundingProvider normalizes, clamps, and sorts candidates", async () => {
  await withTempPng(async (screenshotPath) => {
    const fetchFn: VisionFetchFn = async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                candidates: [
                  { x: 500, y: 250, confidence: 1.4, label: "primary" },
                  { x: 250, y: 125, confidence: 0.7 },
                  { x: "bad", y: 10, confidence: 0.99 },
                ],
              }),
            },
          },
        ],
      });
    const provider = new OpenAiCompatibleGroundingProvider({
      baseUrl: "http://localhost:1234/v1",
      model: "grounder",
      coordinateScale: "thousand",
      fetchFn,
    });
    const output = await provider.locateTarget({
      screenshotPath,
      targetDescription: "the primary button",
      viewport: { width: 400, height: 800 },
    });
    assert.equal(output.candidates.length, 2, "invalid candidate is skipped");
    assert.equal(output.candidates[0]?.confidence, 1, "confidence clamped to [0,1]");
    assert.equal(output.candidates[0]?.x, 200);
    assert.equal(output.candidates[0]?.y, 200);
    assert.equal(output.candidates[1]?.x, 100);
  });
});

const ALLOWED_CONTEXT = {
  action: "tap",
  deterministicFailed: true,
  semanticFailed: true,
  ocrFailed: true,
  screenshotCapturedAt: new Date("2026-01-01T00:00:00Z"),
  retryCount: 0,
  nowMs: Date.parse("2026-01-01T00:00:01Z"),
} as const;

test("shouldUseVisualGroundingFallback enforces ADR-001 boundedness gates", () => {
  const policy = createVisualFallbackPolicy();
  assert.equal(shouldUseVisualGroundingFallback({ ...ALLOWED_CONTEXT }, policy).allowed, true);

  assert.ok(
    shouldUseVisualGroundingFallback({ ...ALLOWED_CONTEXT, deterministicFailed: false }, policy)
      .reasons.includes("deterministic_not_failed"),
  );
  assert.ok(
    shouldUseVisualGroundingFallback({ ...ALLOWED_CONTEXT, semanticFailed: undefined }, policy)
      .reasons.includes("semantic_not_failed"),
  );
  assert.ok(
    shouldUseVisualGroundingFallback({ ...ALLOWED_CONTEXT, ocrFailed: false }, policy)
      .reasons.includes("ocr_not_failed"),
  );
  assert.ok(
    shouldUseVisualGroundingFallback({ ...ALLOWED_CONTEXT, action: "delete" }, policy).reasons.includes(
      "action_blocked",
    ),
  );
  assert.ok(
    shouldUseVisualGroundingFallback(
      { ...ALLOWED_CONTEXT, screenshotCapturedAt: new Date("2025-12-31T23:00:00Z") },
      policy,
    ).reasons.includes("screenshot_stale"),
  );
  assert.ok(
    shouldUseVisualGroundingFallback(
      {
        ...ALLOWED_CONTEXT,
        state: { appPhase: "loading", readiness: "waiting_ui", blockingSignals: [] } as never,
      },
      policy,
    ).reasons.includes("loading"),
  );
  assert.ok(
    shouldUseVisualGroundingFallback({ ...ALLOWED_CONTEXT, retryCount: 1 }, policy).reasons.includes(
      "retry_limit",
    ),
  );
  assert.ok(
    shouldUseVisualGroundingFallback({ ...ALLOWED_CONTEXT, action: "longPress" }, policy).reasons.includes(
      "action_not_allowed",
    ),
  );
});

function stubGroundingProvider(candidates: VisualGroundingProvider["locateTarget"] extends (i: never) => Promise<infer O> ? O["candidates"] : never): VisualGroundingProvider {
  return {
    providerName: "stub-grounding",
    engineName: "stub",
    model: "stub-model",
    locateTarget: async (input) => ({
      provider: "stub-grounding",
      engine: "stub",
      model: "stub-model",
      durationMs: 5,
      screenshotPath: input.screenshotPath,
      capturedAt: new Date().toISOString(),
      targetDescription: input.targetDescription,
      candidates,
    }),
  };
}

const GROUNDING_INPUT = {
  screenshotPath: "/tmp/screen.png",
  targetDescription: "the save button",
  viewport: { width: 400, height: 800 },
};

test("VisualGroundingService returns provider_unavailable, blocked, ambiguous, and matched resolutions", async () => {
  const unconfigured = new VisualGroundingService();
  const unavailable = await unconfigured.resolveTarget(GROUNDING_INPUT, { ...ALLOWED_CONTEXT });
  assert.equal(unavailable.status, "provider_unavailable");
  assert.equal(unavailable.fallbackUsed, false);
  assert.deepEqual(unavailable.blockReasons, ["provider_not_configured"]);

  const lowConfidence = new VisualGroundingService({
    provider: stubGroundingProvider([{ x: 10, y: 10, normalizedX: 0.02, normalizedY: 0.01, confidence: 0.5 }]),
  });
  const blocked = await lowConfidence.resolveTarget(GROUNDING_INPUT, { ...ALLOWED_CONTEXT });
  assert.equal(blocked.status, "blocked_by_policy");
  assert.deepEqual(blocked.blockReasons, ["low_confidence"]);
  assert.equal(blocked.fallbackUsed, true);

  const ambiguous = new VisualGroundingService({
    provider: stubGroundingProvider([
      { x: 10, y: 10, normalizedX: 0.02, normalizedY: 0.01, confidence: 0.9 },
      { x: 20, y: 20, normalizedX: 0.05, normalizedY: 0.02, confidence: 0.85 },
    ]),
  });
  const ambiguousResult = await ambiguous.resolveTarget(GROUNDING_INPUT, { ...ALLOWED_CONTEXT });
  assert.equal(ambiguousResult.status, "ambiguous");
  assert.deepEqual(ambiguousResult.blockReasons, ["ambiguous"]);

  const crowded = new VisualGroundingService({
    provider: stubGroundingProvider(
      Array.from({ length: 6 }, (_, i) => ({
        x: i * 10,
        y: 10,
        normalizedX: 0.01,
        normalizedY: 0.01,
        confidence: 0.9 - i * 0.01,
      })),
    ),
  });
  const crowdedResult = await crowded.resolveTarget(GROUNDING_INPUT, { ...ALLOWED_CONTEXT });
  assert.equal(crowdedResult.status, "ambiguous");
  assert.deepEqual(crowdedResult.blockReasons, ["too_many_candidates"]);

  const matchedService = new VisualGroundingService({
    provider: stubGroundingProvider([
      { x: 100, y: 200, normalizedX: 0.25, normalizedY: 0.25, confidence: 0.95 },
      { x: 50, y: 50, normalizedX: 0.12, normalizedY: 0.06, confidence: 0.6 },
    ]),
  });
  const matched = await matchedService.resolveTarget(GROUNDING_INPUT, { ...ALLOWED_CONTEXT });
  assert.equal(matched.status, "matched");
  assert.equal(matched.fallbackStrategy, "vlm_grounding");
  assert.equal(matched.fallbackUsed, true);
  assert.equal(matched.selected?.confidence, 0.95);
  assert.equal(matched.confidence, 0.95);
});

test("VisualJudgeService triageVisualDiff and opt-in env resolvers", async () => {
  const unconfigured = new VisualJudgeService();
  assert.equal(unconfigured.isConfigured(), false);
  await assert.rejects(
    () => unconfigured.assertVisualChecks({ screenshotPath: "/tmp/x.png", questions: QUESTIONS }),
    (error: unknown) => error instanceof VisionProviderError && error.code === "provider_not_configured",
  );

  await withTempPng(async (screenshotPath) => {
    const fetchFn: VisionFetchFn = async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                verdicts: [
                  { id: "has_layout_regression", answer: false, confidence: 0.9 },
                  { id: "has_visual_overlap_or_clipping", answer: false, confidence: 0.9 },
                  { id: "is_cosmetic_noise_only", answer: true, confidence: 0.85 },
                ],
              }),
            },
          },
        ],
      });
    const service = new VisualJudgeService({
      provider: new OpenAiCompatibleJudgeProvider({
        baseUrl: "http://localhost:11434/v1",
        model: "test-vlm",
        fetchFn,
      }),
    });
    assert.equal(service.isConfigured(), true);
    const triage = await service.triageVisualDiff({ screenshotPath });
    assert.equal(triage.allPassed, true);
    assert.deepEqual(Object.keys(triage.verdicts).sort(), [
      "has_layout_regression",
      "has_visual_overlap_or_clipping",
      "is_cosmetic_noise_only",
    ]);
  });

  // Opt-in resolvers: unset env => undefined (zero unexpected network calls).
  assert.equal(resolveVisualJudgeProvider({ env: {} }), undefined);
  assert.equal(resolveVisualJudgeProvider({ env: { M2E_VISUAL_JUDGE_PROVIDER: "gemini" } }), undefined);
  assert.ok(
    resolveVisualJudgeProvider({ env: { M2E_VISUAL_JUDGE_PROVIDER: "gemini", GEMINI_API_KEY: "k" } }) instanceof
      GeminiDecisionsJudgeProvider,
  );
  assert.equal(
    resolveVisualJudgeProvider({ env: { M2E_VISUAL_JUDGE_PROVIDER: "openai-compatible" } }),
    undefined,
  );
  assert.ok(
    resolveVisualJudgeProvider({
      env: {
        M2E_VISUAL_JUDGE_PROVIDER: "local",
        M2E_VISION_BASE_URL: "http://localhost:1234/v1",
        M2E_VISION_MODEL: "m",
      },
    }) instanceof OpenAiCompatibleJudgeProvider,
  );
  assert.equal(resolveVisualGroundingProvider({ env: {} }), undefined);
  assert.ok(
    resolveVisualGroundingProvider({
      env: {
        M2E_VISUAL_GROUNDING_PROVIDER: "openai-compatible",
        M2E_VISION_BASE_URL: "http://localhost:1234/v1",
        M2E_VISUAL_GROUNDING_MODEL: "grounder",
        M2E_VISUAL_GROUNDING_SCALE: "thousand",
      },
    }) instanceof OpenAiCompatibleGroundingProvider,
  );
});

test("parseTesseractTsv sanity (shared fixture shape)", () => {
  assert.equal(parseTesseractTsv("").length, 0);
});

test("parseVisionEnvFile allowlists vision keys and strips comments/quotes/export", () => {
  const parsed = parseVisionEnvFile(`
    # comment line
    export M2E_VISUAL_JUDGE_PROVIDER="gemini"
    GEMINI_API_KEY='secret-1'
    M2E_GEMINI_DECISIONS_MODEL = gemini-2.5-flash
    UNRELATED_AWS_SECRET=must-be-ignored
  `);
  assert.deepEqual(parsed, {
    M2E_VISUAL_JUDGE_PROVIDER: "gemini",
    GEMINI_API_KEY: "secret-1",
    M2E_GEMINI_DECISIONS_MODEL: "gemini-2.5-flash",
  });
  assert.equal(isAllowedVisionEnvKey("UNRELATED_AWS_SECRET"), false);
  assert.equal(isAllowedVisionEnvKey("M2E_VISION_BASE_URL"), true);
});

test("loadVisionEnv merges user < project < baseEnv without mutating process.env", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "m2e-vision-env-"));
  const homeDir = path.join(root, "home");
  const cwd = path.join(root, "project");
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  try {
    await mkdir(path.join(homeDir, ".config", "mobile-e2e-mcp"), { recursive: true });
    await mkdir(path.join(cwd, ".e2e"), { recursive: true });
    await writeFile(
      path.join(homeDir, ".config", "mobile-e2e-mcp", "vision.env"),
      "M2E_VISUAL_JUDGE_PROVIDER=gemini\nGEMINI_API_KEY=user-key\n",
      "utf8",
    );
    await writeFile(
      path.join(cwd, ".e2e", ".env"),
      "GEMINI_API_KEY=project-key\nM2E_GEMINI_DECISIONS_MODEL=custom-model\n",
      "utf8",
    );

    const loaded = loadVisionEnv({
      baseEnv: { M2E_GEMINI_DECISIONS_MODEL: "override-model" },
      cwd,
      homeDir,
    });
    assert.equal(loaded.M2E_VISUAL_JUDGE_PROVIDER, "gemini");
    assert.equal(loaded.GEMINI_API_KEY, "project-key");
    assert.equal(loaded.M2E_GEMINI_DECISIONS_MODEL, "override-model");
    assert.equal(process.env.GEMINI_API_KEY, prevGeminiKey, "process.env must remain unmutated");

    // Hermetic when explicit env is passed without loadEnvFiles, and reads files when opted in.
    assert.equal(resolveVisualJudgeProvider({ env: {}, cwd, homeDir }), undefined);
    const provider = resolveVisualJudgeProvider({ env: {}, cwd, homeDir, loadEnvFiles: true });
    assert.ok(provider instanceof GeminiDecisionsJudgeProvider);
    assert.equal(provider.model, "custom-model");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
