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
    var elapsed: TimeInterval = 0
    var active = false
    var preparedPID: pid_t?
    var failure: FocusFailure?
    var window: AXUIElement? = AXUIElementCreateApplication(5678)
    lazy var parent: AXUIElement? = self.window
    var direct: CFTypeRef?
    var nested: CFTypeRef?
    var focused: CFTypeRef? = kCFBooleanTrue
    var role = kAXTextAreaRole
    var windowError: FocusFailure?
    var afterWindow: () -> Void = {}

    func prepare(trusted: Bool = true) -> pid_t? {
        prepareAccessibility(trusted: trusted, foreground: { self.current },
                             electron: { _ in self.electron }, active: { _ in self.active },
                             enable: { _ in self.enables += 1; return self.enableStatus })
    }
    var afterSystem: () -> Void = {}
    var afterLocal: () -> Void = {}
    var afterWait: () -> Void = {}

    func resolve(_ app: ForegroundApplication = front, binding: Bool = true) -> Target? {
        let result = resolveFocusedTarget(
            in: app, binding: binding, preparedPID: preparedPID, foreground: { self.current },
            systemFocus: {
                defer { self.afterSystem() }
                return self.system.removeFirst()
            },
            appFocus: { pid in
                expect(pid == app.pid, "Ask only the original foreground app")
                defer { self.afterLocal() }
                return self.local.removeFirst()
            },
            window: WindowFocus(read: { node, key in
                switch key {
                case kAXFocusedWindowAttribute: return self.window
                case kAXWindowAttribute: return self.parent
                case kAXFocusedUIElementAttribute:
                    if let error = self.windowError { throw error }
                    defer { self.afterWindow() }
                    return CFEqual(node, webArea.element) ? self.nested : self.direct
                case kAXFocusedAttribute: return self.focused
                case kAXRoleAttribute: return self.role as CFString
                default: fatalError("Unexpected window attribute")
                }
            }, owned: { item, pid in pid == front.pid && !CFEqual(item, renderer.element) }),
            webContainer: { CFEqual($0.element, webArea.element) },
            electron: { $0 == front && self.electron },
            active: { _ in self.active },
            enable: { app in
                expect(app == front && self.current == front, "Enable only the original foreground app")
                self.enables += 1
                return self.enableStatus
            },
            wait: { seconds in
                self.elapsed += seconds
                self.waits += 1
                self.afterWait()
            }
        )
        switch result {
        case .success(let target): failure = nil; return target
        case .failure(let reason): failure = reason; return nil
        }
    }
}

let prep = FocusProbe()
expect(prep.prepare(trusted: false) == nil, "Require Accessibility permission before preparation")
prep.electron = false
expect(prep.prepare() == nil, "Do not prepare a native app")
prep.electron = true
prep.current = own
expect(prep.prepare() == nil, "Do not prepare the recorder")
prep.current = front
prep.active = true
expect(prep.prepare() == nil && prep.enables == 0, "Skip already active accessibility")
prep.active = false
prep.preparedPID = prep.prepare()
expect(prep.preparedPID == front.pid && prep.enables == 1, "Report only a successful request")
prep.system = Array(repeating: (.noValue, nil), count: 19)
prep.system.append((.success, field))
prep.local = Array(repeating: (.noValue, nil), count: 19)
expect(prep.resolve()?.pid == front.pid && prep.enables == 1 && prep.elapsed > 2,
       "Allow a prepared request to finish without resetting Electron's debounce")
prep.enableStatus = .failure
expect(prep.prepare() == nil, "Never report a failed request as prepared")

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
for status: AXError in [.success, .apiDisabled, .invalidUIElement, .failure] {
    let global = FocusProbe()
    global.system = [(status, nil)]
    expect(global.resolve() == nil && global.enables == 0 && global.failure == FocusFailure(status),
           "Stop on malformed or failed system lookup")
    let local = FocusProbe()
    local.system = [(.noValue, nil)]
    local.local = [(status, nil)]
    expect(local.resolve() == nil && local.enables == 0, "Stop on malformed or failed app lookup")
}
let contradictory = FocusProbe()
contradictory.system = [(.cannotComplete, field)]
expect(contradictory.resolve() == nil && contradictory.failure == .unavailable && contradictory.waits == 0,
       "Do not retry a malformed reply containing both a field and an error")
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
retryError.system = [(.noValue, nil), (.cannotComplete, nil), (.noValue, nil), (.success, field)]
retryError.local = [(.noValue, nil), (.cannotComplete, nil)]
expect(retryError.resolve()?.pid == front.pid && retryError.waits == 3 && retryError.enables == 1,
       "Restart both focus reads after a transient error")
let transient = FocusProbe()
transient.system = [(.cannotComplete, nil), (.success, field)]
expect(transient.resolve()?.pid == front.pid && transient.waits == 1 && transient.enables == 0,
       "Recover a transient system error in the same window")
let moved = FocusProbe()
moved.system = [(.cannotComplete, nil), (.success, field)]
moved.afterWait = { moved.window = AXUIElementCreateApplication(6789) }
expect(moved.resolve() == nil && moved.failure == .changed && moved.system.count == 1,
       "Do not follow focus to another window after a busy first read")
let unknownWindow = FocusProbe()
unknownWindow.system = [(.noValue, nil)]
unknownWindow.local = [(.cannotComplete, nil)]
unknownWindow.window = nil
expect(unknownWindow.resolve() == nil && unknownWindow.failure == .unavailable && unknownWindow.waits == 0,
       "A transient app error needs a known window before retrying")
let transientBeforeEnable = FocusProbe()
transientBeforeEnable.system = [(.cannotComplete, nil), (.noValue, nil), (.success, field)]
transientBeforeEnable.local = [(.noValue, nil)]
expect(transientBeforeEnable.resolve()?.pid == front.pid && transientBeforeEnable.enables == 1,
       "Pinning a window must not suppress the Electron request")
let busy = FocusProbe()
busy.system = Array(repeating: (.cannotComplete, nil), count: 5)
expect(busy.resolve() == nil && busy.failure == .busy && busy.waits == 3 && busy.enables == 0,
       "Bound transient errors separately from Electron startup")
expect(busy.resolve(binding: false) == nil && busy.waits == 3, "Never retry during insertion")
let failed = FocusProbe()
failed.system = [(.noValue, nil), (.noValue, nil)]
failed.local = failed.system
failed.enableStatus = .apiDisabled
expect(failed.resolve() == nil && failed.failure == .permission && failed.waits == 0, "Report revoked permission")
failed.enableStatus = .failure
expect(failed.resolve() == nil && failed.failure == .access && failed.waits == 0, "Stop if enable fails")
let exhausted = FocusProbe()
exhausted.preparedPID = other.pid
exhausted.system = Array(repeating: (.noValue, nil), count: 22)
exhausted.local = exhausted.system
expect(exhausted.resolve() == nil && exhausted.failure == .missing && exhausted.enables == 1 &&
       exhausted.elapsed > 2 && exhausted.elapsed < 2.4, "Bound retries and ignore preparation for another PID")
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

let windowSwitch = FocusProbe()
windowSwitch.system = [(.noValue, nil)]
windowSwitch.local = windowSwitch.system
windowSwitch.afterWait = { windowSwitch.window = AXUIElementCreateApplication(6789) }
expect(windowSwitch.resolve() == nil && windowSwitch.failure == .changed, "Stop on a window switch during warmup")

func windowProbe(_ container: Target? = nil) -> FocusProbe {
    let probe = FocusProbe()
    probe.active = true
    probe.system = [(container == nil ? .noValue : .success, container)]
    probe.local = probe.system
    probe.direct = field.element
    return probe
}
let published = windowProbe()
published.direct = nil
published.system = [(.noValue, nil), (.noValue, nil), (.success, field)]
published.local = [(.noValue, nil), (.noValue, nil)]
expect(published.resolve()?.pid == front.pid && published.enables == 0 && published.elapsed == 0.05,
       "Allow a brief delay for an already active app to publish its field")
let direct = windowProbe()
expect(direct.resolve()?.pid == front.pid && direct.waits == 0 && direct.enables == 0,
       "Use explicit window focus without delaying an active app")
let nested = windowProbe(webArea)
nested.direct = webArea.element
nested.nested = field.element
expect(nested.resolve(binding: false)?.pid == front.pid && nested.waits == 0,
       "Revalidate explicit web area focus during insertion")
let conflict = windowProbe(webArea)
conflict.nested = AXUIElementCreateApplication(6789)
expect(conflict.resolve() == nil && conflict.failure == .changed, "Reject conflicting window and web focus")
let foreignWindow = windowProbe()
foreignWindow.window = renderer.element
expect(foreignWindow.resolve() == nil && foreignWindow.failure == .changed, "Reject a foreign window")
let foreignField = windowProbe()
foreignField.direct = renderer.element
expect(foreignField.resolve() == nil && foreignField.failure == .changed, "Reject a foreign field")
let wrongParent = windowProbe()
wrongParent.parent = AXUIElementCreateApplication(6789)
expect(wrongParent.resolve() == nil && wrongParent.failure == .changed, "Require the field's own AXWindow")
let stale = windowProbe()
stale.focused = kCFBooleanFalse
expect(stale.resolve() == nil && stale.failure == .changed, "Reject a field that lost focus")
let malformed = windowProbe()
malformed.direct = kCFBooleanTrue
expect(malformed.resolve() == nil && malformed.failure == .unavailable, "Require an AX element")
let invalidRole = windowProbe()
invalidRole.role = kAXButtonRole
expect(invalidRole.resolve() == nil, "Never follow a button to another field")
let denied = windowProbe()
denied.windowError = .permission
expect(denied.resolve() == nil && denied.failure == .permission, "Preserve window errors")
let changedDuringLookup = windowProbe()
changedDuringLookup.afterWindow = { changedDuringLookup.current = other }
expect(changedDuringLookup.resolve() == nil && changedDuringLookup.failure == .changed,
       "Recheck the foreground after window lookup")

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
