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
  let png: Data
  let width: Double
  let height: Double
  let pixelWidth: Int
  let pixelHeight: Int
  let topInset: Double

  func toDictionary(imageURL: URL) -> [String: Any] {
    [
      "dataUrl": imageURL.absoluteString,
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

func shouldYieldGlobalHotkey(
  keyCode: UInt32,
  modifiers: UInt32,
  frontmostBundleID: String?,
  panelIsKeyWindow: Bool
) -> Bool {
  // Yield Option+D to MyWorld so its in-app PDF scratchpad shortcut runs natively.
  guard keyCode == 2 && modifiers == UInt32(optionKey) else { return false }
  guard !panelIsKeyWindow, let bundleID = frontmostBundleID else { return false }
  return bundleID == "com.reha.myworld.workbench"
}

final class QuickInkAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate {
  private var statusItem: NSStatusItem?
  private var toggleMenuItem: NSMenuItem?
  private var restoreLastMenuItem: NSMenuItem?
  private var launchAtLoginMenuItem: NSMenuItem?
  private var panel: QuickInkPanel!
  private var webView: WKWebView!
  private lazy var assets = QuickInkSchemeHandler(
    rootDir: (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("web", isDirectory: true)
  )

  private var hotkeyManager: GlobalHotkeyManager?
  private var workspaceActivationObserver: NSObjectProtocol?
  private let tabletManager = TabletLockManager()
  private let ocrQueue = DispatchQueue(label: "com.reha.quickink.ocr", qos: .userInitiated)

  private var previousApp: NSRunningApplication?
  private var isPinned = false
  private var tabletSuspendedForSettings = false
  private var isHidingPanel = false
  private var webLoaded = false
  private var pendingScreenAnnotation = false
  private var pendingOpenSettings = false
  private var pendingRestoreURL: URL?
  private var sessionHasContent = false
  private var canRestoreLast = false
  private var lastSessionDisplayID: CGDirectDisplayID?
  private var lastShownAt: Date = .distantPast
  private var pendingMoveSync: DispatchWorkItem?
  private var isCapturingScreen = false

  private var currentHotkeyLabel = "⌥ D"
  private var currentHotkeyCode: UInt32 = 2
  private var currentHotkeyMods: UInt32 = UInt32(optionKey)
  private var tabletRotation = 0
  private var tabletAspectLock = true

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
    setupHotkey()
  }

  func applicationWillTerminate(_ notification: Notification) {
    if let observer = workspaceActivationObserver {
      NSWorkspace.shared.notificationCenter.removeObserver(observer)
      workspaceActivationObserver = nil
    }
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
    let editMenu = NSMenu(title: "编辑")
    editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
    editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
    editMenu.addItem(NSMenuItem.separator())
    editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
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
      btn.toolTip = "QuickInk（\(currentHotkeyLabel)）"
    }

    let menu = NSMenu()
    let toggleItem = NSMenuItem(
      title: "屏幕批注（\(currentHotkeyLabel)）",
      action: #selector(handleToggleMenu),
      keyEquivalent: ""
    )
    toggleItem.target = self
    menu.addItem(toggleItem)
    self.toggleMenuItem = toggleItem

    let restoreItem = NSMenuItem(
      title: "恢复上次批注",
      action: #selector(handleRestoreLastMenu),
      keyEquivalent: ""
    )
    restoreItem.target = self
    restoreItem.isEnabled = false
    menu.addItem(restoreItem)
    self.restoreLastMenuItem = restoreItem

    let settingsItem = NSMenuItem(
      title: "设置…",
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

  private func ensurePanel() {
    guard panel == nil else { return }
    let defaultFrame = NSRect(x: 0, y: 0, width: 780, height: 500)
    let style: NSWindow.StyleMask = [.titled, .closable, .resizable, .fullSizeContentView]
    let p = QuickInkPanel(
      contentRect: defaultFrame,
      styleMask: style,
      backing: .buffered,
      defer: false
    )
    p.level = .floating
    // The delegate owns hiding and releasing the tablet, including pinned panels.
    p.hidesOnDeactivate = false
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

    config.setURLSchemeHandler(assets, forURLScheme: "quickink")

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

  // Navigation can finish before React subscribes to the first hotkey or menu request.
  private func webAppReady() {
    guard !webLoaded else { return }
    webLoaded = true
    if pendingScreenAnnotation {
      pendingScreenAnnotation = false
      pendingOpenSettings = false
      pendingRestoreURL = nil
      emitToWeb(event: "startScreenAnnotation", payload: [:])
    } else if let restoreURL = pendingRestoreURL {
      pendingRestoreURL = nil
      pendingOpenSettings = false
      emitToWeb(event: "restoreLastAnnotation", payload: ["dataUrl": restoreURL.absoluteString])
    } else if pendingOpenSettings {
      pendingOpenSettings = false
      emitToWeb(event: "openSettings", payload: [:])
    } else if panel.isVisible && panel.isScreenAnnotationMode {
      emitToWeb(event: "panelShown", payload: [:])
      lockTabletForCurrentPanel()
    }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    webLoaded = false
    webView.reload()
  }

  private func syncHotkeyForApp(_ app: NSRunningApplication?) {
    guard let mgr = hotkeyManager else { return }
    let yield = shouldYieldGlobalHotkey(
      keyCode: currentHotkeyCode,
      modifiers: currentHotkeyMods,
      frontmostBundleID: app?.bundleIdentifier,
      panelIsKeyWindow: panel?.isKeyWindow ?? false
    )
    if yield {
      mgr.suspend()
    } else {
      _ = mgr.resume()
    }
  }

  private func setupHotkey() {
    let mgr = GlobalHotkeyManager { [weak self] in
      self?.togglePanel()
    }
    _ = mgr.register(keyCode: currentHotkeyCode, modifiers: currentHotkeyMods)
    self.hotkeyManager = mgr
    workspaceActivationObserver = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification,
      object: nil,
      queue: .main
    ) { [weak self] notification in
      let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
      self?.syncHotkeyForApp(app)
    }
    syncHotkeyForApp(NSWorkspace.shared.frontmostApplication)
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
    guard panel.isVisible, panel.isKeyWindow, panel.isScreenAnnotationMode, !isHidingPanel, !tabletSuspendedForSettings else { return }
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

  private func requestScreenAnnotation() {
    guard webLoaded else {
      pendingScreenAnnotation = true
      return
    }
    emitToWeb(event: "startScreenAnnotation", payload: [:])
  }

  func togglePanel() {
    if isCapturingScreen { return }
    ensurePanel()
    if panel.isVisible && NSApp.isActive {
      hidePanel()
    } else {
      requestScreenAnnotation()
    }
  }

  private func showSettingsPanel() {
    ensurePanel()
    if let front = NSWorkspace.shared.frontmostApplication,
      front.bundleIdentifier != Bundle.main.bundleIdentifier
    {
      previousApp = front
    }

    if !panel.isScreenAnnotationMode {
      panel.setContentSize(NSSize(width: 780, height: 500))
      centerPanelOnActiveScreen()
    }

    lastShownAt = Date()
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
    panel.orderFrontRegardless()
    _ = hotkeyManager?.resume()

    if webLoaded {
      emitToWeb(event: "openSettings", payload: [:])
    } else {
      pendingOpenSettings = true
    }
  }

  func hidePanel() {
    guard panel != nil, !isHidingPanel else { return }
    pendingOpenSettings = false
    pendingScreenAnnotation = false
    isHidingPanel = true
    defer { isHidingPanel = false }
    pendingMoveSync?.cancel()
    pendingMoveSync = nil
    tabletManager.unlock { [weak self] status in
      self?.emitToWeb(event: "tabletStatus", payload: status.toDictionary())
    }
    emitToWeb(event: "panelHidden", payload: [:])
    panel.orderOut(nil)
    exitScreenAnnotationMode()
    if let prev = previousApp, !prev.isTerminated {
      prev.activate(options: [])
      syncHotkeyForApp(prev)
    }
  }

  @objc private func handleToggleMenu() {
    togglePanel()
  }

  @objc private func handleRestoreLastMenu() {
    guard !isCapturingScreen, canRestoreLast else { return }
    ensurePanel()
    guard let restoredURL = assets.restoreArchivedCapture() else { return }
    let targetScreen =
      lastSessionDisplayID.flatMap { id in
        NSScreen.screens.first(where: { displayID(for: $0) == id })
      } ?? activeScreenForCursor()
    guard let screen = targetScreen else { return }
    if !panel.isVisible,
      let front = NSWorkspace.shared.frontmostApplication,
      front.bundleIdentifier != Bundle.main.bundleIdentifier
    {
      previousApp = front
    }
    sessionHasContent = true
    enterScreenAnnotationMode(on: screen)
    if webLoaded {
      emitToWeb(event: "restoreLastAnnotation", payload: ["dataUrl": restoredURL.absoluteString])
    } else {
      pendingRestoreURL = restoredURL
    }
  }

  @objc private func handleOpenSettingsMenu() {
    showSettingsPanel()
  }

  private func displayID(for screen: NSScreen) -> CGDirectDisplayID? {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value
  }

  private func enterScreenAnnotationMode(on screen: NSScreen) {
    pendingMoveSync?.cancel()
    pendingMoveSync = nil
    tabletSuspendedForSettings = false
    lastSessionDisplayID = displayID(for: screen)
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
    // Becoming key and changing the frame both schedule the same lock.
    pendingMoveSync?.cancel()
    lockTabletForCurrentPanel(insets: (0, 0, Double(screen.frame.width), Double(screen.frame.height)))
  }

  private func exitScreenAnnotationMode(archiveIfContent: Bool = true) {
    if archiveIfContent && sessionHasContent {
      assets.archiveCapture()
      canRestoreLast = true
      restoreLastMenuItem?.isEnabled = true
    } else {
      assets.clearCapture()
    }
    sessionHasContent = false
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
    panel.setContentSize(NSSize(width: 780, height: 500))
    webView.frame = panel.contentView?.bounds ?? NSRect(origin: .zero, size: panel.frame.size)
    if panel.isVisible {
      lockTabletForCurrentPanel()
    }
  }

  private func captureActiveScreen(reqId: String) {
    guard !isCapturingScreen else {
      resolveToWeb(reqId: reqId, ok: false, payload: "正在截取屏幕，稍候再试")
      return
    }
    guard let targetScreen = activeScreenForCursor() else {
      resolveToWeb(reqId: reqId, ok: false, payload: "未找到可用屏幕，检查显示器连接后重试")
      return
    }

    let wasVisible = panel.isVisible
    let wasScreenMode = panel.isScreenAnnotationMode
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

    DispatchQueue.main.asyncAfter(deadline: .now() + (wasVisible ? 0.1 : 0)) { [weak self] in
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
            self.sessionHasContent = false
            let url = self.assets.storeCapture(captured.png)
            self.enterScreenAnnotationMode(on: targetScreen)
            self.resolveToWeb(reqId: reqId, ok: true, payload: captured.toDictionary(imageURL: url))
          case .failure(let error):
            self.resolveToWeb(reqId: reqId, ok: false, payload: error.message)
            if wasVisible && wasScreenMode {
              self.lastShownAt = Date()
              NSApp.activate(ignoringOtherApps: true)
              self.panel.makeKeyAndOrderFront(nil)
              self.lockTabletForCurrentPanel()
            } else {
              let alert = NSAlert()
              alert.alertStyle = .warning
              alert.messageText = "无法开始屏幕批注"
              alert.informativeText = error.message
              alert.addButton(withTitle: "知道了")
              NSApp.activate(ignoringOtherApps: true)
              alert.runModal()
            }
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
            completion(.failure(ScreenCaptureError(message: "未找到可用屏幕，检查显示器连接后重试")))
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
            completion(.failure(ScreenCaptureError(message: "无法编码截图，重试一次")))
            return
          }
          completion(
            .success(
              ScreenCapturePayload(
                png: pngData,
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
                  message: "需要「屏幕录制」权限，在系统设置 → 隐私与安全性 → 屏幕录制中允许 QuickInk 后重试"
                )
              )
            )
          } else {
            completion(.failure(ScreenCaptureError(message: "无法截取屏幕，检查屏幕录制权限后重试")))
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
        completion(.failure(ScreenCaptureError(message: "无法截取屏幕，检查屏幕录制权限后重试")))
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
              message: "需要「屏幕录制」权限，在系统设置 → 隐私与安全性 → 屏幕录制中允许 QuickInk 后重试"
            )
          )
        )
        return
      }
      completion(
        .success(
          ScreenCapturePayload(
            png: pngData,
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

  func windowDidBecomeKey(_ notification: Notification) {
    // Activation may finish after entering screen annotation mode.
    _ = hotkeyManager?.resume()
    schedulePanelBoundsRelock()
  }

  func applicationDidChangeScreenParameters(_ notification: Notification) {
    schedulePanelBoundsRelock()
  }

  func windowDidResignKey(_ notification: Notification) {
    if isCapturingScreen || isHidingPanel { return }
    // Brief grace window right after summoning while OTD finishes switching displays
    if panel.isVisible && Date().timeIntervalSince(lastShownAt) < 0.85 {
      NSApp.activate(ignoringOtherApps: true)
      panel.makeKeyAndOrderFront(nil)
      return
    }
    if !isPinned && panel.isVisible {
      hidePanel()
    } else {
      pendingMoveSync?.cancel()
      tabletManager.unlock()
      syncHotkeyForApp(NSWorkspace.shared.frontmostApplication)
    }
  }

  private func schedulePanelBoundsRelock() {
    guard panel?.isVisible == true, panel.isScreenAnnotationMode, panel.isKeyWindow, !tabletSuspendedForSettings else { return }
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
    case "ready":
      webAppReady()
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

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
        resolveToWeb(reqId: reqId, ok: false, payload: "快捷键无效，换一个组合键重试")
        return
      }
      let label = (hk["label"] as? String) ?? currentHotkeyLabel
      if hotkeyManager?.register(keyCode: keyCode, modifiers: modifiers) == true {
        currentHotkeyCode = keyCode
        currentHotkeyMods = modifiers
        currentHotkeyLabel = label
        toggleMenuItem?.title = "屏幕批注（\(label)）"
        statusItem?.button?.toolTip = "QuickInk（\(label)）"
        syncHotkeyForApp(NSWorkspace.shared.frontmostApplication)
        resolveToWeb(reqId: reqId, ok: true, payload: [:])
      } else {
        resolveToWeb(reqId: reqId, ok: false, payload: "快捷键 \(label) 已被其他应用占用，换一个组合键重试")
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
        resolveToWeb(reqId: reqId, ok: false, payload: "图片数据无效，重试一次")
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
        resolveToWeb(reqId: reqId, ok: false, payload: "没有可复制的文字")
        return
      }
      let pb = NSPasteboard.general
      pb.clearContents()
      pb.setString(text, forType: .string)
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "readText":
      let pb = NSPasteboard.general
      let text = pb.string(forType: .string) ?? ""
      let html = pb.string(forType: .html) ?? ""
      resolveToWeb(reqId: reqId, ok: true, payload: ["text": text, "html": html])

    case "readClipboard":
      let clipPb = NSPasteboard.general
      let clipText = clipPb.string(forType: .string) ?? ""
      let clipHtml = clipPb.string(forType: .html) ?? ""
      let trimmedText = clipText.trimmingCharacters(in: .whitespacesAndNewlines)
      let htmlHasImg = clipHtml.range(of: "<img", options: .caseInsensitive) != nil

      var rawImageData: Data?
      if let png = clipPb.data(forType: .png) {
        rawImageData = png
      } else if let tiff = clipPb.data(forType: .tiff), (trimmedText.isEmpty || htmlHasImg) {
        rawImageData = tiff
      } else if let urls = clipPb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
        let firstURL = urls.first
      {
        let ext = firstURL.pathExtension.lowercased()
        let isImageFile = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff"].contains(ext)
        if isImageFile && (trimmedText.isEmpty || trimmedText == firstURL.lastPathComponent) {
          rawImageData = try? Data(contentsOf: firstURL)
        }
      }

      if let data = rawImageData, let encoded = encodeClipboardImagePayload(data) {
        var result = encoded
        result["text"] = clipText
        result["html"] = clipHtml
        resolveToWeb(reqId: reqId, ok: true, payload: result)
      } else {
        resolveToWeb(
          reqId: reqId,
          ok: true,
          payload: [
            "imageDataUrl": NSNull(),
            "imageWidth": 0,
            "imageHeight": 0,
            "text": clipText,
            "html": clipHtml,
          ]
        )
      }

    case "savePng":
      guard let base64 = payload["pngBase64"] as? String,
        let pngData = Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
      else {
        resolveToWeb(reqId: reqId, ok: false, payload: "图片数据无效，重试一次")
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
        resolveToWeb(reqId: reqId, ok: false, payload: "无法保存到桌面，检查桌面写入权限后重试")
      }

    case "runOcr":
      guard let base64 = payload["pngBase64"] as? String,
        let pngData = Data(base64Encoded: base64, options: .ignoreUnknownCharacters),
        let image = makeCGImage(from: pngData)
      else {
        resolveToWeb(reqId: reqId, ok: false, payload: "无法读取待识别图片，重试一次")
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
            usesLanguageCorrection: correction,
            preferCpuOnly: false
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
            self?.resolveToWeb(reqId: reqId, ok: false, payload: "无法识别手写文字，重试一次")
          }
        }
      }

    case "lockTablet":
      guard panel.isVisible, panel.isScreenAnnotationMode, panel.isKeyWindow, !panel.inLiveResize,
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
      tabletSuspendedForSettings = false
      let rotation = (payload["rotation"] as? NSNumber)?.intValue ?? tabletRotation
      let lockAspect = (payload["lockAspectRatio"] as? NSNumber)?.boolValue ?? tabletAspectLock
      tabletRotation = rotation
      tabletAspectLock = lockAspect
      let cgRect = canvasRectInCGDisplayCoords(left: left, top: top, width: width, height: height)
      tabletManager.lock(rect: cgRect, rotation: rotation, lockAspectRatio: lockAspect) { [weak self] status in
        self?.resolveToWeb(reqId: reqId, ok: true, payload: status.toDictionary())
      }

    case "unlockTablet":
      tabletSuspendedForSettings = true
      pendingMoveSync?.cancel()
      tabletManager.unlock { [weak self] status in
        self?.resolveToWeb(reqId: reqId, ok: true, payload: status.toDictionary())
      }

    case "getTabletStatus":
      tabletManager.getStatus { [weak self] status in
        self?.resolveToWeb(reqId: reqId, ok: true, payload: status.toDictionary())
      }

    case "captureScreen":
      captureActiveScreen(reqId: reqId)

    case "setHasContent":
      if panel.isScreenAnnotationMode {
        sessionHasContent = (payload["hasContent"] as? Bool) ?? sessionHasContent
      }
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "exitScreenMode":
      if let hasContent = payload["hasContent"] as? Bool {
        sessionHasContent = hasContent
      }
      exitScreenAnnotationMode()
      resolveToWeb(reqId: reqId, ok: true, payload: [:])

    case "hideWindow":
      if let hasContent = payload["hasContent"] as? Bool {
        sessionHasContent = hasContent
      }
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
      resolveToWeb(reqId: reqId, ok: false, payload: "不支持此操作，重启 QuickInk 后重试")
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

  private func encodeClipboardImagePayload(_ data: Data) -> [String: Any]? {
    guard let nsImage = NSImage(data: data),
      let cgImage = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil)
    else { return nil }

    let rawW = Double(cgImage.width)
    let rawH = Double(cgImage.height)
    guard rawW > 0, rawH > 0 else { return nil }

    let maxDim = 1600.0
    let scale = min(1.0, maxDim / max(rawW, rawH))
    let outW = max(1, Int((rawW * scale).rounded()))
    let outH = max(1, Int((rawH * scale).rounded()))

    let finalCGImage: CGImage
    if scale < 1.0,
      let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
      let ctx = CGContext(
        data: nil,
        width: outW,
        height: outH,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
      )
    {
      ctx.interpolationQuality = .high
      ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: outW, height: outH))
      finalCGImage = ctx.makeImage() ?? cgImage
    } else {
      finalCGImage = cgImage
    }

    let rep = NSBitmapImageRep(cgImage: finalCGImage)
    if let png = rep.representation(using: .png, properties: [:]), png.count <= 2_700_000 {
      return [
        "imageDataUrl": "data:image/png;base64,\(png.base64EncodedString())",
        "imageWidth": finalCGImage.width,
        "imageHeight": finalCGImage.height,
      ]
    }
    if let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.85]),
      jpeg.count <= 2_700_000
    {
      return [
        "imageDataUrl": "data:image/jpeg;base64,\(jpeg.base64EncodedString())",
        "imageWidth": finalCGImage.width,
        "imageHeight": finalCGImage.height,
      ]
    }
    return nil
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
