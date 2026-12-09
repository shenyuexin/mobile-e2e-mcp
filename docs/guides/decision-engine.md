# Multimodal System-1 Decision Engine Guide (`mobile-e2e-mcp`)

## Overview

`mobile-e2e-mcp` provides an optional, deterministic-first **Control-Plane Decision Engine** (`DecisionEngineProvider` / `DecisionService`) powered by Google's native `gemini-decision-1` Decisions API (`POST /v1beta/decisions`) or any OpenAI-compatible structured-JSON backend.

Core guarantees (`ADR-010`):
1. **Zero-Decision Operability**: All CLI commands, MCP tools, Explorer runs, interruption handlers, and failure attribution work 100% offline with zero network calls when no Decision provider is configured OR when Decision advisory is not explicitly opted into.
2. **Opt-In Runtime Hooks**: Even if `vision.env` / `decision.env` exists locally, runtime advisors do not activate unless explicitly requested (`useDecisionAdvisory: true`, Explorer `decision: { enabled: true }`, or explicit `decisionEngine` injection).
3. **Deterministic-First Always (`ADR-001`)**: Deterministic rules, AX tree signals, and skip policies always run first; Decision Engine only supplements ambiguous/unknown cases and never overrides high-confidence deterministic gates.
4. **Non-Throwing Degradation**: Missing providers, timeouts, HTTP errors, or low-confidence answers never crash a run—they cleanly preserve the deterministic result and emit an auditable `DecisionAdvisoryMetadata` trace.

---

## Isolated Credential Setup (Never Pollutes Shell Profiles)

Do not add `GEMINI_API_KEY` to `~/.zshrc` or `~/.bashrc`. Instead, store allowlisted keys (`M2E_DECISION_*`, `M2E_VISUAL_*`, `M2E_VISION_*`, `M2E_GEMINI_*`, `GEMINI_API_KEY`) in a dedicated `chmod 600` file loaded in-memory by `loadDecisionEnv()` without mutating `process.env`.

Precedence (highest to lowest):
1. Explicit caller `options` / current process `baseEnv`
2. `<repo>/.e2e/.env` (gitignored project-local overrides)
3. `~/.config/mobile-e2e-mcp/decision.env`
4. `~/.config/mobile-e2e-mcp/vision.env` (existing Vision 2.0 credentials work seamlessly!)

```bash
mkdir -p ~/.config/mobile-e2e-mcp
cat <<'EOF' > ~/.config/mobile-e2e-mcp/decision.env
M2E_DECISION_PROVIDER=gemini
M2E_GEMINI_API_KEY=your-gemini-api-key
# Optional overrides:
# M2E_GEMINI_DECISIONS_MODEL=gemini-decision-1
EOF
chmod 600 ~/.config/mobile-e2e-mcp/decision.env
```

---

## Direct Multimodal Usage (`DecisionService`)

Feed arbitrary combinations of `text`, `json`, `image`, and `video` blocks plus up to 1,000 typed questions (`boolean` / `choice` / `score`) in one single forward pass (`totalOutputTokens: 0` on `gemini-decision-1`):

```ts
import {
  DecisionService,
  resolveDecisionEngine,
} from "@shenyuexin/mobile-e2e-mcp/sdk";

const engine = resolveDecisionEngine(); // undefined if unconfigured
const decision = new DecisionService({ provider: engine });

const res = await decision.tryDecide({
  input: [
    { type: "json", label: "git_diff_summary", data: { files: ["src/canvas/ink.swift"] } },
    { type: "text", text: "Logs: [WARN] gesture ended before flush" },
    { type: "image", path: "./artifacts/failure.png" },
  ],
  questions: [
    { id: "is_app_bug", kind: "boolean", prompt: "Does evidence show a real app defect vs test flake?" },
    { id: "risk_tier", kind: "choice", prompt: "Select regression scope", choices: ["low", "ui", "canvas_core"] },
    { id: "release_risk", kind: "score", prompt: "Rate release blocker severity", scoreCriteria: ["None", "Low", "Moderate", "High", "Blocker"] },
  ],
});

if (res.ok) {
  console.log(res.response.verdicts);
}
```

---

## Opt-In Runtime Advisory Hooks

1. **Failure Attribution & Flake Triage** (`explainLastFailureWithMaestro` / `rankFailureCandidatesWithMaestro`):
   Pass `{ sessionId, useDecisionAdvisory: true }` (or `adviseFailureAttributionWithDecision`). Short-circuits with zero API calls if deterministic diagnosis is already `"strong"`.
2. **Interruption & Dialog Classification** (`classifyInterruptionWithMaestro`):
   Pass `{ sessionId, useDecisionAdvisory: true }` (or `adviseInterruptionClassificationWithDecision`). Short-circuits with zero API calls if deterministic classification confidence `>= 0.85`; escalates login/OTP/CAPTCHA/payment prompts to `request_manual_handoff`.
3. **Explorer Page-Context & Single-Pass Batch Element Risk/Priority**:
   Pass `decision: { enabled: true }` in `ExplorerConfig` (with `adviseExplorerPageWithDecision` & `adviseExplorerElementsWithDecision`). Evaluates up to `maxElementsPerBatch` (default 40, hard cap 100) UI candidates in **one** Decision call for destructive risk, auth/paywall boundary, and exploration priority without blocking runs when unconfigured.
