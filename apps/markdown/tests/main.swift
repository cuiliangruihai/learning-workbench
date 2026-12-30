import AppKit
import WebKit

// Run the production delegate and bundled frontend in a windowless test app.
// All input lives in the runner's disposable directory.
let app = NSApplication.shared
let delegate = MarkdownApp(workbenchPort: Int(CommandLine.arguments[1])!)
app.delegate = delegate
app.setActivationPolicy(.prohibited)
let sample = URL(fileURLWithPath: CommandLine.arguments[2])

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

@MainActor func wait(_ step: String, for condition: () async throws -> Bool) async throws {
  for _ in 0..<150 {
    if try await condition() { return }
    try await Task.sleep(nanoseconds: 50_000_000)
  }
  let state = try? await delegate.editor?.evaluateJavaScript(
    "document.body.innerText.slice(0, 200)")
  fail("Timeout: \(step) — \(state ?? "blank")")
}

@MainActor func runTest() async throws {
  try "# 测试".write(to: sample, atomically: true, encoding: .utf8)
  guard delegate.application(app, openFile: sample.path) else { fail("Finder open rejected") }
  try await wait("bridge") { delegate.ready }
  let editor = delegate.editor!
  let original = editor.window
  func js(_ script: String) async throws -> Bool {
    try await editor.evaluateJavaScript(script) as? Bool == true
  }
  try await wait("CodeMirror") {
    try await js("document.querySelector('.cm-content')?.textContent.includes('测试')")
  }
  _ = try await editor.evaluateJavaScript("document.querySelector('[title=纯源码模式]').click()")
  try await wait("source") { try await js("document.querySelector('textarea')?.value === '# 测试'") }
  _ = try await editor.evaluateJavaScript(
    """
    const input = document.querySelector('textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'# 草稿');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.setSelectionRange(2,3);
    document.querySelector('.md-dock').click();
    """)
  try await wait("offline") {
    try await js("document.querySelector('[role=alert]')?.textContent.includes('启动学习工作台')")
  }
  guard editor.window === original, delegate.dirty, delegate.workspace == nil else {
    fail("Lost original editor after a failed docking attempt")
  }
  _ = try await editor.evaluateJavaScript("document.querySelector('.md-dock').click()")
  try await wait("dock") { delegate.dirty && editor.window != nil && editor.window !== original }
  guard let workspace = delegate.workspace,
    try await workspace.evaluateJavaScript("!!document.querySelector(\"[data-testid=home-view]\")")
      as? Bool == true,
    try await workspace.evaluateJavaScript("!window.webkit?.messageHandlers?.markdown") as? Bool
      == true
  else { fail("Workspace must not see the native editor bridge") }
  try await wait("undock ready") {
    try await js("document.querySelector('.md-dock').innerText.includes('拔到')")
  }
  _ = try await editor.evaluateJavaScript("document.querySelector('.md-dock').click()")
  try await wait("undock") { editor.window === original && delegate.editor === editor }
  try await wait("undocked controls") {
    try await js("document.querySelector('.md-dock:not(:disabled)')?.innerText.includes('插入')")
  }
  guard
    try await js(
      "input === document.querySelector('textarea') && input.value === '# 草稿' && input.selectionStart === 2 && input.selectionEnd === 3"
    )
  else { fail("Lost editor selection or draft") }
  _ = try await editor.evaluateJavaScript("document.querySelector('[aria-label=保存]').click()")
  try await wait("save") { !delegate.dirty }
  guard try String(contentsOf: sample, encoding: .utf8) == "# 草稿" else { fail("Save mismatch") }
  try await wait("save complete") {
    try await js("!!document.querySelector('[aria-label=保存]:not(:disabled)')")
  }
  try "external".write(to: sample, atomically: true, encoding: .utf8)
  _ = try await editor.evaluateJavaScript("document.querySelector('[aria-label=保存]').click()")
  try await wait("external modification") {
    try await js("document.querySelector('[role=alert]')?.textContent.includes('外部修改')")
  }
  guard try String(contentsOf: sample, encoding: .utf8) == "external" else {
    fail("Overwrote external edit")
  }
  print(
    "Markdown WKWebView passed: Finder, CodeMirror, draft, selection, offline retry, workbench docking, bridge isolation, save, external conflict"
  )
}

Task { @MainActor in
  do {
    try await runTest()
    exit(0)
  } catch {
    fail("Markdown WKWebView: \(error)")
  }
}
app.run()
