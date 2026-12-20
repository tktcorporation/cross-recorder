import AppKit
import ApplicationServices
import Foundation

// Keep the AX object alive across transcription. Never re-target the new focus.
struct Target {
    let element: AXUIElement
    let pid: pid_t
    var requiresFrontmost = false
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

enum TargetFailure: String {
    case role = "unsupported-role"
    case enabled = "unsupported-enabled"
    case focused = "unsupported-focused"
    case protectedField = "unsupported-protected"
    case writeAccess = "unsupported-write-access"
}

struct ForegroundApplication {
    let pid: pid_t
    let bundleIdentifier: String
}

func foregroundApplication() -> ForegroundApplication? {
    guard let app = NSWorkspace.shared.frontmostApplication,
          let identifier = app.bundleIdentifier else { return nil }
    return ForegroundApplication(pid: app.processIdentifier, bundleIdentifier: identifier)
}

func readFocus(_ root: AXUIElement) -> (AXError, Target?) {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(root, kAXFocusedUIElementAttribute as CFString, &value)
    guard status == .success, let value,
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return (status, nil) }
    let element = value as! AXUIElement
    var pid: pid_t = 0
    guard AXUIElementGetPid(element, &pid) == .success, pid > 0 else { return (status, nil) }
    return (status, Target(element: element, pid: pid))
}

func resolveFocusedTarget(
    foreground: () -> ForegroundApplication?,
    systemFocus: () -> (AXError, Target?),
    appFocus: (pid_t) -> Target?
) -> Target? {
    // Take the foreground snapshot before either AX lookup. If the system-wide
    // lookup did not expose a value, ask only that same app for its focused element.
    let before = foreground()
    let (status, systemTarget) = systemFocus()
    if status == .success { return systemTarget }
    guard status == .noValue || status == .attributeUnsupported,
          let before, before.pid > 0, before.bundleIdentifier != "dev.crossrecorder.app",
          var candidate = appFocus(before.pid), candidate.pid == before.pid,
          let after = foreground(), after.pid == before.pid,
          after.bundleIdentifier == before.bundleIdentifier else { return nil }
    candidate.requiresFrontmost = true
    return candidate
}

func focusedTarget() -> Target? {
    resolveFocusedTarget(
        foreground: foregroundApplication,
        systemFocus: { readFocus(AXUIElementCreateSystemWide()) },
        appFocus: { readFocus(AXUIElementCreateApplication($0)).1 }
    )
}

func reportsEnabledField(role: String, status: AXError, enabled: Bool?) -> Bool {
    if status == .success { return enabled == true }
    // Standard AppKit NSTextView reports AXTextArea but can omit AXEnabled.
    // An explicit disabled state, missing value for a supported attribute, or
    // an AX transport error must still stop. The remaining check for writable
    // AXSelectedText distinguishes editable and read-only text areas.
    return role == kAXTextAreaRole && status == .attributeUnsupported && enabled == nil
}

func eligibilityFailure(_ target: Target) -> TargetFailure? {
    let element = target.element
    guard let role = attribute(element, kAXRoleAttribute) as? String,
          role == kAXTextFieldRole || role == kAXTextAreaRole else { return .role }
    var enabled: CFTypeRef?
    let enabledStatus = AXUIElementCopyAttributeValue(element, kAXEnabledAttribute as CFString, &enabled)
    guard reportsEnabledField(role: role, status: enabledStatus, enabled: enabled as? Bool) else { return .enabled }
    guard attribute(element, kAXFocusedAttribute) as? Bool == true else { return .focused }
    guard attribute(element, kAXSubroleAttribute) as? String != "AXSecureTextField",
          attribute(element, "AXProtectedContent") as? Bool != true else { return .protectedField }
    var writable = DarwinBoolean(false)
    guard AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString,
                                         &writable) == .success, writable.boolValue else { return .writeAccess }
    return nil
}

#if !DICTATION_TARGET_TEST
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
guard let target = focusedTarget() else { print("unsupported-focus"); exit(0) }
if let reason = eligibilityFailure(target) { print(reason.rawValue); exit(0) }
guard let caret = emptyCaret(target.element) else { print("unsupported-caret"); exit(0) }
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
if let reason = eligibilityFailure(current) { print(reason.rawValue); exit(0) }

guard let position = emptyCaret(target.element) else { print("unsupported-caret"); exit(0) }
guard position == caret,
      !target.requiresFrontmost || foregroundApplication()?.pid == target.pid
else { print("focus-changed"); exit(0) }

// AXSelectedText replaces the selection directly, with no synthetic keystrokes.
switch AXUIElementSetAttributeValue(target.element, kAXSelectedTextAttribute as CFString,
                                   text as CFString) {
case .success: print("inserted")
case .apiDisabled: print("permission")
case .attributeUnsupported, .notImplemented: print("unsupported-write")
default: print("failed")
}
#endif
