import AppKit
import Carbon
import CoreGraphics
import Foundation
import ScreenCaptureKit
import WebKit

private struct ScreenCaptureError: Error {
  let message: String
}

private struct ScreenCapturePayload {
  let dataUrl: String
  let width: Double
  let height: Double
  let pixelWidth: Int
  let pixelHeight: Int
  let topInset: Double

  func toDictionary() -> [String: Any] {
    [
      "dataUrl": dataUrl,
      "width": width,
      "height": height,
      "pixelWidth": pixelWidth,
      "pixelHeight": pixelHeight,
      "topInset": topInset,
    ]
  }
}

final class QuickInkPanel: NSPanel {
  var isScreenAnnotationMode = false
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }

  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
    if isScreenAnnotationMode { return frameRect }
    return super.constrainFrameRect(frameRect, to: screen)
  }
}

final class QuickInkAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
  private var statusItem: NSStatusItem?
  private var toggleMenuItem: NSMenuItem?
  private var launchAtLoginMenuItem: NSMenuItem?
  private var panel: QuickInkPanel!
  private var webView: WKWebView!

  private var hotkeyManager: GlobalHotkeyManager?
  private let tabletManager = TabletLockManager()
  private let ocrQueue = DispatchQueue(label: "com.reha.quickink.ocr", qos: .userInitiated)

  private var previousApp: NSRunningApplication?
  private var isPinned = false
  private var webLoaded = false
  private var lastShownAt: Date = .distantPast
  private var pendingMoveSync: DispatchWorkItem?
  private var isCapturingScreen = false
  private var savedPanelFrame: NSRect?

  private var currentHotkeyLabel = "⌃⌥ D"
  private var currentHotkeyCode: UInt32 = 2
  private var currentHotkeyMods: UInt32 = UInt32(optionKey | controlKey)
  private var tabletAutoLock = true
  private var tabletRotation = 0
  private var tabletAspectLock = true
  private var hasPositionedPanel = false

  private let topbarHeightPx: Double = 38.0

  private var appSupportDir: URL {
    let base =
      FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support", isDirectory: true)
    let dir = base.appendingPathComponent("QuickInk", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private var configFileURL: URL {
    appSupportDir.appendingPathComponent("config.json")
  }

  private var launchAgentURL: URL {
    FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/LaunchAgents/com.reha.quickink.plist")
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    loadInitialPrefsFromDisk()
    setupMainMenu()
    setupStatusItem()
    setupPanel()
    setupHotkey()
    tabletManager.startAndWarmup()

    // Show immediately on first launch so the user sees it working right away
    showPanel()
  }

  func applicationWillTerminate(_ notification: Notification) {
    tabletManager.unlockSyncForTermination()
    hotkeyManager?.unregister()
  }

  private func setupMainMenu() {
    let mainMenu = NSMenu()
    let appMenuItem = NSMenuItem()
    mainMenu.addItem(appMenuItem)
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "退出 QuickInk", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appMenuItem.submenu = appMenu

    let editMenuItem = NSMenuItem()
    mainMenu.addItem(editMenuItem)
    let editMenu = NSMenu(title: "Edit")
    editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    editMenu.addItem(NSMenuItem.separator())
    editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editMenuItem.submenu = editMenu

    NSApp.mainMenu = mainMenu
  }

  private func setupStatusItem() {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    if let btn = item.button {
      if let img = NSImage(systemSymbolName: "pencil.tip.crop.circle", accessibilityDescription: "QuickInk") {
        img.isTemplate = true
        btn.image = img
      } else {
        btn.title = "Ink"
      }
      btn.toolTip = "QuickInk (\(currentHotkeyLabel))"
    }

    let menu = NSMenu()
    let toggleItem = NSMenuItem(
      title: "显示 / 隐藏画板 (\(currentHotkeyLabel))",
      action: #selector(handleToggleMenu),
      keyEquivalent: ""
    )
    toggleItem.target = self
    menu.addItem(toggleItem)
    self.toggleMenuItem = toggleItem

    let screenItem = NSMenuItem(
      title: "屏幕批注",
      action: #selector(handleScreenAnnotateMenu),
      keyEquivalent: ""
    )
    screenItem.target = self
    menu.addItem(screenItem)

    let settingsItem = NSMenuItem(
      title: "圆环与快捷键设置…",
      action: #selector(handleOpenSettingsMenu),
      keyEquivalent: ","
    )
    settingsItem.target = self
    menu.addItem(settingsItem)

    menu.addItem(NSMenuItem.separator())

    let loginItem = NSMenuItem(
      title: "开机自动启动",
      action: #selector(handleToggleLaunchAtLoginMenu),
      keyEquivalent: ""
    )
    loginItem.target = self
    loginItem.state = isLaunchAtLoginEnabled() ? .on : .off
    menu.addItem(loginItem)
    self.launchAtLoginMenuItem = loginItem

    menu.addItem(NSMenuItem.separator())

    let quitItem = NSMenuItem(
      title: "退出 QuickInk",
      action: #selector(NSApplication.terminate(_:)),
      keyEquivalent: "q"
    )
    menu.addItem(quitItem)

    item.menu = menu
    self.statusItem = item
  }

  private func setupPanel() {
    let defaultFrame = NSRect(x: 0, y: 0, width: 780, height: 500)
    let style: NSWindow.StyleMask = [.titled, .closable, .resizable, .fullSizeContentView]
    let p = QuickInkPanel(
      contentRect: defaultFrame,
      styleMask: style,
      backing: .buffered,
      defer: false
    )
    p.level = .floating
    p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
    p.titleVisibility = .hidden
    p.titlebarAppearsTransparent = true
    p.isMovableByWindowBackground = false
    p.hasShadow = true
    p.isReleasedWhenClosed = false
    p.minSize = NSSize(width: 440, height: 320)
    p.delegate = self

    for kind: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      p.standardWindowButton(kind)?.isHidden = true
    }

    let config = WKWebViewConfiguration()
    let ucc = WKUserContentController()
    ucc.add(self, name: "quickInk")
    config.userContentController = ucc
    config.preferences.setValue(true, forKey: "developerExtrasEnabled")

    if let webDir = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true) {
      config.setURLSchemeHandler(LocalBundleSchemeHandler(rootDir: webDir), forURLScheme: "quickink")
    }

    let wv = WKWebView(frame: p.contentView?.bounds ?? defaultFrame, configuration: config)
    wv.autoresizingMask = [.width, .height]
    wv.navigationDelegate = self
    wv.setValue(false, forKey: "drawsBackground")
    p.contentView?.addSubview(wv)
    p.contentView?.wantsLayer = true
    p.contentView?.layer?.cornerRadius = 12
    p.contentView?.layer?.masksToBounds = true

    self.panel = p
    self.webView = wv

    if Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true) != nil,
      let appUrl = URL(string: "quickink://app/index.html")
    {
      wv.load(URLRequest(url: appUrl))
    } else if let devUrl = URL(string: "http://127.0.0.1:5192") {
      wv.load(URLRequest(url: devUrl))
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webLoaded = true
    if panel.isVisible {
      emitToWeb(event: "panelShown", payload: [:])
      if tabletAutoLock {
        lockTabletForCurrentPanel()
      }
    }
  }

  private func setupHotkey() {
    let mgr = GlobalHotkeyManager { [weak self] in
      self?.togglePanel()
    }
    _ = mgr.register(keyCode: currentHotkeyCode, modifiers: currentHotkeyMods)
    self.hotkeyManager = mgr
  }

  private func loadInitialPrefsFromDisk() {
    guard let data = try? Data(contentsOf: configFileURL),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return }
    applyPrefsFromDictionary(json)
  }

  private func applyPrefsFromDictionary(_ json: [String: Any]) {
    if let hk = json["hotkey"] as? [String: Any],
      let keyCode = (hk["keyCode"] as? NSNumber)?.uint32Value,
      let modifiers = (hk["modifiers"] as? NSNumber)?.uint32Value
    {
      currentHotkeyCode = keyCode
      currentHotkeyMods = modifiers
      if let label = hk["label"] as? String, !label.isEmpty {
        currentHotkeyLabel = label
      }
    }
    if let auto = json["tabletAutoLock"] as? Bool {
      tabletAutoLock = auto
    }
    if let rot = (json["tabletRotation"] as? NSNumber)?.intValue {
      tabletRotation = rot
    }
    if let aspect = json["tabletAspectLock"] as? Bool {
      tabletAspectLock = aspect
    }
  }

  private func activeScreenForCursor() -> NSScreen? {
    let mouse = NSEvent.mouseLocation
    if let match = NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) {
      return match
    }
    return NSScreen.main ?? NSScreen.screens.first
  }

  private func centerPanelOnActiveScreen() {
    guard let screen = activeScreenForCursor()?.visibleFrame else { return }
    let size = panel.frame.size
    let x = (screen.origin.x + (screen.size.width - size.width) / 2.0).rounded()
    let y = (screen.origin.y + (screen.size.height - size.height) / 2.0).rounded()
    panel.setFrameOrigin(NSPoint(x: x, y: y))
  }

  private func lockTabletForCurrentPanel(insets: (left: Double, top: Double, width: Double, height: Double)? = nil) {
    guard panel.isVisible else { return }
    let contentSize = panel.contentRect(forFrameRect: panel.frame).size
    let defaultTop = panel.isScreenAnnotationMode ? 0 : topbarHeightPx
    let left = insets?.left ?? 0
    let top = insets?.top ?? defaultTop
    let width = insets?.width ?? Double(contentSize.width)
    let height = insets?.height ?? max(100, Double(contentSize.height) - defaultTop)
    let cgRect = canvasRectInCGDisplayCoords(left: left, top: top, width: width, height: height)
    tabletManager.lock(rect: cgRect, rotation: tabletRotation, lockAspectRatio: tabletAspectLock) { [weak self] status in
      self?.emitToWeb(event: "tabletStatus", payload: status.toDictionary())
    }
  }

  func togglePanel() {
    if panel.isVisible && NSApp.isActive {
      hidePanel()
    } else {
      showPanel()
    }
  }

  func showPanel() {
    if let front = NSWorkspace.shared.frontmostApplication,
      front.bundleIdentifier != Bundle.main.bundleIdentifier
    {
      previousApp = front
    }

    if !panel.isScreenAnnotationMode {
      if !hasPositionedPanel {
        centerPanelOnActiveScreen()
        hasPositionedPanel = true
      } else if let currentScreen = activeScreenForCursor()?.visibleFrame,
        !currentScreen.intersects(panel.frame)
      {
        centerPanelOnActiveScreen()
      }
    }

    lastShownAt = Date()
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
    panel.orderFrontRegardless()

    // Immediately lock the tablet to this panel's screen rect without waiting for JS round-trip
    if tabletAutoLock {
      lockTabletForCurrentPanel()
    }
    emitToWeb(event: "panelShown", payload: [:])
  }

  func hidePanel() {
    pendingMoveSync?.cancel()
    pendingMoveSync = nil
    tabletManager.unlock { [weak self] status in
      self?.emitToWeb(event: "tabletStatus", payload: status.toDictionary())
    }
    emitToWeb(event: "panelHidden", payload: [:])
    panel.orderOut(nil)
    if let prev = previousApp, !prev.isTerminated {
      prev.activate(options: [])
    }
  }

  @objc private func handleToggleMenu() {
    togglePanel()
  }

  @objc private func handleScreenAnnotateMenu() {
    guard webLoaded else { return }
    emitToWeb(event: "startScreenAnnotation", payload: [:])
  }

  @objc private func handleOpenSettingsMenu() {
    showPanel()
    emitToWeb(event: "openSettings", payload: [:])
  }

  private func displayID(for screen: NSScreen) -> CGDirectDisplayID? {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
  }

  private func enterScreenAnnotationMode(on screen: NSScreen) {
    pendingMoveSync?.cancel()
    pendingMoveSync = nil
    panel.isScreenAnnotationMode = true
    panel.styleMask = [.borderless]
    panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.mainMenuWindow)) + 2)
    panel.hasShadow = false
    panel.contentView?.wantsLayer = true
    panel.contentView?.layer?.cornerRadius = 0
    panel.contentView?.layer?.masksToBounds = true
    panel.setFrame(screen.frame, display: true)
    webView.frame = panel.contentView?.bounds ?? NSRect(origin: .zero, size: screen.frame.size)
    lastShownAt = Date()
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
    panel.orderFrontRegardless()
    if tabletAutoLock {
      lockTabletForCurrentPanel(insets: (0, 0, Double(screen.frame.width), Double(screen.frame.height)))
    }
  }

  private func exitScreenAnnotationMode() {
    guard panel.isScreenAnnotationMode else { return }
    pendingMoveSync?.cancel()
    pendingMoveSync = nil
    panel.isScreenAnnotationMode = false
    panel.styleMask = [.titled, .closable, .resizable, .fullSizeContentView]
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    panel.isMovableByWindowBackground = false
    for kind: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      panel.standardWindowButton(kind)?.isHidden = true
    }
    panel.level = .floating
    panel.hasShadow = true
    panel.contentView?.wantsLayer = true
    panel.contentView?.layer?.cornerRadius = 12
    panel.contentView?.layer?.masksToBounds = true
    if let saved = savedPanelFrame {
      panel.setFrame(saved, display: true)
      savedPanelFrame = nil
    }
    webView.frame = panel.contentView?.bounds ?? NSRect(origin: .zero, size: panel.frame.size)
    if panel.isVisible && tabletAutoLock {
      lockTabletForCurrentPanel()
    }
  }

  private func captureActiveScreen(reqId: String) {
    guard !isCapturingScreen else {
      resolveToWeb(reqId: reqId, ok: false, payload: "正在截取屏幕")
      return
    }
    guard let targetScreen = activeScreenForCursor() else {
      resolveToWeb(reqId: reqId, ok: false, payload: "未找到可用屏幕")
      return
    }

    let wasVisible = panel.isVisible
    if !panel.isScreenAnnotationMode && wasVisible {
      savedPanelFrame = panel.frame
    }
    if !wasVisible,
      let front = NSWorkspace.shared.frontmostApplication,
      front.bundleIdentifier != Bundle.main.bundleIdentifier
    {
      previousApp = front
    }

    let screenFrame = targetScreen.frame
    let backingScale = max(1.0, Double(targetScreen.backingScaleFactor))
    let targetDisplayID = displayID(for: targetScreen)
    let topInset = max(0.0, Double(targetScreen.safeAreaInsets.top))

    isCapturingScreen = true
    if wasVisible {
      panel.orderOut(nil)
    }

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
      guard let self else { return }
      self.performScreenCapture(
        displayID: targetDisplayID,
        screenFrame: screenFrame,
        scaleFactor: backingScale,
        topInset: topInset
      ) { [weak self] result in
        DispatchQueue.main.async {
          guard let self else { return }
          self.isCapturingScreen = false
          switch result {
          case .success(let captured):
            self.enterScreenAnnotationMode(on: targetScreen)
            self.resolveToWeb(reqId: reqId, ok: true, payload: captured.toDictionary())
          case .failure(let error):
            if wasVisible {
              self.lastShownAt = Date()
              NSApp.activate(ignoringOtherApps: true)
              self.panel.makeKeyAndOrderFront(nil)
              if self.tabletAutoLock {
                self.lockTabletForCurrentPanel()
              }
            }
            self.resolveToWeb(reqId: reqId, ok: false, payload: error.message)
          }
        }
      }
    }
  }

  private func performScreenCapture(
    displayID: CGDirectDisplayID?,
    screenFrame: NSRect,
    scaleFactor: Double,
    topInset: Double,
    completion: @escaping (Result<ScreenCapturePayload, ScreenCaptureError>) -> Void
  ) {
    let maxPixelDim = 2880.0
    if #available(macOS 14.0, *) {
      Task {
        do {
          let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
          let matchedDisplay =
            displayID.flatMap { id in content.displays.first(where: { $0.displayID == id }) }
            ?? content.displays.first
          guard let display = matchedDisplay else {
            completion(.failure(ScreenCaptureError(message: "未找到可用屏幕")))
            return
          }
          let bundleID = Bundle.main.bundleIdentifier
          let ownApps = content.applications.filter { bundleID != nil && $0.bundleIdentifier == bundleID }
          let filter = SCContentFilter(display: display, excludingApplications: ownApps, exceptingWindows: [])

          let rawPxW = Double(screenFrame.width) * scaleFactor
          let rawPxH = Double(screenFrame.height) * scaleFactor
          let clamp = min(1.0, maxPixelDim / max(1.0, max(rawPxW, rawPxH)))
          let config = SCStreamConfiguration()
          config.width = max(1, Int((rawPxW * clamp).rounded()))
          config.height = max(1, Int((rawPxH * clamp).rounded()))
          config.showsCursor = false
          config.scalesToFit = true

          let cgImage = try await SCScreenshotManager.captureImage(
            contentFilter: filter,
            configuration: config
          )
          let rep = NSBitmapImageRep(cgImage: cgImage)
          guard let pngData = rep.representation(using: .png, properties: [:]) else {
            completion(.failure(ScreenCaptureError(message: "截图编码失败")))
            return
          }
          completion(
            .success(
              ScreenCapturePayload(
                dataUrl: "data:image/png;base64,\(pngData.base64EncodedString())",
                width: Double(screenFrame.width),
                height: Double(screenFrame.height),
                pixelWidth: cgImage.width,
                pixelHeight: cgImage.height,
                topInset: topInset
              )
            )
          )
        } catch {
          let nsError = error as NSError
          if nsError.domain == SCStreamErrorDomain && nsError.code == SCStreamError.userDeclined.rawValue {
            if !CGPreflightScreenCaptureAccess() {
              _ = CGRequestScreenCaptureAccess()
            }
            completion(
              .failure(
                ScreenCaptureError(
                  message: "需要「屏幕录制」权限，请在系统设置 → 隐私与安全性 → 屏幕录制中允许 QuickInk 后重试"
                )
              )
            )
          } else {
            completion(.failure(ScreenCaptureError(message: "屏幕截取失败：\(error.localizedDescription)")))
          }
        }
      }
      return
    }

    DispatchQueue.global(qos: .userInitiated).async {
      let tmpURL = FileManager.default.temporaryDirectory
        .appendingPathComponent("quickink-capture-\(UUID().uuidString).png")
      defer { try? FileManager.default.removeItem(at: tmpURL) }

      let rect = displayID.map { CGDisplayBounds($0) } ?? CGRect(origin: .zero, size: screenFrame.size)
      let regionArg = "\(Int(rect.origin.x.rounded())),\(Int(rect.origin.y.rounded())),\(Int(rect.size.width.rounded())),\(Int(rect.size.height.rounded()))"
      let proc = Process()
      proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      proc.arguments = ["-x", "-t", "png", "-R", regionArg, tmpURL.path]
      proc.standardOutput = FileHandle.nullDevice
      proc.standardError = FileHandle.nullDevice
      do {
        try proc.run()
        proc.waitUntilExit()
      } catch {
        completion(.failure(ScreenCaptureError(message: "屏幕截取失败：\(error.localizedDescription)")))
        return
      }
      guard proc.terminationStatus == 0,
        let pngData = try? Data(contentsOf: tmpURL),
        let img = NSImage(data: pngData),
        let cgImage = img.cgImage(forProposedRect: nil, context: nil, hints: nil)
      else {
        if !CGPreflightScreenCaptureAccess() {
          _ = CGRequestScreenCaptureAccess()
        }
        completion(
          .failure(
            ScreenCaptureError(
              message: "需要「屏幕录制」权限，请在系统设置 → 隐私与安全性 → 屏幕录制中允许 QuickInk 后重试"
            )
          )
        )
        return
      }
      completion(
        .success(
          ScreenCapturePayload(
            dataUrl: "data:image/png;base64,\(pngData.base64EncodedString())",
            width: Double(screenFrame.width),
            height: Double(screenFrame.height),
            pixelWidth: cgImage.width,
            pixelHeight: cgImage.height,
            topInset: topInset
          )
        )
      )
    }
  }

  @objc private func handleToggleLaunchAtLoginMenu() {
    let next = !isLaunchAtLoginEnabled()
    setLaunchAtLogin(enabled: next)
    launchAtLoginMenuItem?.state = next ? .on : .off
  }

  // MARK: - NSWindowDelegate

  func windowDidResignKey(_ notification: Notification) {
    if isCapturingScreen { return }
    // Brief grace window right after summoning while OTD finishes switching displays
    if Date().timeIntervalSince(lastShownAt) < 0.85 {
      NSApp.activate(ignoringOtherApps: true)
      panel.makeKeyAndOrderFront(nil)
      return
    }
    if !isPinned && panel.isVisible {
      hidePanel()
    } else {
      tabletManager.unlock()
    }
  }

  private func schedulePanelBoundsRelock() {
    guard panel.isVisible, tabletAutoLock else { return }
    pendingMoveSync?.cancel()
    let work = DispatchWorkItem { [weak self] in
      self?.lockTabletForCurrentPanel()
    }
    pendingMoveSync = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.14, execute: work)
  }

  func windowDidMove(_ notification: Notification) {
    schedulePanelBoundsRelock()
  }

  func windowDidResize(_ notification: Notification) {
    schedulePanelBoundsRelock()
  }

  // MARK: - LaunchAgent (Login Item)

  private func isLaunchAtLoginEnabled() -> Bool {
    FileManager.default.fileExists(atPath: launchAgentURL.path)
  }

  private func setLaunchAtLogin(enabled: Bool) {
    let fm = FileManager.default
    if !enabled {
      try? fm.removeItem(at: launchAgentURL)
      return
    }
    let dir = launchAgentURL.deletingLastPathComponent()
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let appExec = Bundle.main.executablePath ?? ProcessInfo.processInfo.arguments[0]
    let plist: [String: Any] = [
      "Label": "com.reha.quickink",
      "ProgramArguments": [appExec],
      "RunAtLoad": true,
      "KeepAlive": false,
    ]
    if let data = try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0) {
      try? data.write(to: launchAgentURL, options: .atomic)
    }
  }

  // MARK: - WKScriptMessageHandler

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == "quickInk",
      let body = message.body as? [String: Any],
      let reqId = body["reqId"] as? String,
      let cmd = body["cmd"] as? String
    else { return }

    let payload = (body["payload"] as? [String: Any]) ?? [:]

    switch cmd {
    case "loadConfig":
      var cfg: [String: Any] = [:]
      if let data = try? Data(contentsOf: configFileURL),
        let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
      {
        cfg = parsed
      }
      cfg["launchAtLogin"] = isLaunchAtLoginEnabled()
      resolveToWeb(reqId: reqId, ok: true, payload: cfg)

    case "saveConfig":
      if let cfg = payload["config"] as? [String: Any] {
        applyPrefsFromDictionary(cfg)
        if let data = try? JSONSerialization.data(withJSONObject: cfg, options: [.prettyPrinted]) {
          try? data.write(to: configFileURL, options: .atomic)
        }
      }
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "updateHotkey":
      guard let hk = payload["hotkey"] as? [String: Any],
        let keyCode = (hk["keyCode"] as? NSNumber)?.uint32Value,
        let modifiers = (hk["modifiers"] as? NSNumber)?.uint32Value
      else {
        resolveToWeb(reqId: reqId, ok: false, payload: "无效的快捷键参数")
        return
      }
      let label = (hk["label"] as? String) ?? currentHotkeyLabel
      if hotkeyManager?.register(keyCode: keyCode, modifiers: modifiers) == true {
        currentHotkeyCode = keyCode
        currentHotkeyMods = modifiers
        currentHotkeyLabel = label
        toggleMenuItem?.title = "显示 / 隐藏画板 (\(label))"
        statusItem?.button?.toolTip = "QuickInk (\(label))"
        resolveToWeb(reqId: reqId, ok: true, payload: [:])
      } else {
        resolveToWeb(reqId: reqId, ok: false, payload: "快捷键 \(label) 可能已被其他应用占用")
      }

    case "setLaunchAtLogin":
      let enabled = (payload["enabled"] as? Bool) ?? false
      setLaunchAtLogin(enabled: enabled)
      launchAtLoginMenuItem?.state = enabled ? .on : .off
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "copyPng":
      guard let base64 = payload["pngBase64"] as? String,
        let pngData = Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
      else {
        resolveToWeb(reqId: reqId, ok: false, payload: "无效的 PNG 数据")
        return
      }
      let pb = NSPasteboard.general
      pb.clearContents()
      pb.setData(pngData, forType: .png)
      if let img = NSImage(data: pngData), let tiff = img.tiffRepresentation {
        pb.setData(tiff, forType: .tiff)
      }
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "copyText":
      guard let text = payload["text"] as? String else {
        resolveToWeb(reqId: reqId, ok: false, payload: "缺少文本")
        return
      }
      let pb = NSPasteboard.general
      pb.clearContents()
      pb.setString(text, forType: .string)
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "savePng":
      guard let base64 = payload["pngBase64"] as? String,
        let pngData = Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
      else {
        resolveToWeb(reqId: reqId, ok: false, payload: "无效的 PNG 数据")
        return
      }
      let desktop =
        FileManager.default.urls(for: .desktopDirectory, in: .userDomainMask).first
        ?? FileManager.default.homeDirectoryForCurrentUser
          .appendingPathComponent("Desktop", isDirectory: true)
      let formatter = DateFormatter()
      formatter.dateFormat = "yyyyMMdd-HHmmss"
      let filename = "QuickInk-\(formatter.string(from: Date())).png"
      let fileURL = desktop.appendingPathComponent(filename)
      do {
        try pngData.write(to: fileURL, options: .atomic)
        resolveToWeb(reqId: reqId, ok: true, payload: ["path": fileURL.path])
      } catch {
        resolveToWeb(reqId: reqId, ok: false, payload: "保存失败：\(error.localizedDescription)")
      }

    case "runOcr":
      guard let base64 = payload["pngBase64"] as? String,
        let pngData = Data(base64Encoded: base64, options: .ignoreUnknownCharacters),
        let image = makeCGImage(from: pngData)
      else {
        resolveToWeb(reqId: reqId, ok: false, payload: "无效的识别图片")
        return
      }
      let langs = (payload["languages"] as? [String]).flatMap { $0.isEmpty ? nil : $0 } ?? ["zh-Hans", "en-US"]
      let correction = (payload["usesLanguageCorrection"] as? Bool) ?? true
      ocrQueue.async { [weak self] in
        let started = Date()
        do {
          let result = try recognizeHandwriting(
            image: image,
            languages: langs,
            usesLanguageCorrection: correction
          )
          let ms = Int((Date().timeIntervalSince(started) * 1000.0).rounded())
          DispatchQueue.main.async {
            self?.resolveToWeb(
              reqId: reqId,
              ok: true,
              payload: [
                "text": result.rawText,
                "candidates": result.candidates,
                "confidence": (result.confidence * 1000.0).rounded() / 1000.0,
                "latencyMs": ms,
              ]
            )
          }
        } catch {
          DispatchQueue.main.async {
            self?.resolveToWeb(reqId: reqId, ok: false, payload: "手写识别失败：\(error.localizedDescription)")
          }
        }
      }

    case "lockTablet":
      guard panel.isVisible,
        let insets = payload["canvasInsets"] as? [String: Any],
        let left = (insets["left"] as? NSNumber)?.doubleValue,
        let top = (insets["top"] as? NSNumber)?.doubleValue,
        let width = (insets["width"] as? NSNumber)?.doubleValue,
        let height = (insets["height"] as? NSNumber)?.doubleValue,
        left.isFinite, top.isFinite, width.isFinite, height.isFinite,
        width > 0, height > 0
      else {
        resolveToWeb(reqId: reqId, ok: true, payload: TabletStatusSnapshot(available: false, locked: false, backend: nil, deviceName: nil, error: nil).toDictionary())
        return
      }
      let rotation = (payload["rotation"] as? NSNumber)?.intValue ?? tabletRotation
      let lockAspect = (payload["lockAspectRatio"] as? NSNumber)?.boolValue ?? tabletAspectLock
      tabletRotation = rotation
      tabletAspectLock = lockAspect
      let cgRect = canvasRectInCGDisplayCoords(left: left, top: top, width: width, height: height)
      tabletManager.lock(rect: cgRect, rotation: rotation, lockAspectRatio: lockAspect) { [weak self] status in
        self?.resolveToWeb(reqId: reqId, ok: true, payload: status.toDictionary())
      }

    case "unlockTablet":
      tabletManager.unlock { [weak self] status in
        self?.resolveToWeb(reqId: reqId, ok: true, payload: status.toDictionary())
      }

    case "getTabletStatus":
      tabletManager.getStatus { [weak self] status in
        self?.resolveToWeb(reqId: reqId, ok: true, payload: status.toDictionary())
      }

    case "captureScreen":
      captureActiveScreen(reqId: reqId)

    case "exitScreenMode":
      exitScreenAnnotationMode()
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "hideWindow":
      hidePanel()
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "setPinned":
      isPinned = (payload["pinned"] as? Bool) ?? false
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "startWindowDrag":
      if !panel.isScreenAnnotationMode, let event = NSApp.currentEvent {
        panel.performDrag(with: event)
      }
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    default:
      resolveToWeb(reqId: reqId, ok: false, payload: "未知指令：\(cmd)")
    }
  }

  private func canvasRectInCGDisplayCoords(left: Double, top: Double, width: Double, height: Double) -> CGRect {
    let contentRect = panel.contentRect(forFrameRect: panel.frame)
    let primaryHeight = Double(CGDisplayBounds(CGMainDisplayID()).height)
    let webLeftCG = Double(contentRect.origin.x)
    let webTopCG = primaryHeight - Double(contentRect.origin.y + contentRect.size.height)
    return CGRect(
      x: webLeftCG + left,
      y: webTopCG + top,
      width: width,
      height: height
    )
  }

  private func jsonStringLiteral(_ value: String) -> String {
    if let data = try? JSONSerialization.data(withJSONObject: [value]),
      let arr = String(data: data, encoding: .utf8),
      arr.count >= 2
    {
      return String(arr.dropFirst().dropLast())
    }
    return "\"\""
  }

  private func resolveToWeb(reqId: String, ok: Bool, payload: Any) {
    guard webLoaded else { return }
    let serialized: String
    if JSONSerialization.isValidJSONObject(payload),
      let data = try? JSONSerialization.data(withJSONObject: payload),
      let str = String(data: data, encoding: .utf8)
    {
      serialized = str
    } else if let strVal = payload as? String {
      serialized = jsonStringLiteral(strVal)
    } else {
      serialized = "null"
    }
    let js = "window.__quickInkResolve && window.__quickInkResolve(\(jsonStringLiteral(reqId)), \(ok ? "true" : "false"), \(serialized));"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }

  private func emitToWeb(event: String, payload: [String: Any]) {
    guard webLoaded else { return }
    let serialized: String
    if let data = try? JSONSerialization.data(withJSONObject: payload),
      let str = String(data: data, encoding: .utf8)
    {
      serialized = str
    } else {
      serialized = "{}"
    }
    let js = "window.__quickInkEmit && window.__quickInkEmit(\(jsonStringLiteral(event)), \(serialized));"
    webView.evaluateJavaScript(js, completionHandler: nil)
  }
}
