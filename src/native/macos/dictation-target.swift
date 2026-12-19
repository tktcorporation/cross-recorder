import ApplicationServices
import Foundation

// Keep the AX object alive across transcription. Never re-target the new focus.
struct Target {
    let element: AXUIElement
    let pid: pid_t
}

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else {
        return nil
    }
    return value
}

func caretLocation(_ value: CFTypeRef) -> Int? {
    guard CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    let axValue = value as! AXValue
    var range = CFRange(location: 0, length: 0)
    guard AXValueGetType(axValue) == .cfRange,
          AXValueGetValue(axValue, .cfRange, &range),
          range.location >= 0, range.location < NSNotFound, range.length == 0 else { return nil }
    return range.location
}

func emptyCaret(_ element: AXUIElement) -> Int? {
    // The singular range alone can hide additional selections in editors.
    // Single-selection controls may not implement the plural attribute.
    var ranges: CFTypeRef?
    var single: Int?
    switch AXUIElementCopyAttributeValue(element, kAXSelectedTextRangesAttribute as CFString, &ranges) {
    case .success:
        guard let values = ranges as? [AnyObject], values.count == 1,
              let position = caretLocation(values[0]) else { return nil }
        single = position
    case .attributeUnsupported: break
    default: return nil
    }
    guard let value = attribute(element, kAXSelectedTextRangeAttribute),
          let position = caretLocation(value), single == nil || single == position else { return nil }
    return position
}

func focusedTarget() -> Target? {
    let system = AXUIElementCreateSystemWide()
    guard let value = attribute(system, kAXFocusedUIElementAttribute),
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    let element = value as! AXUIElement
    var pid: pid_t = 0
    guard AXUIElementGetPid(element, &pid) == .success, pid > 0,
          let role = attribute(element, kAXRoleAttribute) as? String,
          role == kAXTextFieldRole || role == kAXTextAreaRole,
          attribute(element, kAXEnabledAttribute) as? Bool == true,
          attribute(element, kAXFocusedAttribute) as? Bool == true,
          attribute(element, kAXSubroleAttribute) as? String != "AXSecureTextField",
          attribute(element, "AXProtectedContent") as? Bool != true else { return nil }
    var writable = DarwinBoolean(false)
    guard AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString,
                                         &writable) == .success, writable.boolValue else { return nil }
    return Target(element: element, pid: pid)
}

let trusted = AXIsProcessTrusted()
// Checking access must not inspect the focused field or wait for text.
if CommandLine.arguments.dropFirst().elementsEqual(["--permission-status"]) {
    let permissions = ["accessibility": trusted ? "granted" : "not-granted"]
    if let data = try? JSONSerialization.data(withJSONObject: permissions) {
        FileHandle.standardOutput.write(data)
    }
    exit(0)
}
// User-initiated only. The macOS prompt is asynchronous, so the response
// confirms the call, not a grant. Ask again using the passive probe on return.
if CommandLine.arguments.dropFirst().elementsEqual(["--request-accessibility"]) {
    let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
    print("requested")
    exit(0)
}
guard trusted else { print("permission"); exit(0) }
guard let target = focusedTarget(), let caret = emptyCaret(target.element) else { print("unsupported"); exit(0) }
// FileHandle writes directly to the pipe without buffered stdio.
FileHandle.standardOutput.write(Data("ready\n".utf8))
let input = FileHandle.standardInput.readDataToEndOfFile()
if input.isEmpty { exit(0) }
guard AXIsProcessTrusted() else { print("permission"); exit(0) }
guard let text = String(data: input, encoding: .utf8),
      text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
else { print("failed"); exit(0) }
guard let current = focusedTarget(), current.pid == target.pid,
      CFEqual(current.element, target.element) else { print("focus-changed"); exit(0) }

guard let position = emptyCaret(target.element) else { print("unsupported"); exit(0) }
guard position == caret else { print("focus-changed"); exit(0) }

// AXSelectedText replaces the selection directly, with no synthetic keystrokes.
switch AXUIElementSetAttributeValue(target.element, kAXSelectedTextAttribute as CFString,
                                   text as CFString) {
case .success: print("inserted")
case .apiDisabled: print("permission")
case .attributeUnsupported, .notImplemented: print("unsupported")
default: print("failed")
}
