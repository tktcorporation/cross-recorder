import AppKit
import ApplicationServices
import Foundation

// Keep the same AX object from the recognition-end snapshot through insertion.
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

enum TargetFailure: String, Error {
    case role = "unsupported-role"
    case enabled = "unsupported-enabled"
    case focused = "unsupported-focused"
    case protectedField = "unsupported-protected"
    case writeAccess = "unsupported-write-access"
}

struct ForegroundApplication: Equatable {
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

func isElectron(_ app: ForegroundApplication) -> Bool {
    guard let running = NSRunningApplication(processIdentifier: app.pid),
          running.bundleIdentifier == app.bundleIdentifier,
          let bundle = running.bundleURL else { return false }
    let framework = bundle.appendingPathComponent("Contents/Frameworks/Electron Framework.framework/Electron Framework")
    return FileManager.default.isExecutableFile(atPath: framework.path)
}

func enableManualAccessibility(_ pid: pid_t) -> AXError {
    // https://www.electronjs.org/docs/latest/tutorial/accessibility
    AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid),
                                 "AXManualAccessibility" as CFString, kCFBooleanTrue)
}

// A web area can itself be an editor. Only look beyond a plain container.
func isWebContainer(_ target: Target) -> Bool {
    let element = target.element
    guard attribute(element, kAXRoleAttribute) as? String == "AXWebArea" else { return false }
    for key in ["AXEditable", "AXProtectedContent"] {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, key as CFString, &value) {
        case .success:
            guard value as? Bool == false else { return false }
        case .attributeUnsupported: break
        default: return false
        }
    }
    var writable = DarwinBoolean(false)
    let status = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &writable)
    return status == .attributeUnsupported || (status == .success && !writable.boolValue)
}

func resolveFocusedTarget(
    in app: ForegroundApplication,
    binding: Bool,
    foreground: () -> ForegroundApplication?,
    systemFocus: () -> (AXError, Target?),
    appFocus: (pid_t) -> (AXError, Target?),
    webContainer: (Target) -> Bool,
    electron: (ForegroundApplication) -> Bool,
    enable: (pid_t) -> AXError,
    wait: () -> Void
) -> Target? {
    guard app.pid > 0 else { return nil }
    let recorder = app.bundleIdentifier == "dev.crossrecorder.app"
    let retries = 3
    for attempt in 0...retries {
        guard foreground() == app else { return nil }
        let (status, system) = systemFocus()
        guard foreground() == app else { return nil }
        if status == .success {
            guard let system else { return nil }
            if system.pid != app.pid {
                // A browser renderer may own the field. Require both scopes to
                // identify that exact element before accepting another PID.
                let (localStatus, local) = appFocus(app.pid)
                guard localStatus == .success, let local, local.pid == system.pid,
                      CFEqual(local.element, system.element), foreground() == app else { return nil }
                return system
            }
            // Never search past a control, including a disabled or secure field.
            guard !recorder, webContainer(system), electron(app) else { return system }
        } else if status != .noValue && status != .attributeUnsupported {
            return nil
        }

        guard !recorder, foreground() == app else { return nil }
        let (localStatus, local) = appFocus(app.pid)
        guard foreground() == app else { return nil }
        if localStatus == .success {
            guard let local, local.pid == app.pid else { return nil }
            if !webContainer(local) || !electron(app) { return local }
        } else if localStatus != .noValue && localStatus != .attributeUnsupported {
            return nil
        }

        // Only missing focus or an unexpanded web area in both scopes reaches
        // this point. Leave time for startup and eligibility during the focus snapshot.
        guard binding, attempt < retries else { return nil }
        if attempt == 0 {
            guard electron(app), foreground() == app, enable(app.pid) == .success else { return nil }
        }
        wait()
    }
    return nil
}

func focusedTarget(in app: ForegroundApplication, binding: Bool) -> Target? {
    resolveFocusedTarget(
        in: app, binding: binding, foreground: foregroundApplication,
        systemFocus: { readFocus(AXUIElementCreateSystemWide()) },
        appFocus: { readFocus(AXUIElementCreateApplication($0)) },
        webContainer: isWebContainer,
        electron: isElectron, enable: enableManualAccessibility,
        wait: { Thread.sleep(forTimeInterval: 0.025) }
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

enum WriteMethod: Equatable {
    case selectedText
    case paste
}

func writeMethod(status: AXError, writable: Bool, explicitlyEnabled: Bool,
                 sameProcess: Bool, electron: @autoclosure () -> Bool) -> WriteMethod? {
    guard status == .success else { return nil }
    if writable { return .selectedText }
    guard explicitlyEnabled, sameProcess, electron() else { return nil }
    return .paste
}

// Optional attributes may be absent. Transport errors and malformed replies
// must not be interpreted as evidence that a field is safe.
func permitsPaste(_ element: AXUIElement) -> Bool {
    for key in [kAXSubroleAttribute, "AXProtectedContent", "AXEditable"] {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, key as CFString, &value) {
        case .attributeUnsupported: continue
        case .success:
            if key == kAXSubroleAttribute {
                guard let subrole = value as? String, subrole != "AXSecureTextField" else { return false }
            } else if value as? Bool != (key == "AXEditable") { return false }
        default: return false
        }
    }
    return true
}

func eligibility(_ target: Target, in app: ForegroundApplication) -> Result<WriteMethod, TargetFailure> {
    let element = target.element
    guard let role = attribute(element, kAXRoleAttribute) as? String,
          role == kAXTextFieldRole || role == kAXTextAreaRole else { return .failure(.role) }
    var enabled: CFTypeRef?
    let enabledStatus = AXUIElementCopyAttributeValue(element, kAXEnabledAttribute as CFString, &enabled)
    guard reportsEnabledField(role: role, status: enabledStatus, enabled: enabled as? Bool) else {
        return .failure(.enabled)
    }
    guard attribute(element, kAXFocusedAttribute) as? Bool == true else { return .failure(.focused) }
    guard attribute(element, kAXSubroleAttribute) as? String != "AXSecureTextField",
          attribute(element, "AXProtectedContent") as? Bool != true else { return .failure(.protectedField) }
    var writable = DarwinBoolean(false)
    let status = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &writable)
    guard let method = writeMethod(status: status, writable: writable.boolValue,
                                   explicitlyEnabled: enabledStatus == .success,
                                   sameProcess: target.pid == app.pid, electron: isElectron(app)) else {
        return .failure(.writeAccess)
    }
    if method == .paste && !permitsPaste(element) { return .failure(.writeAccess) }
    return .success(method)
}

func belongsTo(_ element: AXUIElement, _ pid: pid_t) -> Bool {
    var owner: pid_t = 0
    return AXUIElementGetPid(element, &owner) == .success && owner == pid
}

func menuChildren(_ element: AXUIElement, limit: Int) -> [AXUIElement]? {
    var count = 0
    guard AXUIElementGetAttributeValueCount(element, kAXChildrenAttribute as CFString, &count) == .success,
          count > 0, count <= limit,
          let items = attribute(element, kAXChildrenAttribute) as? [AXUIElement],
          items.count == count else { return nil }
    return items
}

func isPasteTitle(_ title: String?) -> Bool {
    guard let title else { return false }
    return ["Paste", "ペースト", "貼り付け"].contains(title)
}

func isPasteCommand(title: String?, key: String?, modifiers: Int?, enabled: Bool?) -> Bool {
    // AXMenuItemCmdModifiers encodes Command implicitly. Any nonzero bit
    // adds another modifier or removes Command.
    guard isPasteTitle(title) else { return false }
    return enabled == true && (key == "V" || key == "v") && modifiers == 0
}

func validPasteItem(_ item: AXUIElement, in app: ForegroundApplication) -> Bool {
    belongsTo(item, app.pid) && attribute(item, kAXRoleAttribute) as? String == kAXMenuItemRole &&
        isPasteCommand(title: attribute(item, kAXTitleAttribute) as? String,
                       key: attribute(item, kAXMenuItemCmdCharAttribute) as? String,
                       modifiers: attribute(item, kAXMenuItemCmdModifiersAttribute) as? Int,
                       enabled: attribute(item, kAXEnabledAttribute) as? Bool)
}

func pasteItem(_ app: ForegroundApplication) -> AXUIElement? {
    guard let barValue = attribute(AXUIElementCreateApplication(app.pid), kAXMenuBarAttribute),
          CFGetTypeID(barValue) == AXUIElementGetTypeID() else { return nil }
    let bar = barValue as! AXUIElement
    guard belongsTo(bar, app.pid), let entries = menuChildren(bar, limit: 32) else { return nil }
    let edit = entries.filter {
        let title = attribute($0, kAXTitleAttribute) as? String
        return title == "Edit" || title == "編集"
    }
    guard edit.count == 1, belongsTo(edit[0], app.pid),
          let menus = menuChildren(edit[0], limit: 1), belongsTo(menus[0], app.pid),
          attribute(menus[0], kAXRoleAttribute) as? String == kAXMenuRole,
          let items = menuChildren(menus[0], limit: 96) else { return nil }
    let matches = items.filter { isPasteTitle(attribute($0, kAXTitleAttribute) as? String) }
    guard matches.count == 1, validPasteItem(matches[0], in: app) else { return nil }
    return matches[0]
}

// There is no retry after AXPress. A delayed or ambiguous result is reported
// as failed so the user can check the field before pasting manually.
func pasteOnce(_ text: String, at caret: Int, prepare: () -> Int?, owns: (Int) -> Bool,
               position: () -> Int?, press: () -> AXError, wait: () -> Void) -> Bool {
    let (expected, overflow) = caret.addingReportingOverflow(text.utf16.count)
    guard !overflow, expected > caret, let count = prepare(),
          position() == caret, owns(count), press() == .success else { return false }
    for _ in 0..<8 {
        wait()
        guard let current = position(), owns(count) else { return false }
        if current == expected { return true }
        if current != caret { return false }
    }
    return false
}

func paste(_ text: String, at caret: Int, target: Target, in app: ForegroundApplication) -> String {
    func position() -> Int? {
        guard AXIsProcessTrusted(), let current = focusedTarget(in: app, binding: false),
              current.pid == target.pid, CFEqual(current.element, target.element),
              case .success(.paste) = eligibility(current, in: app),
              let location = emptyCaret(current.element), foregroundApplication() == app else { return nil }
        return location
    }
    guard let item = pasteItem(app) else { return "unsupported-write" }
    guard position() == caret else { return "focus-changed" }
    var attempted = false
    let board = NSPasteboard.general
    let confirmed = pasteOnce(text, at: caret, prepare: {
        let count = board.declareTypes([.string], owner: nil)
        guard board.changeCount == count, board.setString(text, forType: .string),
              validPasteItem(item, in: app) else { return nil }
        return count
    }, owns: { count in
        board.changeCount == count && board.string(forType: .string)?.utf8.elementsEqual(text.utf8) == true
            && board.changeCount == count
    }, position: position, press: {
        guard foregroundApplication() == app else { return .failure }
        attempted = true
        return AXUIElementPerformAction(item, kAXPressAction as CFString)
    }, wait: { Thread.sleep(forTimeInterval: 0.025) })
    if confirmed { return "inserted" }
    return attempted ? "failed" : "unsupported-write"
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
guard let originalApp = foregroundApplication(),
      let target = focusedTarget(in: originalApp, binding: true) else { print("unsupported-focus"); exit(0) }
let method: WriteMethod
switch eligibility(target, in: originalApp) {
case .success(let choice): method = choice
case .failure(let reason): print(reason.rawValue); exit(0)
}
guard let caret = emptyCaret(target.element) else { print("unsupported-caret"); exit(0) }
guard foregroundApplication() == originalApp else { print("focus-changed"); exit(0) }
// FileHandle writes directly to the pipe without buffered stdio.
FileHandle.standardOutput.write(Data("ready\n".utf8))
let input = FileHandle.standardInput.readDataToEndOfFile()
if input.isEmpty { exit(0) }
guard AXIsProcessTrusted() else { print("permission"); exit(0) }
guard let text = String(data: input, encoding: .utf8),
      text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
else { print("failed"); exit(0) }
guard let current = focusedTarget(in: originalApp, binding: false), current.pid == target.pid,
      CFEqual(current.element, target.element) else { print("focus-changed"); exit(0) }
switch eligibility(current, in: originalApp) {
case .success(let choice) where choice == method: break
case .success: print("unsupported-write-access"); exit(0)
case .failure(let reason): print(reason.rawValue); exit(0)
}

guard let position = emptyCaret(target.element) else { print("unsupported-caret"); exit(0) }
guard position == caret,
      foregroundApplication() == originalApp
else { print("focus-changed"); exit(0) }

if method == .paste {
    print(paste(text, at: caret, target: target, in: originalApp))
    exit(0)
}

// AXSelectedText replaces the selection directly, with no synthetic keystrokes.
switch AXUIElementSetAttributeValue(target.element, kAXSelectedTextAttribute as CFString,
                                   text as CFString) {
case .success: print("inserted")
case .apiDisabled: print("permission")
case .attributeUnsupported, .notImplemented: print("unsupported-write")
default: print("failed")
}
#endif
