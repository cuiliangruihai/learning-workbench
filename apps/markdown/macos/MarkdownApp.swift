import AppKit
import WebKit

final class MarkdownApp: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate,
  WKUIDelegate, WKScriptMessageHandlerWithReply
{
  private let workbenchPort: Int

  init(workbenchPort: Int = 5188) {
    self.workbenchPort = workbenchPort
    super.init()
  }

  private let file = MarkdownFile()
  private var requestedFile: URL?
  private(set) var ready = false
  private(set) var dirty = false
  private var saving = false
  // Match --background-primary in web/src/design-system/tokens.css
  private static let editorLightBackground = NSColor(
    srgbRed: 0xfd / 255, green: 0xfd / 255, blue: 0xfc / 255, alpha: 1)
  private static let editorDarkBackground = NSColor(
    srgbRed: 0x22 / 255, green: 0x22 / 255, blue: 0x21 / 255, alpha: 1)

  private let editorWindow = MarkdownApp.window("Markdown", width: 930, matchEditorSurface: true)
  private(set) var editor: WKWebView!
  private let workWindow = MarkdownApp.window("学习工作台", width: 1370)
  private let split = NSSplitView()
  private(set) var workspace: WKWebView?
  private var dockReply: MarkdownFile.Reply?
  private var appearanceObserver: NSKeyValueObservation?
  private var docked: Bool { editor?.superview === split && editor != nil }

  private static func window(
    _ title: String, width: CGFloat, matchEditorSurface: Bool = false
  ) -> NSWindow {
    let w = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: width, height: 770),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: true)
    w.isReleasedWhenClosed = false
    w.title = title
    w.minSize = NSSize(width: 390, height: 310)
    if matchEditorSurface {
      w.titleVisibility = .hidden
      w.titlebarAppearsTransparent = true
      w.titlebarSeparatorStyle = .none
    }
    w.center()
    return w
  }

  private func syncEditorWindowBackground() {
    let isDark = editorWindow.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    editorWindow.backgroundColor =
      isDark ? MarkdownApp.editorDarkBackground : MarkdownApp.editorLightBackground
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    configureMenus()
    editorWindow.delegate = self
    workWindow.delegate = self
    appearanceObserver = editorWindow.observe(\.effectiveAppearance, options: [.initial, .new]) {
      [weak self] _, _ in
      self?.syncEditorWindowBackground()
    }
    workWindow.minSize.width = 900
    split.isVertical = true
    split.dividerStyle = .thin
    workWindow.contentView = split
    let config = WKWebViewConfiguration()
    let webDir = Bundle.main.resourceURL!.appendingPathComponent("web")
    config.setURLSchemeHandler(LocalBundleSchemeHandler(rootDir: webDir), forURLScheme: "markdown")
    config.userContentController.addScriptMessageHandler(
      self, contentWorld: .page, name: "markdown")
    editor = WKWebView(frame: .zero, configuration: config)
    editor.navigationDelegate = self
    editor.uiDelegate = self
    editorWindow.contentView = editor
    editor.load(URLRequest(url: URL(string: "markdown://app/editor.html")!))
    if NSApp.activationPolicy() == .regular {
      editorWindow.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
  }

  func application(_ sender: NSApplication, openFile filename: String) -> Bool {
    guard !saving else { return false }
    requestedFile = URL(fileURLWithPath: filename)
    if ready {
      if NSApp.activationPolicy() == .regular { editor.window?.makeKeyAndOrderFront(nil) }
      command("openFile")
    }
    return true
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    editor?.window?.makeKeyAndOrderFront(nil)
    return true
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    canClose() ? .terminateNow : .terminateCancel
  }

  private func canClose() -> Bool {
    if saving { return false }
    if !dirty { return true }
    let alert = NSAlert()
    alert.messageText = "放弃未保存的修改？"
    alert.informativeText = "关闭后，未保存的修改将永久丢失。"
    alert.addButton(withTitle: "继续编辑")
    alert.addButton(withTitle: "放弃修改")
    return alert.runModal() == .alertSecondButtonReturn
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if sender === workWindow {
      if docked {
        detach()
        command("undocked")
      }
      workspace?.removeFromSuperview()
      workspace = nil
      return true
    }
    guard canClose() else { return false }
    dirty = false
    workWindow.close()
    return true
  }

  private func command(_ action: String) {
    editor.callAsyncJavaScript(
      "window.dispatchEvent(new CustomEvent('markdown-command',{detail:action}))",
      arguments: ["action": action], in: nil, in: .page
    ) { _ in }
  }

  @objc private func menuAction(_ sender: NSMenuItem) {
    if let action = sender.representedObject as? String { command(action) }
  }

  private func configureMenus() {
    let main = NSMenu()
    func menu(_ name: String) -> NSMenu {
      let item = NSMenuItem()
      main.addItem(item)
      let result = NSMenu(title: name)
      item.submenu = result
      return result
    }
    let app = menu("Markdown")
    app.addItem(
      withTitle: "退出 Markdown", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = menu("文件")
    for (title, key, action) in [
      ("新建", "n", "new"), ("打开…", "o", "open"), ("保存", "s", "save"),
    ] {
      let item = file.addItem(
        withTitle: title, action: #selector(menuAction(_:)), keyEquivalent: key)
      item.target = self
      item.representedObject = action
    }
    file.addItem(
      withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    let edit = menu("编辑")
    for (title, key, selector) in [
      ("撤销", "z", "undo:"), ("重做", "Z", "redo:"), ("剪切", "x", "cut:"),
      ("复制", "c", "copy:"), ("粘贴", "v", "paste:"), ("全选", "a", "selectAll:"),
    ] {
      edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key)
    }
    NSApp.mainMenu = main
  }

  // Reparent the same web view. The workbench loads in a separate, unprivileged
  // view only on demand. It never receives the native file bridge.
  private func dock(_ reply: @escaping MarkdownFile.Reply) {
    if docked {
      reply(nil, nil)
      return
    }
    if workspace != nil {
      attach()
      reply(nil, nil)
      return
    }
    let config = WKWebViewConfiguration()
    if NSApp.activationPolicy() != .regular { config.websiteDataStore = .nonPersistent() }
    let view = WKWebView(frame: split.bounds, configuration: config)
    workspace = view
    view.navigationDelegate = self
    dockReply = reply
    view.load(
      URLRequest(url: URL(string: "http://127.0.0.1:\(workbenchPort)/")!, timeoutInterval: 8))
  }

  private func attach() {
    guard let workspace else { return }
    editorWindow.orderOut(nil)
    editorWindow.contentView = nil
    if workspace.superview == nil { split.addArrangedSubview(workspace) }
    split.addArrangedSubview(editor)
    split.adjustSubviews()
    split.setPosition(split.bounds.width * 0.57, ofDividerAt: 0)
    if NSApp.activationPolicy() == .regular { workWindow.makeKeyAndOrderFront(nil) }
    workWindow.makeFirstResponder(editor)
  }

  private func detach() {
    guard docked else { return }
    editor.removeFromSuperview()
    split.adjustSubviews()
    editorWindow.contentView = editor
    if NSApp.activationPolicy() == .regular { editorWindow.makeKeyAndOrderFront(nil) }
    editorWindow.makeFirstResponder(editor)
  }

  private func failDock() {
    guard let reply = dockReply else { return }
    dockReply = nil
    workspace = nil
    reply(nil, "无法连接学习工作台，启动 127.0.0.1:\(workbenchPort) 上的学习工作台后重试。")
  }

  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    checkWorkspace(view, attempts: 30)
  }

  private func checkWorkspace(_ view: WKWebView, attempts: Int) {
    guard view === workspace, let reply = dockReply else { return }
    // React may mount just after the document's load event.
    view.evaluateJavaScript(
      "document.getElementById('root') && Boolean(document.querySelector('.mw-app'))"
    ) { [weak self] ok, _ in
      guard let self, self.workspace === view, self.dockReply != nil else { return }
      if ok as? Bool == false && attempts > 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
          self.checkWorkspace(view, attempts: attempts - 1)
        }
        return
      }
      guard ok as? Bool == true else {
        self.failDock()
        return
      }
      self.dockReply = nil
      self.attach()
      reply(nil, nil)
    }
  }

  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if view === workspace { failDock() }
  }

  func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if view === workspace { failDock() }
  }

  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if action.navigationType == .linkActivated, ["http", "https"].contains(url.scheme) {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    let local =
      view === editor
      ? url.scheme == "markdown" && url.host == "app" && url.path == "/editor.html"
      : url.scheme == "http" && url.host == "127.0.0.1" && url.port == workbenchPort
    if !local && view === workspace { failDock() }
    decisionHandler(local ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = message
    alert.informativeText = "未保存的修改将永久丢失。"
    alert.addButton(withTitle: "继续编辑")
    alert.addButton(withTitle: "放弃修改")
    completionHandler(alert.runModal() == .alertSecondButtonReturn)
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler reply: @escaping (Any?, String?) -> Void
  ) {
    guard message.webView === editor, message.frameInfo.isMainFrame,
      message.frameInfo.securityOrigin.protocol == "markdown",
      message.frameInfo.securityOrigin.host == "app",
      let body = message.body as? [String: Any], let action = body["action"] as? String,
      let window = editor.window
    else {
      reply(nil, "无法完成操作，重启 Markdown 后重试。")
      return
    }
    switch action {
    case "ready":
      ready = true
      reply(nil, nil)
      if requestedFile != nil { command("openFile") }
    case "dirty":
      dirty = body["dirty"] as? Bool ?? true
      editorWindow.isDocumentEdited = dirty
      reply(nil, nil)
    case "dock": dock(reply)
    case "undock":
      detach()
      reply(nil, nil)
    case "new": file.reset(reply)
    case "open": file.open(nil, in: window, reply: reply)
    case "openFile":
      guard let url = requestedFile else {
        reply(nil, nil)
        return
      }
      requestedFile = nil
      file.open(url, in: window, reply: reply)
    case "save", "saveAs":
      guard !saving else {
        reply(nil, "正在保存，稍候再试。")
        return
      }
      guard let content = body["content"] as? String else {
        reply(nil, "无法保存文件，重试或另存副本。")
        return
      }
      saving = true
      file.save(content, asCopy: action == "saveAs", in: window) { result, error in
        self.saving = false
        reply(result, error)
      }
    default: reply(nil, "无法完成操作，重启 Markdown 后重试。")
    }
  }
}
