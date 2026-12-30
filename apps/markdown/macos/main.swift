import AppKit
import WebKit

let app = NSApplication.shared
let delegate = MarkdownApp()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
