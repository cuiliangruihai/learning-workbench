import Foundation
import WebKit

/// Serve only the current screenshot, on the same origin as the drawing canvas.
/// Keep PNG bytes out of the JSON bridge and WebKit's script source cache.
final class QuickInkSchemeHandler: NSObject, WKURLSchemeHandler {
  private let bundle: LocalBundleSchemeHandler
  private var capture: (url: URL, png: Data)?
  private var archivedCapture: (url: URL, png: Data)?

  init(rootDir: URL) {
    bundle = LocalBundleSchemeHandler(rootDir: rootDir)
  }

  func storeCapture(_ png: Data) -> URL {
    let url = URL(string: "quickink://app/capture/\(UUID().uuidString).png")!
    capture = (url, png)
    return url
  }

  func archiveCapture() {
    if let capture {
      archivedCapture = capture
    }
    capture = nil
  }

  func restoreArchivedCapture() -> URL? {
    guard let archivedCapture else { return nil }
    capture = archivedCapture
    return archivedCapture.url
  }

  func clearCapture() {
    capture = nil
  }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url, url.path.hasPrefix("/capture/") else {
      bundle.webView(webView, start: task)
      return
    }
    guard let capture, url == capture.url,
      let response = HTTPURLResponse(
        url: url, statusCode: 200, httpVersion: "HTTP/1.1",
        headerFields: ["Content-Type": "image/png", "Cache-Control": "no-store"]
      )
    else {
      task.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    task.didReceive(response)
    task.didReceive(capture.png)
    task.didFinish()
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    bundle.webView(webView, stop: task)
  }
}
