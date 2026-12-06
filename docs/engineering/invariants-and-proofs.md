# Implicit Invariants, Counterexamples, and Proof Ledger

This document captures the implicit system invariants across `@mobile-e2e-mcp/core`, `@mobile-e2e-mcp/adapter-maestro`, `@mobile-e2e-mcp/explorer`, and `@shenyuexin/mobile-e2e-mcp`, along with formal proofs or counterexamples discovered during verification and links to the property tests that enforce them.

---

## Summary Table

| ID | Subsystem | Invariant | Status | Property Test / Enforcement |
| :--- | :--- | :--- | :--- | :--- |
| I-1 | `core` | Path-segment containment (no traversal via `.` / `..` / separators) | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-2 | `core` | Lease mutual exclusion & atomic `releaseLease` ownership check | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-3 | `core` | `removeLease` postcondition: `loadLeaseByDevice(...) === undefined` (incl. legacy) | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-4 | `core` | macOS desktop host lock never self-deadlocks on any `deviceId` | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-5 | `core` | `recoverStaleLeases` recovers stale AND corrupted/NaN-heartbeat leases | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-6 | `core` | `runExclusive` lock-leak freedom under exceptions in hooks or tasks | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-7 | `core` | Policy monotonicity: explicit `deny` overrides `allow` (`isToolAllowedByProfile` & `isReplayAllowedByPolicy`) | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-8 | `core` | Interruption rule matching never vacuously matches empty signatures | **Counterexample fixed** | `packages/core/test/invariants-property.test.ts` |
| I-9 | `core` | Corrupted JSON files never crash lease/action/session list/load scans | **Proved & tested** | `packages/core/test/invariants-property.test.ts` |
| I-10 | `adapter-maestro` | XML entity decoding is single-pass (no double-unescape) | **Counterexample fixed** | `packages/adapter-maestro/test/bug-history-property.test.ts` |
| I-11 | `adapter-maestro` | Bounds geometry non-negativity (`width >= 0, height >= 0`, overlap in `[0,1]`) | **Counterexample fixed** | `packages/adapter-maestro/test/bug-history-property.test.ts` |
| I-12 | `explorer` | Circuit breaker threshold bounds & counter conservation | **Counterexample fixed** | `packages/explorer/test/bug-history-property.test.ts` |
| I-13 | `explorer` | Rule evaluator priority order & invalid-regex total safety | **Proved & tested** | `packages/explorer/test/bug-history-property.test.ts` |
| I-14 | `explorer` | `PageRegistry` & `StateGraph` count/index conservation | **Proved & tested** | `packages/explorer/test/bug-history-property.test.ts` |

---

## Detailed Invariants, Proofs & Counterexamples

### I-1: Path-Segment Containment
- **Formal Statement**: For every persistence helper `build*RelativePath(seg)` in `packages/core`, `path.resolve(root, rel)` must remain strictly inside `path.resolve(root, evidenceRoot)`.
- **Counterexample Found**: Previously `assertSafeSegment` / `assertSafeId` / `assertSafeSessionId` checked only `/^[A-Za-z0-9._:-]+$/`. Passing `seg = ".."` (or `"."`) matched the regex (`'.'` is in `[A-Za-z0-9._:-]`), allowing `path.posix.join(root, "..")` to escape the evidence subdirectory.
- **Fix**: Centralized `assertSafePathSegment` in `packages/core/src/fs-utils.ts` explicitly rejects empty strings, `"."`, `".."`, any occurrence of `".."`, and characters outside the allowed segment pattern.
- **Proof**: Any accepted string `s` is non-empty, contains no `/` or `\`, contains no `..`, and is not `.`. Joining `s + ".json"` or `platform + "-" + s + ".json"` onto an evidence directory yields a single direct child filename under that directory.

### I-2: Atomic Lease Mutual Exclusion (`acquireLease` / `releaseLease`)
- **Formal Statement**: At most one active session owns `(platform, deviceId)` at any point; `releaseLease(repoRoot, { sessionId: B, ... })` cannot delete a lease currently owned by `A` (`A !== B`).
- **Counterexample Found**: `releaseLease` previously read `loadLeaseByDevice` and then called `removeLease` *outside* `withDeviceLeaseLock`. Under concurrent `releaseLease(A)` and `acquireLease(B)` (after `A`'s session closed), `releaseLease(A)` could pass the owner check for `A`, stall, and then unlink `B`'s newly persisted lease.
- **Fix**: `releaseLease` in `packages/core/src/execution-coordinator.ts` now executes its load + owner check + unlink inside `withDeviceLeaseLock`.
- **Proof**: Every mutating operation on `(platform, deviceId)` (`acquireLease`, `releaseLease`, `updateLeaseState`, `refreshHeartbeat`, `recoverStaleLeases`) acquires the per-device `mkdir(..., { recursive: false })` lock directory before reading/writing/unlinking the lease record.

### I-3: `removeLease` Clean Postcondition
- **Formal Statement**: After `await removeLease(repoRoot, platform, deviceId)` resolves without error, `await loadLeaseByDevice(repoRoot, platform, deviceId) === undefined`.
- **Counterexample Found**: `loadLeaseByDevice` reads from primary `coreEvidencePaths.leases()` and falls back to `legacyCoreEvidencePaths.leases()`, while `removeLease` previously unlinked only the primary path. If a legacy lease existed, `removeLease` left it intact so `loadLeaseByDevice` still returned a lease.
- **Fix**: `removeLease` in `packages/core/src/device-lease-store.ts` unlinks both the primary and legacy lease file paths.

### I-4: macOS Host-Wide Lock Collision Freedom
- **Formal Statement**: For every `deviceId`, `acquireLease(repoRoot, { sessionId, platform: "macos", deviceId })` must terminate in bounded time without self-deadlock.
- **Counterexample Found**: `execution-coordinator.ts` previously acquired `withDeviceLeaseLock(repoRoot, "macos", "__macos_desktop_host__", ...)` and then called `acquireDeviceLease()` which called `withDeviceLeaseLock(repoRoot, "macos", input.deviceId, ...)`. Passing `deviceId = "__macos_desktop_host__"` caused non-reentrant self-deadlock until timeout.
- **Fix**: Host-wide macOS serialization now uses a dedicated lock path (`__host__macos_desktop.lock`) via `withLockDirectory`, disjoint from every per-device lock path `${platform}-${deviceId}.lock`.

### I-5: Stale & Corrupted Lease Recovery Liveness
- **Formal Statement**: If a persisted lease cannot demonstrate a fresh heartbeat (`now - Date.parse(lease.heartbeatAt) <= staleAfterMs`), `recoverStaleLeases` must reclaim it.
- **Counterexample Found**: `execution-coordinator.ts` line 266 had `if (Number.isNaN(heartbeatAt) || now - heartbeatAt <= staleAfterMs) continue;`, making any lease with a corrupted/non-ISO `heartbeatAt` permanently unrecoverable.
- **Fix**: Inverted the NaN guard to `if (!Number.isNaN(heartbeatAt) && now - heartbeatAt <= staleAfterMs) continue;` so unparseable timestamps are recovered.

### I-6: Session Scheduler Lock-Leak Freedom
- **Formal Statement**: In `runExclusive`, once `.locks/${sessionId}.lock` is created, it is unconditionally removed on exit regardless of exceptions in timeline logging, `markBusy`, `refreshHeartbeat`, `task`, or `markIdle`.
- **Counterexample Found**: Previously `appendSessionTimelineEvent` and `markBusy` ran *after* `acquireSessionLock` and *outside* the `try { ... } finally { await lock.release(); }` block, and `await markIdle(...)` preceded `await lock.release()` without a nested `try/finally`. Any error in those calls leaked the lock directory.
- **Fix**: `session-scheduler.ts` now delegates lock acquisition and cleanup to `withLockDirectory`, with a nested `try/finally` inside the task wrapper so `markIdle` failure cannot bypass `rm(lockPath)`.

### I-7: Policy Deny-Overrides-Allow Monotonicity
- **Formal Statement**: For every `AccessProfile` `{ allow, deny }`, if scope `s ∈ deny`, no operation requiring solely `s` is allowed, and replay never authorizes a scope in `deny`.
- **Counterexample Found**: `isReplayAllowedByPolicy(profile, false)` checked `profile.allow.includes("tap") || profile.allow.includes("swipe")` without checking `profile.deny`, permitting replay even when `tap` and `swipe` were explicitly listed in `deny`.
- **Fix**: `isReplayAllowedByPolicy` in `packages/core/src/policy-engine.ts` now checks `!profile.deny.includes("tap")` and `!profile.deny.includes("swipe")`.
- **Scope Audit Note**: `requiredPolicyScopesForTool` intentionally maps read-only/utility tools outside the explicit tool list (e.g., `get_session_state`, `export_session_flow`, `validate_flow`) to `[]` so `read-only` profiles can inspect session state and validate flows without mutation scopes.

### I-8: No Vacuous Interruption Rule Matching
- **Formal Statement**: A `signature` with zero specified constraints (`requiredSignals`, `anyText`, `ownerPackage`, `ownerBundle`, `containerRole` all absent/empty) must never match arbitrary screens.
- **Counterexample Found**: `signalMatchesRule` previously checked each optional field via `if (field) { ... }` and ended with `return true`, causing any rule with `{ signature: {} }` to match every `signals` array (including `[]`).
- **Fix**: `signalMatchesRule` now returns `false` unless at least one signature constraint is non-empty.

### I-9: Fault-Tolerant Persistence Scans
- **Formal Statement**: Malformed JSON or wrong-shape records in lease/action/session directories must not throw unhandled exceptions from `listLeases`, `loadLeaseByDevice`, or `listActionRecordsForSession`.
- **Proof**: Each reader wraps `JSON.parse` in `try/catch`, validates structural predicates (`isDeviceLease`, `isSessionRecordShape`), and skips corrupt/unrecognized entries.

### I-10: Single-Pass XML Entity Decoding
- **Formal Statement**: `decodeXmlText` must decode XML entities in one left-to-right pass so literal `&amp;#10;` decodes to `&#10;`, never `\n`, and `&amp;#39;` decodes to `&#39;`, never `'`.
- **Counterexample Found**: Previously `decodeXmlText` ran 7 sequential `.replaceAll(...)` passes where `.replaceAll("&amp;", "&")` ran before `.replaceAll("&#10;", "\n")` and `.replaceAll("&#39;", "'")`. Thus `"&amp;#10;"` became `"&#10;"` and was re-interpreted into `"\n"`, corrupting literal entity text.
- **Fix**: Replaced the 7 sequential `.replaceAll(...)` passes with a single-pass regex lookup (`XML_ENTITY_REGEX` + `XML_ENTITY_MAP`), fast-pathed with `!value.includes("&")`.

### I-11: UI Bounds Geometry Non-Negativity
- **Formal Statement**: Valid `UiBounds` satisfy `width >= 0` and `height >= 0`; `calculateBoundsOverlapRatio(a, b)` is always in `[0, 1]`.
- **Counterexample Found**: `parseUiBounds("[100,100][10,10]")` previously returned `{ width: -90, height: -90 }`. When two inverted boxes overlapped (or with itself), `overlapArea / leftArea` divided negative-or-positive values without checking `right.width <= 0 || right.height <= 0`.
- **Fix**: `parseUiBounds` rejects inverted boxes (`right < left || bottom < top` returns `undefined`) and `calculateBoundsOverlapRatio` guards `left.width <= 0 || left.height <= 0 || right.width <= 0 || right.height <= 0`.

### I-12: Explorer Circuit Breaker Bounds & Conservation
- **Formal Statement**: `threshold` is always a positive integer `>= 1`; `recordPageSuccess` and `resetCircuit` restore both `currentPageFailures = 0` and `consecutiveFailedPages = 0`; `shouldSkipPage(s) === (s.currentPageFailures >= s.threshold)` and `isCircuitOpen(s) === (s.consecutiveFailedPages >= 2 * s.threshold)`.
- **Counterexample Found**: `createCircuitBreaker(0)` or `createCircuitBreaker(NaN)` previously allowed immediate trip on `0` failures (`0 >= 0`) or silent non-tripping (`NaN >= NaN === false`).
- **Fix**: `createCircuitBreaker` normalizes invalid/non-positive thresholds to `DEFAULT_THRESHOLD` (3) and floors positive finite floats.

### I-13: Explorer Rule Evaluator Determinism & Total Safety
- **Formal Statement**: Disabled rules (`enabled === false`) never match; malformed regex patterns in `screenTitlePattern`, `elementLabelPattern`, `ownerPackagePattern`, `appIdPattern`, or `resourceIdPattern` never throw; highest-priority matching rule wins regardless of insertion order.
- **Proof**: `orderedRules` sorts descending by `priority ?? 0`, filters by `enabled !== false` and action bucket, and `matchesRegexSafely` catches `SyntaxError` during compilation and caches `null` so invalid patterns return `false`.

### I-14: Explorer `PageRegistry` & `StateGraph` Conservation
- **Formal Statement**: In `PageRegistry`, `count === getEntries().length` and `getEntry(e.id) === e` for every entry `e`; `hashVisibleTexts` is invariant under permutation of child text order. In `StateGraph`, `getSummary().edgeCount === committedEdgeCount + rejectedEdgeCount` and `registerState` is idempotent.
- **Proof**: `PageRegistry` updates `this.entries` and `this.byId` atomically inside `register()`; `hashVisibleTexts` trims, lowercases, filters non-empty strings, and `.sort()`s before hashing. `StateGraph.getSummary()` partitions every edge in `edges.values()` by `edge.committed`.
