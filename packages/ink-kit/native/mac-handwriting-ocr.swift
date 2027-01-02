import Foundation

@main
struct MacHandwritingOcrCli {
  static func main() {
    emitOcrJson(["type": "ready"])

    while let line = readLine() {
      let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.isEmpty { continue }

      guard let rawData = trimmed.data(using: .utf8),
        let payload = try? JSONSerialization.jsonObject(with: rawData) as? [String: Any]
      else {
        emitOcrJson(["type": "error", "message": "Invalid JSON request"])
        continue
      }

      let reqId = payload["id"] as? String ?? ""
      guard let base64 = payload["pngBase64"] as? String, !base64.isEmpty else {
        emitOcrJson(["type": "error", "id": reqId, "message": "Missing pngBase64"])
        continue
      }

      let cleanedBase64: String
      if let commaIndex = base64.firstIndex(of: ","), base64.hasPrefix("data:") {
        cleanedBase64 = String(base64[base64.index(after: commaIndex)...])
      } else {
        cleanedBase64 = base64
      }

      guard let pngData = Data(base64Encoded: cleanedBase64, options: .ignoreUnknownCharacters),
        let image = makeCGImage(from: pngData)
      else {
        emitOcrJson(["type": "error", "id": reqId, "message": "Invalid PNG image data"])
        continue
      }

      let mode = (payload["mode"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? "english"
      let defaultLanguages: [String]
      let defaultCorrection: Bool
      let defaultPreferCpuOnly: Bool
      switch mode {
      case "math":
        defaultLanguages = ["zh-Hans", "en-US"]
        defaultCorrection = false
        defaultPreferCpuOnly = false
      case "multilingual":
        defaultLanguages = ["zh-Hans", "en-US"]
        defaultCorrection = true
        defaultPreferCpuOnly = false
      default:
        defaultLanguages = ["en-US"]
        defaultCorrection = false
        defaultPreferCpuOnly = true
      }

      let languages = (payload["languages"] as? [String]).flatMap { $0.isEmpty ? nil : $0 } ?? defaultLanguages
      let usesLanguageCorrection = (payload["usesLanguageCorrection"] as? Bool) ?? defaultCorrection
      let preferCpuOnly = (payload["preferCpuOnly"] as? Bool) ?? defaultPreferCpuOnly

      let started = Date()
      do {
        let result = try recognizeHandwriting(
          image: image,
          languages: languages,
          usesLanguageCorrection: usesLanguageCorrection,
          preferCpuOnly: preferCpuOnly
        )
        let latencyMs = Int((Date().timeIntervalSince(started) * 1000.0).rounded())
        emitOcrJson([
          "type": "result",
          "id": reqId,
          "mode": mode,
          "rawText": result.rawText,
          "candidates": result.candidates,
          "confidence": (result.confidence * 1000.0).rounded() / 1000.0,
          "latencyMs": latencyMs,
        ])
      } catch {
        emitOcrJson([
          "type": "error",
          "id": reqId,
          "message": "Vision OCR failed: \(error.localizedDescription)",
        ])
      }
    }
  }
}
