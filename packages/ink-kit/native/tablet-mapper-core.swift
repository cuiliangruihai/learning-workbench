import AppKit
import CoreGraphics
import Foundation
import IOKit.hid

struct LockConfig {
  var left: Double
  var top: Double
  var width: Double
  var height: Double
  var rotation: Int
  var lockAspectRatio: Bool
}

class PenReport {
  var seized: Bool = false

  var minX: Double = 0
  var maxX: Double = 0
  var minY: Double = 0
  var maxY: Double = 0
  var minPressure: Double = 0
  var maxPressure: Double = 16383
  var minTiltX: Double = -90
  var maxTiltX: Double = 90
  var minTiltY: Double = -90
  var maxTiltY: Double = 90

  var rawX: Double = 0
  var rawY: Double = 0
  var rawPressure: Double = 0
  var rawTiltX: Double = 0
  var rawTiltY: Double = 0
  var hasX: Bool = false
  var hasY: Bool = false
  var inRange: Bool = false
  var tipDown: Bool = false
  var barrel1Down: Bool = false
  var barrel2Down: Bool = false

  var wasTipDown: Bool = false
  var wasBarrel1Down: Bool = false
  var wasBarrel2Down: Bool = false
  var lastPoint: CGPoint? = nil
  var lastTipDownTime: TimeInterval = 0
  var clickCount: Int64 = 1
  var dirty: Bool = false
}

final class TrackedHidDevice: PenReport {
  let device: IOHIDDevice
  let product: String

  init(device: IOHIDDevice, product: String) {
    self.device = device
    self.product = product
  }
}

final class MapperState {
  var locked: Bool = false
  var lock: LockConfig? = nil
  var hidManager: IOHIDManager? = nil
  var devices: [IOHIDDevice: TrackedHidDevice] = [:]
  var eventSource: CGEventSource? = nil
  var eventsPosted: Int = 0
  var started: Bool = false
}

let state = MapperState()

func emitMapperJson(_ payload: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
    let line = String(data: data, encoding: .utf8)
  else { return }
  FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func deviceSummaryList() -> [[String: Any]] {
  return state.devices.values.map { dev in
    [
      "product": dev.product,
      "seized": dev.seized,
      "minX": dev.minX,
      "maxX": dev.maxX,
      "minY": dev.minY,
      "maxY": dev.maxY,
    ]
  }
}

func clamp01(_ value: Double) -> Double {
  if value < 0 { return 0 }
  if value > 1 { return 1 }
  return value
}

let tabletAspectEpsilon = 0.015
let tabletMinActiveFraction = 0.3

func normalizeTabletRotation(_ rotation: Int) -> Int {
  return ((rotation % 360) + 360) % 360
}

func mapNormalizedPoint(u: Double, v: Double, maxX: Double, maxY: Double, rotation: Int) -> (Double, Double) {
  let cu = clamp01(u)
  let cv = clamp01(v)
  let normRot = normalizeTabletRotation(rotation)
  let nativePortrait = maxX > 0 && maxY > 0 && maxX < maxY

  if nativePortrait {
    switch normRot {
    case 90:
      return (cu, cv)
    case 270:
      return (1.0 - cu, 1.0 - cv)
    default:
      return (cv, 1.0 - cu)
    }
  } else {
    switch normRot {
    case 90:
      return (1.0 - cv, cu)
    case 270:
      return (cv, 1.0 - cu)
    default:
      return (cu, cv)
    }
  }
}

func applyAspectRatioLock(
  rx: Double,
  ry: Double,
  spanX: Double,
  spanY: Double,
  rotation: Int,
  displayWidth: Double,
  displayHeight: Double
) -> (Double, Double) {
  guard displayWidth > 0, displayHeight > 0 else { return (rx, ry) }
  let longSide = max(spanX, spanY)
  let shortSide = min(spanX, spanY)
  guard longSide > 0, shortSide > 0 else { return (rx, ry) }
  let normRot = normalizeTabletRotation(rotation)
  let isPortrait = normRot == 90 || normRot == 270
  let tabletRatio = isPortrait ? (shortSide / longSide) : (longSide / shortSide)
  let targetRatio = displayWidth / displayHeight
  guard abs(targetRatio - tabletRatio) / tabletRatio >= tabletAspectEpsilon else {
    return (rx, ry)
  }
  if targetRatio > tabletRatio {
    let activeFracY = max(tabletMinActiveFraction, tabletRatio / targetRatio)
    return (rx, clamp01((ry - 0.5) / activeFracY + 0.5))
  } else {
    let activeFracX = max(tabletMinActiveFraction, targetRatio / tabletRatio)
    return (clamp01((rx - 0.5) / activeFracX + 0.5), ry)
  }
}

func postTabletMouseEvent(
  type: CGEventType,
  point: CGPoint,
  button: CGMouseButton,
  pressure: Double,
  tiltX: Double,
  tiltY: Double,
  buttonsMask: Int64,
  clickState: Int64
) {
  #if TABLET_REPLAY
  emitMapperJson(["type": type.rawValue, "x": point.x, "y": point.y,
                  "pressure": pressure, "tiltX": tiltX, "tiltY": tiltY, "buttons": buttonsMask])
  #else
  guard let event = CGEvent(
    mouseEventSource: state.eventSource,
    mouseType: type,
    mouseCursorPosition: point,
    mouseButton: button
  ) else { return }

  event.setIntegerValueField(.mouseEventSubtype, value: Int64(CGEventMouseSubtype.tabletPoint.rawValue))
  event.setIntegerValueField(.tabletEventDeviceID, value: 1)
  event.setIntegerValueField(.tabletEventPointButtons, value: buttonsMask)
  event.setDoubleValueField(.tabletEventPointPressure, value: pressure)
  event.setDoubleValueField(.tabletEventTiltX, value: tiltX)
  event.setDoubleValueField(.tabletEventTiltY, value: tiltY)
  if type == .leftMouseDown || type == .leftMouseUp || type == .rightMouseDown || type == .rightMouseUp {
    event.setIntegerValueField(.mouseEventClickState, value: clickState)
  }

  CGWarpMouseCursorPosition(point)
  event.post(tap: .cghidEventTap)
  state.eventsPosted += 1
  #endif
}

func releaseButtons(_ dev: PenReport) {
  if let point = dev.lastPoint {
    func release(_ type: CGEventType, _ button: CGMouseButton, _ count: Int64 = 1) {
      postTabletMouseEvent(type: type, point: point, button: button, pressure: 0,
        tiltX: 0, tiltY: 0, buttonsMask: 0, clickState: count)
    }
    if dev.wasTipDown { release(.leftMouseUp, .left, dev.clickCount) }
    if dev.wasBarrel1Down { release(.rightMouseUp, .right) }
    if dev.wasBarrel2Down { release(.otherMouseUp, .center) }
  }
  dev.wasTipDown = false
  dev.wasBarrel1Down = false
  dev.wasBarrel2Down = false
  dev.tipDown = false
  dev.barrel1Down = false
  dev.barrel2Down = false
}

func flushDeviceReport(_ dev: PenReport) {
  guard dev.dirty else { return }
  dev.dirty = false

  guard state.locked, let lock = state.lock, dev.seized else { return }

  let buttonsMask: Int64 =
    (dev.tipDown ? 1 : 0) | (dev.barrel1Down ? 2 : 0) | (dev.barrel2Down ? 4 : 0)

  if !dev.inRange {
    releaseButtons(dev)
    return
  }

  guard dev.hasX, dev.hasY, dev.maxX > dev.minX, dev.maxY > dev.minY else { return }

  let u = (dev.rawX - dev.minX) / (dev.maxX - dev.minX)
  let v = (dev.rawY - dev.minY) / (dev.maxY - dev.minY)
  let spanX = dev.maxX - dev.minX
  let spanY = dev.maxY - dev.minY
  var (rx, ry) = mapNormalizedPoint(
    u: u,
    v: v,
    maxX: spanX,
    maxY: spanY,
    rotation: lock.rotation
  )

  if lock.lockAspectRatio {
    (rx, ry) = applyAspectRatioLock(
      rx: rx,
      ry: ry,
      spanX: spanX,
      spanY: spanY,
      rotation: lock.rotation,
      displayWidth: lock.width,
      displayHeight: lock.height
    )
  }

  // The right and bottom edges are exclusive for browser hit testing.
  let px = lock.left + min(rx * lock.width, max(0, lock.width - 1))
  let py = lock.top + min(ry * lock.height, max(0, lock.height - 1))
  let point = CGPoint(x: px, y: py)

  let pRange = dev.maxPressure - dev.minPressure
  let pressure =
    dev.tipDown && pRange > 0
      ? clamp01((dev.rawPressure - dev.minPressure) / pRange)
      : 0.0
  let tiltXNorm = max(-1.0, min(1.0, dev.rawTiltX / max(1.0, abs(dev.maxTiltX))))
  let tiltYNorm = max(-1.0, min(1.0, dev.rawTiltY / max(1.0, abs(dev.maxTiltY))))

  if dev.tipDown && !dev.wasTipDown {
    let now = ProcessInfo.processInfo.systemUptime
    if now - dev.lastTipDownTime < 0.35, let prev = dev.lastPoint, hypot(point.x - prev.x, point.y - prev.y) < 12 {
      dev.clickCount = min(3, dev.clickCount + 1)
    } else {
      dev.clickCount = 1
    }
    dev.lastTipDownTime = now
  }

  func send(_ type: CGEventType, _ button: CGMouseButton, _ count: Int64 = 1) {
    postTabletMouseEvent(type: type, point: point, button: button, pressure: pressure,
      tiltX: tiltXNorm, tiltY: tiltYNorm, buttonsMask: buttonsMask, clickState: count)
  }

  // A single HID report can change several buttons. Emit every transition
  // before treating a report as ordinary motion with the held button.
  if dev.wasTipDown != dev.tipDown || dev.wasBarrel1Down != dev.barrel1Down ||
     dev.wasBarrel2Down != dev.barrel2Down {
    if dev.wasTipDown && !dev.tipDown { send(.leftMouseUp, .left, dev.clickCount) }
    if dev.wasBarrel1Down && !dev.barrel1Down { send(.rightMouseUp, .right) }
    if dev.wasBarrel2Down && !dev.barrel2Down { send(.otherMouseUp, .center) }
    if dev.tipDown && !dev.wasTipDown { send(.leftMouseDown, .left, dev.clickCount) }
    if dev.barrel1Down && !dev.wasBarrel1Down { send(.rightMouseDown, .right) }
    if dev.barrel2Down && !dev.wasBarrel2Down { send(.otherMouseDown, .center) }
  } else if dev.tipDown {
    send(.leftMouseDragged, .left, dev.clickCount)
  } else if dev.barrel1Down {
    send(.rightMouseDragged, .right)
  } else if dev.barrel2Down {
    send(.otherMouseDragged, .center)
  } else {
    send(.mouseMoved, .left, 0)
  }

  dev.wasTipDown = dev.tipDown
  dev.wasBarrel1Down = dev.barrel1Down
  dev.wasBarrel2Down = dev.barrel2Down
  dev.lastPoint = point
}

func seizeDevice(_ dev: TrackedHidDevice) -> Bool {
  if dev.seized { return true }
  let ret = IOHIDDeviceOpen(dev.device, IOOptionBits(kIOHIDOptionsTypeSeizeDevice))
  if ret == kIOReturnSuccess {
    dev.seized = true
    dev.wasTipDown = false
    dev.wasBarrel1Down = false
    dev.wasBarrel2Down = false
    dev.dirty = false
    return true
  }
  return false
}

func unseizeDevice(_ dev: TrackedHidDevice) {
  guard dev.seized else { return }
  releaseButtons(dev)
  dev.dirty = false
  dev.seized = false
  IOHIDDeviceClose(dev.device, IOOptionBits(kIOHIDOptionsTypeNone))
}

func seizeAllDevices() -> Bool {
  if state.devices.isEmpty { return false }
  var anySeized = false
  for dev in state.devices.values {
    if seizeDevice(dev) {
      anySeized = true
    }
  }
  return anySeized
}

func unseizeAllDevices() {
  for dev in state.devices.values {
    unseizeDevice(dev)
  }
}

func setupHidDevice(_ device: IOHIDDevice) {
  if state.devices[device] != nil {
    return
  }
  let transport = (IOHIDDeviceGetProperty(device, kIOHIDTransportKey as CFString) as? String) ?? ""
  guard transport.range(of: "bluetooth", options: .caseInsensitive) != nil else {
    return
  }

  let product =
    (IOHIDDeviceGetProperty(device, kIOHIDProductKey as CFString) as? String)?
    .trimmingCharacters(in: .whitespacesAndNewlines) ?? "Bluetooth Tablet"

  let tracked = TrackedHidDevice(device: device, product: product)

  if let elements = IOHIDDeviceCopyMatchingElements(device, nil, IOOptionBits(kIOHIDOptionsTypeNone))
    as? [IOHIDElement]
  {
    for elem in elements {
      let usagePage = IOHIDElementGetUsagePage(elem)
      let usage = IOHIDElementGetUsage(elem)
      let minVal = Double(IOHIDElementGetLogicalMin(elem))
      let maxVal = Double(IOHIDElementGetLogicalMax(elem))
      if usagePage == 1 && usage == 48 && maxVal > minVal {
        tracked.minX = minVal
        tracked.maxX = maxVal
      } else if usagePage == 1 && usage == 49 && maxVal > minVal {
        tracked.minY = minVal
        tracked.maxY = maxVal
      } else if usagePage == 13 && usage == 48 && maxVal > minVal {
        tracked.minPressure = minVal
        tracked.maxPressure = maxVal
      } else if usagePage == 13 && usage == 61 && maxVal > minVal {
        tracked.minTiltX = minVal
        tracked.maxTiltX = maxVal
      } else if usagePage == 13 && usage == 62 && maxVal > minVal {
        tracked.minTiltY = minVal
        tracked.maxTiltY = maxVal
      }
    }
  }

  state.devices[device] = tracked
  IOHIDDeviceRegisterInputValueCallback(
    device,
    { _, _, _, value in
      let elem = IOHIDValueGetElement(value)
      let hidDevice = IOHIDElementGetDevice(elem)
      guard let dev = state.devices[hidDevice] else { return }
      let usagePage = IOHIDElementGetUsagePage(elem)
      let usage = IOHIDElementGetUsage(elem)
      let intVal = IOHIDValueGetIntegerValue(value)

      if usagePage == 1 && usage == 48 {
        dev.rawX = Double(intVal)
        dev.hasX = true
        dev.dirty = true
      } else if usagePage == 1 && usage == 49 {
        dev.rawY = Double(intVal)
        dev.hasY = true
        dev.dirty = true
      } else if usagePage == 13 && usage == 48 {
        dev.rawPressure = Double(intVal)
        dev.dirty = true
      } else if usagePage == 13 && usage == 61 {
        dev.rawTiltX = Double(intVal)
        dev.dirty = true
      } else if usagePage == 13 && usage == 62 {
        dev.rawTiltY = Double(intVal)
        dev.dirty = true
      } else if usagePage == 13 && usage == 66 {
        dev.tipDown = intVal != 0
        dev.dirty = true
      } else if usagePage == 13 && usage == 68 {
        dev.barrel1Down = intVal != 0
        dev.dirty = true
      } else if usagePage == 13 && usage == 67 {
        dev.barrel2Down = intVal != 0
        dev.dirty = true
      } else if usagePage == 13 && usage == 50 {
        dev.inRange = intVal != 0
        dev.dirty = true
      }
    },
    nil
  )

  if state.locked {
    _ = seizeDevice(tracked)
  }
}

func startHidManager() {
  let manager = IOHIDManagerCreate(kCFAllocatorDefault, IOOptionBits(kIOHIDOptionsTypeNone))
  let matching: [String: Any] = [
    kIOHIDDeviceUsagePageKey as String: 13,
    kIOHIDDeviceUsageKey as String: 2,
  ]
  IOHIDManagerSetDeviceMatching(manager, matching as CFDictionary)

  IOHIDManagerRegisterDeviceMatchingCallback(
    manager,
    { _, _, _, device in
      setupHidDevice(device)
    },
    nil
  )

  IOHIDManagerRegisterDeviceRemovalCallback(
    manager,
    { _, _, _, device in
      IOHIDDeviceRegisterInputValueCallback(device, nil, nil)
      if let removed = state.devices.removeValue(forKey: device) {
        if removed.seized { releaseButtons(removed) }
        removed.seized = false
      }
    },
    nil
  )

  IOHIDManagerScheduleWithRunLoop(manager, CFRunLoopGetMain(), CFRunLoopMode.defaultMode.rawValue)
  let openStatus = IOHIDManagerOpen(manager, IOOptionBits(kIOHIDOptionsTypeNone))
  if openStatus == kIOReturnSuccess {
    if let existing = IOHIDManagerCopyDevices(manager) as? Set<IOHIDDevice> {
      for dev in existing {
        setupHidDevice(dev)
      }
    }
  }
  state.hidManager = manager
}

func installFlushObserver() {
  let observer = CFRunLoopObserverCreateWithHandler(
    kCFAllocatorDefault,
    CFRunLoopActivity.beforeWaiting.rawValue,
    true,
    0
  ) { _, _ in
    for dev in state.devices.values {
      flushDeviceReport(dev)
    }
  }
  if let observer = observer {
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
  }
}

func ensureEmbeddedTabletMapperStarted() -> (ok: Bool, error: String?) {
  if state.started { return (true, nil) }
  if !CGPreflightPostEventAccess() || IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeDenied {
    return (false, "需要在系统设置中开启「辅助功能」和「输入监控」权限以锁定蓝牙数位板区域")
  }
  let src = CGEventSource(stateID: .hidSystemState)
  src?.localEventsSuppressionInterval = 0.0
  state.eventSource = src
  startHidManager()
  installFlushObserver()
  state.started = true
  return (true, nil)
}

func embeddedBluetoothDeviceName() -> String? {
  return state.devices.values.first?.product
}

func lockEmbeddedBluetoothTablet(
  left: Double,
  top: Double,
  width: Double,
  height: Double,
  rotation: Int,
  lockAspectRatio: Bool
) -> (ok: Bool, error: String?) {
  let initResult = ensureEmbeddedTabletMapperStarted()
  if !initResult.ok { return initResult }
  guard width > 0, height > 0 else { return (false, "画布区域无效，调整窗口大小后重试") }
  state.lock = LockConfig(
    left: left,
    top: top,
    width: width,
    height: height,
    rotation: rotation,
    lockAspectRatio: lockAspectRatio
  )
  state.locked = true
  if !seizeAllDevices() {
    state.locked = false
    state.lock = nil
    return (false, "未检测到已连接的蓝牙数位板，检查蓝牙连接和「输入监控」权限后重试")
  }
  return (true, nil)
}

func unlockEmbeddedBluetoothTablet() {
  state.locked = false
  state.lock = nil
  unseizeAllDevices()
}
