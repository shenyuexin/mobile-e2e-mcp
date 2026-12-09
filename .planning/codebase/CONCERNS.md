# Codebase Concerns

**Analysis Date:** 2026-12-09 (refreshed for the M1–M5 foundation baseline; see `docs/architecture/DECISIONS.md` ADR-001..007)

## Resolved by M1–M5 Baseline (2026-12-09)

The following previously tracked concerns are resolved and removed from the active lists below: hidden Explorer tests (discovery glob fixed; 442 tests run), empty MCP schemas (69 real JSON Schemas + annotations + `isError`), silent audit sync (`auditSyncWarning` + structured diagnostics), >1500L hotspots (all files below ceiling; zero hard-limit warnings), dual CLI drift (unified subcommands/version/help synced), darwin-only OCR (Tesseract cross-platform provider), app-specific runtime leakage (vendor-neutral guardrail), symlink sandbox escape (realpath-canonicalized guards), untracked harness/matrix configs (now tracked), stale golden-path tool counts and package repository metadata (corrected).

## Tech Debt

**Ignored OCR fixtures are treated as committed test assets:**
- Issue: `tests/README.md` describes OCR fixtures as committed assets, and `.github/workflows/ocr-smoke.yml` references them, but `tests/fixtures/ocr/` is ignored by `.gitignore` and not tracked by git.
- Files: `.gitignore`, `tests/README.md`, `.github/workflows/ocr-smoke.yml`, `packages/adapter-vision/test/ocr-smoke.test.ts`
- Impact: OCR validation depends on local machine state. Fresh clones and release verification can skip or miss the intended regression layer without obvious visibility.
- Fix approach: Commit the fixture set, or move OCR smoke to an explicit opt-in local workflow and update docs to stop calling the assets committed.

## Known Bugs

## Security Considerations

**Artifact redaction is metadata-only, not content-level:**
- Risk: governance code redacts artifact paths and selected timeline strings, but it does not redact screenshot pixels, log file contents, crash payloads, or exported diagnostics bundles.
- Files: `packages/core/src/governance.ts`, `packages/core/src/session-record-store.ts`, `packages/mcp-server/src/tools/persist-session-evidence.ts`, `docs/architecture/governance-security.md`
- Current mitigation: redaction targets in `configs/policies/artifact-retention.yaml` and tests in `packages/mcp-server/test/governance.test.ts` cover path/detail string masking.
- Recommendations: Treat screenshots/log bundles as sensitive artifacts, add content-redaction or content-classification hooks before persistence, and align docs so they do not imply screenshot/log content redaction that does not exist.

**Default policy profile is permissive for a baseline profile:**
- Risk: `sample-harness-default` allows install, uninstall, clear-data, tap, type, swipe, and interruption handling by default.
- Files: `configs/policies/access-profiles.yaml`, `packages/mcp-server/src/policy-guard.ts`, `packages/core/src/policy-engine.ts`
- Current mitigation: tool-to-scope mapping exists and denied tools return structured `POLICY_DENIED` failures.
- Recommendations: Make the default profile least-privilege, require explicit elevation for destructive actions, and separate sample/demo defaults from production-safe defaults.

**Policy scope granularity is still coarse:**
- Risk: high-value operations are still bucketed into broad scopes such as `logs`, `tap`, `type`, `install`, and `clear-data`.
- Files: `packages/core/src/policy-engine.ts`, `docs/architecture/governance-security.md`, `docs/delivery/roadmap.md`
- Current mitigation: interruption high-risk actions already have a dedicated `interrupt-high-risk` gate.
- Recommendations: Implement the finer scopes already described in `docs/architecture/governance-security.md` before claiming enterprise-grade governance.

## Performance Bottlenecks

**Session auto-resolution scans all persisted sessions:**
- Problem: when a session-bound tool is called without `sessionId`, `listActiveSessionCandidates()` walks every JSON file under `artifacts/sessions` and loads each one.
- Files: `packages/mcp-server/src/index.ts`, `packages/core/src/session-record-store.ts`
- Cause: implicit session selection is implemented as filesystem discovery rather than an indexed lookup.
- Improvement path: add an active-session index keyed by platform/device/app/profile, or require explicit `sessionId` for more tools to avoid repeated scans.

**Action lookup scales linearly with artifact count:**
- Problem: `loadLatestActionRecordForSession()` and `listActionRecordsForSession()` iterate over every action JSON file and parse each record.
- Files: `packages/core/src/action-record-store.ts`
- Cause: action records are stored as flat files without a per-session index.
- Improvement path: maintain per-session indexes or append-only manifests instead of directory-wide scans.

**Filesystem-backed coordination does not scale beyond one host cleanly:**
- Problem: scheduler locks and leases live under `artifacts/` and rely on local filesystem semantics.
- Files: `packages/core/src/session-scheduler.ts`, `packages/core/src/device-lease-store.ts`, `packages/core/src/execution-coordinator.ts`
- Cause: locking and heartbeat recovery assume a single shared working tree on one machine.
- Improvement path: move leases and scheduler state to a process-safe shared backend before adding multi-runner or hosted execution claims.

## Fragile Areas

**iOS recording is heuristic and simulator-log driven:**
- Files: `packages/adapter-maestro/src/recording-runtime-ios.ts`, `packages/adapter-maestro/src/recording-runtime.ts`, `packages/adapter-maestro/src/capability-model.ts`
- Why fragile: iOS recording depends on `xcrun simctl log stream` keyword matches for `touch`, `tap`, `keyboard`, and `swipe`, plus a polling `idb ui describe-all` snapshot loop every 0.7 seconds. Event capture quality depends on simulator log shape, `idb` availability, and timing alignment rather than a deterministic recording channel.
- Safe modification: keep iOS recording changes behind explicit partial-support messaging and preserve warning-heavy outputs when signals are sparse.
- Test coverage: `packages/adapter-maestro/test/recording-runtime.test.ts` exists, but real confidence still depends on simulator behavior outside unit tests.

**iOS UI inspection/actions still have partial parity semantics despite many "full" tool labels:**
- Files: `packages/adapter-maestro/src/ui-inspection-tools.ts`, `packages/adapter-maestro/src/ui-action-tools.ts`, `packages/adapter-maestro/src/capability-model.ts`
- Why fragile: `inspect_ui` explicitly returns `supportLevel: "partial"` for iOS and depends on `idb`, while adjacent capabilities in `capability-model.ts` are marked `full`. That mismatch makes support-boundary regressions easy to introduce.
- Safe modification: keep support-level calculations close to the actual runtime code paths and verify docs against tool outputs after each capability change.
- Test coverage: iOS partial/unsupported behavior is asserted in `packages/adapter-maestro/test/ui-model.test.ts`, but the surface area remains large.

## Scaling Limits

**Current persistence model is single-repo, single-filesystem scale:**
- Current capacity: local JSON files under `artifacts/` with dry-run concurrency coverage from `scripts/validate-concurrent-smoke.ts`.
- Limit: state size and latency grow with artifact count, and coordination semantics do not extend naturally across machines or workers.
- Scaling path: introduce indexed persistence for sessions/actions/failures first, then externalize leases/scheduler state before adding shared runners or cloud/device-farm orchestration.

**Real-device validation capacity is narrower than roadmap language:**
- Current capacity: `configs/harness/sample-harness.yaml` uses `run_count_default: 5` for phase-1 local runs, but `.github/workflows/real-device-acceptance.yml` defaults all workflow-dispatch run counts to `"1"`.
- Limit: the workflow does not meet the roadmap's phase-1 exit language of repeated-run confidence by default.
- Scaling path: raise default real-device run counts, or explicitly document that the current workflow is smoke-grade acceptance rather than phase-exit validation.

## Dependencies at Risk

**iOS execution depends on idb/idb_companion availability:**
- Risk: multiple iOS runtime paths depend on `idb`, and partial/failure behavior is often just configuration-sensitive rather than functionally unsupported.
- Files: `packages/adapter-maestro/src/toolchain-runtime.ts`, `packages/adapter-maestro/src/recording-runtime-ios.ts`, `packages/adapter-maestro/src/ui-inspection-tools.ts`
- Impact: contributor machines and self-hosted runners can report inconsistent iOS capability levels based on host setup.
- Migration plan: reduce hard dependency on `idb` where possible, or make host prerequisite checks stricter and more front-loaded in `doctor`/`describe_capabilities`.

## Missing Critical Features

**Enterprise governance described in docs is ahead of implementation:**
- Problem: roadmap and architecture docs describe RBAC, approval workflows, environment segmentation, secrets controls, compliance exports, and fine-grained policy scopes, but the live implementation is still coarse-profile YAML plus local audit JSON.
- Blocks: trustworthy enterprise positioning and any support claim that implies approval workflows or secrets-governed multi-environment deployment.
- Files: `docs/delivery/roadmap.md`, `docs/architecture/capability-map.md`, `docs/architecture/governance-security.md`, `configs/policies/access-profiles.yaml`, `packages/core/src/policy-engine.ts`

**Capability docs must not drift ahead of the live registry:**
- Problem: architecture capability prose can drift into describing target-state surfaces (device lifecycle helpers, approval/compliance features) that are not present in the current MCP registry; ADR-003 tool-catalog drift checks mechanically compare registry vs README catalogs, but prose docs still need manual truth checks against `packages/mcp-server/src/server.ts`.
- Blocks: external readers can overestimate current product maturity and support boundaries.
- Files: `docs/architecture/capability-map.md`, `docs/architecture/overview.md`, `packages/mcp-server/src/index.ts`, `packages/mcp-server/src/server.ts`

## Test Coverage Gaps

**Main CI remains simulator/host-oriented (real-device stays manual):**
- What's not tested: the default `CI` workflow runs unit/typecheck/dry-run layers; `platform-smoke.yml` additionally dogfoods the bundled CLI (`doctor`/`audit`/`run`) on an iOS simulator, Android emulator, and macOS host, but still does not exercise physical-device behavior, actual `idb` integration on contributor machines, or Android OEM user-space quirks.
- Files: `.github/workflows/ci.yml`, `.github/workflows/platform-smoke.yml`, `tests/README.md`, `.github/workflows/real-device-acceptance.yml`, `.github/workflows/ocr-smoke.yml`
- Risk: environment-specific regressions can merge while unit and dry-run layers remain green.
- Priority: High

**Android OEM/user-0 fallback is validated outside the standard CI path:**
- What's not tested: the Vivo/Oppo multi-user replay path and Android OEM text fallback logic rely on device-specific scripts and real-run validation.
- Files: `scripts/dev/android-oem-text-fallback.ts`, `scripts/dev/vivo-user0-login-adb-fallback.ts`, `docs/guides/vivo-oppo-multi-user-replay.md`, `scripts/validate-bounded-auto-remediation-real-run.ts`
- Risk: one of the most device-specific recovery paths has the weakest automated regression coverage.
- Priority: High

**Silent-failure paths are partially covered:**
- What's tested now: audit-sync failure observability (`auditSyncWarning` + structured diagnostic, `packages/core/test/session-audit-sync.test.ts`).
- What's still not tested: malformed persisted JSON recovery and partial-loss scenarios in filesystem-backed stores.
- Files: `packages/core/src/session-record-store.ts`, `packages/core/src/device-lease-store.ts`, `packages/core/src/action-record-store.ts`
- Risk: the system can still degrade from "auditable" to "best effort" in untested recovery paths.
- Priority: Medium

---

*Concerns audit: 2026-12-09 (M1–M5 baseline refresh)*
