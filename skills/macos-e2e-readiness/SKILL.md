---
name: macos-e2e-readiness
description: Use when macOS desktop E2E flows are flaky, native AX trees disagree with screenshots, menu bar or multi-window scope is ambiguous, TCC permissions or isolated sandbox state are suspected, or retries hide the real desktop readiness contract gap.
---

# macOS E2E Readiness

## Overview

Use this skill after `mobile-e2e-readiness-baseline` when the problem is clearly macOS-specific. The goal is to turn vague "pointer timing" or "just add waits" debates into desktop-specific contract fixes around TCC trust, window scope, stable `NSAccessibility` identifiers, mixed AppKit/SwiftUI ownership, and isolated state.

## When to Use

- Native macOS E2E is flaky on a Darwin host
- `inspect_ui` finds a control but `tap_element` misses it
- Window focus, menu bar, or multiple windows change the target
- Ink/overlay content is visible in a screenshot but absent from the AX tree
- TCC Accessibility or Screen Recording trust is uncertain
- Retries pass later and the team is debating coordinates vs selectors

Do not use this before the baseline skill while the failure is still cross-platform.

## Inheritance Rule

This skill extends `mobile-e2e-readiness-baseline`. Do not redefine shared terms such as deterministic entry, stable locators, ready/busy/blocked state, reset semantics, transition stability, evidence hooks, or remediation path. Answer what they mean on the macOS desktop host.

## Quick Reference

| macOS layer | Question to ask first | Typical app-side fix |
|---|---|---|
| Host trust | Are Accessibility, Screen Recording, and an active GUI session present? | Grant TCC to the host terminal/Node process; run in a GUI session |
| Window scope | Does the target belong to a specific `windowId` or the menu bar (`menu/...`)? | Pass `appId`/`windowId`; scope to the app window, never the system menu |
| AX identity | Do controls expose stable `NSAccessibility` identifiers? | Set `accessibilityIdentifier` / `NSUserInterfaceItemIdentifier` |
| Mixed ownership | Is the target AppKit-owned, SwiftUI-hosted, or a custom `NSView`? | Define one actionable owner and one stable identifier |
| Ink/overlay | Is content drawn in CoreGraphics with no AX node? | Provide `get_screen_summary`/OCR evidence or a synthetic AX node |
| Input | Does the view accept first responder and real mouse events? | Override `acceptsFirstResponder`, `mouseDown`, `mouseDragged`, `mouseUp` |
| State | Can automation tell READY, busy, interrupted, and reset state? | Expose explicit stage labels and identifiers |
| Sandbox | Did the run use an isolated data root instead of real host data? | Route reset/clear operations to a test-only sandbox root |

## Prerequisites: TCC and Host Readiness

Run `doctor --platform macos --json` first. Required checks:

- `macos desktop host` = pass (`process.platform === "darwin"`)
- `macos_ax_trust` = pass (System Settings > Privacy & Security > Accessibility)
- `macos_screen_capture_trust` = pass (Screen Recording)
- active GUI session (no headless/SSH-only session)

If a TCC check is `warn`, stop and fix permissions before tuning selectors or delays. `doctor --platform macos` never probes Android/iOS devices.

## Isolated Sandbox Root

Real host directories are off-limits: `~/Library/Application Support`, `~/Library/Containers`, `~/Library/Mobile Documents`, `~/Documents`, `~/Desktop`, `/`, `$HOME`.

- Use `isolatedDataRoot` or a test-only override env (for example `E2E_SANDBOX_MODE=isolated`) for `clearState`/`reset_app_state`.
- In flows, prefer `launchApp.clearState: { isolatedDataRoot: '<sandbox>' }`; bare `clearState: true` fails closed.
- Keep evidence and caches under the repo's `.cache/` or the run's isolated output root.
- Verify the resolved sandbox path with realpath before creating it; reject paths that resolve into protected host directories.

## AppKit / SwiftUI Mixed Surfaces

- SwiftUI views inside `NSHostingView` expose `accessibilityIdentifier` through AX; verify the actual AX label/identifier rather than assuming the SwiftUI source value.
- AppKit controls need `NSUserInterfaceItemIdentifier` plus an AX-compatible role/action (`AXPress`).
- Custom `NSView` ink surfaces have no AX text. Use `get_screen_summary`, OCR, or a dedicated status label to prove readiness.
- A disabled control (`enabled: false`) must not be tapped by unattended exploration; expose a separate state label instead.

## Multi-Window and Menu Bar Scope

- Window-scoped AX paths look like `w0/...`; use `windowId: 0` only when intentionally including the menu bar.
- Menu items are `menu/...`; unattended exploration must strip them so it never clicks the Apple menu or Quit.
- When an action targets a menu item, use its stable identifier (for example `menu-reset-stage`) and verify the resulting stage label.
- With several windows on screen, select the main/frontmost window explicitly; do not assume the first AX child is the target.

## Custom Ink / Overlay Readiness

- Screenshot and AX are different evidence planes: a CoreGraphics overlay can render text that AX does not expose.
- Prove canvas readiness by inspecting live window bounds, then post a polyline `draw` gesture with absolute screen coordinates and re-check a stroke counter or OCR text.
- Use `record_screen` for window-scoped `.mov` evidence; verify the output file exists and is non-empty.
- Coordinate origin: AppKit uses bottom-left; AX and CoreGraphics windows use top-left. Recompute from live `inspect_ui`/window bounds instead of hardcoding.

## Keyboard Shortcut and Focus Readiness

- Install a local `NSEvent` monitor in the fixture/app for deterministic shortcuts (for example `cmd+shift+r`).
- Ensure the target view overrides `acceptsFirstResponder` and handles `mouseDown`/`mouseDragged`/`mouseUp` if it must receive pointer gestures.
- After a shortcut or tap, assert a stage label change (`extendedWaitUntil`) rather than sleeping a fixed amount.

## Symptom → Next Action

| Symptom | Next action |
|---|---|
| `macos_ax_trust` warn | Grant Accessibility to the host process; rerun `doctor --platform macos` |
| `macos_screen_capture_trust` warn | Grant Screen Recording; rerun `doctor --platform macos` |
| `inspect_ui` finds node but tap misses | Recompute live frame; verify window focus and AX coordinates |
| Explorer taps window traffic lights or Quit | `MenuBar`/`WindowControl` nodes are skipped automatically; use stable `NSAccessibility` identifiers to disambiguate repeated button titles |
| Circuit breaker trips on no-navigation taps | Exclude disabled/unlabeled controls; expose a stage label instead |
| Overlay text missing from AX | Use `get_screen_summary`/OCR or add a synthetic status label |
| Menu reset does not change stage | Confirm `menu/...` identifier and verify `STAGE_RESET_FROM_MENU` |
| `clearState` rejected | Provide an allowed `isolatedDataRoot`; never target host data dirs |

## Repo Toolchain Hints

- `doctor --platform macos --json` — host, swiftc, TCC, and `macos-local` device readiness
- `inspect_ui` — window-scoped AX hierarchy with `axPath`, `identifier`, and frames
- `get_screen_summary` — screenshot/OCR evidence for graphic-only surfaces
- `explain_last_failure` — attribute the failing layer before proposing a fix
- `run_flow` with `platform: macos` — native declarative desktop flow
- `verify --platform macos --explore` — bounded window-scoped Explorer stage

Handoff: after the desktop readiness gap is identified, move to `macos-development` for the app-side fix.
