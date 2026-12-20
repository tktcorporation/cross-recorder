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

// Exercise the same fallback decision without inspecting a real app or UI.
let foreground = ForegroundApplication(pid: 1234, bundleIdentifier: "test.editor")
let other = ForegroundApplication(pid: 4321, bundleIdentifier: "test.other")
let own = ForegroundApplication(pid: 1234, bundleIdentifier: "dev.crossrecorder.app")
let editorTarget = Target(element: AXUIElementCreateApplication(foreground.pid), pid: foreground.pid)
let otherTarget = Target(element: AXUIElementCreateApplication(other.pid), pid: other.pid)
for status: AXError in [.noValue, .attributeUnsupported] {
    let found = resolveFocusedTarget(foreground: { foreground }, systemFocus: { (status, nil) }, appFocus: { pid in
        expect(pid == foreground.pid, "Ask only the original foreground app")
        return editorTarget
    })
    expect(found?.pid == foreground.pid && found?.requiresFrontmost == true, "Resolve missing global focus")
}
expect(resolveFocusedTarget(foreground: { foreground }, systemFocus: { (.success, editorTarget) }, appFocus: { _ in
    fatalError("Do not try application focus if the global lookup succeeded")
})?.requiresFrontmost == false, "Retain the usual lookup when available")
for status: AXError in [.success, .apiDisabled, .cannotComplete, .invalidUIElement, .failure] {
    expect(resolveFocusedTarget(foreground: { foreground }, systemFocus: { (status, nil) }, appFocus: { _ in
        fatalError("Do not retry a bad result or transport/permission error in another scope")
    }) == nil, "Only absent global focus allows fallback")
}
expect(resolveFocusedTarget(foreground: { own }, systemFocus: { (.noValue, nil) }, appFocus: { _ in
    fatalError("Do not pick a Cross Recorder field after the app comes to the foreground")
}) == nil, "Never fall back to our own app")
expect(resolveFocusedTarget(foreground: { foreground }, systemFocus: { (.noValue, nil) },
                            appFocus: { _ in otherTarget }) == nil, "Refuse fields owned by a different process")
var frontReads = 0
expect(resolveFocusedTarget(foreground: {
    frontReads += 1
    return frontReads == 1 ? foreground : other
}, systemFocus: { (.noValue, nil) }, appFocus: { _ in editorTarget }) == nil,
       "Refuse a foreground switch while resolving app focus")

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
