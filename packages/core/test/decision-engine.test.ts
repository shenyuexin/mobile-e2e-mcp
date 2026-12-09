import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { DecisionQuestion } from "@mobile-e2e-mcp/contracts";
import {
  DEFAULT_GEMINI_DECISION_ENDPOINT,
  DEFAULT_GEMINI_DECISION_MODEL,
  DecisionProviderError,
  DecisionService,
  GeminiDecisionEngine,
  MAX_GEMINI_DECISIONS_QUESTIONS,
  OpenAiCompatibleDecisionEngine,
  isAllowedDecisionEnvKey,
  loadDecisionEnv,
  parseDecisionEnvFile,
  resolveDecisionEngine,
  type DecisionFetchFn,
} from "../src/index.ts";

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("DecisionService operates cleanly without a provider (zero-decision fallback)", async () => {
  const unconfigured = resolveDecisionEngine({ env: {}, loadEnvFiles: false });
  assert.equal(unconfigured, undefined);

  const service = new DecisionService({ provider: unconfigured });
  assert.equal(service.isConfigured(), false);

  await assert.rejects(
    () =>
      service.decide({
        input: [{ type: "text", text: "log line" }],
        questions: [{ id: "q1", kind: "boolean", prompt: "Is it broken?" }],
      }),
    (err: unknown) => err instanceof DecisionProviderError && err.code === "provider_not_configured",
  );

  const safeResult = await service.tryDecide({
    input: [{ type: "text", text: "log line" }],
    questions: [{ id: "q1", kind: "boolean", prompt: "Is it broken?" }],
  });
  assert.equal(safeResult.ok, false);
  if (!safeResult.ok) {
    assert.equal(safeResult.status, "not_configured");
  }
});

test("DecisionService.tryDecide isolates provider errors without throwing", async () => {
  const failingEngine = new GeminiDecisionEngine({
    apiKey: "test-key",
    timeoutMs: 15,
    fetchFn: async () => new Response("upstream failure", { status: 503, statusText: "Unavailable" }),
  });
  const service = new DecisionService({ provider: failingEngine });
  const res = await service.tryDecide({
    input: [{ type: "json", label: "diff", data: { files: ["a.ts"] } }],
    questions: [{ id: "risky", kind: "boolean", prompt: "Is this risky?" }],
  });
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.status, "error");
    assert.match(res.reason, /503/);
  }
});

test("GeminiDecisionEngine handles mixed text+json+image+video and 100-question single-pass batches", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m2e-core-decision-"));
  const imgPath = path.join(dir, "screen.png");
  const vidPath = path.join(dir, "clip.mp4");
  await writeFile(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(vidPath, Buffer.from([0x00, 0x00, 0x00, 0x18]));

  try {
    let capturedUrl = "";
    let capturedBody: { model?: string; input?: Array<Record<string, unknown>>; questions?: Record<string, unknown> } = {};
    const batchQuestions: DecisionQuestion[] = Array.from({ length: 100 }, (_, idx) => ({
      id: `q_${idx}`,
      kind: idx % 3 === 0 ? "boolean" : idx % 3 === 1 ? "choice" : "score",
      prompt: `Question ${idx}`,
      ...(idx % 3 === 1 ? { choices: ["alpha", "beta"] } : {}),
    }));

    const fetchFn: DecisionFetchFn = async (url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(String(init.body)) as typeof capturedBody;
      const answers: Record<string, unknown> = {};
      for (let i = 0; i < 100; i++) {
        if (i % 3 === 0) {
          answers[`q_${i}`] = { type: "noul", noul: 0.91, confidence: 0.91 };
        } else if (i % 3 === 1) {
          answers[`q_${i}`] = {
            type: "choice",
            choice: "alpha",
            probabilities: { alpha: 0.94, beta: 0.06 },
            confidence: 0.94,
          };
        } else {
          answers[`q_${i}`] = { type: "score", score: 4, confidence: 0.88 };
        }
      }
      return jsonResponse({
        answers,
        usage: { total_tokens: 420, total_input_tokens: 420, total_output_tokens: 0 },
      });
    };

    const engine = new GeminiDecisionEngine({ apiKey: "test-key", fetchFn });
    assert.equal(engine.model, DEFAULT_GEMINI_DECISION_MODEL);
    const res = await engine.decide({
      context: "Check heterogeneous inputs",
      input: [
        { type: "text", text: "stdout log line" },
        { type: "json", label: "outcome", data: { status: "failed" } },
        { type: "image", path: imgPath, label: "final_frame" },
        { type: "video", path: vidPath, label: "repro_clip" },
      ],
      questions: batchQuestions,
    });

    assert.equal(capturedUrl, DEFAULT_GEMINI_DECISION_ENDPOINT);
    assert.equal(capturedBody.model, "gemini-decision-1");
    assert.equal(Object.keys(capturedBody.questions ?? {}).length, 100);
    // context + text + json + image label + image + video label + video = 7 blocks
    assert.equal(capturedBody.input?.length, 7);
    assert.equal(res.usage?.totalOutputTokens, 0);
    assert.equal(res.verdicts.q_0?.answer, true);
    assert.equal(res.verdicts.q_0?.rawProbability, 0.91);
    assert.equal(res.verdicts.q_1?.answer, "alpha");
    assert.deepEqual(res.verdicts.q_1?.probabilities, { alpha: 0.94, beta: 0.06 });
    assert.equal(res.verdicts.q_2?.answer, 1);

    const tooMany: DecisionQuestion[] = Array.from(
      { length: MAX_GEMINI_DECISIONS_QUESTIONS + 1 },
      (_, idx) => ({ id: `x_${idx}`, kind: "boolean", prompt: "x" }),
    );
    await assert.rejects(
      () => engine.decide({ input: [{ type: "text", text: "ok" }], questions: tooMany }),
      (err: unknown) => err instanceof DecisionProviderError && err.code === "invalid_response",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("GeminiDecisionEngine supports explicit generative model override with typed responseSchema", async () => {
  let sentBody: Record<string, unknown> = {};
  const engine = new GeminiDecisionEngine({
    apiKey: "test-key",
    model: "gemini-3.5-flash-lite",
    fetchFn: async (_url, init) => {
      sentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    verdicts: [{ id: "retry", answer: "true", confidence: 0.89 }],
                  }),
                },
              ],
            },
          },
        ],
      });
    },
  });

  const res = await engine.decide({
    input: [{ type: "text", text: "Timeout waiting for ADB" }],
    questions: [{ id: "retry", kind: "boolean", prompt: "Should retry?" }],
  });
  assert.equal(res.verdicts.retry?.answer, true);
  assert.ok(JSON.stringify(sentBody).includes('"answer":{"type":"string"}'));
});

test("OpenAiCompatibleDecisionEngine supports text/json/image and rejects native video blocks", async () => {
  const engine = new OpenAiCompatibleDecisionEngine({
    baseUrl: "http://127.0.0.1:11434/v1/",
    model: "local-judge",
    fetchFn: async () =>
      jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                verdicts: [{ id: "layer", answer: "network", confidence: 0.92 }],
              }),
            },
          },
        ],
      }),
  });

  const ok = await engine.decide({
    input: [
      { type: "text", text: "HTTP 502" },
      { type: "json", data: { endpoint: "/sync" } },
    ],
    questions: [
      { id: "layer", kind: "choice", prompt: "Layer?", choices: ["network", "ui_state"] },
    ],
  });
  assert.equal(ok.verdicts.layer?.answer, "network");

  await assert.rejects(
    () =>
      engine.decide({
        input: [{ type: "video", base64: "AAAA", mimeType: "video/mp4" }],
        questions: [{ id: "ok", kind: "boolean", prompt: "Good?" }],
      }),
    (err: unknown) => err instanceof DecisionProviderError && err.code === "execution_failed",
  );
});

test("loadDecisionEnv enforces allowlist and merges vision.env < decision.env < .e2e/.env < baseEnv without mutating process.env", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "m2e-decision-env-"));
  const homeDir = path.join(root, "home");
  const cwd = path.join(root, "repo");
  await mkdir(path.join(homeDir, ".config", "mobile-e2e-mcp"), { recursive: true });
  await mkdir(path.join(cwd, ".e2e"), { recursive: true });

  await writeFile(
    path.join(homeDir, ".config", "mobile-e2e-mcp", "vision.env"),
    "M2E_VISUAL_JUDGE_PROVIDER=gemini\nM2E_GEMINI_API_KEY=vision-key\nAWS_SECRET_ACCESS_KEY=ignored\n",
  );
  await writeFile(
    path.join(homeDir, ".config", "mobile-e2e-mcp", "decision.env"),
    'export M2E_DECISION_PROVIDER="gemini"\nM2E_GEMINI_API_KEY="decision-key"\n',
  );
  await writeFile(
    path.join(cwd, ".e2e", ".env"),
    "M2E_DECISION_MODEL=gemini-decision-1\nUNRELATED_TOKEN=drop\n",
  );

  const beforeProcessKey = process.env.M2E_DECISION_MODEL;
  try {
    assert.equal(isAllowedDecisionEnvKey("M2E_DECISION_PROVIDER"), true);
    assert.equal(isAllowedDecisionEnvKey("AWS_SECRET_ACCESS_KEY"), false);

    const parsed = parseDecisionEnvFile("M2E_DECISION_PROVIDER=gemini\nSECRET=no\n");
    assert.deepEqual(parsed, { M2E_DECISION_PROVIDER: "gemini" });

    const loaded = loadDecisionEnv({
      homeDir,
      cwd,
      baseEnv: { M2E_GEMINI_API_KEY: "override-key" },
    });
    assert.equal(loaded.M2E_DECISION_PROVIDER, "gemini");
    assert.equal(loaded.M2E_GEMINI_API_KEY, "override-key");
    assert.equal(loaded.M2E_DECISION_MODEL, "gemini-decision-1");
    assert.equal(loaded.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(loaded.UNRELATED_TOKEN, undefined);
    assert.equal(process.env.M2E_DECISION_MODEL, beforeProcessKey);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
