// Self-contained SwiftUI + AppKit fixture app for macOS E2E verification.
// Bundle ID: com.mobilee2e.macos.fixture
import AppKit
import CoreGraphics
import Foundation
import SwiftUI

final class FixtureState: ObservableObject {
  @Published var stage: String = "READY"
  @Published var sandboxMode: String =
    ProcessInfo.processInfo.environment["E2E_SANDBOX_MODE"] ?? "unset"
  @Published var strokePoints: Int = 0
}

struct ContentView: View {
  @ObservedObject var state: FixtureState

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("macOS E2E Fixture").font(.title2)
      Button("Review Mode") {
        state.stage = "REVIEW_STAGE_ACTIVE"
      }
      .disabled(state.stage != "READY")
      .accessibilityIdentifier("review-btn")
      Button("Card Studio") {
        state.stage = "CARD_STUDIO_ACTIVE"
      }
      .disabled(state.stage != "READY")
      .accessibilityIdentifier("studio-btn")
      Button("Back") {
        state.stage = "READY"
      }
      .disabled(state.stage == "READY")
      .accessibilityIdentifier("back-btn")
      Text(state.stage)
        .accessibilityIdentifier("stage-label")
      Text("E2E_SANDBOX_MODE=\(state.sandboxMode)")
        .accessibilityIdentifier("sandbox-label")
      Text("STROKES=\(state.strokePoints)")
        .accessibilityIdentifier("stroke-label")
      InkOverlayRepresentable(onStroke: {
        state.strokePoints += 1
      })
      .frame(height: 64)
    }
    .padding()
  }
}

struct InkOverlayRepresentable: NSViewRepresentable {
  var onStroke: () -> Void

  func makeNSView(context: Context) -> InkOverlayCanvas {
    let canvas = InkOverlayCanvas(frame: NSRect(x: 0, y: 0, width: 320, height: 64))
    canvas.onStroke = onStroke
    return canvas
  }

  func updateNSView(_ nsView: InkOverlayCanvas, context: Context) {
    nsView.onStroke = onStroke
  }
}

/// Pure CoreGraphics drawing surface: validates window capture + Apple Vision OCR
/// for read-only ink overlay layers that have no AX text node.
final class InkOverlayCanvas: NSView {
  var onStroke: (() -> Void)?

  override var acceptsFirstResponder: Bool { true }

  override func mouseDown(with event: NSEvent) {
    onStroke?()
    super.mouseDown(with: event)
  }

  override func mouseDragged(with event: NSEvent) {
    onStroke?()
    super.mouseDragged(with: event)
  }

  override func mouseUp(with event: NSEvent) {
    onStroke?()
    super.mouseUp(with: event)
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let text = "INK_OVERLAY_READY" as NSString
    let attributes: [NSAttributedString.Key: Any] = [
      .font: NSFont.boldSystemFont(ofSize: 28),
      .foregroundColor: NSColor.black,
    ]
    text.draw(at: NSPoint(x: 12, y: 18), withAttributes: attributes)
  }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  private let state = FixtureState()
  private var window: NSWindow?
  private var keyMonitor: Any?

  func applicationDidFinishLaunching(_ notification: Notification) {
    installMainMenu()

    let rootFrame = NSRect(x: 0, y: 0, width: 660, height: 540)
    let container = NSView(frame: rootFrame)

    let hosting = NSHostingView(rootView: ContentView(state: state))
    hosting.frame = NSRect(x: 320, y: 40, width: 320, height: 460)
    container.addSubview(hosting)

    let searchField = NSTextField(frame: NSRect(x: 20, y: 482, width: 280, height: 24))
    searchField.identifier = NSUserInterfaceItemIdentifier("note-search")
    searchField.placeholderString = "note-search"
    container.addSubview(searchField)

    let scrollView = NSScrollView(frame: NSRect(x: 20, y: 250, width: 280, height: 210))
    let tableView = NSTableView(frame: scrollView.bounds)
    let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("notes"))
    column.width = 260
    tableView.addTableColumn(column)
    scrollView.documentView = tableView
    container.addSubview(scrollView)

    let window = NSWindow(
      contentRect: rootFrame,
      styleMask: [.titled, .closable, .miniaturizable],
      backing: .buffered,
      defer: false,
    )
    window.title = "Mobile E2E macOS Fixture"
    window.contentView = container
    // Keep the fixture above full-screen capture/overlay windows so synthesized
    // CGEvent mouse input reaches its canvas during unattended E2E runs.
    window.level = NSWindow.Level(rawValue: 2000)
    window.makeKeyAndOrderFront(nil)
    self.window = window

    keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      guard let self else { return event }
      let characters = event.characters?.lowercased() ?? ""
      if event.modifierFlags.contains([.command, .shift]) && characters == "r" {
        self.state.stage = "REVIEW_STAGE_ACTIVE"
      } else if event.keyCode == 49 {
        self.state.stage = "REVIEW_STAGE_ACTIVE"
      }
      return event
    }
  }

  private func installMainMenu() {
    let mainMenu = NSMenu()

    let appMenuItem = NSMenuItem()
    let appMenu = NSMenu()
    appMenuItem.submenu = appMenu
    appMenu.addItem(
      withTitle: "Quit \(ProcessInfo.processInfo.processName)",
      action: #selector(NSApplication.terminate(_:)),
      keyEquivalent: "q",
    )
    mainMenu.addItem(appMenuItem)

    let fixtureItem = NSMenuItem()
    fixtureItem.title = "Fixture"
    let fixtureMenu = NSMenu()
    fixtureItem.submenu = fixtureMenu
    let resetItem = NSMenuItem(
      title: "Reset Stage",
      action: #selector(resetStageFromMenu(_:)),
      keyEquivalent: "",
    )
    resetItem.target = self
    resetItem.identifier = NSUserInterfaceItemIdentifier("menu-reset-stage")
    fixtureMenu.addItem(resetItem)
    mainMenu.addItem(fixtureItem)

    NSApplication.shared.mainMenu = mainMenu
  }

  @objc func resetStageFromMenu(_ sender: Any?) {
    state.stage = "STAGE_RESET_FROM_MENU"
  }

  func applicationWillTerminate(_ notification: Notification) {
    if let keyMonitor {
      NSEvent.removeMonitor(keyMonitor)
    }
  }
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
