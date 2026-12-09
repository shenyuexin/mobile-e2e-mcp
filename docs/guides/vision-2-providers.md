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
