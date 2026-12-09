# Vision 2.0 Providers (opt-in VLM judge & grounding)

Vision 2.0 adds two **opt-in** provider interfaces on top of the
deterministic-first ladder (ADR-001). They are SDK-level primitives —
not new MCP tools — and they never run unless you explicitly configure
them. Deterministic selectors, semantic tree matching, and bounded
OCR remain the default path.

## Two SPIs, two jobs

| SPI | Question it answers | Typical backends |
|---|---|---|
| `VisualJudgeProvider` (System-1 judge) | "Does this screenshot satisfy these structured checks?" — boolean/choice/score verdicts with confidence | Gemini Decisions (`gemini-2.5-flash`), OpenAI-compatible small VLMs (local MLX/Ollama or hosted) |
| `VisualGroundingProvider` | "Where is the element described by this text?" — ranked click-point candidates | Local MLX/Ollama UI-TARS / Qwen2.5-VL / Gemma 3n via an OpenAI-compatible endpoint |

Both providers are implemented with `globalThis.fetch` + `node:fs`
only — zero new npm dependencies.

## Configuration (strict opt-in)

Nothing is configured by default; unset env vars mean **no network
requests are ever made**. Selection is explicit:

```bash
# Judge: Gemini Decisions
M2E_VISUAL_JUDGE_PROVIDER=gemini
M2E_GEMINI_API_KEY=...            # or GEMINI_API_KEY
# M2E_GEMINI_DECISIONS_MODEL=gemini-2.5-flash   # optional override

# Judge: local/hosted OpenAI-compatible VLM
M2E_VISUAL_JUDGE_PROVIDER=openai-compatible   # or "local"
M2E_VISUAL_JUDGE_BASE_URL=http://localhost:1234/v1   # or M2E_VISION_BASE_URL
M2E_VISUAL_JUDGE_MODEL=<model>                     # or M2E_VISION_MODEL

# Grounding: local OpenAI-compatible grounder
M2E_VISUAL_GROUNDING_PROVIDER=openai-compatible    # or "local"
M2E_VISUAL_GROUNDING_BASE_URL=http://localhost:1234/v1  # or M2E_VISION_BASE_URL
M2E_VISUAL_GROUNDING_MODEL=<model>
M2E_VISUAL_GROUNDING_SCALE=thousand   # auto | unit | thousand | pixels
```

## Setup Recipes (Local & Cloud)

### Option A — Google Gemini (`GEMINI_API_KEY` / `M2E_GEMINI_API_KEY`)

Key resolution precedence: `options.apiKey` → `M2E_GEMINI_API_KEY` → `GEMINI_API_KEY`.
Keep API keys strictly in shell env or CI Secrets — **never** commit them into git or `.e2e/config.yaml`.

```bash
# 1) Single command run (safe & ephemeral)
M2E_VISUAL_JUDGE_PROVIDER=gemini \
GEMINI_API_KEY="AIza..." \
node your-e2e-runner.mjs

# 2) Persistent local shell (~/.zshrc)
export M2E_VISUAL_JUDGE_PROVIDER=gemini
export GEMINI_API_KEY="AIza..."
# Optional overrides:
# export M2E_GEMINI_DECISIONS_MODEL="gemini-2.5-flash"
# export M2E_GEMINI_ENDPOINT_URL="https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
```

In GitHub Actions, store the key under repository `Secrets` as `GEMINI_API_KEY` and inject it at the job/step level:

```yaml
env:
  M2E_VISUAL_JUDGE_PROVIDER: gemini
  GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}
```

### Option B — Zero-Key Local Small VLM (Ollama / MLX-VLM / LM Studio)

Run a small vision or grounding VLM locally with zero cloud tokens or screenshot egress:

```bash
# Ollama (default OpenAI-compatible port 11434)
export M2E_VISUAL_JUDGE_PROVIDER=local
export M2E_VISUAL_JUDGE_BASE_URL="http://127.0.0.1:11434/v1"
export M2E_VISUAL_JUDGE_MODEL="qwen2.5vl:3b"

# Or Apple Silicon MLX-VLM / llama.cpp (e.g. UI-TARS / Qwen2.5-VL on :8080)
export M2E_VISUAL_GROUNDING_PROVIDER=local
export M2E_VISUAL_GROUNDING_BASE_URL="http://127.0.0.1:8080/v1"
export M2E_VISUAL_GROUNDING_MODEL="ui-tars-2b"
export M2E_VISUAL_GROUNDING_SCALE=thousand
```

### Option C — Hosted OpenAI-Compatible Gateway & Custom Provider

Any hosted OpenAI-compatible VLM endpoint works with `M2E_VISUAL_JUDGE_API_KEY` / `M2E_VISION_API_KEY`:

```bash
export M2E_VISUAL_JUDGE_PROVIDER=openai-compatible
export M2E_VISUAL_JUDGE_BASE_URL="https://api.example.com/v1"
export M2E_VISUAL_JUDGE_MODEL="your-vlm-model"
export M2E_VISUAL_JUDGE_API_KEY="..."   # or M2E_VISION_API_KEY
```

For custom SDKs or internal inference RPCs, implement `VisualJudgeProvider` or `VisualGroundingProvider` directly in TypeScript and pass it to `VisualJudgeService` / `VisualGroundingService`. Leaving all env vars unset guarantees zero outbound calls (graceful degradation).

Programmatic construction always works too — pass a provider instance
(or a mocked `fetchFn` in tests) to the services:

```ts
import {
  VisualGroundingService,
  VisualJudgeService,
  resolveVisualGroundingProvider,
  resolveVisualJudgeProvider,
} from "@shenyuexin/mobile-e2e-mcp/sdk";

const judge = new VisualJudgeService({ provider: resolveVisualJudgeProvider() });
const verdicts = await judge.assertVisualChecks({
  screenshotPath: "./screen.png",
  baselineScreenshotPath: "./baseline.png", // optional comparison image
  questions: [
    { id: "signed_in", prompt: "Is the user signed in?", kind: "boolean", expectedAnswer: true },
    { id: "cta", prompt: "Primary CTA", kind: "choice", choices: ["Sign in", "Sign up"] },
    { id: "quality", prompt: "Overall visual quality", kind: "score", minScore: 0.7 },
  ],
});
// verdicts.allPassed / failedIds / lowConfidenceIds

const triage = await judge.triageVisualDiff({ screenshotPath, baselineScreenshotPath });
// canonical ids: has_layout_regression, has_visual_overlap_or_clipping, is_cosmetic_noise_only
```

## Grounding with ADR-001 boundedness

`VisualGroundingService.resolveTarget` only consults the VLM after
deterministic, semantic, **and** OCR resolution have explicitly failed,
for allowed actions, on a fresh screenshot without loading/transition
blockers, within the retry budget (`shouldUseVisualGroundingFallback`).
Resolutions are explicit: `matched` (with `fallbackStrategy:
"vlm_grounding"`), `no_match`, `ambiguous` (tight margin or too many
candidates), `blocked_by_policy` (low confidence), or
`provider_unavailable` (nothing configured — a graceful return, not a
throw).

Coordinate scales are explicit to avoid silent ambiguity on small
viewports: `"unit"` ([0..1]), `"thousand"` ([0..1000], Qwen/UI-TARS),
`"pixels"`, and `"auto"` (≤1 ⇒ unit, otherwise pixels validated against
the viewport). Use `normalizeGroundingPoint` directly when integrating
your own provider.

## Failure model

Provider problems are structured `VisionProviderError`s with codes
`provider_not_configured` | `timeout` | `http_error` |
`invalid_response` | `execution_failed` — never raw fetch exceptions.
Unconfigured services throw `provider_not_configured` from
`assertVisualChecks`, while grounding resolves to
`provider_unavailable` so deterministic callers degrade gracefully.

See [DECISIONS.md](../architecture/DECISIONS.md) ADR-001 (bounded visual
fallback) and ADR-008 (Vision 2.0 opt-in providers).
