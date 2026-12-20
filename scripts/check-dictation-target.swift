#if DICTATION_TARGET_TEST
import AppKit

func expect(_ result: @autoclosure () -> Bool, _ message: String) {
    if !result() { fatalError(message) }
}

expect(reportsEnabledField(role: kAXTextAreaRole, status: .attributeUnsupported, enabled: nil),
       "An AppKit text area may omit AXEnabled")
expect(!reportsEnabledField(role: kAXTextFieldRole, status: .attributeUnsupported, enabled: nil),
       "Do not relax the enabled check for AXTextField")
for role in [kAXTextAreaRole, kAXTextFieldRole] {
    expect(reportsEnabledField(role: role, status: .success, enabled: true), "Accept explicitly enabled")
    expect(!reportsEnabledField(role: role, status: .success, enabled: false), "Reject explicitly disabled")
    expect(!reportsEnabledField(role: role, status: .success, enabled: nil), "Reject missing value on success")
    for status: AXError in [.noValue, .cannotComplete, .invalidUIElement, .apiDisabled] {
        expect(!reportsEnabledField(role: role, status: status, enabled: nil), "Reject AX error \(status.rawValue)")
    }
}
expect(!reportsEnabledField(role: kAXTextAreaRole, status: .attributeUnsupported, enabled: false),
       "Reject a disabled value even if the attribute return is inconsistent")

// Drive the production resolver without inspecting any live UI or sleeping.
let front = ForegroundApplication(pid: 1234, bundleIdentifier: "test.editor")
let other = ForegroundApplication(pid: 4321, bundleIdentifier: "test.other")
let own = ForegroundApplication(pid: 1234, bundleIdentifier: "dev.crossrecorder.app")
let field = Target(element: AXUIElementCreateApplication(front.pid), pid: front.pid)
let webArea = Target(element: AXUIElementCreateSystemWide(), pid: front.pid)
let renderer = Target(element: AXUIElementCreateApplication(other.pid), pid: other.pid)

typealias FocusRead = (AXError, Target?)
final class FocusProbe {
    var current = front
    var system: [FocusRead] = []
    var local: [FocusRead] = []
    var electron = true
    var enableStatus: AXError = .success
    var enables = 0
    var waits = 0
    var afterSystem: () -> Void = {}
    var afterLocal: () -> Void = {}
    var afterWait: () -> Void = {}

    func resolve(_ app: ForegroundApplication = front, binding: Bool = true) -> Target? {
        resolveFocusedTarget(
            in: app, binding: binding, foreground: { self.current },
            systemFocus: {
                defer { self.afterSystem() }
                return self.system.removeFirst()
            },
            appFocus: { pid in
                expect(pid == app.pid, "Ask only the original foreground app")
                defer { self.afterLocal() }
                return self.local.removeFirst()
            },
            webContainer: { CFEqual($0.element, webArea.element) },
            electron: { $0 == front && self.electron },
            enable: { pid in
                expect(pid == front.pid && self.current == front, "Enable only the original foreground app")
                self.enables += 1
                return self.enableStatus
            },
            wait: {
                self.waits += 1
                self.afterWait()
            }
        )
    }
}

for missing: FocusRead in [(.noValue, nil), (.attributeUnsupported, nil), (.success, webArea)] {
    let probe = FocusProbe()
    probe.system = [missing, missing, (.success, field)]
    probe.local = [missing, missing]
    expect(probe.resolve()?.pid == front.pid && probe.enables == 1 && probe.waits == 2,
           "Allow Electron to publish focus asynchronously after one enable")

    let local = FocusProbe()
    local.system = [missing]
    local.local = [(.success, field)]
    expect(local.resolve()?.pid == front.pid && local.enables == 0, "Keep an existing app field")

    let insertion = FocusProbe()
    insertion.system = [missing]
    insertion.local = [missing]
    expect(insertion.resolve(binding: false) == nil && insertion.enables == 0, "Never enable at insertion")

    let native = FocusProbe()
    native.electron = false
    native.system = [missing]
    native.local = [missing]
    _ = native.resolve()
    expect(native.enables == 0 && native.waits == 0, "Never enable other apps")
}
for status: AXError in [.success, .apiDisabled, .cannotComplete, .invalidUIElement, .failure] {
    let global = FocusProbe()
    global.system = [(status, nil)]
    expect(global.resolve() == nil && global.enables == 0, "Stop on malformed or failed system lookup")
    let local = FocusProbe()
    local.system = [(.noValue, nil)]
    local.local = [(status, nil)]
    expect(local.resolve() == nil && local.enables == 0, "Stop on malformed or failed app lookup")
}
let existing = FocusProbe()
existing.system = [(.success, field), (.success, field)]
expect(existing.resolve()?.pid == front.pid && existing.resolve(binding: false)?.pid == front.pid &&
       existing.enables == 0, "Keep every known field, including secure fields, for eligibility checks")
let practice = FocusProbe()
practice.current = own
practice.system = [(.success, field), (.noValue, nil)]
expect(practice.resolve(own)?.pid == own.pid && practice.resolve(own) == nil,
       "Allow recorder practice only through system focus")
let browser = FocusProbe()
browser.system = [(.success, renderer), (.success, renderer), (.noValue, nil)]
browser.local = [(.success, renderer), (.success, field), (.success, renderer)]
expect(browser.resolve()?.pid == renderer.pid, "Allow a renderer confirmed in both scopes")
expect(browser.resolve() == nil && browser.resolve() == nil, "Reject unconfirmed foreign fields")
let recoveredLocal = FocusProbe()
recoveredLocal.system = [(.noValue, nil), (.noValue, nil)]
recoveredLocal.local = [(.success, webArea), (.success, field)]
expect(recoveredLocal.resolve()?.pid == front.pid && recoveredLocal.enables == 1,
       "Recover an app field when system focus stays absent")
let retryError = FocusProbe()
retryError.system = [(.noValue, nil), (.cannotComplete, nil)]
retryError.local = [(.noValue, nil)]
expect(retryError.resolve() == nil && retryError.waits == 1, "Stop on an error during recovery")
let failed = FocusProbe()
failed.system = [(.noValue, nil)]
failed.local = [(.noValue, nil)]
failed.enableStatus = .apiDisabled
expect(failed.resolve() == nil && failed.enables == 1 && failed.waits == 0, "Stop if enable fails")
let exhausted = FocusProbe()
exhausted.system = Array(repeating: (.noValue, nil), count: 4)
exhausted.local = exhausted.system
expect(exhausted.resolve() == nil && exhausted.enables == 1 && exhausted.waits == 3, "Bound retries")
let switched = FocusProbe()
switched.system = [(.success, field)]
switched.afterSystem = { switched.current = other }
expect(switched.resolve() == nil, "Reject a switch during system focus")
expect(switched.resolve(binding: false) == nil, "Reject a switch before insertion")
let changed = FocusProbe()
changed.system = [(.noValue, nil)]
changed.local = [(.success, field)]
changed.afterLocal = { changed.current = other }
expect(changed.resolve() == nil, "Reject a switch during app lookup")
let interrupted = FocusProbe()
interrupted.system = [(.noValue, nil)]
interrupted.local = [(.noValue, nil)]
interrupted.afterWait = { interrupted.current = other }
expect(interrupted.resolve() == nil && interrupted.enables == 1, "Never follow focus into another app")

expect(writeMethod(status: .success, writable: true, explicitlyEnabled: true,
                   sameProcess: true, electron: true) == .selectedText, "Direct writes always take priority")
expect(writeMethod(status: .success, writable: false, explicitlyEnabled: true,
                   sameProcess: true, electron: true) == .paste, "Electron reports a non-settable field")
for status: AXError in [.attributeUnsupported, .cannotComplete, .noValue, .apiDisabled, .failure] {
    expect(writeMethod(status: status, writable: false, explicitlyEnabled: true,
                       sameProcess: true, electron: true) == nil, "AX errors never enable paste")
}
for missing in 0..<3 {
    expect(writeMethod(status: .success, writable: false, explicitlyEnabled: missing != 0,
                       sameProcess: missing != 1, electron: missing != 2) == nil,
           "Require enabled, same-process Electron field")
}
for title in ["Paste", "ペースト", "貼り付け"] {
    expect(isPasteCommand(title: title, key: "v", modifiers: 0, enabled: true), "Localized Paste")
}
for modifiers: Int? in [1, 2, 4, 8, nil] {
    expect(!isPasteCommand(title: "Paste", key: "V", modifiers: modifiers, enabled: true),
           "Reject modified shortcuts and missing modifiers")
}
expect(!isPasteCommand(title: "Run", key: "V", modifiers: 0, enabled: true), "Reject custom Command-V")
expect(!isPasteCommand(title: "Paste", key: "X", modifiers: 0, enabled: true), "Reject other keys")
expect(!isPasteCommand(title: "Paste", key: "V", modifiers: 0, enabled: false), "Reject disabled Paste")

func checkPaste(_ positions: [Int?], clipboard: [Bool], action: AXError = .success,
                presses: Int, success: Bool) {
    var reads = positions
    var checks = clipboard
    var attempts = 0
    let result = pasteOnce("a🌊", at: 10, prepare: { 42 }, owns: { count in
        count == 42 && checks.removeFirst()
    }, position: { reads.removeFirst() }, press: {
        attempts += 1
        return action
    }, wait: {})
    expect(result == success && attempts == presses, "Only confirm one exact UTF-16 caret advance")
}
checkPaste([10, 10, 13], clipboard: [true, true, true], presses: 1, success: true)
checkPaste([nil], clipboard: [], presses: 0, success: false)
checkPaste([11], clipboard: [], presses: 0, success: false)
checkPaste([10], clipboard: [false], presses: 0, success: false)
checkPaste([10], clipboard: [true], action: .cannotComplete, presses: 1, success: false)
checkPaste([10, 13], clipboard: [true, false], presses: 1, success: false)
checkPaste([10, nil], clipboard: [true], presses: 1, success: false)
checkPaste([10, 12], clipboard: [true, true], presses: 1, success: false)
checkPaste(Array(repeating: 10, count: 9), clipboard: Array(repeating: true, count: 9),
           presses: 1, success: false)

// An in-process AppKit control needs no windows, focus, or Accessibility grant.
// Writable selected text is the positive capability signal, not AXEnabled.
let editor = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 80))
let selector = NSSelectorFromString("setAccessibilitySelectedText:")
editor.isEditable = true
expect(editor.isAccessibilitySelectorAllowed(selector), "Editable AppKit text view must permit selected text writes")
editor.isEditable = false
expect(!editor.isAccessibilitySelectorAllowed(selector), "Read-only AppKit text view must reject selected text writes")
print("macOS dictation target eligibility checks passed")
#endif
