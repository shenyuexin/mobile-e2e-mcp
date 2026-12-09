# Architecture Decision Records (ADR)

This file is the canonical index of architectural decisions for
`mobile-e2e-mcp`. Each ADR uses a fixed five-field format so future agents
and reviewers can distinguish settled decisions from open questions. When
a change revisits an architectural boundary, append or amend the relevant
ADR **in the same commit** (see the update rule in `AGENTS.md` §2).

## Active Decision Index

| ID | Status | Date | Commit | Title | Primary Anchor |
|---|---|---|---|---|---|
| ADR-001 | Accepted | 2026-04-08 | `7c38e39` | Deterministic-first execution with bounded, explicit visual fallback | `docs/architecture/04-runtime-architecture.md` |
| ADR-002 | Accepted | 2026-03-16 | `be51d9e` | Session-context downshift for MCP tools | `packages/mcp-server/src/index.ts` |
| ADR-003 | Accepted | 2026-12-09 | `0d332890424b94476f923ee054e156e4fd71cded` | Monorepo mechanical truth & vendor-neutral OSS boundaries | `scripts/validate-architecture-guardrails.ts` |
| ADR-004 | Accepted | 2026-12-09 | `af4a369f780793705e89eddb03bb28eab34f2fa1` | Three-layer surface: 69 internal tools / CLI+SDK / 6-tool `minimal` MCP gateway | `packages/contracts/src/constants/toolsets.ts` |
| ADR-005 | Accepted | 2026-12-09 | `8bd295d58c79fc02d67bd5e5444370f72d5afc54` | Downstream Glue Promotion Policy: battle-tested primitives graduate to SDK only as vendor-neutral OSS | `packages/mcp-server/src/sdk.ts` |
| ADR-006 | Accepted | 2026-12-09 | `daad3801cd0ebb65501e9fe3d86f076accd91241` | Non-silent audit observability, hotspot ceiling ≤1500L, CLI single-truth, cross-platform OCR provider | `packages/core/src/session-record-store.ts` |
| ADR-007 | Accepted | 2026-12-09 | `8a0904e86d0a24c4064b2e91fe6bc75fcfafabe8` | Self-dogfooding platform smoke (bundled CLI on simulator/emulator/macOS host) & downstream thin-adapter boundary | `.github/workflows/platform-smoke.yml` |
| ADR-008 | Accepted | 2026-12-09 | `9084c16253924628b14bdf6e8421f6801132d076` | Vision 2.0 opt-in providers: VLM judge + visual grounding behind ADR-001 boundedness, zero new MCP surface | `packages/adapter-vision/src/vision-v2/service.ts` |
| ADR-009 | Accepted | 2026-12-09 | `ef860cf7be1492e6ee63092fb5397dbf22647dc6` | Multimodal Video Judge: deterministic `ffprobe` precheck + dual-path native/keyframe judgment (`gemini-decision-1` default) | `packages/adapter-vision/src/vision-v2/video-media.ts` |
| ADR-010 | Accepted | 2026-12-09 | `879ea41495f751248311acb53b71008173d9bb41` | Control-Plane Multimodal System-1 Decision Engine (strictly optional, deterministic-first) | `packages/core/src/decision/service.ts` |

---

## ADR-001 — Deterministic-first execution with bounded, explicit visual fallback

**Context & Prior Evolution**
Early automation paths mixed stable selectors, semantic matching, and
screenshot heuristics without recording which strategy resolved a target.
That made failures unexplainable: a transport success could be reported
while the app state never changed. The runtime architecture was later
consolidated (runtime docs synthesized into `04-runtime-architecture.md`)
around an explicit resolution ladder.

**Decision**
Action resolution is deterministic-first: stable ID/resource-id/testID/
accessibility identifier, then semantic tree match, then bounded OCR, then
bounded CV/template fallback, then fail with a reason code and artifacts.
Fallback use must be explicit in the result (`resolutionStrategy`,
`fallbackUsed`, `confidence`); unbounded retries and silent downgrades are
prohibited. OCR/CV are never the default first path.

**Rejected Alternatives (DO NOT REVISIT)**
- OCR/CV-first automation as the primary path.
- Silent fallback without recording strategy/confidence in the result.
- Treating command delivery (`command sent`) as goal achievement.

**Revisit Trigger**
A deterministic path is shown to be unavailable on a platform/framework
for a whole action class (not a single app), with evidence that bounded
visual resolution is more reliable there.

**Source of Truth & Mechanical Guard**
`docs/architecture/04-runtime-architecture.md`, `AGENTS.md` §3 invariants,
and tool result contracts (`packages/contracts/tool-result.schema.json`).
Guarded by `pnpm validate:tool-output-contracts` and adapter tests that
assert `resolutionStrategy`/`fallbackUsed` semantics.

## ADR-002 — Session-context downshift for MCP tools

**Context & Prior Evolution**
Before the downshift, many tools resolved session context implicitly or
required callers to re-supply platform/device/app on every call, producing
ambiguous or stale-session behavior. The wave-based rollout
(`bb84101` "downshift remaining MCP tools to session-first context";
execution records in `be51d9e`, 2026-03-16) moved tools to session-first
context resolution with explicit mismatch errors.

**Decision**
Tools are session-first: when a `sessionId` (explicit or unambiguously
resolved) exists, platform/device/app mismatches against the active
session are hard `CONFIGURATION_ERROR`s instead of silent overrides.
Multiple ambiguous active sessions require an explicit `sessionId`.
Lifecycle tools (`start_session`/`end_session`) remain the only way to
create/close that context.

**Rejected Alternatives (DO NOT REVISIT)**
- Per-call platform/device/app overrides silently re-targeting a session.
- Implicit fan-out to an arbitrary active session when several exist.
- Stateless tool calls that bypass session lease/audit context.

**Revisit Trigger**
Measured evidence that explicit session ids measurably hurt agent success
rates despite `device_session state` introspection, with a replacement
disambiguation mechanism of equal safety.

**Source of Truth & Mechanical Guard**
`packages/mcp-server/src/index.ts` (`withSessionExecution`,
`pickImplicitSessionId`) and session tests
(`session-lease*.test.ts`, `session-persistence.test.ts`).
Commit anchor: `be51d9e`.

## ADR-003 — Monorepo mechanical truth & vendor-neutral OSS boundaries

**Context & Prior Evolution**
By late 2026 several mechanical checks had silently stopped meaning what
they claimed: Explorer's `tests/**/*.test.ts` glob never matched top-level
tests under POSIX `sh`, `validate:tool-output-contracts` missed the
`press_key` schema, the architecture guardrail reported a permanent
tool-catalog parse failure, runtime sources contained customer-specific
strings (customer app names or storage-engine brands), and the macOS isolated-data-root guard could
be bypassed through symlinks. Latent Explorer tests had rotted unrun.

**Decision**
Mechanical truth is a release requirement: test discovery must actually
run every test file, stdout of `--json` modes must stay pure JSON
(progress logs go to stderr under `quiet`), tool-output/architecture
validators must cover every registered tool/schema, runtime sources under
`packages/*/src/` must stay vendor-neutral OSS code (enforced by the
`no-app-specific-runtime-leakage` guardrail), and filesystem guards must
canonicalize through the deepest existing ancestor via `realpath` before
policy checks. Contracts types were modularized by domain with a barrel
re-export preserving all import paths.

**Rejected Alternatives (DO NOT REVISIT)**
- Keeping product/customer names or storage brands in shared runtime code.
- Lexical-only path checks for destructive filesystem operations.
- Validators that warn forever instead of being fixed or removed.
- Tool discovery globs that silently skip test files on some shells.

**Revisit Trigger**
A check is proven structurally unable to express a rule (rather than
merely noisy), in which case it is replaced by a stronger mechanical
check in the same commit — not deleted into silence.

**Source of Truth & Mechanical Guard**
Commit `0d332890424b94476f923ee054e156e4fd71cded` (M1-foundation).
Guards: `scripts/validate-architecture-guardrails.ts`,
`scripts/validate-tool-output-contracts.ts`,
`packages/adapter-maestro/src/device-runtime-macos.ts`
(`guardMacosIsolatedDataRoot` symlink test in `phase1-macos.test.ts`).

## ADR-004 — Three-layer surface: 69 internal tools / CLI+SDK / 6-tool `minimal` gateway

**Context & Prior Evolution**
The internal MCP registry grew to 69 tools (21-tool `core` preset from the
session-context downshift era). Exposing all schemas by default costs
every MCP client large `tools/list` context, while the bare
`{type:"object", additionalProperties:true}` list schemas gave clients no
validation or annotation signal. CLI commands and the TypeScript SDK
already provide zero-context programmatic surfaces, so the MCP surface
does not need to be the widest one.

**Decision**
Three layers, one guarded runtime:
1. **Internal registry (69 tools)** — unchanged canonical tools behind
   policy/session/audit composition (`runtime.invoke`).
2. **CLI + SDK (zero MCP-context)** — unified CLI commands and
   `@shenyuexin/mobile-e2e-mcp/sdk` remain the zero-schema surfaces.
3. **MCP gateway (default `minimal`, 6 tools)** — `device_session`,
   `observe_ui`, `act_ui`, `run_workflow`, `diagnose`, and
   `advanced_capability` facades dispatch through `runtime.invoke` with
   zero policy/session/audit bypass. `advanced_capability` provides
   progressive disclosure: compact 69-tool catalog `list`, per-tool
   `schema` (real JSON Schema + annotations), and policy-guarded `invoke`.
   `core` (21) and `full` (69) toolsets remain available via
   `--toolset`/`MOBILE_E2E_TOOLSET`. All tools carry real compact JSON
   Schemas (serialized `minimal` `tools/list` < 6000 bytes), policy-derived
   MCP annotations, ajv argument validation (`CONFIGURATION_ERROR`), and
   `isError` mirroring `status === "failed"`.

**Rejected Alternatives (DO NOT REVISIT)**
- Exposing all 69 schemas by default (context cost on every client).
- Gateway handlers that call adapters directly, bypassing
  policy/session/audit composition.
- A second parallel registry for gateway tools (one runtime, facades only).
- Bare `{type:"object", additionalProperties:true}` discovery schemas.

**Revisit Trigger**
Client telemetry shows the 6 facades cannot express common flows without
excessive `advanced_capability invoke` round-trips, or a facade's routing
ambiguity (e.g. tap/type target resolution) causes measured misroutes;
then adjust facade selectors — not the three-layer split itself.

**Source of Truth & Mechanical Guard**
`packages/contracts/src/constants/toolsets.ts`
(`MINIMAL_GATEWAY_TOOL_NAMES`, default `minimal`),
`packages/mcp-server/src/gateway.ts` (all dispatch via `runtime.invoke`),
`packages/mcp-server/src/tool-schemas.ts` +
`packages/mcp-server/src/schemas/` (69-tool exhaustive
`Record<MobileE2EMcpToolName, JsonSchemaObject>`).
Guards: `gateway.test.ts` (routing, disclosure, ajv, size budget),
`mcp-stdio-server.test.ts` (default minimal list, `isError`),
`pnpm validate:architecture-guardrails`.

## ADR-005 — Downstream Glue Promotion Policy (vendor-neutral SDK primitives)

**Context & Prior Evolution**
Several hardened desktop/mobile primitives were proven in downstream
consumer glue first: Geometry 2.0 audit findings (hit-target bites,
floatingchrome occlusion) covered wrapped-chip detection and
window-aware bounds on offset displays; AXPress→CGEvent tap recovery,
simulator HID quarantine crash handling, and macOS host-lock/sandbox
safety were worked out against real desktop apps. Keeping them in
downstream glue duplicates fixes per consumer and hides the
battle-tested semantics from the OSS surface this harness exists to
provide. The three-layer surface (ADR-004, commit
`af4a369f780793705e89eddb03bb28eab34f2fa1`) gives these primitives a
zero-context home: the TypeScript SDK.

**Decision**
Downstream glue promotes into this repo only as vendor-neutral OSS
primitives: (1) no app/product/customer names anywhere in
`packages/*/src/` (enforced by `no-app-specific-runtime-leakage`);
(2) deterministic-first semantics with explicit fallback metadata
(e.g. macOS `tap_element` AXPress→CGEvent fallback records
`fallbackUsed`/`fallbackStrategy`/`fallbackReason` instead of silently
swapping strategies); (3) structured failure elevation (AXe HID
quarantine becomes first-class `quarantined`/`recoveryHint` fields on
`ToolResult` and `VerifyFailurePacket`, with a single detector
`isAxeHidQuarantinedError`); (4) filesystem safety via canonicalized
paths (sandbox resolution and host lock reclaim only stale/dead-pid
locks); (5) every promotion ships unit tests and a tarball-smoke SDK
export assertion in the same commit.

**Rejected Alternatives (DO NOT REVISIT)**
- Importing downstream app-specific constants, selectors, or storage
  brands into shared runtime code.
- Silent strategy substitution (AX→CGEvent, HID retry) without
  structured result metadata.
- Copy-pasting primitives per consumer instead of promoting once.
- Detection heuristics that only exist as prose docs without a
  mechanical guard or test.

**Revisit Trigger**
A promoted primitive's contract demonstrably cannot express a downstream
need (e.g. a new platform form factor for window-aware bounds), at which
point the primitive is extended generically — still vendor-neutral —
rather than forked downstream.

**Source of Truth & Mechanical Guard**
`packages/mcp-server/src/sdk.ts` (promoted exports),
`packages/adapter-maestro/src/ui-audit-geometry.ts`
(`detectWrappedChips`, `resolveWindowAwareAuditScreenBounds`),
`packages/adapter-maestro/src/macos-host-lock.ts`,
`packages/adapter-maestro/src/device-runtime-macos.ts`
(`resolveIsolatedSandboxDir`, `collectMacosDiagnosticReports`).
Guards: `no-app-specific-runtime-leakage` in
`scripts/validate-architecture-guardrails.ts`, M3 unit tests
(`m3-platform.test.ts`, gateway/verify quarantine tests), and the SDK
export list in `scripts/release/smoke-test-mcp-tarball.mjs`.
Parent decision: ADR-004 (`af4a369f780793705e89eddb03bb28eab34f2fa1`).

## ADR-006 — Non-silent audit observability, hotspot ceiling, CLI single-truth & cross-platform OCR

**Context & Prior Evolution**
Four hygiene debts compounded: `syncSessionAuditRecord()` swallowed
governance-config and audit-write failures and returned `undefined`
silently, so audit gaps were invisible; two adapter files
(`ui-action-tools.ts` ~1781L, `device-runtime.ts` ~1729L) exceeded the
1500-line hotspot hard limit and kept growing; the standalone
`packages/cli` entrypoint drifted from the unified CLI (missing
subcommands, stale `0.0.0` version, stale `18 tools` help text); and OCR
was effectively macOS-only (`MacVisionOcrProvider` + darwin-only host
support summary), leaving Linux/Windows hosts with no honest OCR path.

**Decision**
1. **Audit sync is never silent.** `syncSessionAuditRecord` returns a
   structured outcome; failures surface as `auditSyncWarning` on every
   persist result (backward-compatible optional field) plus a structured
   `SESSION_AUDIT_SYNC_FAILED` diagnostic on stderr. The session record
   itself still persists — observability without breaking the write path.
2. **Hotspot ceiling is mechanical.** Both >1500L hotspots are split into
   cohesive modules (`ui-action-tap.ts`, `device-diagnostics-runtime.ts`)
   with facade re-exports preserving 100% of public exports and no new
   circular imports. `validate:architecture-guardrails` must report zero
   `hotspot-file-hard-limit` warnings.
3. **CLI has a single truth.** `packages/cli` covers every unified
   subcommand, reads `--version` dynamically from
   `packages/mcp-server/package.json`, and its help reflects the
   `minimal|core|full` toolsets (ADR-004).
4. **OCR is cross-platform by provider selection, not by host claim.**
   `resolveDefaultOcrProvider()` picks Apple Vision on darwin (unless
   `M2E_OCR_PROVIDER=tesseract`) and the execFile-based
   `TesseractCliOcrProvider` elsewhere; host-support summaries report
   actual provider availability (`tesseractAvailable`) instead of
   asserting darwin-only support.

**Rejected Alternatives (DO NOT REVISIT)**
- Swallowing persistence/governance errors to keep return shapes tidy.
- Letting hotspot files grow past the ceiling with warning-only waivers.
- Hardcoding CLI versions/help text that drift from the server package.
- Claiming OCR support by platform name instead of detected providers.
- Adding native npm OCR dependencies (the `tesseract` CLI via
  `execFile` is sufficient and zero-dependency).

**Revisit Trigger**
The ceiling blocks a cohesive module that cannot be split without a
circular import; the split strategy (not the ceiling) is then revisited
with an extraction plan in the same PR, per the adapter placement guide.

**Source of Truth & Mechanical Guard**
`packages/core/src/session-record-store.ts` (`auditSyncWarning` +
`SESSION_AUDIT_SYNC_FAILED` diagnostic; tests in
`packages/core/test/session-audit-sync.test.ts`),
`scripts/validate-architecture-guardrails.ts` (zero
`hotspot-file-hard-limit` requirement), `packages/cli/src/index.js`
(dynamic version; `node --test packages/cli/src/index.test.js`),
`packages/adapter-vision/src/ocr/providers/tesseract-cli-ocr-provider.ts`
and `resolveDefaultOcrProvider` in `ocr/service/ocr-service.ts`.
Parent decisions: ADR-003 (mechanical truth), ADR-004 (three-layer
surface), ADR-005 (promotion policy).

## ADR-007 — Self-dogfooding platform smoke & downstream thin-adapter boundary

**Context & Prior Evolution**
Platform Smoke CI only proved that third-party Maestro flows run on a
booted simulator/emulator; it never exercised this repo's own bundled
CLI, so packaging regressions (broken bundle, stale defaults, schema
drift) could ship green. Downstream multi-worktree E2E consumers
meanwhile kept re-implementing audit geometry, compact-node mapping,
HID-quarantine handling, and macOS host safety in bespoke glue — the
exact primitives promoted to the SDK in M3 (ADR-005).

**Decision**
1. **Platform Smoke dogfoods the bundled artifact.** The iOS simulator
   and Android emulator jobs now install/build/bundle
   `@shenyuexin/mobile-e2e-mcp` in-job and exercise the bundled
   `mobile-e2e-mcp` CLI (`doctor --json`, `audit`) against the booted
   simulator/emulator, in addition to the existing Maestro baseline.
   A new `macos-host-smoke` job bundles the CLI, runs
   `doctor --platform macos --json`, validates a macOS flow via
   `run --platform macos --dry-run`, and executes the macOS adapter and
   Explorer test suites (TCC/GUI-gated subtests skip honestly on
   runners without an authorized GUI session).
2. **Downstream boundary is thin adapters over SDK primitives.**
   Consumers should compose the SDK exports and unified MCP/CLI
   primitives (gateway facades, `advanced_capability`, audit/compact/
   quarantine/host-safety helpers) instead of forking behavior; the
   migration guide (`docs/guides/sdk-migration-and-thin-wrappers.md`)
   is the canonical mapping from bespoke wrappers to primitives.
3. **Release readiness is explicit.** This baseline is left ready for
   sign-off without a version bump, tag, or publish in the same change.

**Rejected Alternatives (DO NOT REVISIT)**
- CI that only runs upstream Maestro flows and never the bundled CLI.
- Per-consumer forks of audit/compact/quarantine/host-safety logic.
- Skipping macOS host coverage because desktop behavior is
  environment-sensitive (conditional skips must stay explicit, never
  silent green).

**Revisit Trigger**
The dogfood steps prove flaky in hosted runners despite existing
artifact/summary plumbing; then the failing boundary is narrowed to
doctor/dry-run validation only, with the reason recorded here — the
bundled-CLI dogfood principle itself is not revisited.

**Source of Truth & Mechanical Guard**
`.github/workflows/platform-smoke.yml` (three jobs, artifact uploads
preserved), `docs/guides/sdk-migration-and-thin-wrappers.md`,
`scripts/release/smoke-test-mcp-tarball.mjs` (SDK export assertions).
Parent decisions: ADR-003 (mechanical truth), ADR-004 (three-layer
surface), ADR-005 (promotion policy), ADR-006 (hotspot ceiling/CLI
single-truth).

## ADR-008 — Vision 2.0 opt-in providers (VLM judge & visual grounding)

**Context & Prior Evolution**
OCR fallback (ADR-006) covers text-region location, but two visual
problems remained bespoke per consumer: screenshot-diff triage
("is this a real regression or cosmetic noise?") and locating targets
with no stable selector, accessibility label, or OCR text. ADR-001
already bounds visual fallback to explicit, recorded, last-resort use;
M3 promoted the surrounding primitives (quarantine fields, audit
diagnostics) to the SDK. Vision 2.0 follows the same promotion path
(ADR-005) without widening the MCP surface (ADR-004).

**Decision**
Vision 2.0 ships as contracts + `adapter-vision` + SDK only — no new
MCP tools or gateway facades:
1. **Judge SPI** (`VisualJudgeProvider`): structured boolean/choice/score
   verdicts with confidence via `OpenAiCompatibleJudgeProvider` or
   `GeminiDecisionsJudgeProvider`, sharing one verdict evaluator
   (`evaluateVerdicts`) and one prompt builder.
2. **Grounding SPI** (`VisualGroundingProvider`): ranked click-point
   candidates via `OpenAiCompatibleGroundingProvider`, with explicit
   coordinate scales (`unit`/`thousand`/`pixels`/`auto`) normalized by
   `normalizeGroundingPoint` — thousand-space providers must opt in,
   never guessed from magnitude on small viewports.
3. **Strict opt-in resolution**: `resolveVisualJudgeProvider` /
   `resolveVisualGroundingProvider` return `undefined` unless env
   configuration is present (zero unexpected network requests).
4. **ADR-001 boundedness by construction**: `VisualGroundingService`
   checks `shouldUseVisualGroundingFallback` first (deterministic +
   semantic + OCR all explicitly failed, allowed action, fresh
   screenshot, no loading/transition blockers, retry budget) and
   reports `fallbackStrategy: "vlm_grounding"` explicitly.
5. **Zero new dependencies**: providers use `globalThis.fetch` and
   `node:fs/promises` only; failures are structured
   `VisionProviderError`s.

**Rejected Alternatives (DO NOT REVISIT)**
- Always-on VLM calls in the default resolution path.
- New MCP tools for judge/grounding (SDK + contracts surface instead).
- Magnitude-guessed coordinate scales in `auto` mode.
- Vendoring a native VLM/OCR npm package into `adapter-vision`.

**Revisit Trigger**
Measured evidence that judge/grounding outcomes should gate a governed
tool result (e.g. audit verdicts) — then expose them through the
existing gateway/internal tools with the same boundedness policy,
not as a parallel surface.

**Source of Truth & Mechanical Guard**
`packages/contracts/src/types/vision.ts`,
`packages/adapter-vision/src/vision-v2/` (types/policy/providers/service),
`docs/guides/vision-2-providers.md`. Guards: offline mocked-fetch tests
in `packages/adapter-vision/test/vision-v2.test.ts`, tarball-smoke SDK
export assertions, and the `minimal` tools/list size budget staying
< 6000 bytes (unchanged surface). Parent decisions: ADR-001
(bounded fallback), ADR-004 (three-layer surface), ADR-005 (promotion
policy).

## ADR-009 — Multimodal Video Judge (`ffprobe` precheck + native/keyframe dual-path)

**Context & Prior Evolution**
Visual Judge (`ADR-008`, `9084c162`) only inspected single screenshots or
screenshot diffs, leaving two high-frequency workflows unaddressed:
triaging screen recordings of temporal UI bugs (flicker, rendering
glitches, animation stutters) and verifying deliverable/showcase videos
(clipped captions, black frames, transitions). Both workflows require
reasoning over time, yet shipping a video codec library or forcing models
to guess deterministic properties (FPS, resolution, duration) would
violate zero-heavy-deps and `ADR-001`.

**Decision**
Extend `VisualJudgeService` in `adapter-vision` + SDK (keeping zero new
npm dependencies and zero new MCP surface):
1. **Deterministic precheck first (`ffprobe`)**: `probeVideoMetadata` and
   `evaluateVideoPrecheck` validate duration, resolution, FPS, size, and
   audio before any VLM call; failing prechecks short-circuit with
   `modeUsed: "precheck_only"` and `precheck:<check>` failure IDs.
2. **Dual-path VLM execution (`auto | native | keyframes`)**:
   - **Native video path** (`supportsNativeVideo`, e.g.
     `GeminiDecisionsJudgeProvider.judgeVideo`): sends raw video bytes
     when within bounded `maxNativeBytes` (15 MiB) / `maxNativeDurationSec`
     (30s) and unclipped.
   - **Keyframe contact-sheet path** (`extractVideoKeyframeContactSheet`):
     samples `[startSec, endSec]` evenly via local `ffmpeg` + Jimp
     `composeContactSheet` and feeds the timestamped contact sheet into
     `judgeScreenshot`, supporting local OpenAI-compatible VLMs (Ollama /
     MLX-VLM) and longer/trimmed clips uniformly.
3. **Domain triage presets**: `triageScreenRecording` and
   `triageShowcaseVideo` codify canonical structured checks while keeping
   custom questions open via `assertVideoChecks`.

**Rejected Alternatives (DO NOT REVISIT)**
- Using VLMs to estimate FPS, resolution, duration, or byte size instead
  of `ffprobe`.
- Passing multi-minute videos verbatim as inline base64 payloads without
  size/duration caps.
- Adding `fluent-ffmpeg`, `@ffmpeg/ffmpeg`, or video wasm packages as
  npm dependencies.

**Revisit Trigger**
A local provider standardizes direct multi-frame image arrays with
strictly better accuracy/cost than contact sheets, or CI/consumer
workflows require a dedicated `diagnose` MCP video mode — then adjust the
internal carrier or expose via existing gateway dispatch without dropping
the `ffprobe` precheck gate.

**Source of Truth & Mechanical Guard**
`packages/contracts/src/types/vision.ts` (`VideoJudge*`,
`VideoPrecheck*`), `packages/adapter-vision/src/vision-v2/video-media.ts`,
and `packages/adapter-vision/src/vision-v2/service.ts` (`assertVideoChecks`).
Guards: `packages/adapter-vision/test/vision-v2-video.test.ts` (offline
mocked + real `ffmpeg`/`ffprobe` synthetic test) and tarball-smoke SDK
export checks in `scripts/release/smoke-test-mcp-tarball.mjs`. Parent
decisions: ADR-001 (deterministic-first), ADR-008 (Vision 2.0 SPI).

## ADR-010 — Control-Plane Multimodal System-1 Decision Engine (Strictly Optional, Deterministic-First)

**Context & Prior Evolution**
`GeminiDecisionsJudgeProvider` (`ADR-008`/`ADR-009`) introduced native
`gemini-decision-1` support inside `packages/adapter-vision`, treating it
strictly as a screenshot/video judge. However, `gemini-decision-1` is a
general multimodal System-1 Decision Engine (`POST /v1beta/decisions`,
up to 262k mixed `text`/`image`/`video` tokens and up to 1,000 parallel
typed `noul`/`choice`/`score` questions in a single 0-output-token pass
with calibrated probabilities). High-leverage control-plane tasks in `core`,
`adapter-maestro` (failure/flake triage, interruption classification), and
`explorer` (heuristic page fallback, single-pass batch element risk/priority
scoring) could not reuse the engine cleanly from inside `adapter-vision`.

**Decision**
Promote the generic `DecisionEngineProvider` SPI to `packages/core` and
wire it into runtime harnesses behind strict opt-in + deterministic-first
gates:
1. **Control-plane SPI (`packages/core/src/decision/`)**:
   `DecisionEngineProvider`, `GeminiDecisionEngine` (native
   `gemini-decision-1` `/v1beta/decisions` default with explicit
   `:generateContent` override), `OpenAiCompatibleDecisionEngine`,
   isolated in-memory `loadDecisionEnv` (no `process.env` mutation; shares
   `vision.env` / `decision.env` / `.e2e/.env`), and non-throwing
   `DecisionService.tryDecide`.
2. **Vision 2.0 facade compatibility**: Refactor `adapter-vision`'s
   `GeminiDecisionsJudgeProvider`, `OpenAiCompatibleJudgeProvider`, and
   `env-loader.ts` to delegate to `@mobile-e2e-mcp/core`, preserving all
   `VisionProviderError` error semantics and public Vision exports, plus
   `createVisualJudgeFromDecisionEngine`.
3. **100% Zero-Decision Operability & Opt-In Advisors**:
   Runtime hooks in `adapter-maestro` (`adviseInterruptionClassificationWithDecision`,
   `adviseFailureAttributionWithDecision`) and `explorer`
   (`adviseExplorerPageWithDecision`, `adviseExplorerElementsWithDecision`)
   MUST stay inactive unless explicitly opted into (`useDecisionAdvisory: true`,
   `config.decision.enabled: true`, or injected `decisionEngine`), NEVER
   auto-trigger solely from local `.env` files, short-circuit when
   deterministic confidence is already sufficient, never throw on errors,
   and gate advisory mutations behind calibrated confidence thresholds
   (`DecisionAdvisoryMetadata`).

**Rejected Alternatives (DO NOT REVISIT)**
- Keeping Decision API coupling confined inside `adapter-vision`.
- Automatically calling Decision APIs at runtime whenever `vision.env`
  exists on disk without explicit opt-in flags.
- Using Decision verdicts to perform raw coordinate grounding/tapping
  (`VisualGroundingProvider` remains separate) or to replace deterministic
  `ffprobe` / AX tree checks.
- Exposing new top-level MCP tools for Decision (minimal gateway remains
  6 tools under `< 6000` bytes per ADR-004).

**Revisit Trigger**
Measured evidence in Explorer or CI triage workflows that Decision
advisory should surface directly as an MCP-level option on `diagnose` or
`explore`, or when local System-1 classification heads standardize an
OpenAI-compatible `/decisions` batch protocol.

**Source of Truth & Mechanical Guard**
`packages/contracts/src/types/decision.ts`,
`packages/core/src/decision/*`,
`packages/adapter-maestro/src/interruption-decision-advisor.ts`,
`packages/adapter-maestro/src/failure-decision-advisor.ts`,
`packages/explorer/src/decision-advisor.ts`,
`docs/guides/decision-engine.md`.
Guards: offline mocked unit tests in `packages/core/test/decision-engine.test.ts`,
`packages/adapter-maestro/test/decision-advisors.test.ts`, and
`packages/explorer/tests/decision-advisor.test.ts`, plus
`validate:tool-output-contracts`, `validate:architecture-guardrails`, and
`scripts/release/smoke-test-mcp-tarball.mjs` SDK export assertions. Parent
decisions: ADR-001 (deterministic-first), ADR-004 (three-layer surface),
ADR-008 (Vision 2.0 SPI), ADR-009 (Multimodal Video Judge).
