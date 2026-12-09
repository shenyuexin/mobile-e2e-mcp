# Mobile E2E MCP

[![npm version](https://img.shields.io/npm/v/%40shenyuexin%2Fmobile-e2e-mcp)](https://www.npmjs.com/package/@shenyuexin/mobile-e2e-mcp)
[![CI (build + typecheck + unit + smoke)](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/ci.yml)
[![Platform Smoke (iOS sim + Android emulator)](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/platform-smoke.yml/badge.svg?branch=main)](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/platform-smoke.yml)
[![Real Device Acceptance (self-hosted)](https://img.shields.io/badge/Real%20Device%20Acceptance-self--hosted%20manual-0A66C2)](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/real-device-acceptance.yml)

English | [简体中文](README.zh-CN.md)

> AI-safe mobile device control via MCP: a policy-guarded, session-oriented mobile automation harness for AI agents, with deterministic-first Android/iOS execution, bounded visual fallback, and evidence-rich outcomes.

This repository is a pnpm monorepo that combines MCP tooling, adapter execution, and architecture docs for AI agents that need to inspect, act on, and debug mobile apps without turning raw device commands into ungoverned side effects.

## Quick Start

```json
{
  "mcpServers": {
    "mobile-e2e-mcp": {
      "command": "npx",
      "args": ["-y", "@shenyuexin/mobile-e2e-mcp@latest"]
    }
  }
}
```

By default, the MCP stdio server exposes the **`minimal` gateway toolset (6 facade tools: `device_session`, `observe_ui`, `act_ui`, `run_workflow`, `diagnose`, `advanced_capability`)** — the lowest-context surface, with all **69 internal MCP tools** reachable via progressive disclosure (`advanced_capability` list/schema/invoke, still policy/session/audit-guarded). Use `--toolset core` for the 21 high-frequency tools, or `--toolset full` (or `MOBILE_E2E_TOOLSET=full`) for all 69 tools directly:

```json
{
  "mcpServers": {
    "mobile-e2e-mcp": {
      "command": "npx",
      "args": ["-y", "@shenyuexin/mobile-e2e-mcp@latest", "--toolset", "full"]
    }
  }
}
```

### Platform support

- **macOS (`native_macos`, Phase 0–4, CONDITIONAL)**: native AXUIElement/CGEvent actions, window-scoped `screencapture`, declarative desktop flows, `.mov` recording, and `press_key`. Requires a Darwin host with an active GUI session and TCC Accessibility / Screen Recording permission for the host terminal or Node process. `doctor --platform macos` scopes checks to the desktop host and TCC trust; `explore --platform macos` and `verify --platform macos --explore` run bounded, window-scoped traversal that strips menu bar nodes and skips window controls. `reset_app_state` requires an explicit `isolatedDataRoot` sandbox; `macos-e2e-readiness` skill covers host, window, and sandbox contracts. Live real-window verification (flow, polyline ink gesture, menu bar tap, recording, audit, capture, verify) passes with 0 TCC skips on an authorized host. Compiled helper source is bundled as `bundle/macos-ax-helper/main.swift` and cached outside external workspaces.
- Android and iOS remain the fully supported mobile platforms.

### Unified CLI Commands

The single package entrypoint supports both MCP stdio serving and local CLI workflows (`stdio`, `doctor`, `init`, `explore`, `run`, `capture`, `audit`, `diff`, `verify`, `prune`, `setup-agent`) as well as an in-process TypeScript SDK (`@shenyuexin/mobile-e2e-mcp/sdk`):

```bash
# Check Android/iOS host tools and connected devices (optional --fix-keyboard promotions)
npx -y @shenyuexin/mobile-e2e-mcp@latest doctor

# Auto-detect Android / iOS / RN / Expo / Flutter and scaffold a starter smoke flow
npx -y @shenyuexin/mobile-e2e-mcp@latest init --no-prompt --with-smoke-flow

# One-command MCP + workflow setup for an AI client (claude|cursor|opencode|codex)
npx -y @shenyuexin/mobile-e2e-mcp@latest setup-agent --target claude --toolset core

# Directed UI capture (screenshots, UI trees, ax-audit.json, visual-proof.md) with appearance/status-bar restoration
npx -y @shenyuexin/mobile-e2e-mcp@latest capture --platform ios --device-family ipad --appearance dark --showcase-status-bar --lock-simulator --steps "tap:btn.open,capture:home"

# Run a deterministic flow or a sorted directory of flows inside a governed session
npx -y @shenyuexin/mobile-e2e-mcp@latest run flows/smoke.yaml --dry-run
npx -y @shenyuexin/mobile-e2e-mcp@latest run flows/ --output artifacts/run --record-on-failure --suggest-heal

# Governed UI-surface audit with baseline ratcheting and metadata guards; gate a PR on regressions
npx -y @shenyuexin/mobile-e2e-mcp@latest audit \
  --baseline-path .e2e/ui-baseline.json --fail-on-regression

# Diff two Explorer, capture, or matrix runs (or package screenshots/videos via `diff export`)
npx -y @shenyuexin/mobile-e2e-mcp@latest diff ./explore-report/base ./explore-report/head \
  --markdown diff.md --html diff.html --fail-on-regression
npx -y @shenyuexin/mobile-e2e-mcp@latest diff export ./run1 ./run2 --out ./media-bundle --flat

# Project-level acceptance suite: flows + UI audit + bounded Explorer + phased probes + unified HTML/MD/JSON report
npx -y @shenyuexin/mobile-e2e-mcp@latest verify --fail-on-regression --lock-simulator --allocate-debug-port

# Prune stale run artifacts while preserving latest N runs and baseline files
npx -y @shenyuexin/mobile-e2e-mcp@latest prune --keep-last 10 --max-age-days 14 --dry-run
```

`verify` orchestrates configured/passed Maestro flows (files or directories), `audit_ui_surface`, bounded `explore`, and optional `--probe-config` (phased `preflight`/`verify`/`teardown`, loopback/LAN proxy bypass, `${debugPort}` templates, dual-bound `max_of` perf ratchets + atomic `e2e-perf-baseline/v1` persistence, `--allocate-debug-port`, `--probe-var`, `--lock-simulator`, `--device-family`/`--slot-prefix` idle simulator allocation, `--clean-sandbox-path`, `--shared-artifacts`) / `--target` / `--matrix-config` HTTP telemetry & multi-device gates into `<output>/summary.json`, `report.md`, self-contained `report.html`, and `<output>/failure-packet.json` on failure with git provenance (linking per-flow failure videos and nested Explorer reports; under `--dry-run`, live recording, Explorer, and live HTTP probes are skipped). `capture` wraps UI environment toggling (`--appearance`, `--showcase-status-bar`, `--ensure-english-keyboard`), optional `--lock-simulator` / `--device-family` / `--slot-prefix` / `--clean-sandbox-path` / `--shared-artifacts`, step DSL / `--recipe`, and proxy-bypassed `httpPost` with guaranteed cleanup on exit. `audit` wraps `audit_ui_surface` in `start_session` → `audit_ui_surface` → `end_session`, inherits defaults from `.e2e/config.yaml` (including an `audit:` section), records baseline metadata (`--device-name`, `--appearance`, `--ignore-baseline-mismatch`), and exits non-zero on a detected regression when `--fail-on-regression` is set. `diff` auto-detects `explorer`, `visual`, and `matrix` directories, computes dual-layer AX + status-bar-masked pixel diffs (`--mode`, `--only-changed`, `--diff-dir`, `--strip-dir`, optional ffmpeg `--wipe-video`/`--wipe-dir`/`--wipe-duration`/`--hold-duration` MP4 clips + reel) with interactive Curtain Wipe / Blink / Wipe Video HTML controls, supports `diff export <runDir...> --out <dir> [--flat]` for `manifest.json` media bundling, and exits non-zero when `--fail-on-regression` triggers. `explore --redact` (`--redact-pattern`) scrubs emails, tokens/JWTs, UUIDs/UDIDs, local paths, phones, and IPs across Explorer report artifacts. `prune` inventories runs (`--list`, `--warn-over-mb`), freezes verified baselines (`--freeze --version`), and reclaims old run directories safely (`--artifacts-dir`, `--keep-last`, `--max-age-days`, `--shared-artifacts`, `--dry-run`, `--json`), while `inspect_ui` also supports token-efficient `compact` / `interactiveOnly` / `idPrefix` / `maxNodes` filtering. Programmatic callers can import `createMobileE2EClient`, `waitForVisible`/`waitForGone`, `pollUntil`/`tapUntil`, `withSimulatorLock`, `selectUnlockedIosSimulator`, `resolveWorktreeSimulatorSlot`, `removeIosAppSandboxPath`, `withIosSimulatorUiEnvironment`, `compareImagesWithMask`, `allocateFreeLocalPort`, `evaluatePerfRatchet`/`buildPerfBaselineDocument`, `exportMediaBundle`/`generateWipeComparisonVideo`, `collectGitProvenance`, `freezeReleaseBaseline`, `detectWrappedChips`, `resolveWindowAwareAuditScreenBounds`, `isAxeHidQuarantinedError`, `resolveIsolatedSandboxDir`, `inspectMacHostLock`/`acquireMacHostLock`/`releaseMacHostLock`/`withMacHostLock`, and `collectMacosDiagnosticReports` from `@shenyuexin/mobile-e2e-mcp/sdk` (see [SDK migration & thin wrappers](docs/guides/sdk-migration-and-thin-wrappers.md)).

`run` accepts either a single YAML file or a directory of YAML flows (executed in sorted order, with optional `--fail-fast` and `--output <dir>` to write `summary.json`), rejecting unknown options with exit code `2`. `run --record-on-failure` starts `record_screen` before `run_flow` and stops it in a `finally` block: the video is discarded on pass and preserved on failure (reported as a path in text and `--json`). Live recording is skipped under `--dry-run`. `run --suggest-heal` combines `explain_last_failure`, `suggest_known_remediation`, and read-only `inspect_ui` into a structured proposal plus a unified diff snippet on failure — it is strictly proposal-only and never edits flow YAML files.

`init` auto-detects Android, iOS, React Native / Expo and Flutter projects and prefills `platform`, `appId`, `runnerProfile`, and an informational `buildCommand`; `--with-smoke-flow` scaffolds `.e2e/flows/smoke.yaml` with a launch step and explicit settle delay. Explicit flags always win over detection. `setup-agent` idempotently merges the `@shenyuexin/mobile-e2e-mcp@latest` MCP entry and concise workflow guidance into the target client's config, preserving unrelated MCP servers. `doctor` parses `axe --version` and warns with a copy-pasteable `brew upgrade cameroncooke/axe/axe` when AXe is older than v2.2.0 (required by `perform_gesture` and `axe serve`). None of these commands add MCP tools — the registry stays at 69 internal tools / 21 core tools / 6 minimal gateway tools. `init` also detects native macOS Xcode targets and SwiftPM AppKit/SwiftUI packages as `macos` / `native_macos`.

### Wave 1–3 capability notes

- **Vision 2.0 (opt-in, SDK-level)**: `VisualJudgeService` (Gemini Decisions / OpenAI-compatible VLM verdicts) and `VisualGroundingService` (local UI-TARS/Qwen2.5-VL-style grounding) behind ADR-001 boundedness — explicit failed-stage gates, structured `VisionProviderError`s, zero new MCP tools or npm deps. See [Vision 2.0 providers](docs/guides/vision-2-providers.md).
- **Multimodal Video Judge (M7, opt-in, SDK-level)**: deterministic `ffprobe` precheck (`probeVideoMetadata`, `evaluateVideoPrecheck`) + dual-path native video / `ffmpeg` keyframe contact-sheet triage (`triageScreenRecording`, `triageShowcaseVideo`, `assertVideoChecks`), defaulting to `gemini-decision-1`.
- **Control-Plane Multimodal Decision Engine (M8, strictly opt-in, ADR-010)**: `DecisionService` (`GeminiDecisionEngine` via `/v1beta/decisions` with 0 output tokens and optional `:generateContent` fallback, plus `OpenAiCompatibleDecisionEngine`), isolated in-memory `.env` loader (`loadDecisionEnv`, reading `<cwd>/.e2e/.env` and `~/.config/mobile-e2e-mcp/{decision,vision}.env` without mutating `process.env`), and strictly opt-in deterministic-first runtime advisors (`adviseInterruptionClassificationWithDecision`, `adviseFailureAttributionWithDecision`, `adviseExplorerPageWithDecision`, `adviseExplorerElementsWithDecision`) with **100% zero-decision offline operability** by default. See [Control-plane Decision Engine](docs/guides/decision-engine.md).

- `audit_ui_surface` Geometry 2.0 adds hit-target bite, floating-chrome occlusion, containment, and text-truncation findings.
- `verify` adds `--journeys` / `--journey-suite` (programmatic journeys), `--concurrency` / `--claim-ceiling` (bounded concurrent device matrix), and `--plan-from-diff` (changed-file impact map).
- `capture --emit-contact-sheet [path]` builds a 2x contact sheet with status borders; `capture --state-stub <json>` seeds app-group/shared-container fixtures before launch.
- `doctor --check-selectors --app-source <dir>` audits flow selectors against static app source.
- `explore` adds `--seed-flow`, `--seed-url`, repeatable `--seed-tap-id`, `--scope-container-id`, and `--scope-bounds <x,y,w,h>` so runs start from a seeded subtree and never tap outside the scope.
- `perform_gesture` on iOS physical devices uses WDA W3C Pointer Actions for `draw` / `drag` / `pinch` / `double_tap` / `two_finger_tap`, including `segmentDurationsMs` and `coordinateOrigin`.
- `@shenyuexin/mobile-e2e-mcp/sdk` re-exports these programmatic helpers (geometry, vision, watchdog/journey/matrix, artifact/selector/diff staging, and iOS extension environment). Tool count is unchanged.

## Explorer: Primary Product Surface

Explorer is the main outward-facing product capability of this repository—a DFS-based automatic page traversal engine built into the MCP server. Rather than being a standalone crawler bolted onto the side, it exercises the same core capabilities a mobile AI agent needs in practice: device discovery, auditable sessions, UI inspection, bounded UI actions, rule-based risk gates, interruption/recovery handling, and structured evidence.

Use Explorer to answer product questions such as:

- Which screens are reachable from this app entry point?
- Which flows are blocked by policy, external-app boundaries, risk gates, or repeated failures?
- What changed between two exploration runs?
- Which discovered paths should be promoted into deterministic replay or PR review evidence?

```bash
npx -y @shenyuexin/mobile-e2e-mcp@latest explore \
  --app-id com.example.app \
  --platform android \
  --output ./explore-report \
  --export-flows ./flows/generated
```

Key features:

- **DFS-based traversal**: systematically explores reachable screens from a starting point
- **State graph tracking**: records visited states and detects cycles to avoid infinite loops
- **Circuit breaker**: stops when exploration hits diminishing returns or configured limits
- **Rule-based gating**: respects skip-page, skip-element, sampling, and risk-gating rules
- **Interruption-aware evidence**: records blocked, interrupted, skipped, and failed traversal decisions with explicit reasons
- **Experimental horizontal fallback**: after vertical segments are exhausted, Explorer can probe horizontally scrollable content with bounded page-identity checks
- **iOS/iPad hardening & project config**: SplitView/Popover presentation scoping, foreground pre-flight guard against SpringBoard/Dock/Spotlight drift, repeatable `--launch-env KEY=VALUE` injection, `.e2e/config.yaml` auto-loading, and read-only `--no-prompt --config` protection
- **Deterministic flow export**: `--export-flows <dir>` turns the deepest reachable, non-failed, non-blocked paths into Maestro-compatible YAML smoke flows with explicit settle delays

### Output

Explorer writes a single canonical run under `<output>/<runId>/` per execution (supporting `--run-id <id>` and `--json`) plus `<output>/latest.json` and `<output>/index.json`:

| File | Description |
|------|-------------|
| `tree.txt` | ASCII tree of all discovered pages and navigation paths |
| `report.md` | Human-readable coverage report with module breakdown |
| `report.html` | Self-contained single-file HTML report (inline CSS/JS, no CDN dependencies) |
| `failure-review.md` | Human-readable failure triage with grouped patterns and suggested next actions |
| `failure-review.json` | Machine-consumable failure triage summary |
| `summary.json` | Machine-consumable metrics and page metadata |
| `config.json` | Runtime configuration and rule settings used for the run |
| `../latest.json` | Pointer to the most recent run's `report.html` and `summary.json` |

Example output from a real run against iOS Settings (181 pages, max depth 5):

- [`tree.txt`](docs/showcase/explorer/tree.txt) — full page hierarchy
- [`report.md`](docs/showcase/explorer/report.md) — module breakdown and paths
- [`summary.json`](docs/showcase/explorer/summary.json) — metrics and metadata

Local real-device runs are written under `output/evidence/explorer/`. Architecture and rule configuration references:

- [Explorer hybrid traversal design](docs/architecture/explorer-hybrid-traversal-ascii.md)
- [Explorer rule registry](docs/engineering/explorer-rule-registry.zh-CN.md)

## Core Wedge: Governed Agent Control

The strongest use case for this project is not "replace every mobile E2E framework." It is: give an AI agent a safer control plane for mobile devices.

Compared with a thin `adb` or platform-command wrapper, this harness adds:

- **Policy boundaries**: actions are checked against policy profiles before execution.
- **Auditable sessions**: actions run inside session, lease, audit, and evidence context.
- **Capability disclosure**: agents can query supported platforms and boundaries before acting.
- **Structured outcomes**: failures, denials, and evidence are machine-consumable instead of log-only.

Reproduce the dry-run proof:

```bash
pnpm run proof:governed-agent-mobile-control
```

The proof writes a timestamped bundle under `output/showcase/governed-agent-mobile-control/<run-id>/` and verifies that a read-only session blocks an interactive action with structured `POLICY_DENIED`. See [Governed Agent Mobile Control Proof](docs/showcase/governed-agent-mobile-control.md).

## Positioning: AI Mobile E2E Harness

This repository combines **executable implementation** (MCP server, adapters, contracts, core orchestration) with an **architecture and delivery knowledge base** (design principles, capability model, phased rollout docs). It is designed as an **Explorer-led, governed mobile control layer for AI agents**—a policy-aware, session-oriented, deterministic-first harness rather than a thin single-framework test runner.

Why teams use this harness:

- **Deterministic-first**: stable selectors and structured retries before bounded OCR/CV fallback
- **Failure-intelligence**: reason codes, evidence artifacts, candidate root causes, and remediation hints
- **Governance-aware**: policy profiles, auditable sessions, and controlled tool surfaces
- **Evidence-first**: real-device Explorer/probe artifacts alongside historical video demos and CI-validated smoke bundles

## Capability Showcase

### Quick GIF Preview

| Happy path GIF | Interruption recovery GIF |
|---|---|
| ![Happy path preview](docs/showcase/assets/happy-preview.gif) | ![Interruption recovery preview](docs/showcase/assets/interruption-preview.gif) |

Start here for runnable demos, real-device verification, and tracked CI proof:

- **Real-device videos & Explorer/probe evidence**:
  - Historical recordings: [`m2e-happy-path-scroll-pause-40s.mp4`](docs/showcase/videos/m2e-happy-path-scroll-pause-40s.mp4), [`m2e-interruption-home-recovery-35s.mp4`](docs/showcase/videos/m2e-interruption-home-recovery-35s.mp4)
  - Android Explorer evidence (45 pages, max depth 4, 0 failures): `docs/showcase/evidence/android-explorer-full-2026-04-28T03-38-20/` (`pnpm run validate:explorer-android-evidence -- --min-pages 45 --min-depth 4`)
  - Device probe entrypoints: `pnpm run validate:android-tool-probe` (latest Vivo V2405A run: 20/23 success, 0 partial, 3 expected diagnostic failures) and `pnpm run validate:ios-tool-probe`
- **Governed-control & mobile-change proofs**:
  - `pnpm run quickstart:governed-control` (first-run readiness guide)
  - `pnpm run proof:governed-agent-mobile-control` / `pnpm run proof:governed-policy-escalation`
  - `pnpm run verify:mobile-change` (one-command mobile change verification; use `-- --live --contract=configs/readiness/mobile-change.android.json` for contract-backed live mode)
  - `pnpm run verify:react-native-change` (experimental RN lane with readiness + evidence-pack orchestration; blocked output is not live success evidence until a connected device, Metro/debug target, and intake pass)
- **Drop-in CI gate & real-app showcase**:
  - [Reusable GitHub Action](.github/actions/mobile-e2e-gate/action.yml) — `audit` / `explore` / `run` / `diff` gate with `actions/upload-artifact@v4` and optional `gh pr comment`; inputs reach shell steps only via `env:` variables
  - [Real Open-Source App Killer Demo](docs/showcase/killer-demo-real-app.md) — two 60s workflows on Wikipedia/Mastodon, explicitly labeled `reproducible-demo` (a template, not live-device proof)
- **Full evidence index & AI agent guides**:
  - [Showcase & Evidence Index](docs/showcase/README.md) — complete catalog of `generate:*` / `validate:*` commands, failure-memory/handoff packets, and tracked evidence reports
  - [CI Evidence and Boundary Guide](docs/showcase/ci-evidence.md), [CI runs](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/ci.yml), [Platform Smoke](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/platform-smoke.yml), [Real-Device Acceptance](https://github.com/shenyuexin/mobile-e2e-mcp/actions/workflows/real-device-acceptance.yml)
  - Guides: [AI Agent Invocation (zh-CN)](docs/guides/ai-agent-invocation.zh-CN.md), [Golden Path](docs/guides/golden-path.md), [Flow Generation](docs/guides/flow-generation.md)

## FAQ

### What is a mobile E2E harness for AI agents?

It is an execution layer that lets AI agents run mobile test actions safely and reproducibly. This harness adds session control, policy boundaries, deterministic action routing, and structured evidence beyond basic command execution.

### Can this harness run on real Android devices?

Yes. Current real-device evidence is centered on Explorer/probe artifacts, with historical showcase scripts under `scripts/legacy/dev/*` and recordings under `docs/showcase/*`. The latest Android Vivo probe verified the core Settings UI action path and `resume_interrupted_action` with `native_android`; a few diagnostic/negative-path checks remain intentionally non-green unless their prerequisites, such as Metro, are present.

### How does interruption recovery work in this harness?

It detects interruption signals, classifies likely interruption type, and applies bounded recovery actions (for example `recover_to_known_state`) before continuing the flow.

### Is this a replacement for Appium or Maestro?

Not necessarily. It is better understood as an orchestration harness that can coexist with existing execution ecosystems while adding AI-oriented governance and diagnostics.

### Which scenarios are the best fit?

AI agents that need safe mobile device access, release-gate mobile regression, flaky-flow triage, AI-driven exploratory checks, and real-device CI workflows that require auditable, evidence-rich outcomes.

### What is the Explorer and when should I use it?

Explorer automatically traverses your app's screens without predefined flows. Use it when you need broad coverage discovery, want to map an unfamiliar app's navigation structure, or need to identify all reachable screens before writing targeted test flows. It is available via the `explore` CLI command.

Android physical-device Explorer evidence is tracked under `docs/showcase/evidence/android-explorer-full-2026-04-28T03-38-20/`: a full Settings traversal completed in 33m 50s with 45 pages, max depth 4, and 0 failures.

Validate that evidence offline with `pnpm run validate:explorer-android-evidence -- --min-pages 45 --min-depth 4`.

## Appium / Maestro vs This Harness

| Dimension | Appium / Maestro | Mobile E2E MCP Harness |
|---|---|---|
| Core role | Automation framework / flow runner | AI-facing orchestration harness |
| Execution strategy | Action execution centric | Deterministic-first + policy/session governance |
| Failure handling | Assertion/command failure outputs | Structured diagnostics + ranked causes + remediation hints |
| AI integration | Possible but not primary abstraction | Primary design target (tools for AI agents) |
| Evidence model | Varies by setup | Built-in evidence-first action outcomes |
| Helper app dependency | Required for iOS/Android replay | Android: owned-adb primary (no helper app needed for common commands); iOS simulator: axe CLI; iOS physical: WDA (one-time setup, see [External Tools Guide](docs/guides/external-tools.md)) |

## Official AI Mobile Tools vs This Harness

Android CLI/Journeys, Android Studio Journeys, and the Dart/Flutter MCP server are complementary upstream tools, not replacements for this harness. Treat them as source-native journey execution, authoring, or framework-context providers; feed their outputs into mobile-e2e evidence intake only when proof boundaries are explicit.

The machine-readable bridge contract is generated by:

```bash
pnpm run validate:official-tool-bridge
```

See `docs/showcase/evidence/official-tool-bridge/bridge.md` for the current relationship matrix.

## How It Works (End-to-End)

Typical runtime path:

1. Agent/client invokes an MCP tool via stdio or dev CLI.
2. MCP server validates input and applies policy checks.
3. Session context is resolved (or created), with lease/scheduling guardrails.
4. Adapter router selects deterministic execution path first.
5. Action executes and returns a structured result envelope.
6. Artifacts/evidence (screens, logs, summaries) are attached for audit/debug.
7. If deterministic resolution fails and policy allows it, bounded OCR/CV fallback is attempted.

This is why the project emphasizes **session + policy + evidence**, not only UI actions.

## High-Level Architecture

Reference split:

- **Control plane**: tool contracts, policy checks, session orchestration, audit/evidence indexing
- **Execution plane**: platform actions, UI resolution, retries, interruption handling, visual fallback

Architecture references:

- [System architecture & contracts (01)](docs/architecture/01-system-architecture.md)
- [Platform adapters & framework profiles (02)](docs/architecture/02-platform-adapters.md)
- [Architecture index (EN)](docs/architecture/README.md) | [Architecture index (zh-CN)](docs/architecture/README.zh-CN.md)

Source-of-truth note:

- Architecture docs describe both current baseline and target-state design.
- If a doc statement conflicts with strict validation behavior, prefer `packages/contracts/*.schema.json` and `configs/policies/*.yaml` for current enforced behavior.

## Capability Map (Current Scope)

- **Environment & device control** — discovery, lease/isolation, environment shaping
- **App lifecycle** — install/launch/terminate/reset/deep-link entry
- **Perception & interaction** — inspect/query UI, tap/type/wait, flow execution
- **Diagnostics & evidence** — logs, crash signals, performance, screenshot/timeline artifacts
- **Reliability & remediation** — reason-coded failures, bounded retries, remediation helpers

Tool registry/signature dispatch live in `packages/mcp-server/src/server.ts`, while descriptor metadata and wrapper composition live in `packages/mcp-server/src/index.ts`.

## Complete MCP Tool Catalog (Current)

The server exposes the **6-tool `minimal` gateway by default** (all 69 internal tools reachable via `advanced_capability` progressive disclosure), **21 `core` tools with `--toolset core`**, and **69 tools with `--toolset full`** (via `--toolset full` or `MOBILE_E2E_TOOLSET=full`). Every tool advertises a real JSON Schema and policy-derived MCP annotations (`readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint`); call errors set `isError` from the structured `status`. OCR fallback is cross-platform: Apple Vision on macOS or the Tesseract CLI provider elsewhere (or via `M2E_OCR_PROVIDER=tesseract`), selected by `resolveDefaultOcrProvider()`.

<details>
<summary>View all 69 MCP tools (9 categories)</summary>

### 1) Session & lifecycle

`start_session`, `request_manual_handoff`, `end_session`, `run_flow`, `reset_app_state`

### 2) Task orchestration & flow capture

`execute_intent`, `complete_task`, `start_record_session`, `get_record_session_status`, `end_record_session`, `cancel_record_session`, `export_session_flow`, `record_task_flow`, `validate_flow`

### 3) Device & app control

`list_devices`, `install_app`, `launch_app` (supports iOS Simulator `launchEnv`, `launchArgs`, and `terminateRunning`), `terminate_app`, `describe_capabilities`, `doctor`

### 4) UI perception, targeting, and interaction

`inspect_ui`, `query_ui`, `resolve_ui_target`, `audit_ui_surface` (with optional baseline ratchet diffing via `baselinePath` / `baselineMode`), `scroll_only`, `perform_gesture` (iOS simulator full via AXe v2.2+ `draw` / `drag` / `pinch` / `double_tap` / `two_finger_tap` and coalesced `sequence` via single-session `axe batch`; Android partial via `adb` `drag` / 2-point `draw` / `double_tap` / sequence of supported steps; iOS physical devices via WDA W3C Pointer Actions for `draw` / `drag` / `pinch` / `double_tap` / `two_finger_tap` with `segmentDurationsMs` and `coordinateOrigin`), `scroll_and_resolve_ui_target`, `wait_for_ui`, `wait_for_ui_stable`, `tap`, `tap_element`, `scroll_and_tap_element`, `type_text`, `type_into_element`, `navigate_back` (iOS simulator AXe read/capture commands `describe-ui`, `displays`, `screenshot`, and `ping` reuse a per-UDID persistent `axe serve` transport pool with idle shutdown and `M2E_DISABLE_AXE_SERVE=1` opt-out; HID input commands remain one-shot to avoid `dtuhidd` virtual HID service accumulation)

### 5) Evidence, observability, and diagnostics

`take_screenshot`, `record_screen` (fixed-duration or non-blocking `start`/`stop` with `discardOnStop` and 180s cap; iOS simulator via `axe record-video` with `simctl` fallback, Android via `adb shell screenrecord`, iOS physical device returns `UNSUPPORTED_OPERATION`), `get_logs`, `get_crash_signals`, `collect_diagnostics`, `collect_debug_evidence`, `get_screen_summary`, `get_session_state`, `get_page_context`, `capture_js_console_logs`, `capture_js_network_events`, `list_js_debug_targets`, `capture_element_screenshot`, `compare_visual_baseline`

### 6) Interruption handling

`detect_interruption`, `classify_interruption`, `resolve_interruption`, `resume_interrupted_action`

### 7) Failure analysis, recovery, and remediation

`perform_action_with_evidence`, `get_action_outcome`, `explain_last_failure`, `rank_failure_candidates`, `find_similar_failures`, `compare_against_baseline`, `recover_to_known_state`, `replay_last_stable_path`, `suggest_known_remediation`, `replay_checkpoint_chain`

### 8) Performance profiling

`measure_android_performance`, `measure_ios_performance`

### 9) Network diagnostics

`probe_network_readiness`, `diagnose_network_failure`, `inspect_network_policy`

`probe_network_readiness` checks runtime connectivity, DNS, latency, and optional backend reachability. `diagnose_network_failure` starts from an observed failed request and attributes likely Android cleartext or iOS ATS release-policy blockers. `inspect_network_policy` remains the lower-level static checker for plain HTTP endpoints using decoded manifest, network-security-config, Info.plist, or readable APK/IPA ZIP artifact evidence. These tools do not proxy traffic or mutate app configuration.

</details>

For exact signatures and supported inputs/outputs, use `packages/mcp-server/src/server.ts` (the tool registry source of truth).

## Deterministic Ladder and Fallback Policy

Action resolution order is intentional and strict:

1. Stable ID/resource-id/testID/accessibility identifier
2. Semantic tree match (text/label/role)
3. OCR text-region fallback (bounded)
4. CV/template fallback (bounded)
5. Fail with reason code + artifacts

Prohibited behavior:

- OCR/CV as the default first path
- Unbounded retries without state-change evidence
- Silent downgrade from deterministic to probabilistic execution

## Repository-Wide Principles

- **Deterministic-first**: use stable IDs/tree/native capabilities first; OCR/CV is bounded fallback.
- **Structured tool contracts**: return machine-consumable result envelopes (`status`, `reasonCode`, artifacts).
- **Session-oriented execution**: actions run in auditable sessions with explicit policy profiles.
- **Evidence-rich failures**: failures should carry enough context for explain/replay/remediation.

## Session, Policy, and Governance Model

- Sessions are auditable execution units with timeline and artifact references.
- Policy profiles can restrict tool classes (for example read-only vs interactive/full-control).
- Lease/scheduler constraints prevent unsafe concurrent execution on the same target.
- Redaction/governance paths exist to keep evidence useful while respecting data boundaries.

Key policy/config locations:

- `configs/policies/*.yaml`
- `configs/profiles/*.yaml`
- [Policy profile guide](docs/guides/policy-profiles.md)

## Non-Goals (Important for Correct Expectations)

- This is not a replacement for every mobile framework internals.
- This is not OCR-first automation.
- This does not imply separate full RN or Flutter backends, or immediate parity across all native/RN/Flutter edge cases.
- This is not a single abstraction that erases all platform differences.

## Selected Docs

- [README.zh-CN.md](README.zh-CN.md) — Chinese overview
- [docs/README.md](docs/README.md) — public documentation index and publication policy
- [docs/guides/ai-agent-invocation.zh-CN.md](docs/guides/ai-agent-invocation.zh-CN.md) — canonical AI-agent invocation guide
- [docs/guides/policy-profiles.md](docs/guides/policy-profiles.md) — policy profile usage and escalation boundaries
- [docs/engineering/ai-first-capability-expansion-guideline.md](docs/engineering/ai-first-capability-expansion-guideline.md) — feature expansion rules for AI-first harness capabilities
- [docs/architecture/01-system-architecture.md](docs/architecture/01-system-architecture.md) — system topology, contracts, and reliability
- [docs/architecture/02-platform-adapters.md](docs/architecture/02-platform-adapters.md) — Android/iOS backend adapters
- [docs/architecture/03-capability-model.md](docs/architecture/03-capability-model.md) — capability taxonomy and maturity levels
- [docs/architecture/04-runtime-architecture.md](docs/architecture/04-runtime-architecture.md) — execution coordinator, fallback, and recovery
- [docs/architecture/05-governance-security.md](docs/architecture/05-governance-security.md) — governance, policy, and security model
- [docs/architecture/DECISIONS.md](docs/architecture/DECISIONS.md) — architecture decision records (ADR-001..010)
- [docs/guides/vision-2-providers.md](docs/guides/vision-2-providers.md) — Vision 2.0 judge & grounding setup and isolated `.env` guide
- [docs/guides/decision-engine.md](docs/guides/decision-engine.md) — control-plane System-1 Decision Engine & opt-in advisor guide
- [docs/guides/sdk-migration-and-thin-wrappers.md](docs/guides/sdk-migration-and-thin-wrappers.md) — SDK migration & thin-wrapper guide for downstream runners
- [docs/architecture/README.zh-CN.md](docs/architecture/README.zh-CN.md) — architecture navigation index (zh-CN)
- [docs/architecture/session-orchestration-architecture.zh-CN.md](docs/architecture/session-orchestration-architecture.zh-CN.md) — session lease/scheduler/runtime orchestration
- [docs/architecture/policy-engine-runtime-architecture.zh-CN.md](docs/architecture/policy-engine-runtime-architecture.zh-CN.md) — policy runtime/guard/scope mapping
- [docs/architecture/platform-implementation-matrix.zh-CN.md](docs/architecture/platform-implementation-matrix.zh-CN.md) — cross-platform support matrix
- [docs/delivery/roadmap.md](docs/delivery/roadmap.md) — delivery phases
- [docs/delivery/npm-release-and-git-tagging.zh-CN.md](docs/delivery/npm-release-and-git-tagging.zh-CN.md) — npm release and Git tagging integration guide (includes layered doc-sync rules for PR/pre-tag/tag stages)
- [docs/showcase/README.md](docs/showcase/README.md) — real-device demo evidence and repro scripts
- [.github/actions/mobile-e2e-gate/action.yml](.github/actions/mobile-e2e-gate/action.yml) — drop-in CI gate (no new MCP tools; 69 total / 21 core)
- [docs/showcase/killer-demo-real-app.md](docs/showcase/killer-demo-real-app.md) — two 60s real open-source app demos with proof-level boundaries
- [tests/README.md](tests/README.md) — test layers and CI scope

## Roadmap Snapshot (Short)

- Near term: harden deterministic session/action reliability and evidence model.
- Mid term: broaden framework/profile maturity and real-run coverage.
- Long term: stronger agentic remediation/governance and enterprise controls.

Detailed public planning references are maintained in `docs/delivery/roadmap.md` and `docs/architecture/*`.

## Open Source Collaboration

- License: [MIT](LICENSE)
- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)

## Support This Project

If this project helps your team, you can support it by:

1. Starring and sharing the repository
2. Opening issues/PRs with reproducible evidence
3. Sponsoring the project

Donation note:

- [![Donate via PayPal](https://img.shields.io/badge/Donate-PayPal-00457C?logo=paypal&logoColor=white)](https://paypal.me/shenyuexin)
