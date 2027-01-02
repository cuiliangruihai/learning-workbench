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

  private static func normalizedRotation(_ value: Double) -> Int {
    guard value.isFinite else { return 0 }
    let rounded = Int(value.rounded())
    return ((rounded % 360) + 360) % 360
  }

  func matches(_ area: OtdArea?, tolerance: Double) -> Bool {
    guard let area else { return false }
    return abs(width - area.width) <= tolerance && abs(height - area.height) <= tolerance
      && abs(x - area.x) <= tolerance && abs(y - area.y) <= tolerance
      && Self.normalizedRotation(rotation) == Self.normalizedRotation(area.rotation)
  }
}

private let otdAreaRegex = try? NSRegularExpression(
  pattern: #"\[([0-9.]+)x([0-9.]+)@<(-?[0-9.]+),\s*(-?[0-9.]+)>:(-?[0-9.]+)°\]"#
)
private let otdAspectEpsilon = 0.015
private let otdMinActiveMm = 30.0

private struct OtdProfile {
  var tablet: String
  var displayArea: OtdArea?
  var tabletArea: OtdArea?
}

private enum OtdProbeResult {
  case unavailable
  case disconnected(tablet: String, usbOpenError: Bool)
  case connected(OtdProfile)
}

private let otdUsbOpenErrorMessage =
  "OpenTabletDriver 无法打开 USB 数位板（0xE00002C5），重插设备或重启驱动"

final class TabletLockManager {
  private let runOtd: ([String]) -> String?
  private let now: () -> Date
  private let detectCooldown: TimeInterval
  private let initialVerifyDelay: TimeInterval

  init(
    runOtd: @escaping ([String]) -> String? = TabletLockManager.runConsole,
    now: @escaping () -> Date = Date.init,
    detectCooldown: TimeInterval = 15,
    initialVerifyDelay: TimeInterval = 0.5
  ) {
    self.runOtd = runOtd
    self.now = now
    self.detectCooldown = detectCooldown
    self.initialVerifyDelay = initialVerifyDelay
  }

  private static let otdConsolePath = "/Applications/OpenTabletDriver.app/Contents/MacOS/OpenTabletDriver.Console"
  private let queue = DispatchQueue(label: "com.reha.quickink.tablet", qos: .userInitiated)

  private var activeBackend: String? = nil
  private var locked: Bool = false
  private var deviceName: String? = nil
  private var lastError: String? = nil

  private var otdBaseline: OtdProfile?
  private var otdTarget: OtdProfile?
  private var pendingVerification: DispatchWorkItem?
  private var lastOtdDetectAt: Date? = nil
  private var lastBluetoothInitFailureAt: Date? = nil
  private var lastLockedRect: CGRect? = nil
  private var lastLockedRotation: Int? = nil
  private var lastLockedAspect: Bool? = nil

  private func safeRoundedInt(_ value: Double) -> Int? {
    guard value.isFinite else { return nil }
    let rounded = value.rounded()
    guard rounded >= Double(Int.min / 2), rounded <= Double(Int.max / 2) else { return nil }
    return Int(rounded)
  }

  func getStatus(completion: @escaping (TabletStatusSnapshot) -> Void) {
    queue.async { [weak self] in
      guard let self else { return }
      if self.otdTarget != nil {
        self.verifyOtdLock()
      }
      if self.locked || self.otdTarget != nil {
        let snap = TabletStatusSnapshot(
          available: true,
          locked: self.locked,
          backend: self.activeBackend,
          deviceName: self.deviceName,
          error: self.lastError
        )
        DispatchQueue.main.async { completion(snap) }
        return
      }

      let probe = self.resolveOtdWithAutoDetect()
      if case .connected(let profile) = probe {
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
      let otdError = self.disconnectError(from: probe)
      let otdTablet: String? = {
        if case .disconnected(let tablet, _) = probe { return tablet }
        return nil
      }()

      DispatchQueue.main.async {
        if !self.shouldSkipBluetoothInit() {
          let initRes = ensureEmbeddedTabletMapperStarted()
          self.recordBluetoothInit(ok: initRes.ok, error: initRes.error)
        }
        if let btName = embeddedBluetoothDeviceName() {
          self.lastBluetoothInitFailureAt = nil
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
              deviceName: otdTablet,
              error: otdError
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
          error: "画布区域过小，放大窗口后重试"
        )
        DispatchQueue.main.async {
          completion(snap)
        }
        return
      }

      if self.locked, self.activeBackend == "bluetooth",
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

      // Read the current mapping even when the window has not moved. Another app
      // may have restored its own area since the previous request.
      let probe = self.otdBaseline == nil
        ? self.resolveOtdWithAutoDetect()
        : self.probeOtd(checkLog: false)
      let live: OtdProfile? = {
        if case .connected(let profile) = probe { return profile }
        return nil
      }()
      if let baseline = self.otdBaseline ?? live {
        let offset = self.computeOtdOriginOffset()
        let display = OtdArea(
          width: rect.width.rounded(), height: rect.height.rounded(),
          x: (rect.midX + offset.x).rounded(), y: (rect.midY + offset.y).rounded(), rotation: 0
        )
        let tablet = baseline.tabletArea.map {
          self.computeTargetTabletArea(
            base: $0, rotation: rotation, displayW: display.width, displayH: display.height,
            lockAspect: lockAspectRatio
          )
        }
        let target = OtdProfile(tablet: baseline.tablet, displayArea: display, tabletArea: tablet)
        self.otdBaseline = baseline
        self.otdTarget = target
        self.activeBackend = "otd"
        self.deviceName = baseline.tablet
        if let live {
          self.locked = baseline.displayArea != nil && self.applyOtd(target, current: live)
          if !self.locked { self.releaseLock() }
          self.lastError = self.locked ? nil : "无法锁定数位板区域，重新唤出画板重试"
        } else {
          // Keep the latest canvas bounds for the retry, including a move while offline.
          self.locked = false
          self.lastError = "数位板驱动未响应，正在重试"
        }
        if self.otdTarget != nil {
          self.scheduleVerification()
        }
        let snap = TabletStatusSnapshot(
          available: live != nil, locked: self.locked, backend: "otd",
          deviceName: baseline.tablet, error: self.lastError
        )
        DispatchQueue.main.async { completion(snap) }
        return
      }

      let otdError = self.disconnectError(from: probe)
      let otdTablet: String? = {
        if case .disconnected(let tablet, _) = probe { return tablet }
        return nil
      }()

      // Fallback to embedded macOS Bluetooth HID mapper (shared from packages/ink-kit/native)
      DispatchQueue.main.async {
        if self.shouldSkipBluetoothInit() {
          completion(
            TabletStatusSnapshot(
              available: false,
              locked: false,
              backend: nil,
              deviceName: otdTablet,
              error: otdError
            )
          )
          return
        }
        let res = lockEmbeddedBluetoothTablet(
          left: Double(rect.origin.x),
          top: Double(rect.origin.y),
          width: Double(rect.size.width),
          height: Double(rect.size.height),
          rotation: rotation,
          lockAspectRatio: lockAspectRatio
        )
        if res.ok {
          self.lastBluetoothInitFailureAt = nil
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
          self.recordBluetoothInit(ok: false, error: btName == nil ? res.error : nil)
          let snap = TabletStatusSnapshot(
            available: btName != nil,
            locked: false,
            backend: btName != nil ? "bluetooth" : nil,
            deviceName: btName ?? otdTablet,
            error: btName != nil ? res.error : otdError
          )
          completion(snap)
        }
      }
    }
  }

  // Only change the fields that drifted. Even a no-op setter resets pen input in OTD.
  private func applyOtd(_ profile: OtdProfile, current: OtdProfile? = nil) -> Bool {
    guard current == nil || current?.tablet == profile.tablet else { return false }
    if let display = profile.displayArea, !display.matches(current?.displayArea, tolerance: 1) {
      guard let width = safeRoundedInt(display.width), let height = safeRoundedInt(display.height),
        let x = safeRoundedInt(display.x), let y = safeRoundedInt(display.y),
        runOtd(["setdisplayarea", profile.tablet, String(width), String(height), String(x), String(y)]) != nil
      else { return false }
    }
    if let area = profile.tabletArea, !area.matches(current?.tabletArea, tolerance: 0.051) {
      guard let rotation = safeRoundedInt(area.rotation),
        runOtd([
          "settabletarea", profile.tablet, String(format: "%.1f", area.width),
          String(format: "%.1f", area.height), String(format: "%.1f", area.x),
          String(format: "%.1f", area.y), String(rotation),
        ]) != nil
      else { return false }
    }
    return true
  }

  @discardableResult
  private func verifyOtdLock() -> Bool {
    guard let target = otdTarget else { return false }
    guard let live = probeOtdProfile(checkLog: false), applyOtd(target, current: live) else {
      locked = false
      lastError = "无法锁定数位板区域，正在重试"
      return false
    }
    locked = true
    lastError = nil
    return target.displayArea?.matches(live.displayArea, tolerance: 1) != false
      && target.tabletArea?.matches(live.tabletArea, tolerance: 0.051) != false
  }

  // Each verification launches a driver process. Check promptly after activation
  // or a repair, then back off as long as the display and tablet stay unchanged.
  static func verificationDelay(after delay: TimeInterval, unchanged: Bool) -> TimeInterval {
    unchanged ? min(delay * 3, 30) : 1
  }

  private func scheduleVerification(after delay: TimeInterval? = nil) {
    let wait = delay ?? initialVerifyDelay
    pendingVerification?.cancel()
    let item = DispatchWorkItem { [weak self] in
      guard let self, self.otdTarget != nil else { return }
      let unchanged = self.verifyOtdLock()
      self.scheduleVerification(after: Self.verificationDelay(after: wait, unchanged: unchanged))
    }
    pendingVerification = item
    queue.asyncAfter(deadline: .now() + wait, execute: item)
  }

  private func releaseLock() {
    pendingVerification?.cancel()
    pendingVerification = nil
    if let baseline = otdBaseline {
      _ = applyOtd(baseline)
    }
    otdBaseline = nil
    otdTarget = nil
    locked = false
    activeBackend = nil
    lastLockedRect = nil
    lastLockedRotation = nil
    lastLockedAspect = nil
    lastError = nil
  }

  func unlock(completion: ((TabletStatusSnapshot) -> Void)? = nil) {
    DispatchQueue.main.async { unlockEmbeddedBluetoothTablet() }
    queue.async { [weak self] in
      guard let self else { return }
      let backend = self.activeBackend
      self.releaseLock()
      if let completion {
        let snap = TabletStatusSnapshot(
          available: self.deviceName != nil, locked: false, backend: backend,
          deviceName: self.deviceName, error: nil
        )
        DispatchQueue.main.async { completion(snap) }
      }
    }
  }

  func unlockSyncForTermination() {
    unlockEmbeddedBluetoothTablet()
    queue.sync { releaseLock() }
  }

  /// Runs OpenTabletDriver.Console while draining stdout concurrently to avoid pipe-buffer deadlocks.
  private static func runConsole(_ args: [String]) -> String? {
    let timeoutSec: TimeInterval = 3.0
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

  private func shouldSkipBluetoothInit() -> Bool {
    guard embeddedBluetoothDeviceName() == nil, let failedAt = lastBluetoothInitFailureAt else {
      return false
    }
    return now().timeIntervalSince(failedAt) < detectCooldown
  }

  private func recordBluetoothInit(ok: Bool, error: String?) {
    if ok || error == nil {
      lastBluetoothInitFailureAt = nil
    } else if embeddedBluetoothDeviceName() == nil {
      lastBluetoothInitFailureAt = now()
    }
  }

  private func disconnectError(from probe: OtdProbeResult) -> String? {
    if case .disconnected(_, true) = probe {
      return otdUsbOpenErrorMessage
    }
    return nil
  }

  // OTD can get stuck at "No tablets were detected." after a transient USB enumeration race
  // (0xE00002C5) or sleep/wake. Retry `detect` with a cooldown before falling back.
  private func resolveOtdWithAutoDetect() -> OtdProbeResult {
    let initial = probeOtd(checkLog: true)
    guard case .disconnected = initial else { return initial }
    let currentTime = now()
    if let last = lastOtdDetectAt, currentTime.timeIntervalSince(last) < detectCooldown {
      return initial
    }
    lastOtdDetectAt = currentTime
    _ = runOtd(["detect"])
    return probeOtd(checkLog: true)
  }

  private func probeOtdProfile(checkLog: Bool) -> OtdProfile? {
    if case .connected(let profile) = probeOtd(checkLog: checkLog) {
      return profile
    }
    return nil
  }

  private func probeOtd(checkLog: Bool) -> OtdProbeResult {
    guard let settingsOut = runOtd(["getallsettings"]) else { return .unavailable }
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
    guard let primary = profiles.first else { return .unavailable }

    if checkLog, let logOut = runOtd(["getcurrentlog"]) {
      var detected: Bool? = nil
      var foundTablet: String? = nil
      var usbOpenError = false
      for rawLine in logOut.components(separatedBy: .newlines) {
        let t = rawLine.trimmingCharacters(in: .whitespaces)
        if t.contains("Searching for tablets...") {
          usbOpenError = false
        } else if t.contains("DeviceIOException") || t.contains("Failed to open USB device: 0xE00002C5") {
          usbOpenError = true
        } else if let range = t.range(of: "Found tablet '"), t.hasSuffix("'") {
          detected = true
          usbOpenError = false
          foundTablet = String(t[range.upperBound..<t.index(before: t.endIndex)])
        } else if t.contains("No tablets were detected.") || t.contains("Device disconnected.") {
          detected = false
        }
      }
      if detected == false {
        return .disconnected(tablet: primary.tablet, usbOpenError: usbOpenError)
      }
      if let foundTablet, let matched = profiles.first(where: { $0.tablet == foundTablet }) {
        return .connected(matched)
      }
    }

    return .connected(primary)
  }

  private func parseOtdArea(_ line: String) -> OtdArea? {
    guard let regex = otdAreaRegex,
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
    let baseNorm = ((baseRotInt % 360) + 360) % 360
    let baseRotated = baseNorm % 180 == 90
    let hwW = baseRotated ? base.height : base.width
    let hwH = baseRotated ? base.width : base.height
    let normRot = ((rotation % 360) + 360) % 360
    let wantRotated = normRot % 180 == 90
    var width = ((wantRotated ? hwH : hwW) * 10).rounded() / 10
    var height = ((wantRotated ? hwW : hwH) * 10).rounded() / 10
    let centerX = (base.x * 10).rounded() / 10
    let centerY = (base.y * 10).rounded() / 10

    if lockAspect, displayW.isFinite, displayH.isFinite, displayW > 0, displayH > 0, width > 0, height > 0 {
      let targetRatio = displayW / displayH
      let tabletRatio = width / height
      if abs(targetRatio - tabletRatio) / tabletRatio >= otdAspectEpsilon {
        if targetRatio > tabletRatio {
          height = max(otdMinActiveMm, (width / targetRatio * 10).rounded() / 10)
        } else {
          width = max(otdMinActiveMm, (height * targetRatio * 10).rounded() / 10)
        }
      }
    }
    return OtdArea(width: width, height: height, x: centerX, y: centerY, rotation: Double(normRot))
  }
}
