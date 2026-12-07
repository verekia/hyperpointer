// Hardware-in-the-loop measurement for the hyperpointer rig.
//
// Plays a scripted hand path into the OS as real mouse-moved events (so the cursor, the browser and the
// compositor all see exactly what a 1kHz mouse would give them), records every composited frame of a screen
// region with ScreenCaptureKit, and finds the rig's markers in each frame by colour. Everything is written
// out with mach timestamps on one clock: when each event was posted, and when each frame was displayed.
//
// Kept generic on purpose — every setting is an argument — because macOS ties the screen-recording and
// event-posting permissions to this binary's signature, and a rebuild would have to be approved again.
//
// Arguments (key=value):
//   path=<csv t,x,y,...>   the script; t in ms, x/y in screen points. Omit to only capture.
//   out=<dir>              where frames.csv, events.csv and log.txt go
//   rect=x,y,w,h           capture region in screen points
//   scale=<n>              capture pixels per point (default 1)
//   cursor=0|1             include the cursor in the capture (default 0)
//   lead=<ms>              capture before playback starts (default 1500)
//   tail=<ms>              capture after playback ends (default 800)
//   capture=<ms>           capture-only duration when there is no path (default 2000)
//   png=<i,j,...>          frame indices to dump as raw BGRA (.bgra files, w/h in log) for debugging
//   startx=,starty=        where to put the cursor before starting (default: first path point)
//   red=,green=,blue=,white=  r,g,b of each marker colour as captured (defaults are the rig's sRGB colours)
//   tol=<n>                how far, in RGB distance, a pixel may be from a colour and still count (default 70)

import AppKit
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

var args: [String: String] = [:]
for a in CommandLine.arguments.dropFirst() {
  if let eq = a.firstIndex(of: "=") { args[String(a[..<eq])] = String(a[a.index(after: eq)...]) }
}
let outDir = URL(fileURLWithPath: args["out"] ?? NSTemporaryDirectory() + "hyperpointer-measure")
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
var logText = ""
func log(_ s: String) {
  logText += s + "\n"
  try? logText.write(to: outDir.appendingPathComponent("log.txt"), atomically: true, encoding: .utf8)
}
func finish(_ code: Int32) -> Never {
  log("exit \(code)")
  exit(code)
}

// Permissions first. Asking is what makes the system prompt appear; the answer applies to the next launch.
let canCapture = CGPreflightScreenCaptureAccess()
let canPost = CGPreflightPostEventAccess()
log("screen recording: \(canCapture), post events: \(canPost)")
if !canCapture || !canPost {
  if !canCapture { _ = CGRequestScreenCaptureAccess() }
  if !canPost { _ = CGRequestPostEventAccess() }
  log("permission missing: grant it in System Settings > Privacy & Security, then run again")
  // Stay alive briefly so the prompts are tied to a running process.
  Thread.sleep(forTimeInterval: 3)
  finish(2)
}

var timebase = mach_timebase_info_data_t()
mach_timebase_info(&timebase)
func ticks(fromNs ns: UInt64) -> UInt64 { ns * UInt64(timebase.denom) / UInt64(timebase.numer) }
func ns(fromTicks t: UInt64) -> UInt64 { t * UInt64(timebase.numer) / UInt64(timebase.denom) }

// The script.
struct Point { let t: Double; let x: Double; let y: Double }
var script: [Point] = []
if let p = args["path"] {
  guard let text = try? String(contentsOfFile: p, encoding: .utf8) else { log("cannot read \(p)"); finish(1) }
  for line in text.split(separator: "\n").dropFirst() {
    let f = line.split(separator: ",")
    if f.count >= 3, let t = Double(f[0]), let x = Double(f[1]), let y = Double(f[2]) { script.append(Point(t: t, x: x, y: y)) }
  }
  log("script: \(script.count) points, \(script.last.map { $0.t } ?? 0)ms")
}

let rectParts = (args["rect"] ?? "0,0,800,600").split(separator: ",").compactMap { Double($0) }
let rect = CGRect(x: rectParts[0], y: rectParts[1], width: rectParts[2], height: rectParts[3])
let scale = Double(args["scale"] ?? "1") ?? 1
let showCursor = args["cursor"] == "1"
let leadMs = Double(args["lead"] ?? "1500") ?? 1500
let tailMs = Double(args["tail"] ?? "800") ?? 800
func colour(_ key: String, _ fallback: [Int]) -> [Int] {
  let v = (args[key] ?? "").split(separator: ",").compactMap { Int($0) }
  return v.count == 3 ? v : fallback
}
let targets: [[Int]] = [
  colour("red", [255, 64, 64]), colour("green", [77, 255, 77]), colour("blue", [102, 179, 255]), colour("white", [255, 255, 255]),
]
let tol = Int(args["tol"] ?? "70") ?? 70
let tol2 = tol * tol
let pngFrames = Set((args["png"] ?? "").split(separator: ",").compactMap { Int($0) })

// Per-frame result: where each marker colour sits, and how many pixels it had.
final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
  var rows: [String] = ["frame,display_ticks,pts_ticks,arrival_ticks,cursor_x,cursor_y,status,red_n,red_x,red_y,green_n,green_x,green_y,blue_n,blue_x,blue_y,white_n,white_x,white_y,proc_us"]
  var index = 0
  let lock = NSLock()

  func snapshot() -> String {
    lock.lock(); defer { lock.unlock() }
    return rows.joined(separator: "\n") + "\n"
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) { log("stream stopped: \(error)") }

  func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen else { return }
    guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
      let info = attachments.first
    else { return }
    let statusRaw = info[.status] as? Int ?? -1
    let displayTime = info[.displayTime] as? UInt64 ?? 0
    let arrival = mach_absolute_time()
    let pts = CMSampleBufferGetPresentationTimeStamp(sb)
    let ptsTicks = pts.isValid ? ticks(fromNs: UInt64(max(0, CMTimeGetSeconds(pts)) * 1e9)) : 0
    let cursor = CGEvent(source: nil)?.location ?? .zero
    let head = "\(displayTime),\(ptsTicks),\(arrival),\(cursor.x),\(cursor.y),\(statusRaw)"
    lock.lock(); defer { lock.unlock() }
    let i = index
    index += 1
    guard statusRaw == SCFrameStatus.complete.rawValue, let pb = CMSampleBufferGetImageBuffer(sb) else {
      rows.append("\(i),\(head),,,,,,,,,,,,,")
      return
    }
    let started = mach_absolute_time()
    CVPixelBufferLockBaseAddress(pb, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
    let w = CVPixelBufferGetWidth(pb)
    let h = CVPixelBufferGetHeight(pb)
    let stride = CVPixelBufferGetBytesPerRow(pb)
    guard let base = CVPixelBufferGetBaseAddress(pb)?.assumingMemoryBound(to: UInt8.self) else { return }
    if pngFrames.contains(i) {
      let data = Data(bytes: base, count: stride * h)
      try? data.write(to: outDir.appendingPathComponent("frame-\(i)-\(w)x\(h)-s\(stride).bgra"))
    }
    var n = [Int](repeating: 0, count: 4)
    var sx = [Double](repeating: 0, count: 4)
    var sy = [Double](repeating: 0, count: 4)
    for y in 0..<h {
      let row = base + y * stride
      var rowN = (0, 0, 0, 0)
      var rowX = (0, 0, 0, 0)
      var x = 0
      while x < w {
        let p = row + x * 4
        let b = Int(p[0]), g = Int(p[1]), r = Int(p[2])
        if r > 110 || g > 110 || b > 110 {
          var best = -1
          var bestD = tol2 + 1
          for k in 0..<4 {
            let t = targets[k]
            let dr = r - t[0], dg = g - t[1], db = b - t[2]
            let d = dr * dr + dg * dg + db * db
            if d < bestD { bestD = d; best = k }
          }
          switch best {
          case 0: rowN.0 += 1; rowX.0 += x
          case 1: rowN.1 += 1; rowX.1 += x
          case 2: rowN.2 += 1; rowX.2 += x
          case 3: rowN.3 += 1; rowX.3 += x
          default: break
          }
        }
        x += 1
      }
      n[0] += rowN.0; sx[0] += Double(rowX.0); sy[0] += Double(rowN.0 * y)
      n[1] += rowN.1; sx[1] += Double(rowX.1); sy[1] += Double(rowN.1 * y)
      n[2] += rowN.2; sx[2] += Double(rowX.2); sy[2] += Double(rowN.2 * y)
      n[3] += rowN.3; sx[3] += Double(rowX.3); sy[3] += Double(rowN.3 * y)
    }
    var cells: [String] = []
    for k in 0..<4 {
      if n[k] > 0 {
        // Back to screen points, at the pixel centre.
        let px = rect.minX + (sx[k] / Double(n[k]) + 0.5) / scale
        let py = rect.minY + (sy[k] / Double(n[k]) + 0.5) / scale
        cells.append("\(n[k]),\(String(format: "%.3f", px)),\(String(format: "%.3f", py))")
      } else {
        cells.append("0,,")
      }
    }
    let us = ns(fromTicks: mach_absolute_time() - started) / 1000
    rows.append("\(i),\(head),\(cells.joined(separator: ",")),\(us)")
  }
}

let recorder = Recorder()
var events: [String] = ["post_ticks,x,y"]
events.reserveCapacity(script.count + 1)

func play() {
  guard !script.isEmpty else { return }
  let source = CGEventSource(stateID: .hidSystemState)
  let start = mach_absolute_time()
  var lastX = Double.nan, lastY = Double.nan
  for p in script {
    let deadline = start + ticks(fromNs: UInt64(p.t * 1_000_000))
    mach_wait_until(deadline)
    if p.x == lastX && p.y == lastY { continue }
    lastX = p.x; lastY = p.y
    if let e = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: p.x, y: p.y), mouseButton: .left) {
      e.post(tap: .cghidEventTap)
      events.append("\(mach_absolute_time()),\(p.x),\(p.y)")
    }
  }
}

Task {
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
      log("no display"); finish(1)
    }
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let config = SCStreamConfiguration()
    config.sourceRect = rect
    config.width = Int(rect.width * scale)
    config.height = Int(rect.height * scale)
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.showsCursor = showCursor
    // Ask for more than the display can give, so every refresh that changed anything is delivered.
    config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
    config.queueDepth = 8
    config.colorSpaceName = CGColorSpace.sRGB
    let stream = SCStream(filter: filter, configuration: config, delegate: recorder)
    try stream.addStreamOutput(recorder, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames", qos: .userInteractive))

    // Put the cursor where the script starts before anything is recorded.
    let sx = Double(args["startx"] ?? "") ?? script.first?.x ?? rect.midX
    let sy = Double(args["starty"] ?? "") ?? script.first?.y ?? rect.midY
    if let e = CGEvent(mouseEventSource: CGEventSource(stateID: .hidSystemState), mouseType: .mouseMoved, mouseCursorPosition: CGPoint(x: sx, y: sy), mouseButton: .left) {
      e.post(tap: .cghidEventTap)
    }

    try await stream.startCapture()
    log("capturing \(rect) at \(config.width)x\(config.height), cursor \(showCursor)")
    try await Task.sleep(nanoseconds: UInt64(leadMs * 1_000_000))
    if script.isEmpty {
      try await Task.sleep(nanoseconds: UInt64((Double(args["capture"] ?? "2000") ?? 2000) * 1_000_000))
    } else {
      let player = Thread { play() }
      player.qualityOfService = .userInteractive
      player.start()
      while !player.isFinished { try await Task.sleep(nanoseconds: 20_000_000) }
    }
    try await Task.sleep(nanoseconds: UInt64(tailMs * 1_000_000))
    try await stream.stopCapture()
    let frames = recorder.snapshot()
    try frames.write(to: outDir.appendingPathComponent("frames.csv"), atomically: true, encoding: .utf8)
    try (events.joined(separator: "\n") + "\n").write(to: outDir.appendingPathComponent("events.csv"), atomically: true, encoding: .utf8)
    log("frames \(recorder.rows.count - 1), events \(events.count - 1), timebase \(timebase.numer)/\(timebase.denom)")
    finish(0)
  } catch {
    log("error: \(error)")
    finish(1)
  }
}
RunLoop.main.run()
