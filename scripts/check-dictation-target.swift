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
