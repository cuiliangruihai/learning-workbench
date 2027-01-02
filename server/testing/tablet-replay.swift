import Foundation

struct Sample: Decodable {
  var x: Double
  var y: Double
  var pressure: Double
  var buttons: Int
  var inRange: Bool?
  var tiltX: Double?
  var tiltY: Double?
}

struct Replay: Decodable {
  var left, top, width, height, maxX, maxY: Double
  var rotation: Int
  var lockAspectRatio: Bool
  var samples: [Sample]
}

func runReplay(_ trace: Replay) {
  state.lock = LockConfig(left: trace.left, top: trace.top, width: trace.width,
    height: trace.height, rotation: trace.rotation, lockAspectRatio: trace.lockAspectRatio)
  state.locked = true
  let dev = PenReport()
  dev.seized = true
  dev.maxX = trace.maxX
  dev.maxY = trace.maxY
  dev.maxPressure = 4096
  dev.hasX = true
  dev.hasY = true
  for sample in trace.samples {
    dev.inRange = sample.inRange ?? true
    dev.rawX = sample.x
    dev.rawY = sample.y
    dev.rawPressure = sample.pressure
    dev.rawTiltX = sample.tiltX ?? 0
    dev.rawTiltY = sample.tiltY ?? 0
    dev.tipDown = sample.buttons & 1 != 0
    dev.barrel1Down = sample.buttons & 2 != 0
    dev.barrel2Down = sample.buttons & 4 != 0
    dev.dirty = true
    flushDeviceReport(dev)
  }
}

// Test builds have no HID startup, permissions request, cursor warp or event posting.
func replay() {
  let input = FileHandle.standardInput.readDataToEndOfFile()
  let decoder = JSONDecoder()
  if let traces = try? decoder.decode([Replay].self, from: input) {
    for trace in traces {
      runReplay(trace)
      emitMapperJson(["batchEnd": true])
    }
    return
  }
  let trace = try! decoder.decode(Replay.self, from: input)
  runReplay(trace)
}
