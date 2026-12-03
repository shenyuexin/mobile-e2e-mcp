// macos-ax-helper: single-binary native driver for the macOS Phase 1 execution backbone.
// Zero external dependencies; stdout is always one JSON object/array and errors carry
// an errorCode plus a non-zero exit status (doctor is the only command that always exits 0).
import AppKit
import ApplicationServices
import CoreGraphics
import Carbon.HIToolbox
import Foundation

func emitJSON(_ value: Any) {
    let payload: Any
    if JSONSerialization.isValidJSONObject(value) {
        payload = value
    } else {
        payload = ["errorCode": "INVALID_JSON", "message": "Internal JSON serialization failure"]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
          let text = String(data: data, encoding: .utf8) else {
        print("{\"errorCode\":\"INVALID_JSON\",\"message\":\"Internal JSON serialization failure\"}")
        return
    }
    print(text)
}

func fail(_ code: String, _ message: String) -> Never {
    emitJSON(["errorCode": code, "message": message])
    exit(1)
}

struct Args {
    private let values: [String: String]

    init(_ argv: [String]) {
        var parsed: [String: String] = [:]
        var index = 0
        while index < argv.count {
            let token = argv[index]
            if token.hasPrefix("--"), index + 1 < argv.count, !argv[index + 1].hasPrefix("--") {
                parsed[String(token.dropFirst(2))] = argv[index + 1]
                index += 2
            } else {
                index += 1
            }
        }
        values = parsed
    }

    func string(_ key: String) -> String? { values[key] }

    func requiredString(_ key: String) -> String {
        guard let value = values[key], !value.isEmpty else {
            fail("INVALID_ARGUMENT", "Missing required --\(key) argument.")
        }
        return value
    }

    func int(_ key: String, default fallback: Int) -> Int {
        guard let raw = values[key], let parsed = Int(raw) else { return fallback }
        return parsed
    }
}

/// Activation is asynchronous IPC: poll the WindowServer before trusting focus.
func activateAndRequireFrontmost(
    _ bundleId: String,
    timeoutSeconds: TimeInterval = 0.8,
) -> NSRunningApplication {
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first else {
        fail("APPLICATION_NOT_RUNNING", "No running application with bundle id \(bundleId).")
    }
    app.activate(options: [.activateIgnoringOtherApps])
    let deadline = Date().addingTimeInterval(max(0, timeoutSeconds))
    while Date() < deadline {
        if NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundleId {
            return app
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.04))
    }
    guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundleId else {
        fail("FOCUS_MISMATCH", "Target bundle \(bundleId) is not the frontmost application; refusing desktop input.")
    }
    return app
}

func modifierFlags(_ raw: String?) -> CGEventFlags {
    var flags: CGEventFlags = []
    for token in (raw ?? "").split(separator: ",").map({ $0.trimmingCharacters(in: .whitespaces).lowercased() }) {
        switch token {
        case "cmd": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "alt": flags.insert(.maskAlternate)
        case "ctrl": flags.insert(.maskControl)
        default: fail("INVALID_ARGUMENT", "Unknown modifier '\(token)'. Expected cmd, shift, alt, or ctrl.")
        }
    }
    return flags
}

// MARK: - doctor

func commandDoctor() {
    let axTrusted = AXIsProcessTrusted()
    let screenCaptureTrusted = CGPreflightScreenCaptureAccess()
    let guiSession = CGSessionCopyCurrentDictionary() != nil
    emitJSON([
        "axTrusted": axTrusted,
        "screenCaptureTrusted": screenCaptureTrusted,
        "guiSession": guiSession,
        "macosVersion": ProcessInfo.processInfo.operatingSystemVersionString,
    ])
}

// MARK: - list-windows

func commandListWindows(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    let app = apps.first
    let frontmost = NSWorkspace.shared.frontmostApplication?.bundleIdentifier == bundleId
    var windows: [[String: Any]] = []
    if let pid = app?.processIdentifier {
        let infos = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
        let scale = NSScreen.main?.backingScaleFactor ?? 1.0
        var firstWindowId: Int?
        for info in infos {
            guard let ownerPid = info[kCGWindowOwnerPID as String] as? Int, ownerPid == Int(pid) else { continue }
            let windowId = info[kCGWindowNumber as String] as? Int ?? 0
            if firstWindowId == nil { firstWindowId = windowId }
            let rawBounds = info[kCGWindowBounds as String] as? [String: Any] ?? [:]
            let x = (rawBounds["X"] as? NSNumber)?.doubleValue ?? 0
            let y = (rawBounds["Y"] as? NSNumber)?.doubleValue ?? 0
            let width = (rawBounds["Width"] as? NSNumber)?.doubleValue ?? 0
            let height = (rawBounds["Height"] as? NSNumber)?.doubleValue ?? 0
            windows.append([
                "windowId": windowId,
                "title": info[kCGWindowName as String] as? String ?? "",
                "frame": ["x": x, "y": y, "width": width, "height": height],
                "layer": info[kCGWindowLayer as String] as? Int ?? 0,
                "backingScaleFactor": scale,
                "isMain": windowId == firstWindowId,
            ])
        }
    }
    emitJSON([
        "running": app != nil,
        "pid": app?.processIdentifier as Any? ?? NSNull(),
        "frontmost": frontmost,
        "windows": windows,
    ])
}

// MARK: - describe-ui

func axValue(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    return status == .success ? value : nil
}

func axString(_ element: AXUIElement, _ attribute: String) -> String? {
    axValue(element, attribute) as? String
}

func axNumber(_ element: AXUIElement, _ attribute: String) -> NSNumber? {
    axValue(element, attribute) as? NSNumber
}

/// Scalar-only stringification: nil / booleans / AXValue must never leak into `text`.
func axScalarString(_ element: AXUIElement, _ attribute: String) -> String {
    guard let raw = axValue(element, attribute) else { return "" }
    if let string = raw as? String { return string }
    if CFGetTypeID(raw) == CFBooleanGetTypeID() { return "" }
    if let number = raw as? NSNumber { return number.stringValue }
    return ""
}

func axRect(_ element: AXUIElement) -> CGRect? {
    guard let rawPosition = axValue(element, kAXPositionAttribute),
          let rawSize = axValue(element, kAXSizeAttribute) else { return nil }
    guard CFGetTypeID(rawPosition) == AXValueGetTypeID(),
          CFGetTypeID(rawSize) == AXValueGetTypeID() else { return nil }
    let position = unsafeBitCast(rawPosition, to: AXValue.self)
    let size = unsafeBitCast(rawSize, to: AXValue.self)
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(position, .cgPoint, &point), AXValueGetValue(size, .cgSize, &dimensions) else {
        return nil
    }
    return CGRect(origin: point, size: dimensions)
}

func normalizedRole(_ element: AXUIElement) -> String {
    // AppKit reports AXTextField for both NSSearchField and NSSecureTextField.
    let subrole = axString(element, kAXSubroleAttribute) ?? ""
    // Window traffic lights and table sort headers are locale-independent AX
    // subroles; normalize them before the generic role switch so unattended
    // exploration can skip them regardless of the host UI language.
    if ["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"].contains(subrole) {
        return "WindowControl"
    }
    if subrole == "AXSortButton" { return "SortButton" }
    if subrole == "AXSearchField" { return "SearchField" }
    if subrole == "AXSecureTextField" { return "SecureTextField" }
    let role = axString(element, kAXRoleAttribute) ?? ""
    switch role {
    case "AXWindow": return "Window"
    case "AXButton": return "Button"
    case "AXStaticText": return "StaticText"
    case "AXTextField": return "TextField"
    case "AXSecureTextField": return "SecureTextField"
    case "AXSearchField": return "SearchField"
    case "AXTextArea": return "TextArea"
    case "AXScrollArea": return "ScrollArea"
    case "AXTable": return "Table"
    case "AXOutline": return "Outline"
    case "AXRow": return "Row"
    case "AXCell": return "Cell"
    case "AXMenuItem": return "MenuItem"
    case "AXMenuBarItem": return "MenuBarItem"
    case "AXPopUpButton": return "PopUpButton"
    case "AXCheckBox": return "CheckBox"
    case "AXRadioButton": return "RadioButton"
    case "AXSplitGroup": return "SplitGroup"
    case "AXToolbar": return "Toolbar"
    case "AXSheet": return "Sheet"
    case "AXPopover": return "Popover"
    case "AXGroup": return "Group"
    default: return role.hasPrefix("AX") ? String(role.dropFirst(2)) : (role.isEmpty ? "Group" : role)
    }
}

func actionNames(_ element: AXUIElement) -> [String] {
    var raw: CFArray?
    guard AXUIElementCopyActionNames(element, &raw) == .success else { return [] }
    return (raw as? [String]) ?? []
}

func describeNode(
    _ element: AXUIElement,
    bundleId: String,
    windowId: Int,
    path: String,
    depth: Int,
    maxDepth: Int,
    visited: inout Int,
    maxNodes: Int
) -> [String: Any]? {
    guard visited < maxNodes else { return nil }
    visited += 1
    let type = normalizedRole(element)
    let actions = actionNames(element)
    let frame = axRect(element)
    let clickable = actions.contains("AXPress") || actions.contains("AXConfirm") || actions.contains("AXShowMenu")
    let scrollable = ["ScrollArea", "Table", "Outline"].contains(type)
    var node: [String: Any] = [
        "type": type,
        "identifier": axString(element, kAXIdentifierAttribute) ?? "",
        "title": axString(element, kAXTitleAttribute) ?? "",
        "AXLabel": axString(element, kAXDescriptionAttribute) ?? axString(element, kAXHelpAttribute) ?? "",
        "value": axScalarString(element, kAXValueAttribute),
        "bundleIdentifier": bundleId,
        "enabled": axNumber(element, kAXEnabledAttribute)?.boolValue ?? true,
        "clickable": clickable,
        "scrollable": scrollable,
        "windowId": windowId,
        "axPath": path,
        "custom_actions": actions,
    ]
    if let frame {
        node["frame"] = ["x": frame.origin.x, "y": frame.origin.y, "width": frame.size.width, "height": frame.size.height]
    }
    var children: [[String: Any]] = []
    if depth < maxDepth, let kids = axValue(element, kAXChildrenAttribute) as? [AXUIElement] {
        for (index, child) in kids.enumerated() {
            if let described = describeNode(child, bundleId: bundleId, windowId: windowId,
                                            path: "\(path)/\(index)", depth: depth + 1,
                                            maxDepth: maxDepth, visited: &visited, maxNodes: maxNodes) {
                children.append(described)
            }
        }
    }
    node["children"] = children
    return node
}

func commandDescribeUi(_ args: Args) {
    guard AXIsProcessTrusted() else {
        fail("AX_PERMISSION_DENIED", "Accessibility permission is not granted to the host terminal/Node process.")
    }
    let bundleId = args.requiredString("bundle-id")
    guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first?.processIdentifier else {
        fail("APPLICATION_NOT_RUNNING", "No running application with bundle id \(bundleId).")
    }
    let maxDepth = min(max(1, args.int("max-depth", default: 30)), 60)
    let maxNodes = min(max(1, args.int("max-nodes", default: 2500)), 10000)
    let requestedWindowId = args.int("window-id", default: 0)
    let cgWindows = (CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
        .filter { ($0[kCGWindowOwnerPID as String] as? Int) == Int(pid) }

    func resolvedWindowId(_ element: AXUIElement) -> Int {
        let title = axString(element, kAXTitleAttribute) ?? ""
        let frame = axRect(element)
        for info in cgWindows {
            let candidateTitle = info[kCGWindowName as String] as? String ?? ""
            let rawBounds = info[kCGWindowBounds as String] as? [String: Any] ?? [:]
            let x = (rawBounds["X"] as? NSNumber)?.doubleValue ?? 0
            let y = (rawBounds["Y"] as? NSNumber)?.doubleValue ?? 0
            let width = (rawBounds["Width"] as? NSNumber)?.doubleValue ?? 0
            let height = (rawBounds["Height"] as? NSNumber)?.doubleValue ?? 0
            let titleMatches = !title.isEmpty && title == candidateTitle
            let frameMatches = frame.map { rect in
                abs(rect.origin.x - x) < 2 && abs(rect.origin.y - y) < 2
                    && abs(rect.size.width - width) < 2 && abs(rect.size.height - height) < 2
            } ?? false
            if titleMatches || frameMatches {
                return info[kCGWindowNumber as String] as? Int ?? 0
            }
        }
        return 0
    }

    let app = AXUIElementCreateApplication(pid)
    let windows = axValue(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    var nodes: [[String: Any]] = []
    var visited = 0
    for (index, window) in windows.enumerated() {
        let windowId = resolvedWindowId(window)
        if requestedWindowId > 0 && windowId != requestedWindowId { continue }
        if let node = describeNode(window, bundleId: bundleId, windowId: windowId,
                                   path: "w\(index)", depth: 0, maxDepth: maxDepth,
                                   visited: &visited, maxNodes: maxNodes) {
            nodes.append(node)
        }
    }
    // Expanded menu bars are not part of kAXWindowsAttribute but are AX-inspectable.
    // A --window-id request is scoped strictly to that window's subtree.
    if requestedWindowId == 0,
       let menuBar = menuBarElement(app),
       let node = describeNode(menuBar, bundleId: bundleId,
                               windowId: 0, path: "menu", depth: 0, maxDepth: maxDepth,
                               visited: &visited, maxNodes: maxNodes) {
        nodes.append(node)
    }
    emitJSON(nodes)
}

// MARK: - ax-action

func menuBarElement(_ app: AXUIElement) -> AXUIElement? {
    guard let rawMenuBar = axValue(app, kAXMenuBarAttribute),
          CFGetTypeID(rawMenuBar) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(rawMenuBar, to: AXUIElement.self)
}

func elementAtPath(_ app: AXUIElement, _ path: String) -> AXUIElement? {
    let parts = path.split(separator: "/").map(String.init)
    guard let first = parts.first else { return nil }
    var current: AXUIElement
    if first == "menu" {
        guard let menuBar = menuBarElement(app) else { return nil }
        current = menuBar
    } else {
        guard first.hasPrefix("w"),
              let windowIndex = Int(first.dropFirst()),
              let windows = axValue(app, kAXWindowsAttribute) as? [AXUIElement],
              windows.indices.contains(windowIndex) else { return nil }
        current = windows[windowIndex]
    }
    for part in parts.dropFirst() {
        guard let childIndex = Int(part),
              let children = axValue(current, kAXChildrenAttribute) as? [AXUIElement],
              children.indices.contains(childIndex) else { return nil }
        current = children[childIndex]
    }
    return current
}

func elementByIdentifier(_ element: AXUIElement, _ identifier: String, _ remainingDepth: Int) -> AXUIElement? {
    if axString(element, kAXIdentifierAttribute) == identifier { return element }
    guard remainingDepth > 0, let children = axValue(element, kAXChildrenAttribute) as? [AXUIElement] else { return nil }
    for child in children {
        if let found = elementByIdentifier(child, identifier, remainingDepth - 1) { return found }
    }
    return nil
}

func resolveAxTarget(_ app: AXUIElement, _ args: Args) -> AXUIElement? {
    if let path = args.string("ax-path") { return elementAtPath(app, path) }
    if let identifier = args.string("identifier") {
        if let found = elementByIdentifier(app, identifier, 40) { return found }
        if let menuBar = menuBarElement(app), let found = elementByIdentifier(menuBar, identifier, 20) { return found }
        return nil
    }
    return (axValue(app, kAXWindowsAttribute) as? [AXUIElement])?.first
}

func commandAxAction(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    let action = args.requiredString("action")
    _ = activateAndRequireFrontmost(bundleId)
    guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first?.processIdentifier else {
        fail("APPLICATION_NOT_RUNNING", "No running application with bundle id \(bundleId).")
    }
    let app = AXUIElementCreateApplication(pid)
    guard let target = resolveAxTarget(app, args) else {
        fail("NO_MATCH", "No accessibility element matched the requested ax-path or identifier.")
    }
    var performed = false
    switch action {
    case "press":
        performed = AXUIElementPerformAction(target, "AXPress" as CFString) == .success
    case "show-menu":
        performed = AXUIElementPerformAction(target, "AXShowMenu" as CFString) == .success
    case "focus":
        performed = AXUIElementSetAttributeValue(target, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success
    case "set-value":
        let value = args.requiredString("value")
        performed = AXUIElementSetAttributeValue(target, kAXValueAttribute as CFString, value as CFString) == .success
    default:
        fail("INVALID_ARGUMENT", "Unknown action '\(action)'. Expected press, show-menu, focus, or set-value.")
    }
    var payload: [String: Any] = [
        "performed": performed,
        "fallbackRecommended": !performed,
    ]
    if let frame = axRect(target) {
        payload["frame"] = ["x": frame.origin.x, "y": frame.origin.y, "width": frame.size.width, "height": frame.size.height]
    }
    emitJSON(payload)
}

// MARK: - click / type-text / press-key / scroll

func commandClick(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    guard let x = Double(args.requiredString("x")), let y = Double(args.requiredString("y")) else {
        fail("INVALID_ARGUMENT", "x and y must be numeric points.")
    }
    _ = activateAndRequireFrontmost(bundleId)
    let rawButton = args.string("button") ?? "left"
    let button: CGMouseButton
    switch rawButton {
    case "left": button = .left
    case "right": button = .right
    case "middle": button = .center
    default: fail("INVALID_ARGUMENT", "Unknown button '\(rawButton)'.")
    }
    let count = max(1, min(2, args.int("count", default: 1)))
    let flags = modifierFlags(args.string("modifiers"))
    let point = CGPoint(x: x, y: y)
    let downType: CGEventType
    let upType: CGEventType
    switch button {
    case .right: (downType, upType) = (.rightMouseDown, .rightMouseUp)
    case .center: (downType, upType) = (.otherMouseDown, .otherMouseUp)
    default: (downType, upType) = (.leftMouseDown, .leftMouseUp)
    }
    for clickIndex in 1...count {
        guard let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: point, mouseButton: button),
              let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: point, mouseButton: button) else {
            fail("CG_EVENT_FAILED", "Could not construct mouse CGEvent.")
        }
        down.flags = flags
        up.flags = flags
        down.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
        up.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }
    emitJSON(["performed": true, "clickCount": count, "button": rawButton])
}

func commandTypeText(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    let text = args.requiredString("text")
    _ = activateAndRequireFrontmost(bundleId)
    let units = Array(text.utf16)
    var offset = 0
    let chunkSize = 20
    while offset < units.count {
        let length = min(chunkSize, units.count - offset)
        var chunk = Array(units[offset..<(offset + length)])
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else {
            fail("CG_EVENT_FAILED", "Could not construct keyboard CGEvent.")
        }
        down.keyboardSetUnicodeString(stringLength: length, unicodeString: &chunk)
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        offset += length
    }
    emitJSON(["performed": true, "utf16Length": units.count])
}

/// All virtual key codes come from Carbon.HIToolbox; no hand-written magic numbers.
let keyCodes: [String: UInt16] = [
    "space": UInt16(kVK_Space),
    "return": UInt16(kVK_Return),
    "enter": UInt16(kVK_ANSI_KeypadEnter),
    "escape": UInt16(kVK_Escape),
    "tab": UInt16(kVK_Tab),
    "delete": UInt16(kVK_Delete),
    "forward_delete": UInt16(kVK_ForwardDelete),
    "up": UInt16(kVK_UpArrow),
    "down": UInt16(kVK_DownArrow),
    "left": UInt16(kVK_LeftArrow),
    "right": UInt16(kVK_RightArrow),
    "home": UInt16(kVK_Home),
    "end": UInt16(kVK_End),
    "page_up": UInt16(kVK_PageUp),
    "page_down": UInt16(kVK_PageDown),
    "f1": UInt16(kVK_F1), "f2": UInt16(kVK_F2), "f3": UInt16(kVK_F3),
    "f4": UInt16(kVK_F4), "f5": UInt16(kVK_F5), "f6": UInt16(kVK_F6),
    "f7": UInt16(kVK_F7), "f8": UInt16(kVK_F8), "f9": UInt16(kVK_F9),
    "f10": UInt16(kVK_F10), "f11": UInt16(kVK_F11), "f12": UInt16(kVK_F12),
    "a": UInt16(kVK_ANSI_A), "b": UInt16(kVK_ANSI_B), "c": UInt16(kVK_ANSI_C),
    "d": UInt16(kVK_ANSI_D), "e": UInt16(kVK_ANSI_E), "f": UInt16(kVK_ANSI_F),
    "g": UInt16(kVK_ANSI_G), "h": UInt16(kVK_ANSI_H), "i": UInt16(kVK_ANSI_I),
    "j": UInt16(kVK_ANSI_J), "k": UInt16(kVK_ANSI_K), "l": UInt16(kVK_ANSI_L),
    "m": UInt16(kVK_ANSI_M), "n": UInt16(kVK_ANSI_N), "o": UInt16(kVK_ANSI_O),
    "p": UInt16(kVK_ANSI_P), "q": UInt16(kVK_ANSI_Q), "r": UInt16(kVK_ANSI_R),
    "s": UInt16(kVK_ANSI_S), "t": UInt16(kVK_ANSI_T), "u": UInt16(kVK_ANSI_U),
    "v": UInt16(kVK_ANSI_V), "w": UInt16(kVK_ANSI_W), "x": UInt16(kVK_ANSI_X),
    "y": UInt16(kVK_ANSI_Y), "z": UInt16(kVK_ANSI_Z),
    "0": UInt16(kVK_ANSI_0), "1": UInt16(kVK_ANSI_1), "2": UInt16(kVK_ANSI_2),
    "3": UInt16(kVK_ANSI_3), "4": UInt16(kVK_ANSI_4), "5": UInt16(kVK_ANSI_5),
    "6": UInt16(kVK_ANSI_6), "7": UInt16(kVK_ANSI_7), "8": UInt16(kVK_ANSI_8),
    "9": UInt16(kVK_ANSI_9),
    "=": UInt16(kVK_ANSI_Equal), "+": UInt16(kVK_ANSI_Equal),
    "-": UInt16(kVK_ANSI_Minus), "[": UInt16(kVK_ANSI_LeftBracket),
    "]": UInt16(kVK_ANSI_RightBracket), "\\": UInt16(kVK_ANSI_Backslash),
    ";": UInt16(kVK_ANSI_Semicolon), "'": UInt16(kVK_ANSI_Quote),
    ",": UInt16(kVK_ANSI_Comma), ".": UInt16(kVK_ANSI_Period),
    "/": UInt16(kVK_ANSI_Slash), "`": UInt16(kVK_ANSI_Grave),
]

func commandPressKey(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    let key = args.requiredString("key").lowercased()
    guard let code = keyCodes[key] else {
        fail("INVALID_ARGUMENT", "Unknown canonical key '\(key)'.")
    }
    _ = activateAndRequireFrontmost(bundleId)
    var flags = modifierFlags(args.string("modifiers"))
    if key == "+" { flags.insert(.maskShift) }
    let repeatCount = max(1, min(20, args.int("repeat", default: 1)))
    for _ in 1...repeatCount {
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else {
            fail("CG_EVENT_FAILED", "Could not construct key CGEvent.")
        }
        down.flags = flags
        up.flags = flags
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }
    emitJSON(["performed": true, "key": key, "repeat": repeatCount])
}

func commandScroll(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    guard let x = Double(args.requiredString("x")), let y = Double(args.requiredString("y")),
          let dx = Int32(args.requiredString("dx")), let dy = Int32(args.requiredString("dy")) else {
        fail("INVALID_ARGUMENT", "x/y must be numeric points and dx/dy must be integers.")
    }
    _ = activateAndRequireFrontmost(bundleId)
    let point = CGPoint(x: x, y: y)
    guard let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left),
          let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) else {
        fail("CG_EVENT_FAILED", "Could not construct scroll CGEvent.")
    }
    move.post(tap: .cghidEventTap)
    wheel.post(tap: .cghidEventTap)
    emitJSON(["performed": true, "dx": dx, "dy": dy])
}

// MARK: - canvas gestures (Phase 2)

/// Post a mouse CGEvent at a point; fails closed instead of emitting a bogus event.
func postMouseEvent(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton, _ flags: CGEventFlags = []) {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else {
        fail("CG_EVENT_FAILED", "Could not construct mouse CGEvent.")
    }
    event.flags = flags
    event.post(tap: .cghidEventTap)
}

func commandDrag(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    guard let x1 = Double(args.requiredString("start-x")), let y1 = Double(args.requiredString("start-y")),
          let x2 = Double(args.requiredString("end-x")), let y2 = Double(args.requiredString("end-y")) else {
        fail("INVALID_ARGUMENT", "drag requires numeric start-x/start-y/end-x/end-y.")
    }
    _ = activateAndRequireFrontmost(bundleId)
    let durationMs = max(0, min(30_000, args.int("duration-ms", default: 600)))
    let holdMs = max(0, min(10_000, args.int("hold-ms", default: 0)))
    let requestedSteps = args.int("steps", default: 0)
    let steps = requestedSteps > 0
        ? max(1, min(120, requestedSteps))
        : max(8, min(120, durationMs / 16))
    let start = CGPoint(x: x1, y: y1)
    let end = CGPoint(x: x2, y: y2)

    postMouseEvent(.mouseMoved, start, .left)
    postMouseEvent(.leftMouseDown, start, .left)
    if holdMs > 0 {
        Thread.sleep(forTimeInterval: Double(holdMs) / 1000.0)
    }
    for index in 1...steps {
        let fraction = Double(index) / Double(steps)
        let point = CGPoint(x: x1 + (x2 - x1) * fraction, y: y1 + (y2 - y1) * fraction)
        postMouseEvent(.leftMouseDragged, point, .left)
    }
    postMouseEvent(.leftMouseUp, end, .left)
    emitJSON(["performed": true, "steps": steps])
}

func commandPolyline(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    let rawPoints = args.requiredString("points")
    let chunks = rawPoints.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
    guard chunks.count >= 2 else {
        fail("INVALID_ARGUMENT", "polyline requires at least 2 points (x1,y1;x2,y2;...).")
    }
    var points: [CGPoint] = []
    for chunk in chunks {
        let pair = chunk.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        guard pair.count == 2, let x = Double(pair[0]), let y = Double(pair[1]) else {
            fail("INVALID_ARGUMENT", "polyline point '\(chunk)' must be x,y.")
        }
        points.append(CGPoint(x: x, y: y))
    }
    _ = activateAndRequireFrontmost(bundleId)
    let durationMs = max(0, min(30_000, args.int("duration-ms", default: 800)))
    let segments = points.count - 1
    let stepsPerSegment = max(2, min(40, durationMs / max(1, segments * 16)))

    postMouseEvent(.mouseMoved, points[0], .left)
    postMouseEvent(.leftMouseDown, points[0], .left)
    for segment in 0..<segments {
        let from = points[segment]
        let to = points[segment + 1]
        for index in 1...stepsPerSegment {
            let fraction = Double(index) / Double(stepsPerSegment)
            let point = CGPoint(x: from.x + (to.x - from.x) * fraction,
                                y: from.y + (to.y - from.y) * fraction)
            postMouseEvent(.leftMouseDragged, point, .left)
        }
    }
    postMouseEvent(.leftMouseUp, points[points.count - 1], .left)
    emitJSON(["performed": true, "pointCount": points.count])
}

// MARK: - terminate

func commandTerminate(_ args: Args) {
    let bundleId = args.requiredString("bundle-id")
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    for app in apps { app.terminate() }
    let deadline = Date().addingTimeInterval(1.5)
    while Date() < deadline {
        if NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).isEmpty { break }
        Thread.sleep(forTimeInterval: 0.05)
    }
    let remainingAfterForce = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    for app in remainingAfterForce { _ = app.forceTerminate() }
    let remaining = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    let terminatedCount = max(0, apps.count - remaining.count)
    emitJSON(["terminatedCount": terminatedCount, "requestedCount": apps.count])
}

// MARK: - entrypoint

let argv = Array(CommandLine.arguments.dropFirst())
guard let subcommand = argv.first else {
    fail("INVALID_ARGUMENT", "Missing subcommand.")
}
let args = Args(Array(argv.dropFirst()))
switch subcommand {
case "doctor": commandDoctor()
case "list-windows": commandListWindows(args)
case "describe-ui": commandDescribeUi(args)
case "ax-action": commandAxAction(args)
case "click": commandClick(args)
case "type-text": commandTypeText(args)
case "press-key": commandPressKey(args)
case "scroll": commandScroll(args)
case "drag": commandDrag(args)
case "polyline": commandPolyline(args)
case "terminate": commandTerminate(args)
default: fail("INVALID_ARGUMENT", "Unknown subcommand '\(subcommand)'.")
}
