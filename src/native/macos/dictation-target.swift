import AppKit
import ApplicationServices
import Foundation

// Keep the same AX object from the recognition-end snapshot through insertion.
struct Target {
    let element: AXUIElement
    let pid: pid_t

    func matches(_ other: Target) -> Bool {
        pid == other.pid && CFEqual(element, other.element)
    }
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
    return focusResult(status, value: value) { element in
        var pid: pid_t = 0
        let ownerStatus = AXUIElementGetPid(element, &pid)
        return (ownerStatus, pid)
    }
}

// Only an empty, busy attribute read may fall back to the app. Once AX
// supplies a value we must be able to identify it and its owner.
func focusResult(_ status: AXError, value: CFTypeRef?,
                 owner: (AXUIElement) -> (AXError, pid_t)) -> (AXError, Target?) {
    guard let value else { return (status, nil) }
    guard status == .success, CFGetTypeID(value) == AXUIElementGetTypeID() else {
        return (status == .apiDisabled ? .apiDisabled : .failure, nil)
    }
    let element = value as! AXUIElement
    let (ownerStatus, pid) = owner(element)
    guard ownerStatus == .success, pid > 0 else {
        return (ownerStatus == .apiDisabled ? .apiDisabled : .failure, nil)
    }
    return (status, Target(element: element, pid: pid))
}

func isElectron(_ app: ForegroundApplication) -> Bool {
    guard let running = NSRunningApplication(processIdentifier: app.pid),
          running.bundleIdentifier == app.bundleIdentifier,
          let bundle = running.bundleURL else { return false }
    let framework = bundle.appendingPathComponent("Contents/Frameworks/Electron Framework.framework/Electron Framework")
    return FileManager.default.isExecutableFile(atPath: framework.path)
}

func manualAccessibilityEnabled(_ app: ForegroundApplication) -> Bool {
    attribute(AXUIElementCreateApplication(app.pid), "AXManualAccessibility") as? Bool == true
}

func enableManualAccessibility(_ app: ForegroundApplication) -> AXError {
    AXUIElementSetAttributeValue(AXUIElementCreateApplication(app.pid),
                                 "AXManualAccessibility" as CFString, kCFBooleanTrue)
}

// Chromium and Electron can activate basic accessibility on an application role read.
func readApplicationRole(_ pid: pid_t) {
    _ = attribute(AXUIElementCreateApplication(pid), kAXRoleAttribute)
}

func prepareAccessibility(trusted: Bool, foreground: () -> ForegroundApplication?,
                          readRole: (pid_t) -> Void = readApplicationRole,
                          electron: (ForegroundApplication) -> Bool,
                          active: (ForegroundApplication) -> Bool,
                          enable: (ForegroundApplication) -> AXError) -> pid_t? {
    guard trusted, let app = foreground(), app.pid > 0, app.bundleIdentifier != "dev.crossrecorder.app" else {
        return nil
    }
    readRole(app.pid)
    guard foreground() == app, electron(app), !active(app), foreground() == app,
          enable(app) == .success, foreground() == app else { return nil }
    return app.pid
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

enum FocusFailure: String, Error {
    case missing = "unsupported-focus"
    case changed = "focus-changed"
    case busy = "focus-busy"
    case windowBusy = "focus-window-busy"
    case appBusy = "focus-app-busy"
    case unavailable = "focus-unavailable"
    case access = "focus-access"
    case permission

    init(_ status: AXError) {
        switch status {
        case .cannotComplete: self = .busy
        case .apiDisabled: self = .permission
        default: self = .unavailable
        }
    }
}

func checkedFocus(_ read: (AXError, Target?), busy: FocusFailure = .busy) throws -> Target? {
    let (status, target) = read
    if status == .success, let target, target.pid > 0 { return target }
    guard target == nil else { throw FocusFailure.unavailable }
    if status == .noValue || status == .attributeUnsupported { return nil }
    throw status == .cannotComplete ? busy : FocusFailure(status)
}

func checkedAttribute(_ element: AXUIElement, _ key: String, allowNoValue: Bool = false) throws -> CFTypeRef? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, key as CFString, &value)
    if status != .success, value != nil { throw FocusFailure.unavailable }
    switch status {
    case .success:
        guard let value else { throw FocusFailure.unavailable }
        return value
    case .attributeUnsupported: return nil
    case .noValue where allowNoValue || key == kAXFocusedWindowAttribute || key == kAXFocusedUIElementAttribute:
        return nil
    default: throw FocusFailure(status)
    }
}

// Only follow explicit AXFocusedUIElement links. Never enumerate the window's contents.
struct WindowFocus {
    var read: (AXUIElement, String) throws -> CFTypeRef? = { try checkedAttribute($0, $1) }
    var owned: (AXUIElement, pid_t) -> Bool = belongsTo

    func element(_ root: AXUIElement, _ key: String, pid: pid_t) throws -> AXUIElement? {
        guard let value = try read(root, key) else { return nil }
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw FocusFailure.unavailable }
        let item = value as! AXUIElement
        guard owned(item, pid) else { throw FocusFailure.changed }
        return item
    }

    func current(_ pid: pid_t) throws -> AXUIElement? {
        try element(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute, pid: pid)
    }

    func check(_ window: AXUIElement, pid: pid_t, field: Target? = nil, appConfirmation: Target? = nil) throws {
        if let field {
            guard field.pid > 0, field.pid == pid || appConfirmation?.matches(field) == true,
                  let parent = try element(field.element, kAXWindowAttribute, pid: pid),
                  CFEqual(parent, window) else { throw FocusFailure.changed }
        }
        guard let active = try current(pid), CFEqual(active, window) else { throw FocusFailure.changed }
    }

    func target(in window: AXUIElement, pid: pid_t, container: Target?) throws -> Target? {
        let direct = try element(window, kAXFocusedUIElementAttribute, pid: pid)
        var field = direct
        if let container {
            try check(window, pid: pid, field: container)
            let nested = try element(container.element, kAXFocusedUIElementAttribute, pid: pid)
            if let direct, !CFEqual(direct, container.element) {
                if let nested, !CFEqual(nested, direct) { throw FocusFailure.changed }
            } else {
                field = nested
            }
        }
        guard let field else { return nil }
        try checkField(field)
        return Target(element: field, pid: pid)
    }

    func checkField(_ field: AXUIElement) throws {
        guard let role = try read(field, kAXRoleAttribute) as? String else { throw FocusFailure.unavailable }
        guard role == kAXTextFieldRole || role == kAXTextAreaRole else { throw FocusFailure.missing }
        guard let flag = try read(field, kAXFocusedAttribute),
              CFGetTypeID(flag) == CFBooleanGetTypeID() else { throw FocusFailure.unavailable }
        guard flag as? Bool == true else { throw FocusFailure.changed }
    }
}

func resolveFocusedTarget(
    in app: ForegroundApplication,
    binding: Bool,
    preparedPID: pid_t? = nil,
    foreground: () -> ForegroundApplication?,
    readRole: (pid_t) -> Void = readApplicationRole,
    systemFocus: () -> (AXError, Target?),
    appFocus: (pid_t) -> (AXError, Target?),
    window: WindowFocus,
    webContainer: (Target) -> Bool,
    electron: (ForegroundApplication) -> Bool,
    active: (ForegroundApplication) -> Bool,
    enable: (ForegroundApplication) -> AXError,
    wait: (TimeInterval) -> Void
) -> Result<Target, FocusFailure> {
    guard app.pid > 0 else { return .failure(.unavailable) }
    let recorder = app.bundleIdentifier == "dev.crossrecorder.app"
    var originalWindow: AXUIElement?
    // A failed first window read must never be retried against a new window.
    func pinWindow(ifMissing failure: FocusFailure) -> FocusFailure? {
        if originalWindow != nil { return nil }
        do {
            originalWindow = try window.current(app.pid)
            guard foreground() == app else { return .changed }
            return originalWindow == nil ? failure : nil
        } catch FocusFailure.busy {
            return .windowBusy
        } catch {
            return error as? FocusFailure ?? .unavailable
        }
    }

    // Once a field is known, retrying a busy validation could bind a different field.
    func accept(_ field: Target, appConfirmation: Target? = nil) -> Result<Target, FocusFailure> {
        if let originalWindow {
            do {
                try window.check(originalWindow, pid: app.pid, field: field, appConfirmation: appConfirmation)
            } catch {
                guard foreground() == app else { return .failure(.changed) }
                return .failure(error as? FocusFailure ?? .unavailable)
            }
        }
        guard foreground() == app else { return .failure(.changed) }
        return .success(field)
    }

    // 25, 50, 100, then 120 ms intervals cover the debounce. Reserve time in
    // the 3 s handshake for startup, window focus checks and eligibility.
    let deadline = ProcessInfo.processInfo.systemUptime + 2.4
    var delay = 0.025
    var busyRetries = 0
    var lastAppBusyAttempt: Int?
    var activePolls = 0
    var requested = preparedPID == app.pid
    var roleRead = requested
    let retries = 21
    for attempt in 0...retries {
        guard foreground() == app else { return .failure(.changed) }
        var timeout: FocusFailure = .busy
        do {
            if let originalWindow { try window.check(originalWindow, pid: app.pid) }
            let read = systemFocus()
            guard foreground() == app else { return .failure(.changed) }
            let systemBusy = read.0 == .cannotComplete && read.1 == nil
            let system = systemBusy ? nil : (try checkedFocus(read))
            if systemBusy {
                // Practice may retry the system query but never use app focus.
                if recorder { throw FocusFailure.busy }
                if let failure = pinWindow(ifMissing: .unavailable) { return .failure(failure) }
            }
            if let system {
                if system.pid != app.pid {
                    // A browser renderer must be confirmed by both scopes.
                    guard let local = try checkedFocus(appFocus(app.pid), busy: .appBusy),
                          local.matches(system) else { return .failure(.changed) }
                    return accept(system, appConfirmation: local)
                }
                // Never search past a control, including a disabled or secure field.
                guard !recorder, webContainer(system), electron(app) else { return accept(system) }
            }
            guard !recorder else { return .failure(.missing) }
            if system == nil, binding, !roleRead {
                // The role read can block while another window of the same app takes focus.
                if let failure = pinWindow(ifMissing: .unavailable) { return .failure(failure) }
                guard let originalWindow else { return .failure(.unavailable) }
                roleRead = true
                readRole(app.pid)
                guard foreground() == app else { return .failure(.changed) }
                try window.check(originalWindow, pid: app.pid)
            }
            guard foreground() == app else { return .failure(.changed) }
            let appRead = appFocus(app.pid)
            let appBusy = appRead.0 == .cannotComplete && appRead.1 == nil
            if appBusy {
                // Give a transient failure one retry before requesting Electron accessibility.
                let repeated = lastAppBusyAttempt == attempt - 1
                lastAppBusyAttempt = attempt
                guard repeated, binding, !requested else { throw FocusFailure.appBusy }
                timeout = .appBusy
            }
            let local = appBusy ? nil : (try checkedFocus(appRead))
            guard foreground() == app else { return .failure(.changed) }
            if let local {
                guard local.pid == app.pid else { return .failure(.changed) }
                guard webContainer(local), electron(app) else {
                    // A busy system query requires an explicit app field.
                    // Window focus may veto it but never substitute another.
                    guard systemBusy else { return accept(local) }
                    guard let originalWindow else { return .failure(.unavailable) }
                    do {
                        if let direct = try window.element(originalWindow, kAXFocusedUIElementAttribute, pid: app.pid),
                           !CFEqual(direct, local.element) { return .failure(.changed) }
                        try window.checkField(local.element)
                        return accept(local)
                    } catch {
                        // Retrying now could replace this field with another one.
                        return .failure(error as? FocusFailure ?? .unavailable)
                    }
                }
                if let system, !CFEqual(local.element, system.element) { return .failure(.changed) }
            }
            if !electron(app) {
                if appBusy { throw FocusFailure.appBusy }
                if systemBusy { throw FocusFailure.busy }
                return .failure(.missing)
            }
            guard foreground() == app else { return .failure(.changed) }
            if let failure = pinWindow(ifMissing: .missing) { return .failure(failure) }
            guard let originalWindow else { return .failure(.missing) }
            let container = local ?? system
            if systemBusy && !appBusy {
                try window.check(originalWindow, pid: app.pid, field: container)
                guard foreground() == app else { return .failure(.changed) }
            }
            let canWait = binding && attempt < retries && ProcessInfo.processInfo.systemUptime + delay < deadline
            if !canWait || activePolls > 0 || active(app) {
                if appBusy { throw FocusFailure.appBusy }
                if systemBusy { throw FocusFailure.busy }
                guard foreground() == app else { return .failure(.changed) }
                if let field = try window.target(in: originalWindow, pid: app.pid, container: container) {
                    return accept(field)
                }
                // The web accessibility tree can follow the mode change by a few frames.
                guard foreground() == app else { return .failure(.changed) }
                guard canWait, activePolls < 2 else { return .failure(.missing) }
                activePolls += 1
                delay = 0.025
            } else if !requested {
                if appBusy { try window.check(originalWindow, pid: app.pid, field: container) }
                // Repeating a request restarts Electron's two-second debounce.
                guard foreground() == app else { return .failure(.changed) }
                let status = enable(app)
                guard foreground() == app else { return .failure(.changed) }
                guard status == .success else { return .failure(status == .apiDisabled ? .permission : .access) }
                requested = true
            }
            try window.check(originalWindow, pid: app.pid, field: container)
            guard foreground() == app else { return .failure(.changed) }
        } catch {
            guard foreground() == app else { return .failure(.changed) }
            let reason = error as? FocusFailure ?? .unavailable
            timeout = reason
            guard reason == .busy || reason == .appBusy, binding, attempt < retries,
                  recorder ? busyRetries < 3 : (busyRetries < 6 || electron(app)),
                  ProcessInfo.processInfo.systemUptime + delay < deadline else { return .failure(reason) }
            // A busy first read can precede Electron setup. Never wait without
            // a known window, even when the foreground PID has stayed the same.
            if let failure = pinWindow(ifMissing: .unavailable) { return .failure(failure) }
            busyRetries += 1
        }
        guard ProcessInfo.processInfo.systemUptime + delay < deadline else { return .failure(timeout) }
        wait(delay)
        delay = min(0.12, delay * 2)
    }
    return .failure(.busy)
}

func focusedTarget(in app: ForegroundApplication, binding: Bool, preparedPID: pid_t? = nil) -> Result<Target, FocusFailure> {
    resolveFocusedTarget(
        in: app, binding: binding, preparedPID: preparedPID, foreground: foregroundApplication,
        systemFocus: { readFocus(AXUIElementCreateSystemWide()) },
        appFocus: { readFocus(AXUIElementCreateApplication($0)) },
        window: WindowFocus(), webContainer: isWebContainer, electron: isElectron,
        active: manualAccessibilityEnabled, enable: enableManualAccessibility,
        wait: { Thread.sleep(forTimeInterval: $0) }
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
func unprotectedField(read: (String) throws -> CFTypeRef?) -> Bool {
    do {
        if let value = try read(kAXSubroleAttribute) {
            guard let subrole = value as? String, subrole != "AXSecureTextField" else { return false }
        }
        if let value = try read("AXProtectedContent") {
            guard CFGetTypeID(value) == CFBooleanGetTypeID(), value as? Bool == false else { return false }
        }
        return true
    } catch {
        return false
    }
}

func permitsPaste(_ element: AXUIElement) -> Bool {
    do {
        guard let editable = try checkedAttribute(element, "AXEditable") else { return true }
        return CFGetTypeID(editable) == CFBooleanGetTypeID() && editable as? Bool == true
    } catch {
        return false
    }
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
    var writable = DarwinBoolean(false)
    let status = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &writable)
    guard let method = writeMethod(status: status, writable: writable.boolValue,
                                   explicitlyEnabled: enabledStatus == .success,
                                   sameProcess: target.pid == app.pid, electron: isElectron(app)) else {
        return .failure(.writeAccess)
    }
    guard unprotectedField(read: { key in
        // AppKit may omit an ordinary text area's optional subrole.
        try checkedAttribute(element, key, allowNoValue: method == .selectedText && key == kAXSubroleAttribute)
    }) else { return .failure(.protectedField) }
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
        guard AXIsProcessTrusted(), case .success(let current) = focusedTarget(in: app, binding: false),
              current.matches(target),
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
if CommandLine.arguments.dropFirst().elementsEqual(["--prepare-accessibility"]) {
    if let pid = prepareAccessibility(trusted: trusted, foreground: foregroundApplication,
                                      electron: isElectron, active: manualAccessibilityEnabled,
                                      enable: enableManualAccessibility) {
        print(pid)
    }
    exit(0)
}
guard trusted else { print("permission"); exit(0) }
let preparedPrefix = "--accessibility-requested="
let preparedPID: pid_t?
if CommandLine.arguments.count == 2, CommandLine.arguments[1].hasPrefix(preparedPrefix) {
    preparedPID = pid_t(CommandLine.arguments[1].dropFirst(preparedPrefix.count))
} else {
    preparedPID = nil
}
guard let originalApp = foregroundApplication() else { print("focus-unavailable"); exit(0) }
let target: Target
switch focusedTarget(in: originalApp, binding: true, preparedPID: preparedPID) {
case .success(let field): target = field
case .failure(let reason): print(reason.rawValue); exit(0)
}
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
guard case .success(let current) = focusedTarget(in: originalApp, binding: false),
      current.matches(target) else { print("focus-changed"); exit(0) }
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
// Even a permission error after an attempted write must not trigger local insertion.
switch AXUIElementSetAttributeValue(target.element, kAXSelectedTextAttribute as CFString,
                                   text as CFString) {
case .success: print("inserted")
case .attributeUnsupported, .notImplemented: print("unsupported-write")
default: print("failed")
}
#endif
