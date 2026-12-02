# 跨平台实现矩阵（Android / iOS / React Native / Flutter）

本文档用于把“能力定义”映射为“平台可执行基线”，并标注支持等级、限制、fallback 与治理要求。

---

## 1. 支持等级定义

- **Supported**：可稳定用于生产级自动化。
- **Partial**：可用但有明确限制，需要附带 caveat。
- **Unsupported**：当前不提供或仅概念设计。

---

## 2. 能力矩阵（当前仓库基线）

> 说明：本矩阵区分“当前已验证基线”和“目标态”。若与 schema/配置存在差异，以“当前基线”优先。
> macOS 自 Phase 1 起具备 `Conditional` 桌面执行底座，Phase 2 补齐声明式 YAML Flow、Canvas 手势、窗口录屏与 CLI `run`/`verify`（`native_macos` / AXUIElement + CGEvent + screencapture），前置条件与红线详见第 3 节 macOS 小节。

| 能力域 | Android | iOS | React Native | Flutter | Preconditions | Determinism Tier | Allowed Fallback | Required Scope(示例) | Emitted Telemetry/Artifacts | 关键 Caveat |
|---|---|---|---|---|---|---|---|---|---|---|
| Device/App 生命周期 | Supported | Supported | 复用平台能力（Supported） | 复用平台能力（Android Supported, iOS Partial） | device lease + valid app id | D0 | 无 | install/uninstall/clear-data | lifecycle events, install logs | 设备租约冲突需调度层兜底 |
| UI inspect/query/resolve | Supported | Partial（AXe hierarchy 基线，真机 WDA Phase 15+） | 复用平台 + debug 补充（Partial+） | 依赖语义质量（Partial） | app foreground + inspect permission | D0 | D1（OCR） | inspect/screenshot | ui tree snapshot, query traces | iOS 与 Flutter 语义覆盖不均 |
| tap/type/wait/flow | Supported | Partial（AXe / WDA 路径） | 复用平台执行 lane（Partial） | Android Partial，iOS Partial | resolved target + write scope | D0 | D1/D2（有界） | tap/type/swipe | action outcome, attempts, timeline | post-condition 校验必须开启 |
| interruption handling | Supported（规则基线） | Supported（规则基线） | 复用平台 interruption flow | 复用平台 interruption flow | pre/post guard enabled | D0 | D1（未知中断仅证据化） | interrupt / interrupt-high-risk | interruption events, screenshot/tree bundle | 高风险自动处置默认禁用 |
| UI 结构体检与基线门禁（`audit_ui_surface`） | Supported | Supported（AXe / WDA UI tree） | 复用平台能力 | 复用平台能力 | app foreground + inspect permission | D0 | 无 | inspect | structured audit + baseline ratchet diff | `baselinePath` / `baselineMode` 为纯确定性树对比；Geometry 2.0 增加 `hitTargetBites`、`floatingOcclusions`、`containmentViolations`、`truncation` 四类几何检查 |
| 画布/多点手势（`perform_gesture`） | Partial（`adb` `drag` / 2-point `draw` / `double_tap`） | Simulator Supported（AXe `draw`/`drag`/`pinch`/`double_tap`/`two_finger_tap`）；真机 Supported（WDA W3C Pointer Actions：`draw`/`drag`/`pinch`/`double_tap`/`two_finger_tap`，支持 `segmentDurationsMs` 与 `coordinateOrigin`） | 复用平台能力 | 复用平台能力 | resolved bounds / canvas coordinates + write scope | D0 | 无 | tap/swipe | gesture outcome, attempts, timeline | 常规控件仍优先 `tap_element` / `scroll_only`；真机 WDA 需 iproxy 转发 |
| 录屏证据（`record_screen`） | Supported（`adb shell screenrecord`） | Simulator Supported（`axe record-video` + `simctl` 兜底）；真机 `UNSUPPORTED_OPERATION` | 复用平台能力 | 复用平台能力 | valid session / target + evidence scope | D0 | `simctl` 兜底 | evidence / inspect | MP4 artifact / `discardOnStop` | 单段 180s 上限；支持 `start`/`stop` 与 `SIGINT`/`SIGTERM` 同步清理 |
| OCR fallback | 有界支持 | 有界支持 | 有界支持 | 有界支持（更常见） | deterministic fail + policy allow + confidence gate | D1 | D2（仅显式放行） | ocr-action（目标） | OCR output, confidence, fallback trace | 当前 scope 粒度仍在演进 |
| JS debug observability | N/A | N/A | Supported（snapshot 模式） | N/A | Metro inspector reachable + read scope | D0（只读观测） | 无 | js-debug-read（目标） | console/network snapshots | 非 full debugger，不替代执行面 |
| governance/policy guard | Supported | Supported | Supported | Supported | policy profile loaded | N/A | N/A | read-only/interactive/full-control | policy decision logs, audit records | 策略失败需 fail-closed |

---

## 3. 平台关键限制

### Android

- OEM 差异导致弹窗和权限行为碎片化。
- 建议使用 vendor profile 承载差异规则。

### iOS

- 当前仓库 iOS 模拟器使用 AXe CLI，真机使用 WDA（Phase 15+）；`idb` 已废弃。
- iOS 模拟器 AXe 只读/采集命令（`describe-ui` / `displays` / `screenshot` / `ping`）默认复用按 UDID 维护的常驻 `axe serve` 传输池（支持 `M2E_DISABLE_AXE_SERVE=1` 关闭），HID 输入命令保持单次调用以规避 `dtuhidd` 虚拟 HID 服务积累。
- selector 能力边界需对调用方显式暴露。

### macOS（Phase 1，Conditional）

- **支持等级：Conditional（native_macos / AXUIElement + CGEvent + window screencapture）**。前置条件：Darwin 宿主 + 活跃 GUI 会话 + TCC 辅助功能与屏幕录制授权。`doctor` 以 `macos_ax_trust` / `macos_screen_capture_trust` 呈现 `pass` / `warn`。
- **一等原语**：`launch_app` / `terminate_app` / `reset_app_state`（仅隔离沙盒）、`inspect_ui` / `query_ui` / `resolve_ui_target` / `wait_for_ui` / `wait_for_ui_stable` / `audit_ui_surface`、`tap` / `tap_element`（左右键、修饰键）/ `type_text` / `type_into_element` / `press_key` / `scroll_only` / `navigate_back`、`take_screenshot` / `capture_element_screenshot`、`get_logs` / `get_crash_signals` / `collect_debug_evidence`。
- **确定性优先**：AXUIElement 语义动作 → 校验前台 bundleId 后的 CGEvent 键鼠/滚轮 → 窗口级 `screencapture -x -o -l <CGWindowID>` + 有界 Apple Vision OCR。焦点冲突返回结构化失败；无可见窗口时 fail-closed，绝不截全桌面。
- **租约与安全红线**：macOS 全部会话共享宿主光标，跨 deviceId 仍互斥；`reset_app_state` 拒绝真实用户目录（`/`、`$HOME`、`~/Library/Containers`、`~/Library/Application Support`、`~/Library/Mobile Documents`、`~/Documents`、`~/Desktop`），仅允许 `os.tmpdir()` / `/private/var/folders` / `<repoRoot>/.tmp` / `.e2e-sandbox` 等隔离目录。
- **零移动命令**：`platform: "macos"` 下绝不构造 `adb` / `simctl` / `devicectl` / `axe` / `wda` / `idb` 命令。
- **Phase 2 新增（Conditional）**：`run_flow` / `validate_flow` 原生声明式 YAML 执行器（无 bash/Maestro CLI，`launchApp.clearState: true` 直接 `POLICY_DENIED`）、`perform_gesture`（`drag` / `draw` / `double_tap` / `sequence`；`pinch` / `two_finger_tap` 仍不支持）、`record_screen`（`screencapture -v -x -R...` 窗口录屏，fixed 加 `-V`，后台 start/stop 支持 `discardOnStop`，默认 `.mov`）；CLI `run` / `verify` / `verify-journeys` / `verify-matrix` 一等支持 `macos` / `native_macos`，Explore 仍明确拒绝（退出码 2），含 macos target 的矩阵强制并发 1。
- **仍未实现（Phase 3+）**：`install_app`、录制会话、性能测量、多点手势、网络策略诊断、JS Metro 调试、Explore 遍历。
- **成熟度**：reproducible-demo；Darwin 宿主无条件实编 helper 与靶场并运行 doctor，GUI 注入闭环仅在 TCC 辅助功能授权后运行。

### React Native

- Debug 能力是 observability lane，不等价于 full debugger。
- 自动化执行仍依赖平台 adapter。

### Flutter

- 语义标签质量决定 deterministic 成功率。
- 对 custom-painted 场景 fallback 频率较高。

---

## 4. 每行能力必须声明的字段

- preconditions
- determinism tier (D0/D1/D2)
- allowed fallback level
- required policy scope
- emitted telemetry/artifacts
- caveats/unsupported

---

## 5. 维护机制

1. 每次工具能力变化同步更新矩阵。
2. 与 `framework-coverage.md`、`03-capability-model.md` 保持术语一致。
3. 在 PR 中要求“能力变更 -> 文档矩阵变更”联动。
