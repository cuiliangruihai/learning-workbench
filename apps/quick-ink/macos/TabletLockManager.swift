import CoreGraphics
import Foundation

struct TabletStatusSnapshot {
  var available: Bool
  var locked: Bool
  var backend: String? // "otd" | "bluetooth" | nil
  var deviceName: String?
  var error: String?

  func toDictionary() -> [String: Any] {
    var dict: [String: Any] = [
      "available": available,
      "locked": locked,
    ]
    dict["backend"] = backend ?? NSNull()
    dict["deviceName"] = deviceName ?? NSNull()
    dict["error"] = error ?? NSNull()
    return dict
  }
}

private struct OtdArea {
  var width: Double
  var height: Double
  var x: Double
  var y: Double
  var rotation: Double
}

private struct OtdProfile {
  var tablet: String
  var displayArea: OtdArea?
  var tabletArea: OtdArea?
}

final class TabletLockManager {
  private let otdConsolePath = "/Applications/OpenTabletDriver.app/Contents/MacOS/OpenTabletDriver.Console"
  private let queue = DispatchQueue(label: "com.reha.quickink.tablet", qos: .userInitiated)

  private var activeBackend: String? = nil
  private var locked: Bool = false
  private var deviceName: String? = nil
  private var lastError: String? = nil

  private var cachedOtdProfile: OtdProfile? = nil
  private var lastOtdProbeAt: Date = .distantPast
  private var otdBaselineTablet: String? = nil
  private var otdBaselineDisplay: OtdArea? = nil
  private var otdBaselineTabletArea: OtdArea? = nil
  private var lastLockedRect: CGRect? = nil
  private var lastLockedRotation: Int? = nil
  private var lastLockedAspect: Bool? = nil

  private func safeRoundedInt(_ value: Double) -> Int? {
    guard value.isFinite else { return nil }
    let rounded = value.rounded()
    guard rounded >= Double(Int.min / 2), rounded <= Double(Int.max / 2) else { return nil }
    return Int(rounded)
  }

  func startAndWarmup() {
    DispatchQueue.main.async {
      _ = ensureEmbeddedTabletMapperStarted()
    }
    queue.async { [weak self] in
      guard let self else { return }
      if let profile = self.probeOtdProfile(checkLog: true) {
        self.cachedOtdProfile = profile
        self.lastOtdProbeAt = Date()
        self.deviceName = profile.tablet
        if !self.locked {
          self.otdBaselineTablet = profile.tablet
          self.otdBaselineDisplay = profile.displayArea
          self.otdBaselineTabletArea = profile.tabletArea
        }
      }
    }
  }

  func getStatus(completion: @escaping (TabletStatusSnapshot) -> Void) {
    queue.async { [weak self] in
      guard let self else { return }
      if self.locked {
        let snap = TabletStatusSnapshot(
          available: true,
          locked: true,
          backend: self.activeBackend,
          deviceName: self.deviceName,
          error: self.lastError
        )
        DispatchQueue.main.async { completion(snap) }
        return
      }

      if let profile = self.resolveOtdProfile(forceRefresh: false) {
        self.deviceName = profile.tablet
        let snap = TabletStatusSnapshot(
          available: true,
          locked: false,
          backend: "otd",
          deviceName: profile.tablet,
          error: nil
        )
        DispatchQueue.main.async { completion(snap) }
        return
      }

      DispatchQueue.main.async {
        _ = ensureEmbeddedTabletMapperStarted()
        if let btName = embeddedBluetoothDeviceName() {
          self.queue.async {
            self.deviceName = btName
          }
          completion(
            TabletStatusSnapshot(
              available: true,
              locked: false,
              backend: "bluetooth",
              deviceName: btName,
              error: nil
            )
          )
        } else {
          completion(
            TabletStatusSnapshot(
              available: false,
              locked: false,
              backend: nil,
              deviceName: nil,
              error: nil
            )
          )
        }
      }
    }
  }

  func lock(
    rect: CGRect,
    rotation: Int,
    lockAspectRatio: Bool,
    completion: @escaping (TabletStatusSnapshot) -> Void
  ) {
    queue.async { [weak self] in
      guard let self else { return }
      guard
        rect.origin.x.isFinite,
        rect.origin.y.isFinite,
        rect.size.width.isFinite,
        rect.size.height.isFinite,
        rect.width >= 80,
        rect.height >= 60
      else {
        let snap = TabletStatusSnapshot(
          available: self.deviceName != nil,
          locked: self.locked,
          backend: self.activeBackend,
          deviceName: self.deviceName,
          error: "画布区域过小"
        )
        DispatchQueue.main.async {
          completion(snap)
        }
        return
      }

      if self.locked,
        let prev = self.lastLockedRect,
        self.lastLockedRotation == rotation,
        self.lastLockedAspect == lockAspectRatio,
        abs(prev.origin.x - rect.origin.x) <= 1,
        abs(prev.origin.y - rect.origin.y) <= 1,
        abs(prev.size.width - rect.size.width) <= 1,
        abs(prev.size.height - rect.size.height) <= 1
      {
        let snap = TabletStatusSnapshot(
          available: true,
          locked: true,
          backend: self.activeBackend,
          deviceName: self.deviceName,
          error: nil
        )
        DispatchQueue.main.async { completion(snap) }
        return
      }

      // 1. Try OpenTabletDriver (USB wired) first
      if let profile = self.resolveOtdProfile(forceRefresh: !self.locked && self.cachedOtdProfile == nil) {
        // Capture baseline ONLY before locking (reuse fresh warmup baseline to lock immediately)
        if !self.locked {
          let needsFreshBaseline =
            self.otdBaselineDisplay == nil ||
            self.otdBaselineTablet != profile.tablet ||
            Date().timeIntervalSince(self.lastOtdProbeAt) > 10
          let live = needsFreshBaseline ? (self.probeOtdProfile(checkLog: false) ?? profile) : profile
          self.otdBaselineTablet = live.tablet
          self.otdBaselineDisplay = live.displayArea
          self.otdBaselineTabletArea = live.tabletArea
          self.cachedOtdProfile = live
          self.lastOtdProbeAt = Date()
        }

        let offset = self.computeOtdOriginOffset()
        let cx = (rect.origin.x + rect.size.width / 2.0 + offset.x).rounded()
        let cy = (rect.origin.y + rect.size.height / 2.0 + offset.y).rounded()
        let w = rect.size.width.rounded()
        let h = rect.size.height.rounded()

        let displayOk: Bool
        if let iw = self.safeRoundedInt(w),
          let ih = self.safeRoundedInt(h),
          let icx = self.safeRoundedInt(cx),
          let icy = self.safeRoundedInt(cy)
        {
          displayOk = self.runOtd([
            "setdisplayarea",
            profile.tablet,
            String(iw),
            String(ih),
            String(icx),
            String(icy),
          ]) != nil
        } else {
          displayOk = false
        }

        if displayOk {
          if let baseTab = self.otdBaselineTabletArea {
            let targetTab = self.computeTargetTabletArea(
              base: baseTab,
              rotation: rotation,
              displayW: w,
              displayH: h,
              lockAspect: lockAspectRatio
            )
            if let rotInt = self.safeRoundedInt(targetTab.rotation) {
              _ = self.runOtd([
                "settabletarea",
                profile.tablet,
                String(format: "%.1f", targetTab.width),
                String(format: "%.1f", targetTab.height),
                String(format: "%.1f", targetTab.x),
                String(format: "%.1f", targetTab.y),
                String(rotInt),
              ])
            }
          }
          self.locked = true
          self.activeBackend = "otd"
          self.deviceName = profile.tablet
          self.lastError = nil
          self.lastLockedRect = rect
          self.lastLockedRotation = rotation
          self.lastLockedAspect = lockAspectRatio
          let snap = TabletStatusSnapshot(
            available: true,
            locked: true,
            backend: "otd",
            deviceName: profile.tablet,
            error: nil
          )
          DispatchQueue.main.async { completion(snap) }
          return
        } else {
          // Profile may have gone stale; invalidate cache
          self.cachedOtdProfile = nil
        }
      }

      // 2. Fallback to embedded macOS Bluetooth HID mapper (shared from packages/ink-kit/native)
      DispatchQueue.main.async {
        let res = lockEmbeddedBluetoothTablet(
          left: Double(rect.origin.x),
          top: Double(rect.origin.y),
          width: Double(rect.size.width),
          height: Double(rect.size.height),
          rotation: rotation,
          lockAspectRatio: lockAspectRatio
        )
        if res.ok {
          let btName = embeddedBluetoothDeviceName() ?? "Bluetooth Tablet"
          self.queue.async {
            self.locked = true
            self.activeBackend = "bluetooth"
            self.deviceName = btName
            self.lastError = nil
            self.lastLockedRect = rect
            self.lastLockedRotation = rotation
            self.lastLockedAspect = lockAspectRatio
          }
          completion(
            TabletStatusSnapshot(
              available: true,
              locked: true,
              backend: "bluetooth",
              deviceName: btName,
              error: nil
            )
          )
        } else {
          let btName = embeddedBluetoothDeviceName()
          let snap = TabletStatusSnapshot(
            available: btName != nil,
            locked: false,
            backend: btName != nil ? "bluetooth" : nil,
            deviceName: btName,
            error: btName != nil ? res.error : nil
          )
          completion(snap)
        }
      }
    }
  }

  func unlock(completion: ((TabletStatusSnapshot) -> Void)? = nil) {
    DispatchQueue.main.async {
      unlockEmbeddedBluetoothTablet()
    }
    queue.async { [weak self] in
      guard let self else { return }
      if self.locked && self.activeBackend == "otd", let tablet = self.otdBaselineTablet {
        if let baseDisp = self.otdBaselineDisplay,
          let iw = self.safeRoundedInt(baseDisp.width),
          let ih = self.safeRoundedInt(baseDisp.height),
          let ix = self.safeRoundedInt(baseDisp.x),
          let iy = self.safeRoundedInt(baseDisp.y)
        {
          _ = self.runOtd([
            "setdisplayarea",
            tablet,
            String(iw),
            String(ih),
            String(ix),
            String(iy),
          ])
        }
        if let baseTab = self.otdBaselineTabletArea,
          let irot = self.safeRoundedInt(baseTab.rotation)
        {
          _ = self.runOtd([
            "settabletarea",
            tablet,
            String(format: "%.1f", baseTab.width),
            String(format: "%.1f", baseTab.height),
            String(format: "%.1f", baseTab.x),
            String(format: "%.1f", baseTab.y),
            String(irot),
          ])
        }
      }
      self.locked = false
      self.lastLockedRect = nil
      self.lastLockedRotation = nil
      self.lastLockedAspect = nil
      let backend = self.activeBackend
      let name = self.deviceName
      self.activeBackend = nil
      self.lastError = nil
      if let completion {
        let snap = TabletStatusSnapshot(
          available: name != nil,
          locked: false,
          backend: backend,
          deviceName: name,
          error: nil
        )
        DispatchQueue.main.async { completion(snap) }
      }
    }
  }

  func unlockSyncForTermination() {
    unlockEmbeddedBluetoothTablet()
    queue.sync {
      if locked && activeBackend == "otd", let tablet = otdBaselineTablet {
        if let baseDisp = otdBaselineDisplay,
          let iw = safeRoundedInt(baseDisp.width),
          let ih = safeRoundedInt(baseDisp.height),
          let ix = safeRoundedInt(baseDisp.x),
          let iy = safeRoundedInt(baseDisp.y)
        {
          _ = runOtd([
            "setdisplayarea",
            tablet,
            String(iw),
            String(ih),
            String(ix),
            String(iy),
          ])
        }
        if let baseTab = otdBaselineTabletArea,
          let irot = safeRoundedInt(baseTab.rotation)
        {
          _ = runOtd([
            "settabletarea",
            tablet,
            String(format: "%.1f", baseTab.width),
            String(format: "%.1f", baseTab.height),
            String(format: "%.1f", baseTab.x),
            String(format: "%.1f", baseTab.y),
            String(irot),
          ])
        }
      }
      locked = false
      activeBackend = nil
      lastLockedRect = nil
      lastLockedRotation = nil
      lastLockedAspect = nil
    }
  }

  private func resolveOtdProfile(forceRefresh: Bool) -> OtdProfile? {
    if !forceRefresh, let cached = cachedOtdProfile, Date().timeIntervalSince(lastOtdProbeAt) < 30 {
      return cached
    }
    let profile = probeOtdProfile(checkLog: true)
    cachedOtdProfile = profile
    lastOtdProbeAt = Date()
    return profile
  }

  /// Runs OpenTabletDriver.Console while draining stdout concurrently to avoid pipe-buffer deadlocks.
  private func runOtd(_ args: [String], timeoutSec: TimeInterval = 3.0) -> String? {
    guard FileManager.default.isExecutableFile(atPath: otdConsolePath) else { return nil }
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: otdConsolePath)
    proc.arguments = args
    let outPipe = Pipe()
    proc.standardOutput = outPipe
    proc.standardError = FileHandle.nullDevice

    do {
      try proc.run()
    } catch {
      return nil
    }

    let dataLock = NSLock()
    var outputData = Data()
    let readDone = DispatchSemaphore(value: 0)
    DispatchQueue.global(qos: .userInitiated).async {
      let data = outPipe.fileHandleForReading.readDataToEndOfFile()
      dataLock.lock()
      outputData = data
      dataLock.unlock()
      readDone.signal()
    }

    let exitDone = DispatchSemaphore(value: 0)
    proc.terminationHandler = { _ in exitDone.signal() }

    if exitDone.wait(timeout: .now() + timeoutSec) == .timedOut {
      proc.terminate()
      _ = readDone.wait(timeout: .now() + 0.3)
      return nil
    }
    guard readDone.wait(timeout: .now() + 1.0) == .success else { return nil }
    guard proc.terminationStatus == 0 else { return nil }
    dataLock.lock()
    let finalData = outputData
    dataLock.unlock()
    return String(data: finalData, encoding: .utf8)
  }

  private func probeOtdProfile(checkLog: Bool) -> OtdProfile? {
    guard let settingsOut = runOtd(["getallsettings"]) else { return nil }
    let lines = settingsOut.components(separatedBy: .newlines)
    var current: OtdProfile? = nil
    var profiles: [OtdProfile] = []

    for rawLine in lines {
      let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
      if line.hasPrefix("--- Profile for '") && line.hasSuffix("' ---") {
        let start = line.index(line.startIndex, offsetBy: 17)
        let end = line.index(line.endIndex, offsetBy: -5)
        if start < end {
          if let existing = current { profiles.append(existing) }
          current = OtdProfile(tablet: String(line[start..<end]), displayArea: nil, tabletArea: nil)
        }
      } else if line.hasPrefix("Display area:") {
        current?.displayArea = parseOtdArea(line)
      } else if line.hasPrefix("Tablet area:") {
        current?.tabletArea = parseOtdArea(line)
      }
    }
    if let existing = current { profiles.append(existing) }
    guard let primary = profiles.first else { return nil }

    if checkLog, let logOut = runOtd(["getcurrentlog"]) {
      var detected: Bool? = nil
      for rawLine in logOut.components(separatedBy: .newlines) {
        let t = rawLine.trimmingCharacters(in: .whitespaces)
        if t.contains("Found tablet '") {
          detected = true
        } else if t.contains("No tablets were detected.") || t.contains("Device disconnected.") {
          detected = false
        }
      }
      if detected == false { return nil }
    }

    return primary
  }

  private func parseOtdArea(_ line: String) -> OtdArea? {
    let pattern = #"\[([0-9.]+)x([0-9.]+)@<(-?[0-9.]+),\s*(-?[0-9.]+)>:(-?[0-9.]+)°\]"#
    guard let regex = try? NSRegularExpression(pattern: pattern),
      let match = regex.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
      match.numberOfRanges == 6
    else { return nil }

    func num(_ idx: Int) -> Double? {
      guard let range = Range(match.range(at: idx), in: line) else { return nil }
      return Double(line[range])
    }
    guard let w = num(1), let h = num(2), let x = num(3), let y = num(4), let r = num(5),
      w.isFinite, h.isFinite, x.isFinite, y.isFinite, r.isFinite,
      w > 0, h > 0
    else { return nil }
    return OtdArea(width: w, height: h, x: x, y: y, rotation: r)
  }

  private func computeOtdOriginOffset() -> CGPoint {
    var displayCount: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &displayCount)
    guard displayCount > 0 else { return .zero }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
    CGGetActiveDisplayList(displayCount, &ids, &displayCount)
    var minX = Double.infinity
    var minY = Double.infinity
    for id in ids {
      let b = CGDisplayBounds(id)
      minX = min(minX, Double(b.origin.x))
      minY = min(minY, Double(b.origin.y))
    }
    guard minX.isFinite, minY.isFinite else { return .zero }
    return CGPoint(x: -minX, y: -minY)
  }

  private func computeTargetTabletArea(
    base: OtdArea,
    rotation: Int,
    displayW: Double,
    displayH: Double,
    lockAspect: Bool
  ) -> OtdArea {
    let baseRotInt = safeRoundedInt(base.rotation) ?? 0
    let baseRotated = abs(baseRotInt % 180) == 90
    let hwW = baseRotated ? base.height : base.width
    let hwH = baseRotated ? base.width : base.height
    let normRot = ((rotation % 360) + 360) % 360
    let wantRotated = abs(normRot % 180) == 90
    var width = wantRotated ? hwH : hwW
    var height = wantRotated ? hwW : hwH

    if lockAspect, displayW.isFinite, displayH.isFinite, displayW > 0, displayH > 0, width > 0, height > 0 {
      let targetRatio = displayW / displayH
      let tabletRatio = width / height
      if abs(targetRatio - tabletRatio) / tabletRatio >= 0.015 {
        if targetRatio > tabletRatio {
          height = max(30, (width / targetRatio * 10).rounded() / 10)
        } else {
          width = max(30, (height * targetRatio * 10).rounded() / 10)
        }
      }
    }
    return OtdArea(width: width, height: height, x: base.x, y: base.y, rotation: Double(normRot))
  }
}
