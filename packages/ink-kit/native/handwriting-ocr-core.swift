import CoreGraphics
import CoreML
import Foundation
import ImageIO
import Vision

func emitOcrJson(_ payload: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
    let line = String(data: data, encoding: .utf8)
  else { return }
  FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func makeCGImage(from pngData: Data) -> CGImage? {
  guard let source = CGImageSourceCreateWithData(pngData as CFData, nil) else {
    return nil
  }
  return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

@available(macOS 14.0, *)
let preferredCpuDevice: MLComputeDevice? = MLComputeDevice.allComputeDevices.first { device in
  if case .cpu = device { return true }
  return false
}

func recognizeHandwriting(
  image: CGImage,
  languages: [String] = ["en-US"],
  usesLanguageCorrection: Bool = false,
  preferCpuOnly: Bool = true
) throws -> (
  rawText: String,
  candidates: [String],
  confidence: Double
) {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = languages
  // Keep literal recognition by default so misspellings like "aproach" are not silently autocorrected.
  request.usesLanguageCorrection = usesLanguageCorrection
  if #available(macOS 13.0, *) {
    request.automaticallyDetectsLanguage = languages.count > 1
  }
  if preferCpuOnly {
    if #available(macOS 14.0, *), let cpu = preferredCpuDevice {
      request.setComputeDevice(cpu, for: .main)
    } else {
      request.usesCPUOnly = true
    }
  }

  let handler = VNImageRequestHandler(cgImage: image, options: [:])
  try handler.perform([request])

  // Group observations into horizontal lines using strict-weak-ordering sorts only,
  // avoiding non-transitive custom comparators.
  let byTopToBottom = (request.results ?? []).sorted { lhs, rhs in
    if lhs.boundingBox.midY != rhs.boundingBox.midY {
      return lhs.boundingBox.midY > rhs.boundingBox.midY
    }
    return lhs.boundingBox.minX < rhs.boundingBox.minX
  }

  var lines: [[VNRecognizedTextObservation]] = []
  var lineAnchorY: CGFloat = 0
  var lineMaxHeight: CGFloat = 0
  for obs in byTopToBottom {
    let box = obs.boundingBox
    if lines.isEmpty {
      lines.append([obs])
      lineAnchorY = box.midY
      lineMaxHeight = box.height
      continue
    }
    let threshold = max(lineMaxHeight, box.height) * 0.55
    if abs(box.midY - lineAnchorY) <= threshold {
      lines[lines.count - 1].append(obs)
      lineMaxHeight = max(lineMaxHeight, box.height)
    } else {
      lines.append([obs])
      lineAnchorY = box.midY
      lineMaxHeight = box.height
    }
  }

  let observations = lines.flatMap { line in
    line.sorted { lhs, rhs in
      if lhs.boundingBox.minX != rhs.boundingBox.minX {
        return lhs.boundingBox.minX < rhs.boundingBox.minX
      }
      return lhs.boundingBox.midY > rhs.boundingBox.midY
    }
  }

  if observations.isEmpty {
    return ("", [], 0.0)
  }

  var topSegments: [String] = []
  var confidenceSum: Double = 0
  var confidenceCount = 0
  var perObsCandidates: [[String]] = []

  for obs in observations {
    let cands = obs.topCandidates(5)
    guard let best = cands.first else { continue }
    let trimmed = best.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    topSegments.append(trimmed)
    confidenceSum += Double(best.confidence)
    confidenceCount += 1

    var unique: [String] = []
    for c in cands {
      let s = c.string.trimmingCharacters(in: .whitespacesAndNewlines)
      if !s.isEmpty && !unique.contains(s) {
        unique.append(s)
      }
    }
    perObsCandidates.append(unique)
  }

  let rawText = topSegments.joined(separator: " ")
  var combinedCandidates: [String] = []
  if !rawText.isEmpty {
    combinedCandidates.append(rawText)
  }

  if perObsCandidates.count == 1 {
    for alt in perObsCandidates[0].dropFirst() {
      if !combinedCandidates.contains(alt) {
        combinedCandidates.append(alt)
      }
    }
  } else if perObsCandidates.count > 1 {
    for obsIdx in 0..<perObsCandidates.count {
      for alt in perObsCandidates[obsIdx].dropFirst().prefix(2) {
        var copy = topSegments
        copy[obsIdx] = alt
        let joined = copy.joined(separator: " ")
        if !joined.isEmpty && !combinedCandidates.contains(joined) {
          combinedCandidates.append(joined)
        }
        if combinedCandidates.count >= 5 { break }
      }
      if combinedCandidates.count >= 5 { break }
    }
  }

  let avgConfidence = confidenceCount > 0 ? confidenceSum / Double(confidenceCount) : 0.0
  return (rawText, Array(combinedCandidates.prefix(5)), avgConfidence)
}
