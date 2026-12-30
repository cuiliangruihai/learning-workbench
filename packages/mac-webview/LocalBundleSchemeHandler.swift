import Foundation
import WebKit

/// Serves bundled web assets over a private app scheme so ES modules and localStorage work
/// cleanly without `file://` CORS restrictions in WKWebView.
final class LocalBundleSchemeHandler: NSObject, WKURLSchemeHandler {
  private let rootDir: URL

  init(rootDir: URL) {
    self.rootDir = rootDir.standardizedFileURL
  }

  private func readAsset(_ target: URL) throws -> Data {
    let compressed = target.appendingPathExtension("deflate")
    if FileManager.default.fileExists(atPath: compressed.path) {
      let data = try NSData(contentsOf: compressed, options: [])
      return try data.decompressed(using: .zlib) as Data
    }
    return try Data(contentsOf: target)
  }

  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    guard let url = urlSchemeTask.request.url else {
      urlSchemeTask.didFailWithError(URLError(.badURL))
      return
    }
    var relPath = url.path
    if relPath.isEmpty || relPath == "/" {
      relPath = "/index.html"
    }
    let cleanRel = relPath.hasPrefix("/") ? String(relPath.dropFirst()) : relPath
    let target = rootDir.appendingPathComponent(cleanRel).standardizedFileURL
    guard target.path.hasPrefix(rootDir.path + "/"),
      let data = try? readAsset(target)
    else {
      guard
        let notFound = HTTPURLResponse(
          url: url,
          statusCode: 404,
          httpVersion: "HTTP/1.1",
          headerFields: ["Content-Type": "text/plain"]
        )
      else {
        urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
        return
      }
      urlSchemeTask.didReceive(notFound)
      urlSchemeTask.didFinish()
      return
    }

    let mime = mimeType(for: target.pathExtension.lowercased())
    guard
      let response = HTTPURLResponse(
        url: url,
        statusCode: 200,
        httpVersion: "HTTP/1.1",
        headerFields: [
          "Content-Type": mime,
          "Content-Length": String(data.count),
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-cache",
        ]
      )
    else {
      urlSchemeTask.didFailWithError(URLError(.cannotDecodeRawData))
      return
    }
    urlSchemeTask.didReceive(response)
    urlSchemeTask.didReceive(data)
    urlSchemeTask.didFinish()
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

  private func mimeType(for ext: String) -> String {
    switch ext {
    case "html": return "text/html; charset=utf-8"
    case "js", "mjs": return "application/javascript; charset=utf-8"
    case "css": return "text/css; charset=utf-8"
    case "svg": return "image/svg+xml"
    case "png": return "image/png"
    case "json": return "application/json; charset=utf-8"
    case "woff2": return "font/woff2"
    default: return "application/octet-stream"
    }
  }
}
