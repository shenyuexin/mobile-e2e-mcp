# Platform Adapters and Framework Profiles

> This document defines the platform adapter backbone and framework instrumentation profiles.
> For code placement rules, see [adapter-code-placement.md](./adapter-code-placement.md).

## 1. Platform Adapter Backbone

The project uses a **platform-backbone + framework-profile** model. Platform adapters are the execution backbone (Android/iOS mobile, macOS native desktop via `native_macos`). Framework profiles (Native/RN/Flutter) are instrumentation quality layers on top, not separate execution backends.

```mermaid
flowchart TD
    A["MCP tools / session / policy / evidence"] --> B["Platform Adapter Backbone"]
    B --> C["Android Adapter"]
    B --> D["iOS Adapter"]
    C --> E["Native profile"]
    C --> F["React Native profile"]
    C --> G["Flutter profile"]
    D --> H["Native profile"]
    D --> I["React Native profile"]
    D --> J["Flutter profile"]
    F -. "supplemental debug lane" .-> K["RN / Metro signals"]
    G -. "bounded OCR/CV fallback" .-> L["Vision adapter"]
    B --> M["macOS native adapter (CONDITIONAL)"]
    M --> N["macos-ax-helper (Swift AXUIElement + CGEvent)"]
    M --> O["window screencapture -x -o -l + Vision OCR"]
```

---

## 1.1 macOS — Native Execution Backbone (Conditional)

`macos` is a first-class value in `SUPPORTED_PLATFORMS` with a `PlatformDescriptor`
(`formFactor: desktop`, `uiTreeFormat: apple_ax_json`, `defaultRunnerProfile: native_macos`,
`defaultDeviceId: macos-local`). Phase 1 turns the Phase 0 registry into a real
native execution backend, reported as `CONDITIONAL` in the capability matrix.

- **Prerequisites**: Darwin host, active GUI session, TCC Accessibility permission for
  the host terminal/Node process, and Screen Recording permission for window capture/OCR.
  `doctor` reports `macos_ax_trust` / `macos_screen_capture_trust` as `pass` or `warn`.
- **Native driver**: `runner/macos-ax-helper/main.swift` is compiled once via
  `xcrun swiftc -O` into a SHA-256-keyed cache and dispatched through
  `executeRunnerWithTestHooks`. Repo-local runs cache under `.cache/macos-ax-helper/`;
  external consumer workspaces use `M2E_MACOS_AX_HELPER_CACHE_DIR` or
  `os.tmpdir()/mobile-e2e-mcp-macos-ax-helper`, so they are never polluted. The
  source ships in the bundle at `bundle/macos-ax-helper/main.swift`. Eleven
  subcommands: `doctor`, `list-windows`, `describe-ui`, `ax-action`, `click`,
  `type-text`, `press-key`, `scroll`, `terminate`, `drag`, `polyline`. All output
  is structured JSON with explicit error codes.
- **Deterministic-first path**: `AXUIElement` semantic actions (`AXPress`,
  `AXShowMenu`, focus, set value) → verified frontmost `CGEvent` pointer/keyboard/
  scroll input → window-scoped `screencapture -x -o -l <CGWindowID>` with bounded
  Apple Vision OCR assertions. Desktop input fails closed with `FOCUS_MISMATCH`
  when the target bundle id is not frontmost.
- **Desktop lease red line**: all macOS sessions share one WindowServer cursor;
  `acquireLease` grants a host-wide exclusive lease even across different deviceIds.
  The host-wide lock uses the reserved device id `__macos_desktop_host__`, distinct
  from per-device ids such as `macos-local`, so nested acquisition cannot deadlock.
- **User-data red line**: `reset_app_state` refuses `uninstall_reinstall` /
  `keychain_reset`, requires an explicit `isolatedDataRoot` in an ephemeral sandbox,
  and never touches `~/Library/Containers`, `~/Library/Application Support`,
  `~/Library/Mobile Documents`, `~/Documents`, `~/Desktop`, `$HOME`, or `/`.
- **Native evidence**: `get_logs` uses `log show`; `get_crash_signals` scans
  `~/Library/Logs/DiagnosticReports` read-only. No `adb` / `simctl` / `devicectl` /
  `axe` / `wda` / `idb` command is ever constructed for `platform: "macos"`.
- **Phase 2 desktop additions**:
  - **Declarative YAML flows**: `run_flow` / `validate_flow` parse Maestro-style
    multi-document YAML and orchestrate native tools directly — no bash harness and
    no Maestro CLI. `launchApp.clearState: true` fails closed with `POLICY_DENIED`;
    only `clearState: { isolatedDataRoot: <sandbox> }` goes through the Phase 1
    sandbox guard. Unknown commands return `unsupported_flow_command:<name>`.
  - **Canvas gestures**: `perform_gesture` supports `drag`, `draw` (polyline),
    `double_tap` and `sequence`; normalized coordinates resolve against the target
    window frame (dry-run previews use 1280x800). `pinch` / `two_finger_tap` remain
    explicitly unsupported on macOS.
  - **Window recording**: `record_screen` uses `screencapture -v -x -R<x,y,w,h>`
    with TCC Screen Recording and visible-window preflight (fixed mode adds
    `-V<seconds>`). Background `start` / `stop` uses the injectable child-process
    path and honors `discardOnStop`. Output defaults to `.mov`.
  - **CLI / journey**: `run`, `verify`, `verify-journeys` and `verify-matrix` accept
    `macos` / `native_macos`. `explore --platform macos` and
    `verify --platform macos --explore` run bounded window-scoped Explorer passes;
    a macOS target still forces matrix concurrency to 1 (single WindowServer cursor).
- **Phase 3 desktop additions**:
  - The AX helper includes the menu bar only for unscoped `describe-ui`; a
    `--window-id` request returns strictly that window's subtree. `elementAtPath`
    accepts `menu/<child-index>...`, and `ax-action --identifier` falls back to a
    bounded menu-bar search (`depth 20`) after the window-tree search (`depth 40`).
  - HIG auditing uses the `macOS HIG 28pt pointer target` profile. AppKit roles
    `MenuBarItem`, `PopUpButton`, `RadioButton` join interactive audit rules;
    `ScrollArea`, `Outline`, `Table`, `SplitGroup` are edge-clip exempt.
  - `init` detects native macOS Xcode targets (`SDKROOT = macosx`) and SwiftPM
    AppKit/SwiftUI packages as `macos` / `native_macos`.
  - Unified CLI subcommands bind `workDir` to the caller's `cwd`, so an external
    repository's `.e2e/flows/*` and `output/*` resolve without `M2E_WORK_DIR`.
- **Phase 4 complete-parity additions**:
  - `doctor --platform macos` scopes checks to the desktop host (`xcrun swiftc`,
    macOS host, TCC trust) and skips Android/iOS probes; unscoped `doctor`
    remains unchanged and advertises `devices.macos`.
  - `@mobile-e2e-mcp/explorer` resolves `macos` hooks that normalize native AX
    JSON (`title`/`identifier`/`bundleIdentifier`/`axPath`), strip menu bar
    nodes, and skip window traffic-light controls. `verify --explore` forwards
    `appBundlePath` from `.e2e/config.yaml`.
  - `skills/macos-e2e-readiness` covers TCC, isolated sandbox roots, mixed
    AppKit/SwiftUI ownership, menu bar scoping, ink gestures, and focus;
    `suggest_known_remediation` routes macOS failures to it with a
    `macos-development` handoff.
  - Live real-window verification passes with 0 skips on an authorized Darwin
    host: scoped doctor, native flow, polyline ink gesture, menu bar tap,
    `.mov` recording, audit, capture and non-dry-run `verify --explore`.
- **Still unsupported after Phase 4**: install, record sessions, performance,
  multi-touch gestures, network policy diagnosis, JS Metro debug.
- **Maturity**: CONDITIONAL / reproducible-demo (native compile + doctor run
  unconditionally on Darwin; GUI-injection closed loop runs only when TCC
  Accessibility and Screen Recording are granted; Explorer is window-scoped).

---

## 2. Android Adapter

### Backends

- **ADB**: Primary communication layer. Device/app lifecycle, shell actions, logs, screenshots.
- **UIAutomator2**: Deterministic UI tree and interactions via `uiautomator dump`.

### Command Mapping

| Action | Command |
|---|---|
| list devices | `adb devices` |
| launch app | `adb shell monkey -p <package> -c android.intent.category.LAUNCHER 1` |
| stop app | `adb shell am force-stop <package>` |
| tap | `adb shell input tap <x> <y>` |
| type text | `adb shell input text '<escaped>'` |
| swipe | `adb shell input swipe <x1> <y1> <x2> <y2> <duration>` |
| perform_gesture (partial) | `adb shell input swipe` / `tap` for `drag`, 2-point `draw`, and `double_tap` (multi-point `draw`, `pinch`, and `two_finger_tap` are unsupported on plain `adb`) |
| screenshot | `adb exec-out screencap -p` |
| record_screen | `adb shell screenrecord` (fixed-duration or non-blocking `start`/`stop`) |
| hierarchy | `adb shell uiautomator dump /sdcard/ui.xml && adb shell cat /sdcard/ui.xml` |
| logs | `adb logcat` |
| back | `adb shell input keyevent 4` |
| home | `adb shell input keyevent 3` |

### Risks and Mitigations

- OEM fragmentation → compatibility matrix by API level and vendor
- Soft keyboard overlap → keyboard-state checks and normalized input paths
- Animation flakiness → animation disable profile in test env
- Permission dialogs variability → reusable permission-handler subflows

---

## 3. iOS Adapter

### Backends

| Backend | Platform | Role | Install |
|---|---|---|---|
| **AXe CLI** | macOS | Simulator UI automation (primary) | `brew install cameroncooke/axe/axe` |
| **WDA** | macOS + iOS | Physical device UI automation (primary) | Build from source, see [WDA Setup](../guides/wda-setup.md) |
| **xcrun simctl** | macOS | Simulator lifecycle, screenshots (secondary) | Ships with Xcode |
| **xcrun devicectl** | macOS | Physical device lifecycle (install/launch/terminate/logs/crashes) | Ships with Xcode 14+ |
| **idb** | macOS | Deprecated — legacy compatibility only | `pipx install fb-idb` |

### Backend Selection Logic

```
Simulator UDID (ABCD1234-...)  → AXe backend
Physical UDID   (00008110-...) → WDA backend
Environment variable override  → forced backend
```

| Variable | Values | Effect |
|---|---|---|
| `IOS_EXECUTION_BACKEND` | `axe`, `wda`, `simctl`, `devicectl`, `maestro`, `idb` | Force specific backend |

### Simulator Commands (AXe CLI — Phase 14+)

| Action | Command |
|---|---|
| tap | `axe tap -x <x> -y <y> --udid <udid>` |
| type text | `axe type "<text>" --udid <udid>` |
| swipe | `axe swipe --start-x <x1> --start-y <y1> --end-x <x2> --end-y <y2> --udid <udid>` |
| perform_gesture (AXe v2.2+) | `axe draw` / `axe drag` / `axe gesture pinch\|double-tap\|two-finger-tap --udid <udid>` |
| hierarchy | `axe describe-ui --udid <udid>` |
| displays (dual-display detection) | `axe displays --udid <udid>` |
| screenshot | `axe screenshot --udid <udid> --output <path>` |
| record_screen | `axe record-video --udid <udid>` (with `xcrun simctl io <udid> recordVideo` fallback; background `start`/`stop` omits `--follow-active-display` to avoid exclusive lock contention) |
| launch_app | `xcrun simctl launch` with `SIMCTL_CHILD_*` env injection (`launchEnv`), `launchArgs`, and `terminateRunning` |

Persistent `axe serve` read/capture transport pool:

- Non-HID read/capture commands (`describe-ui`, `displays`, `screenshot`, and `ping`) reuse a per-UDID persistent `axe serve` process pool with idle shutdown to reduce simulator inspection overhead.
- Set `M2E_DISABLE_AXE_SERVE=1` to opt out and force one-shot `axe` CLI calls.
- HID input commands (`tap`, `type`, `swipe`, `draw`, `drag`, `gesture`) remain one-shot invocations intentionally so `axe serve` does not accumulate `dtuhidd` virtual HID services in the simulator.

### Physical Device Commands (WDA — Phase 15+)

| Action | Mechanism |
|---|---|
| tap | HTTP POST to `localhost:8100/wda/tap` |
| type text | HTTP POST to `localhost:8100/wda/keys` |
| swipe | HTTP POST to `localhost:8100/wda/dragfromtoforduration` |
| hierarchy | HTTP GET to `localhost:8100/source` (transformed to compatible format) |
| screenshot | HTTP GET to `localhost:8100/screenshot` |
| lifecycle | `xcrun devicectl device install|process launch|info logs|info crashes` |

### Risks and Mitigations

- Code signing/provisioning complexity (real devices) → explicit signing runbooks
- WDA startup instability → health checks + warmup caching
- Sim vs real device behavior differences → split compatibility CI lanes
- System alerts interruptions → centralized alert handler service

---

## 4. Framework Profiles

### 4.1 Native Profile

- Deterministic tree-driven actions via platform-native automation backends.
- Strongest stability and highest assertion confidence.
- Recommended: native-first element locators (accessibility ID, resource-id, XCUI labels/identifiers).

### 4.2 React Native Profile

Dual-lane strategy:
1. **Automation lane**: native tree interaction (via Android/iOS adapter) as primary E2E execution.
2. **Debug lane**: RN/Metro console log and network snapshot evidence via `js-debug.ts`.

RN debug tools (console/network snapshots) are observability adapters, not complete E2E control backends.

### 4.3 Flutter Profile

- Tree quality depends on accessibility semantics and widget instrumentation.
- Custom-rendered surfaces may require OCR/CV fallback.
- Encourage semantic labels/test IDs in Flutter widgets.
- Deterministic tree path first, bounded OCR/CV fallback when semantics are insufficient.

### Framework Profile vs Platform Adapter

| Dimension | Platform Adapter | Framework Profile |
|---|---|---|
| Role | Execution backbone | Instrumentation quality layer |
| Scope | Android/iOS device control | Native/RN/Flutter behavior expectations |
| Replacement | Cannot be replaced by profiles | Does not replace platform adapters |
| Examples | ADB, AXe, WDA, devicectl | semantic label coverage, debug lane needs |

---

## 5. Compatibility Matrix Template

Maintain a matrix by:
- Platform: Android/iOS
- Runtime: emulator/simulator/real device
- Framework: native/RN/Flutter
- Automation backend: ADB/AXe/WDA/devicectl
- Reliability grade: A/B/C

Mandatory columns:
- Required app instrumentation
- Supported system-UI/webview scope
- Allowed fallback levels
- Known caveats and exclusions

See [platform-implementation-matrix.zh-CN.md](./platform-implementation-matrix.zh-CN.md) for the current matrix.
