# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] - 2026-12-09

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.

### Changed
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 2 merged commits between mcp-server-v0.2.0 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.2.0] - 2026-12-09

### Added
- Directed `mobile-e2e-mcp capture` CLI command (`packages/mcp-server/src/cli/capture-command.ts`) with step DSL / `--recipe`, iOS `--appearance` / `--showcase-status-bar` / `--ensure-english-keyboard` / `--lock-simulator` lifecycle management and exit/signal restoration, proxy-bypassed loopback `httpPost`, and 4-piece bundle (`screenshots/`, `ui_tree/`, `ax-audit.json`, `visual-proof.md`).
- In-process programmatic TypeScript SDK entry `@shenyuexin/mobile-e2e-mcp/sdk` (`bundle/sdk.mjs` & `bundle/sdk.cjs`) exporting `createMobileE2EClient`, `withSimulatorLock`, `withIosSimulatorUiEnvironment`, `compareImagesWithMask`, `allocateFreeLocalPort`, and lock/probe utilities.
- Cooperative iOS simulator locking (`packages/adapter-maestro/src/ios-simulator-lock.ts`) detecting `mobile-e2e-sim-*.lock`, external lock prefixes via `M2E_EXTERNAL_SIMULATOR_LOCK_PREFIXES` / `additionalLockPrefixes`, dead stale PIDs, and active `xcodebuild` processes, surfaced on `list_devices` (`busy`/`lockReason`) and selectable via `--lock-simulator` in `verify` & `capture`.
- Dual-layer AX + status-bar-masked pixel visual diff (`packages/adapter-vision/src/visual-diff.ts`, `packages/mcp-server/src/cli/visual-diff.ts`) integrated into `mobile-e2e-mcp diff` (`--mode`, `--only-changed`, `--diff-dir`, `--threshold`, `--noise-floor`).
- Artifact retention command `mobile-e2e-mcp prune` (`--artifacts-dir`, `--keep-last`, `--max-age-days`, `--list`, `--warn-over-mb`, `--freeze --version`, `--shared-artifacts`, `--dry-run`, `--json`), worktree git provenance (`provenance.ts`) wired into `verify`, `capture`, and `prune`, non-blocking monorepo bundle staleness warning (`bundle-freshness.ts`), and `dev:watch-bundle` script.
- Opt-in Explorer evidence redaction (`explore --redact` / `--redact-pattern`, `packages/explorer/src/report/redaction.ts`) scrubbing emails, tokens/JWTs, UUIDs/UDIDs, local user paths, phones, IPv4 addresses, and custom regex patterns across `summary.json`, `report.md`, `report.html`, `failure-review.*`, `tree.txt`, and `config.json`.
- Dual-layer visual composite diff strips (`--strip-dir` / `compareImagesWithMask({ stripOutputPath })`) and interactive zero-CDN HTML filter bar, Curtain Wipe slider, and Blink before/after toggles in `mobile-e2e-mcp diff`.
- Compact token-efficient `inspect_ui` filtering (`compact`, `interactiveOnly`, `idPrefix`, `maxNodes` returning `compactNodes`, `totalNodeCount`, `returnedNodeCount`).
- SDK ergonomics (`@shenyuexin/mobile-e2e-mcp/sdk`): `client.waitForVisible`/`waitForGone`, `pollUntil`, `tapUntil`, plus re-exports for `directHttpRequest`, `executeVerifyProbes`, `evaluateProbeAssertions`, `collectGitProvenance`, `freezeReleaseBaseline`, `listArtifactInventory`, `runPruneArtifacts`, `redactText`, and report formatters.
- `doctor --fix-keyboard` opt-in iOS English-first `AppleKeyboards` promotion and `audit` baseline metadata guards (`deviceName`, `appearance`, `iosVersion`, `appBuild`, `screenWidth`/`screenHeight`) with atomic temp-file + `rename` writes.
- Dual-bound (`max_of`: `max(base * factor, base + minAbsDelta)`) relative performance telemetry ratchets (`verify-probes.ts`, `evaluatePerfRatchet`, `buildPerfBaselineDocument`, `loadPerfBaseline`, `writePerfBaselineAtomic`), `baselineMetadata` + atomic `renameSync` writes on probe baselines, and Markdown/HTML ratchet breakdown rendering in `verify-report.ts`.
- Smart idle iOS simulator allocation (`--device-family`, `--slot-prefix`, `selectUnlockedIosSimulator` ranking by worktree slot, booted state, installed bundle, and runtime descending, `resolveWorktreeSimulatorSlot`, `posixCksum`) and bounded iOS app sandbox path cleanup (`--clean-sandbox-path`, `removeIosAppSandboxPath`) in `capture`, `verify`, and `sdk`.
- Media bundle packaging (`mobile-e2e-mcp diff export <runDir...> --out <dir> [--flat]`, `exportMediaBundle`, `readPngDimensions`) producing `manifest.json` (`e2e-media-bundle/v1`), plus optional FFmpeg `wiperight` comparison MP4 clips & `reel_all_wipes.mp4` (`--wipe-video`, `--wipe-dir`, `--wipe-duration`, `--hold-duration`) with graceful missing-`ffmpeg` warning fallback and HTML `<video>` viewer.
- Wave 1–3: Geometry 2.0 audit checks (hit-target bites, floating-chrome occlusions, containment violations, text truncation); step-level watchdog probes and programmatic journeys plus bounded concurrent verify matrix (`verify --journeys`/`--journey-suite`/`--concurrency`/`--claim-ceiling`/`--plan-from-diff`); timestamped gesture trajectories with `segmentDurationsMs` and `coordinateOrigin`; ROI pixel inspector and 2x contact sheet (`capture --emit-contact-sheet`/`--state-stub`); binary exported-artifact inspection; static selector audit (`doctor --check-selectors`); seeded Explorer subtree entry and container scoping (`explore --seed-flow`/`--seed-url`/`--seed-tap-id`/`--scope-container-id`/`--scope-bounds`); iOS app-group/media/deep-link/privacy staging helpers; iOS physical-device WDA W3C Pointer Actions; and expanded `@shenyuexin/mobile-e2e-mcp/sdk` exports.
- Native macOS desktop automation parity (`macos` / `native_macos` Phases 0–4): AXUIElement / CGEvent execution backbone, `press_key` MCP tool (69 total / 21 core), declarative desktop YAML flows, `.mov` window recording, platform-scoped `doctor --platform macos`, bounded window-scoped `explore` / `verify --explore`, host-lock/sandbox symlink guards, and bundled `macos-ax-helper/main.swift`.
- Default 6-tool `minimal` MCP gateway (`device_session`, `observe_ui`, `act_ui`, `run_workflow`, `diagnose`, `advanced_capability`, `< 6000` bytes `tools/list`) with progressive disclosure to all 69 internal tools, real JSON Schemas, policy-derived annotations, and `isError` mapping (ADR-004).
- M3 vendor-neutral SDK primitives (`detectWrappedChips`, `resolveWindowAwareAuditScreenBounds`, `isAxeHidQuarantinedError`, `resolveIsolatedSandboxDir`, `inspectMacHostLock`/`acquireMacHostLock`/`releaseMacHostLock`/`withMacHostLock`, `collectMacosDiagnosticReports`), cross-platform OCR (`resolveDefaultOcrProvider()` with Apple Vision on darwin and Tesseract CLI elsewhere), and unified `packages/cli` dynamic version/subcommand parity (ADR-005, ADR-006).
- Vision 2.0 & Multimodal Video Judge (M6–M7, opt-in SDK): `VisualJudgeService`, `VisualGroundingService`, isolated in-memory `loadVisionEnv` (no `process.env` pollution), deterministic `ffprobe` video precheck (`probeVideoMetadata`, `evaluateVideoPrecheck`), and dual-path native video / `ffmpeg` keyframe contact-sheet judgment (`triageScreenRecording`, `triageShowcaseVideo`, `assertVideoChecks`) defaulting to `gemini-decision-1` (ADR-008, ADR-009).
- Control-Plane Multimodal System-1 Decision Engine (M8, strictly opt-in, ADR-010): `DecisionService`, `GeminiDecisionEngine` (`/v1beta/decisions` 0-output-token default + optional `:generateContent` fallback), `OpenAiCompatibleDecisionEngine`, isolated `loadDecisionEnv`, `createVisualJudgeFromDecisionEngine`, and deterministic-first opt-in advisors for `classifyInterruption` (`interruption-decision-advisor.ts`), `explainLastFailure` / `rankFailureCandidates` (`failure-decision-advisor.ts`), and Explorer page fallback / single-pass batch element scoring (`decision-advisor.ts`), preserving 100% offline zero-decision operability by default.

### Changed
- Upgraded `verify-probes.ts` & `verify` CLI with `allocateFreeLocalPort` (`--allocate-debug-port`), `${varName}` URL/header/body template interpolation (`--probe-var`), proxy-bypassing direct `node:http`/`node:https` requests for loopback/LAN URLs, phased execution (`preflight` -> flows -> `verify` -> `teardown`), `pollUntilMatch`, multi-sample aggregation (`last|median|max|min|p90`), and `forbiddenFields` checks.
- Modularized `@mobile-e2e-mcp/contracts` types by domain (`types/*.ts`), extracted `ui-action-tap.ts` & `device-diagnostics-runtime.ts` below the 1500-line hotspot ceiling, surfaced `auditSyncWarning` / `SESSION_AUDIT_SYNC_FAILED` on non-silent audit persistence, and added bundled-CLI dogfooding across `ios-simulator-smoke`, `android-emulator-smoke`, and `macos-host-smoke` in `.github/workflows/platform-smoke.yml`.
- Updated `README.md`, `README.zh-CN.md`, `packages/mcp-server/README.md`, `docs/guides/ai-agent-invocation.zh-CN.md`, and `docs/architecture/DECISIONS.md` (`ADR-001..010`); updated release changelog sync to preserve curated version sections and prefer `.gitnexus/run.cjs` over `npx gitnexus`.

### Fixed
- Unified AXe `--input-mode selected` screen routing across `AxeServePool.executeOneShotCommand()` (including `M2E_DISABLE_AXE_SERVE=1` and `axe serve` fallback paths) and transient `Input stopped` retries across `tap`, `tap_element`, `type_text`, `type_into_element`, `scroll_only`, `perform_gesture`, and `AxeServePool`; surfaced AXe HID `quarantined` remediation hints in `perform_gesture`, hardened iOS `type_into_element` (`--layout us`, `--focus-id`, `clearBeforeType`, HID fallback on `rejectedBeforeInput` / live value mismatch), and added leading-edge `computeSafeUiTargetPoint` targeting on collapsed wide SwiftUI rail rows.
- Resolved dangling symlinks in `guardMacosIsolatedDataRoot` / `resolveIsolatedSandboxDir`, bounded `captureIosUiSnapshot` AXe captures with an explicit 30s timeout, cleaned up pooled child workers on one-shot `bin-stdio` CLI exits, and fixed cross-platform Linux/macOS CI gating (`doctor-runtime`, `phase4-macos-live`, `ocr-smoke`, and `platform-smoke`).

## [0.1.24] - 2026-11-27

### Added
- Multi-step continuous gesture sequences (`perform_gesture` `type: "sequence"`, up to 64 steps / 4000 points) coalescing consecutive `draw` + `sleep` steps into `axe batch` while isolating `drag` and coordinate multi-touch gestures (`pinch`, `double_tap`, `two_finger_tap`) with exact `stepDelaysMs` preservation on iOS simulators (AXe v2.2+) and fail-fast partial support on Android (`adb`).
- `mobile-e2e-mcp verify` HTTP JSON telemetry probes & relative baseline ratchets (`--probe-config`, `--update-probe-baseline`, `packages/mcp-server/src/cli/verify-probes.ts`), multi-device target matrix (`--target`, `--matrix-config`, `verify-matrix.ts`), and structured `failure-packet.json` (`e2e-failure-packet/v1`) emission on failure, integrated into `.e2e/config.yaml` (`probeConfig` / `matrixConfig`) and HTML/Markdown/JSON verify reports.

### Changed
- Preserved the 68 total / 20 core MCP tool registry and honest `perform_gesture` support claims (`conditional` on iOS, `partial` on Android); synced `README.md`, `README.zh-CN.md`, and `packages/mcp-server/README.md`.

### Fixed
- Added bounded single-retry recovery for transient AXe `Input stopped` errors in `perform_gesture` (excluding `quarantined` / `rejectedBeforeInput`) and surfaced `failedCommandIndex`, `stderrSummary`, and failing subcommand location in `PerformGestureData` and `nextSuggestions`.

## [0.1.23] - 2026-11-26

### Added
- Unified `mobile-e2e-mcp verify` acceptance suite (`packages/mcp-server/src/cli/verify-command.ts`, `verify-report.ts`) orchestrating deterministic flows (files/directories), `audit_ui_surface`, and bounded `explore` into unified `summary.json`, `report.md`, and self-contained zero-CDN `report.html` outputs configured via `.e2e/config.yaml` (`verify:` section).
- `mobile-e2e-mcp run <dir>` sorted directory flow execution, `--output <dir>` (`summary.json` + automatic per-flow failure video paths), and `--fail-fast`.
- Explorer `--run-id <id>`, `--json`, `-h`, and `<output>/latest.json` pointer (`htmlReportPath` also added to `index.json` entries).
- iOS `navigate_back` `iosStrategy: "auto"` (`ios_auto_nav_bar` top-bar back/dismiss discovery with single bounded `ios_edge_swipe` fallback, `matchedBackLabel`, and `discoveredSelector`) and iOS `type_into_element` `keyboardState` / `AppleKeyboards` IME / `focusCause` diagnostics via `UiRuntimePlatformHooks` (hardware-keyboard-safe).
- External packed-tarball CLI smoke test (`scripts/release/smoke-test-mcp-tarball.mjs`, `pnpm run test:mcp-tarball-smoke`) wired into both `.github/workflows/ci.yml` (`package-tarball-smoke`) and `.github/workflows/release-mcp.yml`.

### Changed
- Consolidated Explorer report generation into a single canonical write per run from `packages/explorer/src/runner.ts` (passing `{ skipReport: true }` to `engine.ts` while preserving `transitionLifecycle` and `stateGraph` metrics in `summary.json`).
- Extracted Android keyboard probe helpers out of `packages/adapter-maestro/src/ui-action-tools.ts` into `ui-runtime-android.ts` (reducing `ui-action-tools.ts` from 1416 to 1334 lines) while keeping the MCP registry at 68 total / 20 core tools.
- Synced `README.md`, `README.zh-CN.md`, `packages/mcp-server/README.md`, `.planning/ROADMAP.md`, and `.planning/STATE.md` for Phase 71–72 and `0.1.23`.

### Fixed
- Hardened CLI argument parsers (`run`, `audit`, `diff`, `doctor`, `init`, `setup-agent`, `explore`) to fail fast with exit code `2` on unknown options, unexpected positional args, and missing flag values instead of silently ignoring them.

## [0.1.22] - 2026-11-26

### Added
- `mobile-e2e-mcp audit` (`packages/mcp-server/src/cli/audit-command.ts`) for zero-script governed UI quality audits with `.e2e/config.yaml` inheritance and `--fail-on-regression` (#21).
- `mobile-e2e-mcp diff <baseDir> <headDir>` (`packages/mcp-server/src/cli/diff-command.ts`, `packages/explorer/src/report/diff-report.ts`) with PR-ready Markdown, JSON, and `--fail-on-regression`, plus self-contained zero-CDN `report.html` emission in Explorer reports (`packages/explorer/src/report/html-report.ts`) (#21).
- `mobile-e2e-mcp run --record-on-failure` / `--record-output` (retain video only on failure, auto-discard on pass) and read-only proposal-only `--suggest-heal` (`packages/mcp-server/src/cli/selector-heal.ts`) (#22).
- `mobile-e2e-mcp explore --export-flows <dir>` (`packages/explorer/src/report/flow-exporter.ts`) exporting deterministic Maestro YAML smoke flows with explicit settle delays (`waitForAnimationToEnd`) (#22).
- Project auto-detection (`packages/mcp-server/src/cli/project-detector.ts`) in `init` with `--with-smoke-flow` / `--no-smoke-flow` scaffolding, `mobile-e2e-mcp setup-agent` (`packages/mcp-server/src/cli/setup-agent-command.ts`) for `claude`/`cursor`/`opencode`/`codex`, and AXe `< 2.2.0` upgrade warnings in `doctor` (#23).
- Reusable composite GitHub Action `.github/actions/mobile-e2e-gate/action.yml` (`audit`/`explore`/`run`/`diff` modes with `env:`-isolated inputs, artifact upload, and PR comment gating) and reproducible real-app showcase guide `docs/showcase/killer-demo-real-app.md` (#24).

### Changed
- Refreshed `README.md`, `README.zh-CN.md`, `packages/mcp-server/README.md`, `docs/guides/golden-path.md`, `docs/guides/external-tools.md`, `docs/architecture/02-platform-adapters.md`, and `CHANGELOG.md` for `0.1.20`–`0.1.22` while preserving the 68-tool / 20-core MCP registry.

### Fixed
- Fixed broken architecture/release links across root docs, `AGENTS.md`, `CONTRIBUTING.md`, `docs/engineering/probe-ci-gate-proposal.md`, and `docs/showcase/evidence/android-explorer-full-2026-04-28T03-38-20/report.md` (verified 0 broken links via `validate:github-gate-assets`).

## [0.1.21] - 2026-11-26

### Added
- Enabled Sigstore provenance attestation (`npm publish --access public --provenance`) via pure GitHub Actions OIDC trusted publishing.

### Changed
- Refined `.github/workflows/release-mcp.yml` to pack `@shenyuexin/mobile-e2e-mcp` via `pnpm pack`, unpack the tarball into an isolated directory, and publish with `--loglevel verbose` without `NPM_TOKEN` or root `registry-url` overrides.
- Updated `docs/delivery/npm-release-and-git-tagging.zh-CN.md` and `scripts/release/mcp-package-scripts.test.ts` to cover pure OIDC tarball publishing.

### Fixed
- Resolved `ENEEDAUTH` failures caused by legacy `NPM_TOKEN` overrides and workspace root invocation during npm OIDC publishing.

## [0.1.20] - 2026-11-26

### Added
- Added `core` (20 high-frequency tools, default) and `full` (68 tools) MCP toolset presets via `--toolset` / `MOBILE_E2E_TOOLSET`.
- Added unified single-entrypoint CLI subcommands (`stdio`, `doctor`, `init`, `explore`, `run`) with `.e2e/config.yaml` auto-loading and `--no-prompt --config` read-only protection.
- Added `audit_ui_surface` with optional baseline ratchet diffing (`baselinePath` / `baselineMode`), `perform_gesture` (full iOS simulator via AXe v2.2+; partial Android via `adb`), and non-blocking `record_screen` `start`/`stop` (`discardOnStop`, 180s cap).
- Added iOS simulator `launch_app` support for `launchEnv`, `launchArgs`, `terminateRunning`, and dual-display capture hardening.

### Changed
- Added per-UDID persistent `axe serve` transport pooling for iOS simulator read/capture commands (`describe-ui`, `displays`, `screenshot`, `ping`) with `M2E_DISABLE_AXE_SERVE=1` opt-out while keeping HID commands one-shot.
- Hardened iPad Explorer traversal with SplitView/Popover scoping and foreground pre-flight checks against SpringBoard/Dock/Spotlight drift.
- Switched release automation toward OIDC trusted publishing and synchronized package README, invocation guide, platform matrix, and architecture links.

### Fixed
- Added synchronous `SIGINT`/`SIGTERM` cleanup for active screen recordings and persistent `axe serve` workers on process exit.

## [0.1.19] - 2026-06-06

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.

### Changed
- Release scope includes 1 merged commit between mcp-server-v0.1.18 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.18] - 2026-06-03

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.

### Changed
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 1 merged commit between mcp-server-v0.1.17 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.17] - 2026-06-03

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.

### Changed
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 1 merged commit between mcp-server-v0.1.16 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.16] - 2026-06-03

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.

### Changed
- Release scope includes 1 merged commit between mcp-server-v0.1.15 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.15] - 2026-06-03

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.

### Changed
- Improved diagnostics, evidence capture, and performance analysis workflows for mobile automation runs.
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 103 merged commits between mcp-server-v0.1.14 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.14] - 2026-05-04

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.

### Changed
- Improved diagnostics, evidence capture, and performance analysis workflows for mobile automation runs.
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 36 merged commits between mcp-server-v0.1.13 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.13] - 2026-04-12

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.

### Changed
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 15 merged commits between mcp-server-v0.1.12 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.12] - 2026-04-12

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.
- Improved bounded OCR and vision fallback support for cases where deterministic selectors are unavailable.

### Changed
- Improved diagnostics, evidence capture, and performance analysis workflows for mobile automation runs.
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 147 merged commits between mcp-server-v0.1.11 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.11] - 2026-03-29

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.
- Improved bounded OCR and vision fallback support for cases where deterministic selectors are unavailable.

### Changed
- Improved diagnostics, evidence capture, and performance analysis workflows for mobile automation runs.
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 48 merged commits between mcp-server-v0.1.9 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.9] - 2026-03-26

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.
- Improved bounded OCR and vision fallback support for cases where deterministic selectors are unavailable.

### Changed
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 9 merged commits between mcp-server-v0.1.8 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.8] - 2026-03-23

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.

### Changed
- Improved diagnostics, evidence capture, and performance analysis workflows for mobile automation runs.
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 19 merged commits between mcp-server-v0.1.7 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.7] - 2026-03-21

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.
- Improved bounded OCR and vision fallback support for cases where deterministic selectors are unavailable.

### Changed
- Improved diagnostics, evidence capture, and performance analysis workflows for mobile automation runs.
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 38 merged commits between mcp-server-v0.1.6 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.6] - 2026-03-20

### Added
- Expanded replay, recording, and session-orchestration capabilities across the MCP harness.
- Extended deterministic UI inspection, targeting, and interaction coverage for mobile flows.
- Improved bounded OCR and vision fallback support for cases where deterministic selectors are unavailable.

### Changed
- Improved diagnostics, evidence capture, and performance analysis workflows for mobile automation runs.
- Refined operator documentation, governance guidance, and architecture references around the release.
- Release scope includes 39 merged commits between mcp-server-v0.1.5 and the target tag.

### Fixed
- Hardened release reliability, runtime guardrails, and end-to-end flow stability on supported platforms.

## [0.1.5] - 2026-03-20

### Added
- Introduced the first public AI-first mobile E2E MCP server with session lifecycle, app control, UI inspection, interaction, diagnostics, interruption handling, and failure-analysis tools.
- Established deterministic-first execution adapters plus bounded OCR/vision fallback for Android, iOS, React Native, and Flutter automation workflows.
- Published runnable sample flows, showcase demos, and real-device/simulator validation assets for login, recovery, and harness onboarding scenarios.

### Changed
- Reorganized the repository into a pnpm monorepo with explicit contracts, core orchestration, adapters, and MCP server package boundaries.
- Added stdio/dev CLI entrypoints, package metadata, governance baselines, and release automation needed for public npm distribution.

### Fixed
- Hardened doctor checks, dry-run behavior, selector resolution, and session or lease stability during the initial release cycle.

