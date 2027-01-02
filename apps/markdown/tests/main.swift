import AppKit
import WebKit

// Run the production delegate and bundled frontend in a windowless test app.
// All input lives in the runner's disposable directory.
let app = NSApplication.shared
let port = CommandLine.arguments.count >= 3 ? (Int(CommandLine.arguments[1]) ?? 5188) : 5188
let samplePath =
  CommandLine.arguments.count >= 3 ? CommandLine.arguments[2] : CommandLine.arguments[1]
let delegate = MarkdownApp(workbenchPort: port)
app.delegate = delegate
app.setActivationPolicy(.prohibited)
let sample = URL(fileURLWithPath: samplePath)

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

@MainActor func wait(_ step: String, for condition: () async throws -> Bool) async throws {
  for _ in 0..<500 {
    if try await condition() { return }
    try await Task.sleep(nanoseconds: 15_000_000)
  }
  let state = try? await delegate.editor?.evaluateJavaScript(
    "document.body.innerText.slice(0, 200)")
  fail("Timeout: \(step) — \(state ?? "blank")")
}

@MainActor func runTest() async throws {
  let longNote = "---\ntags: [复习]\n---\n## 题目\n" + String(repeating: "段落\n", count: 60) + "## 方法"
  try longNote.write(to: sample, atomically: true, encoding: .utf8)
  guard delegate.application(app, openFile: sample.path) else { fail("Finder open rejected") }
  try await wait("bridge") { delegate.ready }
  let editor = delegate.editor!
  func js(_ script: String) async throws -> Bool {
    try await editor.evaluateJavaScript(script) as? Bool == true
  }
  let noToolbar = """
    !document.querySelector('.md-header, .ce-tools-row, .ce-tools, .ce-find, .md-dock, .ce-heading-filter, .mw-prop-add-wrap')
    """
  try await wait("outline and document properties") {
    try await js("""
      document.querySelectorAll('.ce-tree-link').length === 2 &&
      document.querySelector('.ce-rail-title')?.textContent === 'sample' &&
      document.querySelector('.mw-prop-chip')?.textContent.includes('复习') &&
      !!document.querySelector('.ce-progress')
      """)
  }
  guard try await js(noToolbar), editor.window?.titleVisibility == .hidden else {
    fail("Unexpected title or toolbar")
  }
  let originalSize = editor.frame.size
  editor.window?.setContentSize(NSSize(width: 390, height: 500))
  try await wait("narrow window") {
    try await js("!document.querySelector('.ce-rail') && !!document.querySelector('.cm-content')")
  }
  editor.window?.setContentSize(originalSize)
  try await wait("restore outline") { try await js("!!document.querySelector('.ce-rail')") }
  _ = try await editor.evaluateJavaScript(
    "window.dispatchEvent(new CustomEvent('markdown-command',{detail:'new'}))")
  try await wait("empty draft") {
    try await js("document.querySelector('.cm-content')?.textContent === '' && !document.querySelector('.ce-rail, .md-header, .ce-tools-row, .ce-tools, .ce-find')")
  }
  try "# 测试".write(to: sample, atomically: true, encoding: .utf8)
  guard delegate.application(app, openFile: sample.path) else { fail("Finder reopen rejected") }
  try await wait("short note") {
    try await js("""
      document.querySelector('.cm-content')?.textContent.includes('测试') &&
      !!document.querySelector('.ce-rail-tree') && !document.querySelector('.mw-properties, .ce-progress')
      """)
  }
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
    "Markdown WKWebView passed: Finder, minimal layout, adaptive outline, auto-save, external conflict"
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
