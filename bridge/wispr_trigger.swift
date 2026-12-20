import Cocoa
import ApplicationServices

let configPath = NSHomeDirectory() + "/Library/Application Support/Wispr Flow/config.json"

func isWisprRunning() -> Bool {
  NSWorkspace.shared.runningApplications.contains {
    ($0.localizedName ?? "").localizedCaseInsensitiveContains("Wispr")
      || ($0.bundleIdentifier ?? "").localizedCaseInsensitiveContains("wispr")
  }
}

func isDictating() -> Bool {
  guard let data = try? Data(contentsOf: URL(fileURLWithPath: configPath)),
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let prefs = obj["prefs"] as? [String: Any] else {
    return false
  }
  return prefs["activeDictationSession"] is [String: Any]
}

func postFnSpace() {
  let src = CGEventSource(stateID: .hidSystemState)
  if let fnDown = CGEvent(keyboardEventSource: src, virtualKey: 0x3F, keyDown: true) {
    fnDown.type = .flagsChanged
    fnDown.flags = .maskSecondaryFn
    fnDown.post(tap: .cghidEventTap)
  }
  if let spDown = CGEvent(keyboardEventSource: src, virtualKey: 0x31, keyDown: true) {
    spDown.flags = .maskSecondaryFn
    spDown.post(tap: .cghidEventTap)
  }
  usleep(45_000)
  if let spUp = CGEvent(keyboardEventSource: src, virtualKey: 0x31, keyDown: false) {
    spUp.flags = .maskSecondaryFn
    spUp.post(tap: .cghidEventTap)
  }
  if let fnUp = CGEvent(keyboardEventSource: src, virtualKey: 0x3F, keyDown: false) {
    fnUp.type = .flagsChanged
    fnUp.flags = []
    fnUp.post(tap: .cghidEventTap)
  }
}

func postEscape() {
  let src = CGEventSource(stateID: .hidSystemState)
  if let escDown = CGEvent(keyboardEventSource: src, virtualKey: 0x35, keyDown: true) {
    escDown.post(tap: .cghidEventTap)
  }
  usleep(30_000)
  if let escUp = CGEvent(keyboardEventSource: src, virtualKey: 0x35, keyDown: false) {
    escUp.post(tap: .cghidEventTap)
  }
}

func jsonOut(_ obj: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj),
     let str = String(data: data, encoding: .utf8) {
    print(str)
  }
}

let cmd = CommandLine.arguments.dropFirst().first ?? "status"
let trusted = AXIsProcessTrusted()
let running = isWisprRunning()

switch cmd {
case "status":
  jsonOut(["ok": true, "trusted": trusted, "wisprRunning": running, "dictating": isDictating()])

case "prompt":
  let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
  let prompted = AXIsProcessTrustedWithOptions(opts)
  jsonOut(["ok": true, "trusted": prompted, "wisprRunning": running, "dictating": isDictating()])

case "handsfree-on", "control-down":
  guard trusted else {
    jsonOut(["ok": false, "trusted": false, "wisprRunning": running, "error": "accessibility-not-granted"])
    exit(0)
  }
  guard running else {
    jsonOut(["ok": false, "trusted": true, "wisprRunning": false, "error": "wispr-not-running"])
    exit(0)
  }
  if !isDictating() {
    postFnSpace()
    for _ in 0..<18 {
      usleep(50_000)
      if isDictating() { break }
    }
  }
  jsonOut(["ok": true, "trusted": true, "wisprRunning": running, "dictating": isDictating(), "action": "handsfree-on"])

case "handsfree-off", "control-up":
  guard trusted else {
    jsonOut(["ok": false, "trusted": false, "wisprRunning": running, "error": "accessibility-not-granted"])
    exit(0)
  }
  if isDictating() {
    postFnSpace()
    for _ in 0..<18 {
      usleep(50_000)
      if !isDictating() { break }
    }
  }
  jsonOut(["ok": true, "trusted": true, "wisprRunning": running, "dictating": isDictating(), "action": "handsfree-off"])

case "dismiss":
  guard trusted else {
    jsonOut(["ok": false, "trusted": false, "wisprRunning": running, "error": "accessibility-not-granted"])
    exit(0)
  }
  if isDictating() {
    postEscape()
  }
  jsonOut(["ok": true, "trusted": true, "wisprRunning": running, "dictating": isDictating(), "action": "dismiss"])

default:
  jsonOut(["ok": false, "error": "unknown-command"])
  exit(1)
}
