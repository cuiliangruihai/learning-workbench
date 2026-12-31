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
  func js(_ script: String) async throws -> Bool {
    try await editor.evaluateJavaScript(script) as? Bool == true
  }
  try await wait("CodeMirror") {
    try await js("document.querySelector('.cm-content')?.textContent.includes('测试')")
  }
  guard
    try await js(
      "!document.querySelector('[title=实时预览]') && !document.querySelector('[title=阅读模式]') && !document.querySelector('[title=纯源码模式]') && !document.querySelector('.md-dock') && !document.querySelector('[aria-label=保存]') && !document.querySelector('[aria-label=另存为]')"
    )
  else { fail("Removed toolbar controls are still visible") }
  _ = try await editor.evaluateJavaScript(
    """
    (() => {
      const content = document.querySelector('.cm-content');
      content.focus();
      const range = document.createRange();
      range.selectNodeContents(content);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('insertText', false, '# 草稿');
    })()
    """)
  try await wait("autosave dirty") { delegate.dirty }
  try await wait("autosave clean") { !delegate.dirty }
  guard try String(contentsOf: sample, encoding: .utf8) == "# 草稿" else {
    fail("Auto-save mismatch: \(try String(contentsOf: sample, encoding: .utf8))")
  }
  try "external".write(to: sample, atomically: true, encoding: .utf8)
  _ = try await editor.evaluateJavaScript(
    """
    (() => {
      const content = document.querySelector('.cm-content');
      content.focus();
      const range = document.createRange();
      range.selectNodeContents(content);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('insertText', false, '# 冲突');
    })()
    """)
  try await wait("external modification") {
    try await js("document.querySelector('[role=alert]')?.textContent.includes('外部修改')")
  }
  guard try await js(
    "document.querySelector('[role=alert] button')?.textContent.includes('另存副本')"
  ), delegate.dirty else { fail("Missing draft recovery action") }
  guard try String(contentsOf: sample, encoding: .utf8) == "external" else {
    fail("Overwrote external edit")
  }
  print(
    "Markdown WKWebView passed: Finder, live-only toolbar, auto-save, external conflict"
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
