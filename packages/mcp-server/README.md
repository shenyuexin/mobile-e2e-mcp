# @shenyuexin/mobile-e2e-mcp

AI-first Mobile E2E MCP server and unified CLI for Android / iOS / React Native / Flutter.

- GitHub: https://github.com/shenyuexin/mobile-e2e-mcp
- Issues: https://github.com/shenyuexin/mobile-e2e-mcp/issues
- NPM: https://www.npmjs.com/package/@shenyuexin/mobile-e2e-mcp

## Install and Run (MCP stdio)

By default, the MCP stdio server exposes the **6-tool `minimal` gateway** (`device_session`, `observe_ui`, `act_ui`, `run_workflow`, `diagnose`, `advanced_capability`) with progressive disclosure to all 69 internal tools, real JSON Schemas, policy-derived annotations, and `isError` on failures:

```bash
npx -y @shenyuexin/mobile-e2e-mcp@latest
```

Use `--toolset core` for the 21 high-frequency tools, or `--toolset full` / `MOBILE_E2E_TOOLSET=full` to expose all **69 MCP tools** directly (recording/replay, failure intelligence, network policy/diagnosis, performance, JS debug targets):

```bash
npx -y @shenyuexin/mobile-e2e-mcp@latest --toolset full
```

## Unified CLI Commands

The single package binary supports both MCP stdio serving and local CLI workflows (`stdio`, `doctor`, `init`, `explore`, `run`, `capture`, `audit`, `diff`, `verify`, `prune`, `setup-agent`) plus an in-process TypeScript SDK export (`@shenyuexin/mobile-e2e-mcp/sdk`):

```bash
# Check Android/iOS host tools and connected devices (optional --fix-keyboard)
npx -y @shenyuexin/mobile-e2e-mcp@latest doctor

# Auto-detect the project and scaffold .e2e/config.yaml + a starter smoke flow
npx -y @shenyuexin/mobile-e2e-mcp@latest init --no-prompt --with-smoke-flow

# Install MCP config + workflow guide for an AI client
npx -y @shenyuexin/mobile-e2e-mcp@latest setup-agent --target claude --toolset minimal

# Directed UI capture (screenshots, UI trees, ax-audit.json, visual-proof.md) with appearance/status-bar restoration
npx -y @shenyuexin/mobile-e2e-mcp@latest capture --platform ios --appearance dark --showcase-status-bar --lock-simulator --steps "tap:btn.open,capture:home"

# Run automatic page exploration (single canonical run dir + latest.json pointer)
npx -y @shenyuexin/mobile-e2e-mcp@latest explore --app-id com.example.app --platform android --output ./explore-report --run-id smoke --json

# Run a single deterministic flow or a sorted directory of flows inside a governed session
npx -y @shenyuexin/mobile-e2e-mcp@latest run flows/smoke.yaml --dry-run
npx -y @shenyuexin/mobile-e2e-mcp@latest run flows/ --output artifacts/run --record-on-failure --suggest-heal

# Governed UI audit (inherits .e2e/config.yaml; metadata-guarded baseline comparison)
npx -y @shenyuexin/mobile-e2e-mcp@latest audit \
  --baseline-path .e2e/ui-baseline.json --baseline-mode compare --fail-on-regression --json

# Diff two Explorer, visual capture, or matrix runs into PR Markdown + self-contained HTML (or package media via `diff export`)
npx -y @shenyuexin/mobile-e2e-mcp@latest diff <baseDir> <headDir> \
  --markdown diff.md --html diff.html --json --fail-on-regression
npx -y @shenyuexin/mobile-e2e-mcp@latest diff export <run1> <run2> --out ./media-bundle --flat

# Project-level acceptance suite (flows + UI audit + bounded Explorer + phased probes -> unified report)
npx -y @shenyuexin/mobile-e2e-mcp@latest verify --fail-on-regression --lock-simulator --allocate-debug-port --json

# Prune old run artifact directories safely while preserving baselines and configs
npx -y @shenyuexin/mobile-e2e-mcp@latest prune --keep-last 10 --max-age-days 14 --dry-run
```

`init` options: all previous flags plus `--with-smoke-flow` / `--no-smoke-flow`. Project files are auto-detected (Android `app/build.gradle*`, iOS `*.xcodeproj/project.pbxproj` / `Info.plist`, RN / Expo `app.json` / `app.config.json`, Flutter `pubspec.yaml` + native folders) to prefill `platform`, `appId`, `runnerProfile`, and `buildCommand`; explicit flags take precedence.

`setup-agent --target <claude|cursor|opencode|codex> [--toolset minimal|core|full] [--cwd <path>] [--dry-run] [--force] [--json]` (default toolset: `minimal`) writes the `@shenyuexin/mobile-e2e-mcp@latest` MCP entry and a concise managed workflow guide, merging idempotently so unrelated MCP servers are preserved.

`doctor` parses `axe --version` and, for AXe < 2.2.0, prints a warning plus copy-pasteable `brew upgrade cameroncooke/axe/axe` and `axe --version` commands (`--json` adds `versionWarnings`).

`run` supports both single YAML files and directories of YAML flows (`--output <dir>`, `--fail-fast`, and fail-fast exit code `2` on unknown options). `run --record-on-failure` starts `record_screen` before the flow and stops it in `finally` with `discardOnStop: true` on pass / `false` on failure; `--record-output <path>` sets the video path; `--suggest-heal` produces a proposal-only structured selector heal suggestion plus unified diff on failure using `explain_last_failure`, `suggest_known_remediation`, and read-only `inspect_ui`. Flow files are never edited. Recording is skipped under `--dry-run`.

`explore` writes a single canonical run under `<output>/<runId>/` per run (`--run-id`, `--json`, plus opt-in `--redact` / `--redact-pattern` PII & token scrubbing), updates `<output>/index.json` once, and maintains `<output>/latest.json` pointing to `report.html` and `summary.json`. `--export-flows <dir>` writes deterministic Maestro-compatible smoke flows from the deepest reachable, non-failed, non-blocked paths, including `appId` launch and explicit settle delays.

`verify` reads `.e2e/config.yaml` (`verify:` / `audit:` / `explorer:` sections) and runs deterministic flows + `audit_ui_surface` + bounded `explore` + optional `--probe-config` (phased `preflight`/`verify`/`teardown`, loopback/LAN proxy bypass, `${debugPort}` templates, dual-bound `max_of` perf ratchets + atomic `e2e-perf-baseline/v1` persistence, `--allocate-debug-port`, `--probe-var`, `--lock-simulator`, `--device-family`/`--slot-prefix` idle simulator allocation, `--clean-sandbox-path`, `--shared-artifacts`) / `--target` / `--matrix-config` HTTP telemetry ratchets and device matrices, emitting `<output>/summary.json`, `report.md`, self-contained `report.html`, and `<output>/failure-packet.json` on failure with git provenance.

`capture` manages temporary iOS appearance (`--appearance`), 9:41 showcase status bar (`--showcase-status-bar`), keyboard ordering (`--ensure-english-keyboard`), `--lock-simulator`, `--device-family`/`--slot-prefix` auto-selection, `--clean-sandbox-path`, and `--shared-artifacts` with exit/signal cleanup while producing `screenshots/`, `ui_tree/`, `ax-audit.json`, and `visual-proof.md`. `audit` options add `--device-name`, `--appearance`, and `--ignore-baseline-mismatch` alongside existing flags, invoking `start_session` → `audit_ui_surface` → `end_session` and exiting non-zero on regression/failure.

`diff` auto-detects `explorer`, `visual`, and `matrix` directories and adds `--mode`, `--threshold`, `--noise-floor`, `--ignore-top-px`, `--no-ignore-status-bar`, `--only-changed`, `--diff-dir`, `--strip-dir`, and optional ffmpeg `--wipe-video`/`--wipe-dir`/`--wipe-duration`/`--hold-duration` for dual-layer AX + status-bar-masked pixel diffs, 3-panel composite strips, MP4 wipe clips/reels, and interactive Curtain Wipe / Blink / Wipe Video HTML views, plus `diff export <runDir...> --out <dir> [--flat]` for packaging screenshots/videos into `manifest.json`. `prune` adds `--list` (`--warn-over-mb`), `--freeze --version` release baseline snapshots, and `--shared-artifacts` cleanup while protecting baselines/curated/media dirs. None of these commands expand the MCP tool count — the registry stays at 69 internal tools / 21 core tools / 6 minimal gateway tools, and `@shenyuexin/mobile-e2e-mcp/sdk` exposes `createMobileE2EClient` (with `waitForVisible`/`waitForGone`), `pollUntil`/`tapUntil`, `withSimulatorLock`, `selectUnlockedIosSimulator`, `resolveWorktreeSimulatorSlot`, `removeIosAppSandboxPath`, `withIosSimulatorUiEnvironment`, `compareImagesWithMask`, `allocateFreeLocalPort`, `evaluatePerfRatchet`/`buildPerfBaselineDocument`, `exportMediaBundle`/`generateWipeComparisonVideo`, `collectGitProvenance`, `freezeReleaseBaseline`, `detectWrappedChips`, `resolveWindowAwareAuditScreenBounds`, `isAxeHidQuarantinedError`, `resolveIsolatedSandboxDir`, `inspectMacHostLock`/`acquireMacHostLock`/`releaseMacHostLock`/`withMacHostLock`, `collectMacosDiagnosticReports`, and `redactText`. OCR fallback is cross-platform (Apple Vision on macOS, Tesseract CLI elsewhere via `resolveDefaultOcrProvider()`).

### Wave 1–3 additions

- `audit` / `verify` Geometry 2.0 checks: hit-target bites, floating-chrome occlusions, containment violations, and text truncation.
- `verify --journeys` / `--journey-suite`, `--concurrency` / `--claim-ceiling`, and `--plan-from-diff` for programmatic and concurrent acceptance runs.
- `capture --emit-contact-sheet [path]` and `--state-stub <json>`; `doctor --check-selectors --app-source <dir>`.
- `explore --seed-flow`, `--seed-url`, repeatable `--seed-tap-id`, `--scope-container-id`, and `--scope-bounds <x,y,w,h>`.
- iOS physical-device `perform_gesture` via WDA W3C Pointer Actions (`draw` / `drag` / `pinch` / `double_tap` / `two_finger_tap`, `segmentDurationsMs`, `coordinateOrigin`).
- SDK also re-exports `auditUiNodes`, `inspectPixelRegion`, `composeContactSheet`, `executeVerifyJourney`, `runConcurrentVerifyMatrix`, `inspectExportedArtifact`, `auditSelectorContracts`, `planVerificationFromDiff`, and `stageFilesIntoIosContainer`. Tool count stays at 69 internal / 21 core / 6 minimal gateway.
- Architecture decisions: see [DECISIONS.md](https://github.com/shenyuexin/mobile-e2e-mcp/blob/main/docs/architecture/DECISIONS.md) (ADR-001..010); SDK migration guide: [sdk-migration-and-thin-wrappers.md](https://github.com/shenyuexin/mobile-e2e-mcp/blob/main/docs/guides/sdk-migration-and-thin-wrappers.md).
- Vision 2.0 & Video Judge (M6–M7, opt-in SDK): [vision-2-providers.md](https://github.com/shenyuexin/mobile-e2e-mcp/blob/main/docs/guides/vision-2-providers.md) (`VisualJudgeService`, `VisualGroundingService`, deterministic `ffprobe` precheck + native/keyframe video triage, `gemini-decision-1` default).
- Control-plane Multimodal Decision Engine (M8, opt-in, 100% offline zero-decision operability by default): [decision-engine.md](https://github.com/shenyuexin/mobile-e2e-mcp/blob/main/docs/guides/decision-engine.md) (`DecisionService`, `GeminiDecisionEngine`, `OpenAiCompatibleDecisionEngine`, isolated `loadDecisionEnv`, runtime & Explorer opt-in advisors).

## OpenCode MCP config

Default `minimal` gateway toolset (recommended for low schema overhead; all 69 internal tools reachable via `advanced_capability`):

```json
{
  "mcp": {
    "mobile-e2e-mcp": {
      "type": "local",
      "command": ["npx", "-y", "@shenyuexin/mobile-e2e-mcp@latest"],
      "enabled": true
    }
  }
}
```

Pass `"--toolset", "core"` for the 21 high-frequency tools or `"--toolset", "full"` (or set `MOBILE_E2E_TOOLSET=full`) when you need all 69 tools directly.

## AI agent invocation guides

- Canonical invocation guide: https://github.com/shenyuexin/mobile-e2e-mcp/blob/main/docs/guides/ai-agent-invocation.zh-CN.md
- Golden path guide: https://github.com/shenyuexin/mobile-e2e-mcp/blob/main/docs/guides/golden-path.md
- Flow generation guide: https://github.com/shenyuexin/mobile-e2e-mcp/blob/main/docs/guides/flow-generation.md

For full architecture and contribution docs, see:

- Repository: https://github.com/shenyuexin/mobile-e2e-mcp
- Package README source: https://github.com/shenyuexin/mobile-e2e-mcp/tree/main/packages/mcp-server#readme
