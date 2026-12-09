# Vision 2.0 Providers (opt-in VLM judge & grounding)

Vision 2.0 adds two **opt-in** provider interfaces on top of the
deterministic-first ladder (ADR-001). They are SDK-level primitives —
not new MCP tools — and they never run unless you explicitly configure
them. Deterministic selectors, semantic tree matching, and bounded
OCR remain the default path.

## Two SPIs, two jobs

| SPI | Question it answers | Typical backends |
|---|---|---|
| `VisualJudgeProvider` (System-1 judge) | "Does this screenshot satisfy these structured checks?" — boolean/choice/score verdicts with confidence | Gemini Decisions (`gemini-decision-1` via `/v1beta/decisions`, 0 output tokens), OpenAI-compatible small VLMs |
| `VisualGroundingProvider` | "Where is the element described by this text?" — ranked click-point candidates | Local MLX/Ollama UI-TARS / Qwen2.5-VL / Gemma 3n via an OpenAI-compatible endpoint |

Both providers are implemented with `globalThis.fetch` + `node:fs`
only — zero new npm dependencies.

## Configuration (strict opt-in)

Nothing is configured by default; unset env vars mean **no network
requests are ever made**. Selection is explicit:

```bash
# Judge: Gemini Decisions (uses gemini-decision-1 via POST /v1beta/decisions by default)
M2E_VISUAL_JUDGE_PROVIDER=gemini
M2E_GEMINI_API_KEY=...            # or GEMINI_API_KEY
# M2E_GEMINI_DECISIONS_MODEL=gemini-decision-1   # or e.g. gemini-3.5-flash-lite for generateContent fallback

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

Key resolution precedence: `options.apiKey` → current process env / CI Secrets → `<cwd>/.e2e/.env` → `~/.config/mobile-e2e-mcp/vision.env` (and within env values, `M2E_GEMINI_API_KEY` overrides `GEMINI_API_KEY`).

**Do NOT put API keys in `~/.zshrc`**: exporting secrets globally in shell profiles exposes them to every terminal, coding agent, and unrelated MCP subprocess. Instead, store Vision keys in an isolated E2E-only env file (loaded into memory by `loadVisionEnv` for allowlisted `M2E_VISUAL_*` / `M2E_VISION_*` / `M2E_GEMINI_*` / `GEMINI_API_KEY` keys only, never mutating `process.env`):

```bash
# 1) User-level E2E-only file (recommended — outside all git repos, shared across worktrees)
mkdir -p ~/.config/mobile-e2e-mcp
cat <<'EOF' > ~/.config/mobile-e2e-mcp/vision.env
M2E_VISUAL_JUDGE_PROVIDER=gemini
M2E_GEMINI_API_KEY=AIza...
# M2E_GEMINI_DECISIONS_MODEL=gemini-decision-1
EOF
chmod 600 ~/.config/mobile-e2e-mcp/vision.env

# 2) Project-scoped override (optional — gitignored as .env)
mkdir -p .e2e
cat <<'EOF' > .e2e/.env
M2E_VISUAL_JUDGE_PROVIDER=gemini
GEMINI_API_KEY=AIza...
EOF
chmod 600 .e2e/.env

# 3) Zero plaintext on disk via macOS Keychain (single-run injection)
# Store once:
#   security add-generic-password -a "$USER" -s "mobile-e2e-mcp-gemini" -w "AIza..." -U
# Run E2E:
M2E_VISUAL_JUDGE_PROVIDER=gemini \
M2E_GEMINI_API_KEY="$(security find-generic-password -a "$USER" -s "mobile-e2e-mcp-gemini" -w)" \
node your-e2e-runner.mjs
```

Never commit `.env` or API keys into git or `.e2e/config.yaml`.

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

## Video & Screen-Recording Checks

`VisualJudgeService` also evaluates `.mp4` / `.mov` / `.webm` screen recordings and deliverable showcase videos using the same ADR-001 philosophy:

1. **Deterministic `ffprobe` precheck first**: validates duration, resolution, fps, file size, and audio presence (`precheck` constraints). Failing recordings short-circuit as `modeUsed: "precheck_only"` without spending VLM tokens.
2. **Dual-path VLM check (`mode: "auto" | "native" | "keyframes"`)**:
   - **Native path**: sends inline video bytes directly when the provider supports native video (e.g. `GeminiDecisionsJudgeProvider`) and the clip fits `maxNativeBytes` (default 15 MiB) / `maxNativeDurationSec` (default 30s) without sub-clip trimming.
   - **Keyframe contact-sheet path**: extracts evenly spaced keyframes via `ffmpeg` and composes one timestamped contact sheet PNG via `composeContactSheet`, so local OpenAI-compatible small VLMs (Ollama / MLX-VLM / LM Studio) and trimmed/long videos work identically.

```ts
// Screen-recording bug triage (flicker, rendering glitches, freeze, progression)
const bugTriage = await judge.triageScreenRecording({
  videoPath: "./repro.mp4",
  startSec: 2,
  endSec: 12,
  maxFrames: 9,
  precheck: { minDurationSec: 1, minFps: 15 },
});

// Showcase / promo video QA (clipped captions, dead frames, framing, transitions)
const videoQa = await judge.triageShowcaseVideo({
  videoPath: "./release-demo.mp4",
  mode: "auto",
  precheck: { minWidth: 720, minFps: 24 },
});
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
