# SDK Migration & Thin Wrappers

Practical guide for downstream multi-worktree E2E consumers: replace bespoke
wrapper logic with `@shenyuexin/mobile-e2e-mcp/sdk` exports and unified
MCP/CLI primitives. Everything below is vendor-neutral OSS surface — no
app-specific glue required.

Related decisions: [DECISIONS.md](../architecture/DECISIONS.md) (ADR-004
three-layer surface, ADR-005 downstream glue promotion policy).

## 1. Geometry 2.0 audit: wrapped chips & window-aware bounds

If your runner hand-rolled chip/pill overflow checks or special-cased
secondary-display coordinates, delete that logic and use the primitives:

```ts
import {
  auditUiNodes,
  detectWrappedChips,
  resolveWindowAwareAuditScreenBounds,
} from "@shenyuexin/mobile-e2e-mcp/sdk";

// Standalone chip detection (defaults: keywords chip/pill/template/grade/tag,
// max height 44pt, max width 180pt).
const chips = detectWrappedChips(nodes, {
  chipKeywords: ["chip", "pill", "template", "grade", "tag"],
  maxChipHeightPt: 44,
  maxChipWidthPt: 180,
});

// Or ask the audit itself (also available as the `audit_ui_surface`
// `checkWrappedChips` MCP/CLI input option):
const report = auditUiNodes(nodes, {
  platform: "macos",
  checkWrappedChips: true,
  maxChipHeightPt: 44,
  maxChipWidthPt: 180,
});
report.wrappedChips; // UiAuditWrappedChipFinding[] | undefined
report.issueCounts.wrappedChips;

// macOS window-aware screen rect (offset/secondary displays):
const screenRect = resolveWindowAwareAuditScreenBounds(nodes, {
  width: 1920,
  height: 1080,
});
```

## 2. Unified CompactUiNode & macOS tap fallback

`inspect_ui` with `compact: true` now emits one normalized node shape on
Android, iOS, and macOS. Drop per-platform field mapping in your runner:

```ts
interface CompactUiNode {
  id?: string;       // resourceId / accessibility id / axPath / node-<index>
  label?: string;    // visible text or content description
  role?: string;     // class name (e.g. "Button", "android.widget.Button")
  value?: string;
  enabled?: boolean;
  clickable?: boolean;
  bounds?: string;   // "[x,y][x,y]" string form
  frame?: { x: number; y: number; width: number; height: number };
}
```

macOS `tap_element` tries native AXPress first. When the AX action is
unsupported, recommends fallback, or does not perform, it deterministically
clicks the resolved AX frame center via CGEvent and records the substitution
on `TapElementData` — check these instead of inferring from logs:

```ts
const result = await client.invoke("tap_element", { /* ... */ });
if (result.data.fallbackUsed) {
  result.data.fallbackStrategy; // "cg_event_click"
  result.data.fallbackReason;   // why AXPress was bypassed
}
```

## 3. AXe HID quarantine: structured detection

Simulator AXe HID failures used to surface only as stderr text. Detect them
once and branch on structured fields:

```ts
import { isAxeHidQuarantinedError } from "@shenyuexin/mobile-e2e-mcp/sdk";

if (isAxeHidQuarantinedError(error)) {
  // DTUHID initial guest barrier timed out / quarantined stream:
  // restart the simulator guest instead of retrying input.
}
```

Every `ToolResult` can now carry these fields (attached automatically by
the composed runtime and by `type_into_element` quarantine paths):

```ts
result.quarantined;  // boolean | undefined
result.recoveryHint; // "… xcrun simctl shutdown <udid> && xcrun simctl boot <udid>"
```

`verify` failure packets expose the same fields at packet level
(`quarantined`, `recoveryHint`) so CI triage never has to grep logs.

## 4. Desktop host safety: sandbox dirs, host lock, crash reports

Multi-worktree runners sharing one macOS host should serialize desktop
runs and isolate state per run:

```ts
import {
  acquireMacHostLock,
  collectMacosDiagnosticReports,
  inspectMacHostLock,
  releaseMacHostLock,
  resolveIsolatedSandboxDir,
  withMacHostLock,
} from "@shenyuexin/mobile-e2e-mcp/sdk";

// Symlink-safe per-run sandbox: throws if runId escapes the base dir
// (including via a symlinked run segment).
const sandboxDir = resolveIsolatedSandboxDir("/tmp/e2e-sandboxes", runId);

// Serialize whole desktop runs on this host (stale locks are reclaimed
// when the owner pid is dead or older than the stale window).
await withMacHostLock(async () => {
  await runDesktopSuite({ sandboxDir });
}, { timeoutMs: 120_000 });

// Or manage the lock manually:
const handle = await acquireMacHostLock({ timeoutMs: 120_000 });
try {
  const status = await inspectMacHostLock();
  // status: { locked, pid, acquiredAt, stale }
} finally {
  await releaseMacHostLock(handle);
}

// Read-only native crash evidence (also wired into macOS get_crash_signals):
const reports = await collectMacosDiagnosticReports({
  appName: "MyApp",
  sinceMs: 10 * 60_000,
});
```

## Migration checklist

- [ ] Replace local chip/overflow heuristics with `detectWrappedChips` /
      `checkWrappedChips`.
- [ ] Replace 0-origin screen-rect math on macOS with
      `resolveWindowAwareAuditScreenBounds`.
- [ ] Read `CompactUiNode.frame` instead of parsing platform bounds
      strings per OS.
- [ ] Branch on `result.quarantined` / `result.recoveryHint`; delete
      stderr substring matching.
- [ ] Route per-run state through `resolveIsolatedSandboxDir` and
      serialize host runs with `withMacHostLock`.
