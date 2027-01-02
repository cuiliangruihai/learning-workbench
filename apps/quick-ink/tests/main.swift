import CoreGraphics
import Foundation

// Keep the real lock manager and its queues, but never open HID devices or run the installed driver.
func ensureEmbeddedTabletMapperStarted() -> (ok: Bool, error: String?) { (false, nil) }
func embeddedBluetoothDeviceName() -> String? { nil }
func unlockEmbeddedBluetoothTablet() {}
func lockEmbeddedBluetoothTablet(
  left: Double, top: Double, width: Double, height: Double, rotation: Int, lockAspectRatio: Bool
) -> (ok: Bool, error: String?) { (false, nil) }

final class Driver {
  private let mutex = NSLock()
  private var display = "1470x918@<735, 459>"
  private var tablet = "160x100@<80, 50>:0"
  private var writes = 0
  private var failTabletWrite = false

  func run(_ args: [String]) -> String? {
    mutex.lock()
    defer { mutex.unlock() }
    switch args[0] {
    case "getcurrentlog": return "Found tablet 'Huion L310'"
    case "getallsettings":
      return """
      --- Profile for 'Huion L310' ---
      Display area: [\(display):0°],
      Tablet area: [\(tablet)°],
      """
    case "setdisplayarea":
      display = "\(args[2])x\(args[3])@<\(args[4]), \(args[5])>"
    case "settabletarea":
      if failTabletWrite {
        failTabletWrite = false
        return nil
      }
      tablet = "\(args[2])x\(args[3])@<\(args[4]), \(args[5])>:\(args[6])"
    default: fatalError("Unexpected driver command \(args[0])")
    }
    writes += 1
    return ""
  }

  func snapshot() -> (display: String, tablet: String, writes: Int) {
    mutex.lock()
    defer { mutex.unlock() }
    return (display, tablet, writes)
  }

  func replaceMapping(_ area: String, failNextTabletWrite: Bool = false) {
    mutex.lock()
    defer { mutex.unlock() }
    display = area
    tablet = "160.0x100.0@<80.0, 50.0>:0"
    failTabletWrite = failNextTabletWrite
  }
}

func check(_ condition: Bool, _ message: String) {
  if !condition {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
  }
}

let driver = Driver()
let manager = TabletLockManager(runOtd: driver.run, initialVerifyDelay: 0.03)
let panel = CGRect(x: 250, y: 148, width: 780, height: 462)

func lock(_ rect: CGRect = panel) -> TabletStatusSnapshot {
  var result: TabletStatusSnapshot?
  manager.lock(rect: rect, rotation: 0, lockAspectRatio: true) { result = $0 }
  while result == nil { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.002)) }
  return result!
}

let initial = driver.snapshot()
check(lock().locked, "First lock failed")
let target = driver.snapshot()
check(target.display.hasPrefix("780x462@"), "Incorrect panel size")
check(lock().locked && driver.snapshot().writes == target.writes, "Rewrote an unchanged mapping")

driver.replaceMapping("780x462@<2110, 379>")
check(lock().locked && driver.snapshot().display == target.display, "Same panel reported locked on the wrong screen")
check(driver.snapshot().tablet == target.tablet, "Tablet aspect was not restored")

// The previous app can restore after both the native and WebKit lock requests have completed.
driver.replaceMapping("1280x720@<640, 360>")
let deadline = Date(timeIntervalSinceNow: 2)
while driver.snapshot().display != target.display && Date() < deadline {
  RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.005))
}
check(driver.snapshot().display == target.display, "Late external restore left QuickInk unlocked")
let screen = CGRect(x: 0, y: 0, width: 1280, height: 720)
check(lock(screen).locked && driver.snapshot().display.hasPrefix("1280x720@"), "Screen annotation failed")
var released = false
manager.unlock { _ in released = true }
while !released { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.002)) }
check(driver.snapshot().display == initial.display, "Lost the original mapping during recovery")
let restored = driver.snapshot()
RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.12))
check(driver.snapshot() == restored, "A queued repair relocked the hidden panel")

let next = "1280x720@<640, 360>"
driver.replaceMapping(next, failNextTabletWrite: true)
check(!lock().locked && driver.snapshot().display == next, "Partial write claimed success or left display locked")
check(lock().locked, "Could not retry after a failed write")
manager.unlockSyncForTermination()
check(driver.snapshot().display == next, "Quit restored a cached mapping from a previous session")

// Auto-detect recovery when OTD got stuck after a transient 0xE00002C5 USB open failure.
final class StuckOtdDriver {
  private let mutex = NSLock()
  private var display = "1280x720@<640, 360>"
  private var tablet = "160.0x100.0@<80.0, 50.0>:0"
  private var log = """
    [Detect:Info]\tSearching for tablets...
    [DeviceIOException:Debug]\tFailed to open USB device: 0xE00002C5
    [Detect:Info]\tNo tablets were detected.
    """
  var recoverOnDetect = true
  var detectCalls = 0

  func run(_ args: [String]) -> String? {
    mutex.lock()
    defer { mutex.unlock() }
    switch args[0] {
    case "getcurrentlog": return log
    case "getallsettings":
      return """
      --- Profile for 'Huion L310' ---
      Display area: [\(display):0°],
      Tablet area: [\(tablet)°],
      """
    case "detect":
      detectCalls += 1
      if recoverOnDetect {
        log += "\n[Detect:Info]\tSearching for tablets...\n[Detect:Info]\tFound tablet 'Huion L310'"
      }
      return ""
    case "setdisplayarea":
      display = "\(args[2])x\(args[3])@<\(args[4]), \(args[5])>"
      return ""
    case "settabletarea":
      tablet = "\(args[2])x\(args[3])@<\(args[4]), \(args[5])>:\(args[6])"
      return ""
    default: fatalError("Unexpected driver command \(args[0])")
    }
  }

  func setLog(_ nextLog: String, recover: Bool) {
    mutex.lock()
    defer { mutex.unlock() }
    log = nextLog
    recoverOnDetect = recover
  }
}

var fakeNow = Date(timeIntervalSince1970: 1000)
let stuck = StuckOtdDriver()
let autoManager = TabletLockManager(runOtd: stuck.run, now: { fakeNow }, detectCooldown: 15, initialVerifyDelay: 0.03)
func autoLock() -> TabletStatusSnapshot {
  var result: TabletStatusSnapshot?
  autoManager.lock(rect: panel, rotation: 0, lockAspectRatio: true) { result = $0 }
  while result == nil { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.002)) }
  return result!
}
let recovered = autoLock()
check(recovered.locked && recovered.backend == "otd" && stuck.detectCalls == 1, "Failed to auto-detect and lock after transient 0xE00002C5")
autoManager.unlockSyncForTermination()

// Persistent 0xE00002C5 reports a clear error and respects detect cooldown.
stuck.setLog(
  """
  [Detect:Info]\tSearching for tablets...
  [DeviceIOException:Debug]\tFailed to open USB device: 0xE00002C5
  [Detect:Info]\tNo tablets were detected.
  """,
  recover: false
)
fakeNow = fakeNow.addingTimeInterval(20)
let persistent = autoLock()
check(!persistent.locked && persistent.error?.contains("0xE00002C5") == true && stuck.detectCalls == 2, "Persistent 0xE00002C5 did not surface error")
fakeNow = fakeNow.addingTimeInterval(5)
let throttled = autoLock()
check(!throttled.locked && stuck.detectCalls == 2, "Auto-detect ignored cooldown")
fakeNow = fakeNow.addingTimeInterval(15)
_ = autoLock()
check(stuck.detectCalls == 3, "Auto-detect did not retry after cooldown elapsed")

// An older resolved 0xE00002C5 followed by a clean disconnect must not nag trackpad users.
stuck.setLog(
  """
  [Detect:Info]\tSearching for tablets...
  [DeviceIOException:Debug]\tFailed to open USB device: 0xE00002C5
  [Detect:Info]\tNo tablets were detected.
  [Detect:Info]\tSearching for tablets...
  [Detect:Info]\tFound tablet 'Huion L310'
  [Device:Info]\tDevice disconnected.
  """,
  recover: false
)
fakeNow = fakeNow.addingTimeInterval(20)
let unplugged = autoLock()
check(!unplugged.locked && unplugged.error == nil, "Clean disconnect surfaced stale 0xE00002C5 error")

// A stable panel should not launch the driver every few seconds indefinitely.
var interval: TimeInterval = 0.5
var elapsed: TimeInterval = 0
var checks = 0
while elapsed + interval <= 300 {
  checks += 1
  elapsed += interval
  interval = TabletLockManager.verificationDelay(after: interval, unchanged: true)
}
check(checks <= 14 && interval == 30, "Too many driver probes on an unchanged canvas")
check(TabletLockManager.verificationDelay(after: interval, unchanged: false) == 1,
      "A failed probe or repaired mapping must trigger a prompt recheck")
