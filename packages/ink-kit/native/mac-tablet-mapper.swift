import CoreGraphics
import Foundation
import IOKit.hid

func handleCommandLine(_ line: String) {
  guard let data = line.data(using: .utf8),
    let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let cmd = obj["cmd"] as? String
  else {
    emitMapperJson(["type": "error", "error": "invalid_command"])
    return
  }

  switch cmd {
  case "lock":
    guard let left = (obj["left"] as? NSNumber)?.doubleValue,
      let top = (obj["top"] as? NSNumber)?.doubleValue,
      let width = (obj["width"] as? NSNumber)?.doubleValue,
      let height = (obj["height"] as? NSNumber)?.doubleValue,
      width > 0,
      height > 0
    else {
      emitMapperJson(["type": "error", "error": "invalid_rect"])
      return
    }
    let rotation = (obj["rotation"] as? NSNumber)?.intValue ?? 0
    let lockAspectRatio = (obj["lockAspectRatio"] as? NSNumber)?.boolValue ?? true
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
      emitMapperJson([
        "type": "error",
        "error": "seize_failed",
        "message": "无法接管蓝牙手绘板输入，请检查「输入监控」与「辅助功能」权限",
      ])
      return
    }
    emitMapperJson([
      "type": "ack",
      "locked": true,
      "left": left,
      "top": top,
      "width": width,
      "height": height,
      "rotation": rotation,
    ])
  case "unlock":
    state.locked = false
    state.lock = nil
    unseizeAllDevices()
    emitMapperJson(["type": "ack", "locked": false])
  case "status":
    emitMapperJson([
      "type": "status",
      "locked": state.locked,
      "eventsPosted": state.eventsPosted,
      "devices": deviceSummaryList(),
    ])
  case "quit":
    state.locked = false
    unseizeAllDevices()
    emitMapperJson(["type": "bye"])
    exit(0)
  default:
    emitMapperJson(["type": "error", "error": "unknown_command"])
  }
}

func startStdinReader() {
  DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine(strippingNewline: true) {
      let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.isEmpty { continue }
      DispatchQueue.main.async {
        handleCommandLine(trimmed)
      }
    }
    DispatchQueue.main.async {
      state.locked = false
      unseizeAllDevices()
      exit(0)
    }
  }
}

@main
struct MacTabletMapperCli {
  static func main() {
    #if TABLET_REPLAY
    replay()
    #else
    signal(SIGINT) { _ in exit(0) }
    signal(SIGTERM) { _ in exit(0) }

    if !CGPreflightPostEventAccess() || IOHIDCheckAccess(kIOHIDRequestTypeListenEvent) == kIOHIDAccessTypeDenied {
      emitMapperJson([
        "type": "error",
        "error": "permission_required",
        "message": "需要为终端或工作台开启 macOS「辅助功能」和「输入监控」权限以锁定蓝牙手绘板区域",
      ])
      exit(2)
    }

    let src = CGEventSource(stateID: .hidSystemState)
    src?.localEventsSuppressionInterval = 0.0
    state.eventSource = src

    startHidManager()
    installFlushObserver()
    startStdinReader()

    emitMapperJson([
      "type": "ready",
      "mode": "hid-seize",
      "devices": deviceSummaryList(),
    ])

    CFRunLoopRun()
    #endif
  }
}
