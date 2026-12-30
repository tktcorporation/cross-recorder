import Foundation

// A menu paste crosses two processes before binding. Never let a malformed
// or stale destination turn it into a paste into whichever app is now active.
enum InsertionRequest: Equatable {
    case dictation
    case pasteLast
    case menuPaste(Int32)

    init?(arguments: ArraySlice<String>) {
        if arguments.isEmpty { self = .dictation; return }
        guard arguments.count == 1, let argument = arguments.first else { return nil }
        if argument == "--paste-last" { self = .pasteLast; return }
        let prefix = "--paste-last-pid="
        guard argument.hasPrefix(prefix) else { return nil }
        let value = argument.dropFirst(prefix.count)
        guard let pid = Int32(value), pid > 0, String(pid) == value else { return nil }
        self = .menuPaste(pid)
    }

    func accepts(foregroundPID: Int32) -> Bool {
        if case .menuPaste(let pid) = self { return foregroundPID == pid }
        return true
    }

    // Only Paste Timer may receive the Fn release on the pasteboard.
    func pasteToken(for bundleIdentifier: String, releaseMicros: String? = nil, id: UUID = UUID()) -> Data {
        guard bundleIdentifier == "dev.crossrecorder.app.paste-timer" else { return Data(id.uuidString.utf8) }
        switch self {
        case .dictation:
            if let value = fnRelease(releaseMicros) {
                return Data("fn:\(value):\(id.uuidString)".utf8)
            }
            return Data("auto:\(id.uuidString)".utf8)
        case .pasteLast, .menuPaste: return Data("retry:\(id.uuidString)".utf8)
        }
    }
}

private func fnRelease(_ value: String?) -> UInt64? {
    guard let value, let micros = UInt64(value), (1...9_007_199_254_740_991).contains(micros),
          String(micros) == value else { return nil }
    return micros
}

// The helper sees one dispatch. Only a single change after the external
// pasteboard request can be attributed to it, even when validation is late.
struct PasteTiming {
    struct Edit {
        let caret: Int
        let length: Int
        let inserted: Int

        func matches(caret end: Int?, length total: Int?) -> Bool {
            guard let end, let total, inserted > 0, caret >= 0, caret <= length,
                  end >= caret, end <= total, total >= length, total < NSNotFound else { return false }
            return end - caret == inserted && total - length == inserted
        }
    }

    private enum Change {
        case pending, supplied(UInt64), observed(UInt64), ambiguous
    }

    private let release: UInt64?
    private var change: Change = .pending
    private(set) var sent: UInt64?

    init?(enabled: Bool, request: InsertionRequest, bundle: String, releaseMicros: String?) {
        guard enabled, request == .dictation, bundle != "dev.crossrecorder.app",
              bundle != "dev.crossrecorder.app.paste-timer" else { return nil }
        release = fnRelease(releaseMicros)
    }

    mutating func dispatched(at now: UInt64) {
        guard sent == nil else { change = .ambiguous; return }
        sent = now
    }

    mutating func supplied(at now: UInt64) {
        guard let sent, now >= sent, case .pending = change else { change = .ambiguous; return }
        change = .supplied(now)
    }

    mutating func observed(at now: UInt64) -> Bool {
        guard case .supplied(let read) = change, let sent, now >= read, now - sent <= 2_000_000
        else { change = .ambiguous; return false }
        change = .observed(now)
        return true
    }

    func line(restored: Bool, verified: Bool) -> String? {
        guard let sent else { return nil }
        var dispatch = "-", observation = "-"
        if let release, sent >= release, sent - release <= 300_000_000 { dispatch = String(sent - release) }
        if restored, verified, case .observed(let now) = change { observation = String(now - sent) }
        return "paste-timing:\(dispatch):\(observation)\n"
    }
}

// Both helpers build independently. Keep these forms aligned with NativeTranscription.
// Allow acronyms, consonant abbreviations, mixed-case identifiers and .js names.
// Only known spellings can contain digits or symbols. A shape alone can also match a private code.
private func isWindowTerm(_ term: String) -> Bool {
    let name = #"^(?:[A-Z]{2,6}|[bcdfghjklmnpqrstvwxyz]{3,7}|(?=[A-Za-z]*[a-z])[A-Za-z]+[A-Z][A-Za-z]*|[A-Z][A-Za-z]+\.js)\z"#
    let structured: Set<String> = ["C++", "C#", "F#", "OAuth2", "IPv4", "IPv6", "k8s", "i18n", "a11y", "l10n"]
    guard (2...16).contains(term.utf8.count) else { return false }
    return term.range(of: name, options: .regularExpression) != nil ||
           structured.contains(term)
}

// Reject the entire title before considering individual words, including
// when a credential, path or address comes after the first three terms.
func windowTerms(from title: String) -> [String] {
    // Match credential labels, not arbitrary capital transitions within names.
    let sensitive = #"(?i)pass(?:word|code|phrase)|secret|token|bearer|credential|(?:cookie|session)(?:id|value|key)|(?:^|[^a-z])(?:cookie|session)(?![a-z])"# +
                    #"|(?:api|access|private)[ -]?key|(?:public|ssh|client|auth|license|encryption|signing|service|user|account|customer)[ -]?key(?:id|value|file|name)?(?![a-z])"# +
                    #"|(?:access|verification|recovery|auth|login)[ -]?code(?![a-z])|(?:^|[^a-z])(?:key|id|otp|pwd|pin|jwt)(?![a-z])"# +
                    #"|(?:^|[^a-z])(?:key|id)(?:name|value|number|code)(?![a-z])|(?:user|account|client|customer|login)[ -]?id(?![a-z])|(?:^|[^a-z])id[a-z]+[0-9]"# +
                    #"|\.(?:env|pem|p12|pfx)|パス(?:ワード|コード|フレーズ)|ワンタイム|認証|トークン|暗証|秘密|機密|鍵"# +
                    #"|(?:api|アクセス|秘密|暗号|認証|確認|サインイン|ログイン|復旧)[ -]?(?:キー|コード)"#
    guard title.utf8.count <= 256,
          title.rangeOfCharacter(from: .controlCharacters) == nil else { return [] }
    // Normalize only the safety check. Only original title text can become a hint.
    // Some Foundation versions still leave decomposed Japanese voicing
    // marks after compatibility mapping. Regex matching needs composed kana.
    let checked = title.precomposedStringWithCompatibilityMapping.precomposedStringWithCanonicalMapping
    guard checked.rangeOfCharacter(from: CharacterSet(charactersIn: "@/\\=:_%")) == nil,
          checked.range(of: sensitive, options: .regularExpression) == nil else { return [] }

    var terms: [String] = []
    var seen = Set<String>()
    // A Japanese particle can immediately follow a Latin term.
    for word in title.split(whereSeparator: { character in
        // Width changes cannot turn a suffix into a word boundary. Keep
        // the original token for validation, including non-ASCII digits.
        if character.unicodeScalars.first?.properties.numericType == .decimal { return false }
        let folded = character.isASCII ? character : (String(character).folding(options: .widthInsensitive, locale: nil).first ?? character)
        return !folded.isASCII || folded.isWhitespace || "()[]|,!?".contains(folded)
    }) {
        var term = String(word)
        // A package manager's lockfile exposes its abbreviation. Don't
        // split other names on hyphens or dots, or collect the extension.
        if let suffix = ["-lock.yaml", "-lock.yml", "-lock.json"].first(where: { word.hasSuffix($0) }) {
            term = String(word.dropLast(suffix.count))
            guard term.allSatisfy({ $0.isLowercase }) else { continue }
        }
        if isWindowTerm(term), seen.insert(term.lowercased()).inserted { terms.append(term) }
        if terms.count == 3 { break }
    }
    return terms
}

#if !DICTATION_TARGET_TEST || canImport(AppKit)
import AppKit
import Darwin
import Carbon
import ApplicationServices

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

func caretLocation(_ value: CFTypeRef, allowNotFound: Bool = false) -> Int? {
    guard CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    let axValue = value as! AXValue
    var range = CFRange(location: 0, length: 0)
    guard AXValueGetType(axValue) == .cfRange,
          AXValueGetValue(axValue, .cfRange, &range),
          range.location >= 0, allowNotFound || range.location < NSNotFound, range.length == 0 else { return nil }
    return range.location
}

enum InsertionPoint: Equatable {
    case caret(Int)
    case unknown
    case terminal
}

// A terminal reports screen coordinates that can move as output arrives.
// Check both selection attributes on every pass, even without a stable caret.
func insertionPoint(for method: WriteMethod, read: (String) -> (AXError, CFTypeRef?)) -> InsertionPoint? {
    let terminal = method == .terminalShortcut
    let shortcut = method != .selectedText
    do {
        var position: Int?
        if let ranges = try decodeAttribute(read(kAXSelectedTextRangesAttribute), allowNoValue: shortcut) {
            guard let values = ranges as? [AnyObject], values.count <= 1 else { return nil }
            if let first = values.first {
                guard let caret = caretLocation(first, allowNotFound: terminal) else { return nil }
                position = caret
            } else if !shortcut { return nil }
        }
        if let value = try decodeAttribute(read(kAXSelectedTextRangeAttribute), allowNoValue: shortcut) {
            guard let caret = caretLocation(value, allowNotFound: terminal),
                  position == nil || position == caret else { return nil }
            position = caret
        } else if !shortcut { return nil }

        // Some editors expose selected text without ranges. A terminal can
        // also report an empty range for a selection outside the viewport.
        if shortcut,
           let text = try decodeAttribute(read(kAXSelectedTextAttribute), allowNoValue: true) {
            guard (text as? String)?.isEmpty == true else { return nil }
        }
        if terminal { return .terminal }
        return position.map(InsertionPoint.caret) ?? .unknown
    } catch {
        return nil
    }
}

enum TargetFailure: String, Error {
    case role = "unsupported-role"
    case enabled = "unsupported-enabled"
    case focused = "unsupported-focused"
    case protectedField = "unsupported-protected"
    case protectionUnknown = "protection-unknown"
    case writeAccess = "unsupported-write-access"
}

struct ForegroundApplication: Equatable {
    let pid: pid_t
    let bundleIdentifier: String

    var isTerminal: Bool {
        bundleIdentifier == "com.apple.Terminal" || bundleIdentifier == "com.mitchellh.ghostty"
    }
}

func foregroundApplication() -> ForegroundApplication? {
    guard let app = NSWorkspace.shared.frontmostApplication,
          let identifier = app.bundleIdentifier else { return nil }
    return ForegroundApplication(pid: app.processIdentifier, bundleIdentifier: identifier)
}

func focusedWindowTerms(
    trusted: Bool,
    foreground: () -> ForegroundApplication? = foregroundApplication,
    secureInput: () -> Bool = { IsSecureEventInputEnabled() },
    windows: WindowFocus = WindowFocus(read: { element, key in
        // Three reads must fit within the host's 400 ms budget, including launch.
        guard AXUIElementSetMessagingTimeout(element, 0.08) == .success else { throw FocusFailure.busy }
        return try checkedAttribute(element, key)
    })
) -> [String] {
    guard trusted, !secureInput(), let app = foreground(), app.pid > 0,
          app.bundleIdentifier != "dev.crossrecorder.app" else { return [] }
    do {
        guard let window = try windows.current(app.pid), foreground() == app, !secureInput(),
              let title = try windows.read(window, kAXTitleAttribute) as? String else { return [] }
        try windows.check(window, pid: app.pid)
        guard foreground() == app, !secureInput() else { return [] }
        return windowTerms(from: title)
    } catch {
        return []
    }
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

// A web area can itself be an editor. Only look beyond a plain container.
func isWebContainer(_ target: Target) -> Bool {
    let element = target.element
    guard attribute(element, kAXRoleAttribute) as? String == "AXWebArea" else { return false }
    return isPlainContainer(element, allowNestedFocus: true)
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

func readAttribute(_ element: AXUIElement, _ key: String) -> (AXError, CFTypeRef?) {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, key as CFString, &value)
    return (status, value)
}

func checkedAttribute(_ element: AXUIElement, _ key: String, allowNoValue: Bool = false) throws -> CFTypeRef? {
    try decodeAttribute(readAttribute(element, key), allowNoValue: allowNoValue ||
                        key == kAXFocusedWindowAttribute || key == kAXFocusedUIElementAttribute)
}

func decodeAttribute(_ reply: (AXError, CFTypeRef?), allowNoValue: Bool) throws -> CFTypeRef? {
    let (status, value) = reply
    if status != .success, value != nil { throw FocusFailure.unavailable }
    switch status {
    case .success:
        guard let value else { throw FocusFailure.unavailable }
        return value
    case .attributeUnsupported: return nil
    case .noValue where allowNoValue:
        return nil
    default: throw FocusFailure(status)
    }
}

// Only follow explicit AXFocusedUIElement links. Never enumerate the window's contents.
struct WindowFocus {
    var read: (AXUIElement, String) throws -> CFTypeRef? = {
        try checkedAttribute($0, $1, allowNoValue: $1 == kAXWindowAttribute)
    }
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
            let confirmed = appConfirmation?.matches(field) == true
            guard field.pid > 0, field.pid == pid || confirmed else { throw FocusFailure.changed }
            if let parent = try element(field.element, kAXWindowAttribute, pid: pid) {
                guard CFEqual(parent, window) else { throw FocusFailure.changed }
            } else {
                // Only a revalidated local field can omit its parent. Renderer
                // confirmation alone cannot tie it to the pinned app window.
                guard field.pid == pid, confirmed else { throw FocusFailure.changed }
            }
        }
        guard let active = try current(pid), CFEqual(active, window) else { throw FocusFailure.changed }
    }

    func target(in window: AXUIElement, pid: pid_t, container: Target?, snapshot: FocusSnapshot) throws -> Target? {
        let direct = try element(window, kAXFocusedUIElementAttribute, pid: pid)
        if let direct { snapshot.observe(Target(element: direct, pid: pid)) }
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
        snapshot.observe(Target(element: field, pid: pid))
        try checkField(field)
        return Target(element: field, pid: pid)
    }

    func checkField(_ field: AXUIElement) throws {
        guard let role = try read(field, kAXRoleAttribute) as? String else { throw FocusFailure.unavailable }
        guard isEditorRole(role) else { throw FocusFailure.missing }
        guard let flag = try read(field, kAXFocusedAttribute),
              CFGetTypeID(flag) == CFBooleanGetTypeID() else { throw FocusFailure.unavailable }
        guard flag as? Bool == true else { throw FocusFailure.changed }
    }
}

// Preserve evidence from every scope, even if validation later fails with
// "busy". A known control must never become an unidentified paste destination.
final class FocusSnapshot {
    var window: AXUIElement?
    private(set) var observed: Target?
    private(set) var conflict = false

    func observe(_ target: Target) {
        if let observed, !observed.matches(target) { conflict = true }
        observed = target
    }
}

func resolveFocusedTarget(
    in app: ForegroundApplication,
    binding: Bool,
    snapshot: FocusSnapshot = FocusSnapshot(),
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
    func pinWindow() -> FocusFailure? {
        if originalWindow != nil { return nil }
        do {
            originalWindow = try window.current(app.pid)
            guard foreground() == app else { return .changed }
            snapshot.window = originalWindow
            return originalWindow == nil ? .missing : nil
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

    // Allow transient AX replies to settle without waiting for Electron's
    // two-second debounce. An unidentified field can still receive Command-V.
    let deadline = ProcessInfo.processInfo.systemUptime + 0.5
    var delay = 0.025
    var lastAppBusyAttempt: Int?
    var activePolls = 0
    var requested = false
    var roleRead = false
    let retries = 3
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
                if let failure = pinWindow() { return .failure(failure) }
            }
            if let system {
                snapshot.observe(system)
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
                if let failure = pinWindow() { return .failure(failure) }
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
                snapshot.observe(local)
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
                        return accept(local, appConfirmation: binding ? nil : local)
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
            if let failure = pinWindow() { return .failure(failure) }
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
                if let field = try window.target(in: originalWindow, pid: app.pid, container: container, snapshot: snapshot) {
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
                  ProcessInfo.processInfo.systemUptime + delay < deadline else { return .failure(reason) }
            // A busy first read can precede Electron setup. Never wait without
            // a known window, even when the foreground PID has stayed the same.
            if let failure = pinWindow() { return .failure(failure) }
        }
        guard ProcessInfo.processInfo.systemUptime + delay < deadline else { return .failure(timeout) }
        wait(delay)
        delay *= 2
    }
    return .failure(.busy)
}

func focusedTarget(in app: ForegroundApplication, binding: Bool,
                   snapshot: FocusSnapshot = FocusSnapshot()) -> Result<Target, FocusFailure> {
    resolveFocusedTarget(
        in: app, binding: binding, snapshot: snapshot, foreground: foregroundApplication,
        systemFocus: { readFocus(AXUIElementCreateSystemWide()) },
        appFocus: { readFocus(AXUIElementCreateApplication($0)) },
        window: WindowFocus(), webContainer: isWebContainer, electron: isElectron,
        active: manualAccessibilityEnabled, enable: enableManualAccessibility,
        wait: { Thread.sleep(forTimeInterval: $0) }
    )
}

func isTextRole(_ role: String) -> Bool {
    role == kAXTextFieldRole || role == kAXTextAreaRole
}

func isContainerRole(_ role: String) -> Bool {
    role == "AXWebArea" || role == kAXGroupRole
}

func isEditorRole(_ role: String) -> Bool {
    isTextRole(role) || isContainerRole(role) || role == kAXComboBoxRole
}

func reportsEnabledField(role: String, status: AXError, enabled: Bool?) -> Bool {
    if status == .success { return enabled == true }
    // Some editors omit AXEnabled. Require separate evidence of editing below.
    return isEditorRole(role) && status == .attributeUnsupported && enabled == nil
}

enum WriteMethod: Equatable {
    case selectedText
    case shortcut
    case terminalShortcut
}

// Optional attributes may be absent. Transport errors and malformed replies
// must not be interpreted as evidence that a field is safe.
func protectionFailure(read: (String) throws -> CFTypeRef?) -> TargetFailure? {
    do {
        if let value = try read(kAXSubroleAttribute) {
            guard let subrole = value as? String else { return .protectionUnknown }
            if subrole == "AXSecureTextField" { return .protectedField }
        }
        if let value = try read("AXProtectedContent") {
            guard CFGetTypeID(value) == CFBooleanGetTypeID(), let flag = value as? Bool else {
                return .protectionUnknown
            }
            if flag { return .protectedField }
        }
        return nil
    } catch {
        return .protectionUnknown
    }
}

func fieldWriteMethod(in app: ForegroundApplication, role: String, status: AXError, writable: Bool,
                      explicitlyEnabled: Bool, sameProcess: Bool,
                      read: (String) -> (AXError, CFTypeRef?)) -> Result<WriteMethod, TargetFailure> {
    guard isEditorRole(role) else { return .failure(.role) }
    if let failure = protectionFailure(read: { try decodeAttribute(read($0), allowNoValue: true) }) {
        return .failure(failure)
    }
    guard status == .success || (status == .attributeUnsupported && !writable)
    else { return .failure(.writeAccess) }
    var editable: Bool?
    do {
        if let value = try decodeAttribute(read("AXEditable"), allowNoValue: true) {
            guard CFGetTypeID(value) == CFBooleanGetTypeID(), let flag = value as? Bool
            else { return .failure(.writeAccess) }
            editable = flag
        }
    } catch {
        return .failure(.writeAccess)
    }
    // The shell accepts paste even when the displayed transcript is read-only.
    if app.isTerminal && role == kAXTextAreaRole {
        return sameProcess ? .success(.terminalShortcut) : .failure(.writeAccess)
    }
    // Leave plain containers to the existing unidentified-focus checks.
    if isContainerRole(role) && !writable && editable != true { return .failure(.role) }
    guard editable != false else { return .failure(.writeAccess) }
    if app.bundleIdentifier == "dev.crossrecorder.app" {
        guard isTextRole(role), writable, sameProcess, explicitlyEnabled || role == kAXTextAreaRole
        else { return .failure(.writeAccess) }
        return .success(.selectedText)
    }
    // A focused, enabled text control can accept Command-V even if AX cannot
    // write its selection. Ambiguous roles need positive editing evidence.
    guard writable || editable == true || (isTextRole(role) && explicitlyEnabled)
    else { return .failure(.writeAccess) }
    return .success(.shortcut)
}

func selectedTextAccess(_ element: AXUIElement) -> (AXError, Bool) {
    var writable = DarwinBoolean(false)
    let status = AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &writable)
    return (status, writable.boolValue)
}

func eligibility(_ target: Target, in app: ForegroundApplication) -> Result<WriteMethod, TargetFailure> {
    let element = target.element
    guard let role = attribute(element, kAXRoleAttribute) as? String else { return .failure(.focused) }
    guard isEditorRole(role) else { return .failure(.role) }
    let (enabledStatus, enabled) = readAttribute(element, kAXEnabledAttribute)
    guard enabled.map({ CFGetTypeID($0) == CFBooleanGetTypeID() }) ?? true,
          reportsEnabledField(role: role, status: enabledStatus, enabled: enabled as? Bool) else {
        return .failure(.enabled)
    }
    let (status, writable) = selectedTextAccess(element)
    let result = fieldWriteMethod(in: app, role: role, status: status, writable: writable,
                                  explicitlyEnabled: enabledStatus == .success, sameProcess: target.pid == app.pid,
                                  read: { readAttribute(element, $0) })
    guard case .success = result else { return result }
    guard let focused = attribute(element, kAXFocusedAttribute),
          CFGetTypeID(focused) == CFBooleanGetTypeID(), focused as? Bool == true else { return .failure(.focused) }
    return result
}

func belongsTo(_ element: AXUIElement, _ pid: pid_t) -> Bool {
    var owner: pid_t = 0
    return AXUIElementGetPid(element, &owner) == .success && owner == pid
}

// The fallback is only for absent focus or a plain container. A concrete
// control, selection, malformed reply or protection read error vetoes it.
func plainContainer(allowNestedFocus: Bool = false, read: (String) throws -> CFTypeRef?) -> Bool {
    do {
        guard let role = try read(kAXRoleAttribute) as? String,
              isContainerRole(role),
              protectionFailure(read: read) == nil else { return false }
        for (key, expected) in [(kAXEnabledAttribute, true), ("AXEditable", false)] {
            if let flag = try read(key) {
                guard CFGetTypeID(flag) == CFBooleanGetTypeID(), flag as? Bool == expected else { return false }
            }
        }
        if let text = try read(kAXSelectedTextAttribute) {
            guard (text as? String)?.isEmpty == true else { return false }
        }
        var caret: Int?
        if let range = try read(kAXSelectedTextRangeAttribute) {
            guard let position = caretLocation(range) else { return false }
            caret = position
        }
        if let ranges = try read(kAXSelectedTextRangesAttribute) {
            guard let values = ranges as? [AnyObject], values.count <= 1 else { return false }
            if let first = values.first {
                guard let position = caretLocation(first), caret == nil || caret == position else { return false }
            } else if caret != nil { return false }
        }
        if allowNestedFocus { return true }
        return try read(kAXFocusedUIElementAttribute) == nil
    } catch {
        return false
    }
}

func isPlainContainer(_ element: AXUIElement, allowNestedFocus: Bool = false) -> Bool {
    let (status, writable) = selectedTextAccess(element)
    guard !writable, status == .success || status == .attributeUnsupported else { return false }
    return plainContainer(allowNestedFocus: allowNestedFocus) { key in
        try checkedAttribute(element, key, allowNoValue: key != kAXEnabledAttribute)
    }
}

extension FocusSnapshot {
    func allowsShortcut(in app: ForegroundApplication, failure: FocusFailure,
                        safe: (Target) -> Bool = { target in
        isPlainContainer(target.element)
    }) -> Bool {
        switch failure {
        case .missing, .busy, .appBusy, .windowBusy, .access: break
        case .permission, .unavailable, .changed: return false
        }
        guard !conflict, app.pid > 0, app.bundleIdentifier != "dev.crossrecorder.app" else { return false }
        guard let observed else { return true }
        return observed.pid == app.pid && safe(observed)
    }

    // Check all available scopes without retrying or activating accessibility.
    // A pinned window must still be identifiable. An absent window is allowed
    // only while the foreground application remains the sole destination.
    func stillUnidentified(in app: ForegroundApplication, windows: WindowFocus = WindowFocus(),
                           focus: (AXUIElement) -> (AXError, Target?) = readFocus) -> Bool {
        do {
            for root in [AXUIElementCreateSystemWide(), AXUIElementCreateApplication(app.pid)] {
                let read = focus(root)
                if read.0 == .cannotComplete && read.1 == nil { continue }
                if let target = try checkedFocus(read) { observe(target) }
            }
            if let active = try windows.current(app.pid) {
                if let window, !CFEqual(active, window) { return false }
                window = active
                do {
                    if let direct = try windows.element(active, kAXFocusedUIElementAttribute, pid: app.pid) {
                        observe(Target(element: direct, pid: app.pid))
                    }
                } catch FocusFailure.busy {
                    // The window matched. Its focused element is still unknown.
                }
            } else if window != nil { return false }
        } catch FocusFailure.busy {
            if window != nil { return false }
        } catch {
            return false
        }
        return allowsShortcut(in: app, failure: .missing)
    }
}

func canPostPaste() -> Bool {
    guard AXIsProcessTrusted() else { return false }
    if #available(macOS 10.15, *) { return CGPreflightPostEventAccess() }
    return true
}

private func uptimeMicros() -> UInt64 { DispatchTime.now().uptimeNanoseconds / 1_000 }

extension PasteTiming.Edit {
    // Use the strict range-only path. Shortcut eligibility can also request
    // selected text, which must never be read for timing.
    func matches(length total: Int, read: (String) -> (AXError, CFTypeRef?)) -> Bool {
        guard case .caret(let end) = insertionPoint(for: .selectedText, read: read) else { return false }
        return matches(caret: end, length: total)
    }
}

// AX registration and verification can both stall. Only use work that finishes
// within the ordinary paste lifecycle. No AX messages run under the lock.
final class PasteProbe: @unchecked Sendable {
    private let app: ForegroundApplication
    private let field: Target?
    private let window: AXUIElement?
    private let lock = NSLock()
    private var timing: PasteTiming
    private var prepared: (observer: AXObserver, edit: PasteTiming.Edit, registered: UInt64)?
    private var verified = false
    private var source: CFRunLoopSource?
    // Only the main thread restores the clipboard and reports the result.
    private var restored = false

    init(_ timing: PasteTiming, app: ForegroundApplication, window: AXUIElement?,
         bound: (Target, WriteMethod, InsertionPoint)?, inserted: Int) {
        self.timing = timing
        self.app = app
        self.window = window
        self.field = bound?.0
        guard !app.isTerminal, window != nil, case (_, .shortcut, .caret(let caret))? = bound else { return }
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            guard let field, lock.withLock({ self.timing.sent == nil }),
                  let count = characterCount(field.element), count >= caret else { return }
            let edit = PasteTiming.Edit(caret: caret, length: count, inserted: inserted)
            var observer: AXObserver?
            guard AXObserverCreate(field.pid, { _, element, _, context in
                guard let context else { return }
                Unmanaged<PasteProbe>.fromOpaque(context).takeUnretainedValue().changed(element)
            }, &observer) == .success, let observer,
                AXObserverAddNotification(observer, field.element, kAXValueChangedNotification as CFString,
                                          Unmanaged.passUnretained(self).toOpaque()) == .success else { return }
            lock.withLock {
                if self.timing.sent == nil { prepared = (observer, edit, uptimeMicros()) }
            }
        }
    }

    private func characterCount(_ element: AXUIElement) -> Int? {
        guard !IsSecureEventInputEnabled(),
              protectionFailure(read: { try checkedAttribute(element, $0, allowNoValue: true) }) == nil,
              let value = attribute(element, kAXNumberOfCharactersAttribute),
              CFGetTypeID(value) == CFNumberGetTypeID(), let count = value as? Int,
              count >= 0, count < NSNotFound else { return nil }
        return count
    }

    func dispatched(at now: UInt64) {
        let ready = lock.withLock {
            timing.dispatched(at: now)
            return prepared
        }
        guard let ready, ready.registered <= now else { return }
        attach(AXObserverGetRunLoopSource(ready.observer))
    }

    private func attach(_ source: CFRunLoopSource) {
        lock.withLock { self.source = source }
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .defaultMode)
    }

    func supplied(at now: UInt64) {
        lock.withLock {
            // A pre-dispatch request must veto measurement. A request after
            // detaching can be our own materialization for a slow target.
            if timing.sent == nil || source != nil { timing.supplied(at: now) }
        }
    }

    private func changed(_ element: AXUIElement) {
        let now = uptimeMicros()
        guard let edit = lock.withLock({ timing.observed(at: now) ? prepared?.edit : nil }),
              let field, CFEqual(element, field.element), !IsSecureEventInputEnabled() else { return }
        DispatchQueue.global(qos: .utility).async { [self] in
            guard confirm(edit) else { return }
            lock.withLock { verified = true }
        }
    }

    private func confirm(_ edit: PasteTiming.Edit) -> Bool {
        guard let field, let window, !IsSecureEventInputEnabled(),
              let current = try? checkedFocus(readFocus(AXUIElementCreateSystemWide())), current.matches(field),
              let focused = attribute(field.element, kAXFocusedAttribute),
              CFGetTypeID(focused) == CFBooleanGetTypeID(), focused as? Bool == true else { return false }
        if field.pid != app.pid {
            guard let local = try? checkedFocus(readFocus(AXUIElementCreateApplication(app.pid))),
                  local.matches(field) else { return false }
        }
        do { try WindowFocus().check(window, pid: app.pid, field: field, appConfirmation: current) }
        catch { return false }
        guard let count = characterCount(field.element) else { return false }
        return edit.matches(length: count) { readAttribute(field.element, $0) }
    }

    func detach() {
        let removed = lock.withLock {
            defer { source = nil }
            return source
        }
        if let removed { CFRunLoopRemoveSource(CFRunLoopGetCurrent(), removed, .defaultMode) }
    }

    func didRestore() { restored = true }

    func report(to descriptor: Int32 = STDERR_FILENO, focused: (ForegroundApplication) -> Bool = {
        !IsSecureEventInputEnabled() && foregroundApplication() == $0
    }) {
        let (sample, confirmed) = lock.withLock { (timing, verified) }
        if let line = sample.line(restored: restored, verified: confirmed && focused(app)) {
            writeLine(line, to: descriptor)
        }
    }
}

// The first request can also come from a clipboard manager. It is a timing
// hint only and never confirms insertion.
private final class PasteTextProvider: NSObject, NSPasteboardItemDataProvider, @unchecked Sendable {
    private let text: String
    private let probe: PasteProbe?
    private let lock = NSLock()
    private var supplied = false

    init(_ text: String, probe: PasteProbe?) {
        self.text = text
        self.probe = probe
    }

    var wasRead: Bool { lock.withLock { supplied } }

    func pasteboard(_ pasteboard: NSPasteboard?, item: NSPasteboardItem,
                    provideDataForType type: NSPasteboard.PasteboardType) {
        let requested = uptimeMicros()
        if item.setString(text, forType: type) {
            probe?.supplied(at: requested)
            lock.withLock { supplied = true }
        }
    }
}

struct TemporaryPaste {
    let owns: () -> Bool
    let finish: (Bool) -> Void

    static func prepare(_ text: String, on board: NSPasteboard = .general, probe: PasteProbe? = nil,
                        token makeToken: @autoclosure () -> Data = Data(UUID().uuidString.utf8),
                        validate: () throws -> Void,
                        wait: @escaping (TimeInterval) -> Void = {
                            RunLoop.current.run(until: Date(timeIntervalSinceNow: $0))
                        }) rethrows -> TemporaryPaste? {
        let original = board.changeCount
        guard let items = board.pasteboardItems, items.count <= 256 else { return nil }
        let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
        guard items.allSatisfy({ !$0.types.isEmpty && !$0.types.contains(concealed) }) else { return nil }

        // Reading a promised representation may invoke its owner. Materialize
        // every type before taking ownership, then check for intervening copies.
        var remaining = 16 * 1024 * 1024
        var saved: [NSPasteboardItem] = []
        for item in items {
            let copy = NSPasteboardItem()
            for type in item.types {
                guard let data = item.data(forType: type), data.count <= remaining,
                      copy.setData(data, forType: type) else { return nil }
                remaining -= data.count
            }
            saved.append(copy)
        }

        let provider = PasteTextProvider(text, probe: probe)
        let temporary = NSPasteboardItem()
        let transient = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
        let token = makeToken()
        guard temporary.setDataProvider(provider, forTypes: [.string]),
              temporary.setData(token, forType: transient),
              board.changeCount == original else { return nil }
        // AX calls can stall until the host kills the helper. Keep the original
        // clipboard intact throughout those calls, even after snapshotting.
        do {
            try validate()
        } catch {
            // A newer copy also vetoes the host's automatic copy fallback.
            guard board.changeCount == original else { return nil }
            throw error
        }
        guard board.changeCount == original else { return nil }
        let cleared = board.clearContents()
        @discardableResult func restore(_ generation: Int) -> Bool {
            guard board.changeCount == generation else { return false }
            let empty = board.clearContents()
            return saved.isEmpty || (board.changeCount == empty && board.writeObjects(saved))
        }
        guard board.changeCount == cleared, board.writeObjects([temporary]) else {
            restore(cleared)
            return nil
        }
        let generation = board.changeCount
        func owns() -> Bool {
            // Reading .string here would satisfy the promise ourselves.
            board.changeCount == generation && board.data(forType: transient) == token &&
                board.changeCount == generation
        }
        guard owns() else {
            restore(cleared)
            return nil
        }
        return TemporaryPaste(owns: owns, finish: { posted in
            defer { probe?.detach() }
            if posted {
                // Pump AppKit callbacks while the target handles Command-V.
                // Allow at least 400 ms, including a grace period after the read.
                for tick in 1...30 {
                    guard board.changeCount == generation else { return }
                    wait(0.05)
                    if tick >= 5 && provider.wasRead { break }
                }
                guard owns() else { return }
                guard provider.wasRead else {
                    // A slow target may still paste. Leave real text on the board
                    // before the helper exits and its provider disappears.
                    probe?.detach()
                    _ = board.string(forType: .string)
                    return
                }
                wait(0.15)
            }
            if owns() {
                let restored = restore(generation)
                if posted && restored { probe?.didRestore() }
            }
        })
    }
}

// Check the Command layer, including layouts such as Dvorak-QWERTY ⌘.
// Search only printable key positions. Never use Return (36).
func pasteKey(translated: (CGKeyCode) -> UniChar?) -> CGKeyCode? {
    func isV(_ code: CGKeyCode) -> Bool {
        guard let character = translated(code) else { return false }
        return character == 0x76 || character == 0x56
    }
    if isV(9) { return 9 }
    return (CGKeyCode(0)...47).first { $0 != 36 && $0 != 9 && isV($0) }
}

func currentPasteKey() -> CGKeyCode? {
    // Request the underlying keyboard layout even when an IME is active.
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
          let property = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData)
    else { return nil }
    let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue()
    guard CFDataGetLength(data) >= MemoryLayout<UCKeyboardLayout>.size,
          let bytes = CFDataGetBytePtr(data) else { return nil }
    let keyboard = UInt32(LMGetKbdType())
    return withExtendedLifetime(data) {
        let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
        return pasteKey { code in
            var state: UInt32 = 0
            var length: Int = 0
            var character: UniChar = 0
            let status = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), UInt32(cmdKey >> 8),
                                        keyboard, UInt32(kUCKeyTranslateNoDeadKeysMask),
                                        &state, 1, &length, &character)
            return status == noErr && length == 1 && state == 0 ? character : nil
        }
    }
}

func pasteModifiersReleased() -> Bool {
    let flags = CGEventSource.flagsState(.combinedSessionState)
    return flags.intersection([.maskCommand, .maskControl, .maskAlternate, .maskShift, .maskSecondaryFn]).isEmpty
}

func pauseForPasteRelease() {
    Thread.sleep(forTimeInterval: 0.01)
}

func waitForPasteRelease(released: () -> Bool = pasteModifiersReleased,
                         pause: () -> Void = pauseForPasteRelease) -> Bool {
    for _ in 0..<75 {
        if released() { return true }
        pause()
    }
    return released()
}

// The helper handles one request. Keep signal handling free of AppKit calls.
private var pasteCancelled: sig_atomic_t = 0

enum PasteRejection: String, Error {
    case focus = "focus-changed"
    case permission
    case layout = "unsupported-write"
    case cancelled = "pasteboard-changed"
    case modifiersHeld = "pasteboard-unavailable"
}

// A field rejection can prompt the host to copy the transcript. A newer
// copy must veto that fallback even if lookup never reaches the ready phase.
struct ClipboardGeneration {
    private let count: () -> Int
    private let initial: Int

    init(count: @escaping () -> Int = { NSPasteboard.general.changeCount }) {
        self.count = count
        initial = count()
    }

    var unchanged: Bool { count() == initial }

    // The host can expire the request after binding, before sending text.
    func bindingStatus(for method: WriteMethod?) -> String {
        method == .selectedText || unchanged ? "ready" : "pasteboard-changed"
    }

    func rejection(_ reason: String) -> String {
        unchanged ? reason : "pasteboard-changed"
    }
}

// A closed host pipe must never terminate this process while it owns the pasteboard.
private func writeLine(_ line: String, to descriptor: Int32) {
    let previous = signal(SIGPIPE, SIG_IGN)
    defer { signal(SIGPIPE, previous) }
    line.withCString { _ = Darwin.write(descriptor, $0, line.utf8.count) }
}

private func reportPasteSent() { writeLine("paste-sent\n", to: STDOUT_FILENO) }

// Build the entire chord before touching the clipboard. Once dispatch starts
// always release both keys on the same PID. Posting offers no receipt.
func shortcutPaste(_ text: String, in app: ForegroundApplication, clipboard: ClipboardGeneration,
                   validate: @escaping () throws -> Bool, foreground: @escaping () -> ForegroundApplication? = foregroundApplication,
                   authorized: @escaping () -> Bool = canPostPaste,
                   secureInput: @escaping () -> Bool = { IsSecureEventInputEnabled() },
                   modifiersReleased: @escaping () -> Bool = pasteModifiersReleased,
                   pause: () -> Void = pauseForPasteRelease,
                   prepare: (String, () throws -> Void) throws -> TemporaryPaste?,
                   resolveKey: @escaping () -> CGKeyCode? = currentPasteKey,
                   post: (CGEvent, pid_t) -> Void = { $0.postToPid($1) },
                   onSent: () -> Void = reportPasteSent) -> String {
    guard clipboard.unchanged else { return "pasteboard-changed" }
    guard app.pid > 0, app.bundleIdentifier != "dev.crossrecorder.app", foreground() == app else {
        return clipboard.rejection("focus-changed")
    }
    guard authorized() else { return clipboard.rejection("permission") }
    if secureInput() { return clipboard.rejection(TargetFailure.protectedField.rawValue) }
    guard let key = resolveKey(), let source = CGEventSource(stateID: .privateState),
          let command = CGEvent(keyboardEventSource: source, virtualKey: 55, keyDown: true),
          let down = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: false),
          let release = CGEvent(keyboardEventSource: source, virtualKey: 55, keyDown: false)
    else { return clipboard.rejection("unsupported-write") }
    command.flags = .maskCommand
    down.flags = .maskCommand
    up.flags = .maskCommand
    release.flags = []
    // A copy made while waiting must veto the host's copy fallback, even
    // when focus also moves. Keep the same generation until we take ownership.
    let released = waitForPasteRelease(released: modifiersReleased, pause: pause)
    guard clipboard.unchanged else { return "pasteboard-changed" }
    guard released else { return "pasteboard-unavailable" }
    func checkTarget() throws {
        guard try validate(), foreground() == app else { throw PasteRejection.focus }
        guard authorized() else { throw PasteRejection.permission }
        if secureInput() { throw TargetFailure.protectedField }
        guard resolveKey() == key else { throw PasteRejection.layout }
        guard clipboard.unchanged else { throw PasteRejection.cancelled }
        guard modifiersReleased() else { throw PasteRejection.modifiersHeld }
    }
    // Cancellation during the last AX reads must still run clipboard cleanup.
    pasteCancelled = 0
    let previous = signal(SIGTERM) { _ in pasteCancelled = 1 }
    defer { signal(SIGTERM, previous) }
    let paste: TemporaryPaste
    do {
        try checkTarget()
        guard let prepared = try prepare(text, {
            try checkTarget()
            guard pasteCancelled == 0 else { throw PasteRejection.cancelled }
        }) else { return "pasteboard-unavailable" }
        paste = prepared
    } catch {
        guard clipboard.unchanged else { return "pasteboard-changed" }
        if let failure = error as? TargetFailure { return failure.rawValue }
        if let rejection = error as? PasteRejection { return rejection.rawValue }
        return "pasteboard-unavailable"
    }
    var sent = false
    defer { paste.finish(sent) }
    let stillFront = foreground() == app
    guard paste.owns() else { return "pasteboard-changed" }
    guard stillFront else { return "focus-changed" }
    if secureInput() { return TargetFailure.protectedField.rawValue }
    guard modifiersReleased() else { return "pasteboard-unavailable" }
    // Once committed, finish the chord and cleanup even if the host cancels.
    signal(SIGTERM, SIG_IGN)
    guard pasteCancelled == 0 else { return "pasteboard-changed" }
    for event in [command, down, up, release] { post(event, app.pid) }
    sent = true
    onSent()
    return "paste-sent"
}

// Match KeyboardEvent.code positions, even with an IME or a non-US input source.
// The host receives recognized gestures, never arbitrary keystrokes.
private struct DictationBinding: Equatable {
    static let modifiers: CGEventFlags = [.maskCommand, .maskControl, .maskAlternate, .maskShift]
    private static let positions: [String: Int] = [
        "A": kVK_ANSI_A, "B": kVK_ANSI_B, "C": kVK_ANSI_C, "D": kVK_ANSI_D, "E": kVK_ANSI_E,
        "F": kVK_ANSI_F, "G": kVK_ANSI_G, "H": kVK_ANSI_H, "I": kVK_ANSI_I, "J": kVK_ANSI_J,
        "K": kVK_ANSI_K, "L": kVK_ANSI_L, "M": kVK_ANSI_M, "N": kVK_ANSI_N, "O": kVK_ANSI_O,
        "P": kVK_ANSI_P, "Q": kVK_ANSI_Q, "R": kVK_ANSI_R, "S": kVK_ANSI_S, "T": kVK_ANSI_T,
        "U": kVK_ANSI_U, "V": kVK_ANSI_V, "W": kVK_ANSI_W, "X": kVK_ANSI_X, "Y": kVK_ANSI_Y,
        "Z": kVK_ANSI_Z, "Space": kVK_Space,
        "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
        "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        "F1": kVK_F1, "F2": kVK_F2, "F3": kVK_F3, "F4": kVK_F4, "F5": kVK_F5,
        "F6": kVK_F6, "F7": kVK_F7, "F8": kVK_F8, "F9": kVK_F9, "F10": kVK_F10,
        "F11": kVK_F11, "F12": kVK_F12, "F13": kVK_F13, "F14": kVK_F14, "F15": kVK_F15,
        "F16": kVK_F16, "F17": kVK_F17, "F18": kVK_F18, "F19": kVK_F19, "F20": kVK_F20,
    ]
    let key: Int64
    let flags: CGEventFlags
    let functionKey: Bool

    init?(_ value: String) {
        if value == "Fn" || value == "Fn+Space" {
            key = Int64(value == "Fn" ? kVK_Function : kVK_Space)
            flags = .maskSecondaryFn
            functionKey = false
            return
        }
        let parts = value.components(separatedBy: "+")
        guard let name = parts.last, let code = Self.positions[name] else { return nil }
        var required: CGEventFlags = []
        for part in parts.dropLast() {
            let flag: CGEventFlags
            switch part {
            case "CommandOrControl": flag = .maskCommand
            case "Control": flag = .maskControl
            case "Alt": flag = .maskAlternate
            case "Shift": flag = .maskShift
            default: return nil
            }
            guard required.insert(flag).inserted else { return nil }
        }
        let isFunction = name.hasPrefix("F") && name.count > 1
        guard isFunction || !required.subtracting(.maskShift).isEmpty,
              !(code == kVK_ANSI_V && required == .maskCommand) else { return nil }
        key = Int64(code)
        flags = required
        functionKey = isFunction
    }

    func matches(_ code: Int64, _ event: CGEventFlags) -> Bool {
        // Function keys can carry secondaryFn even when Globe was never pressed.
        let mask = functionKey ? Self.modifiers : Self.modifiers.union(.maskSecondaryFn)
        return key == code && event.intersection(mask) == flags
    }
}

struct GlobeGesture {
    private let hold: DictationBinding
    private let handsFree: DictationBinding
    private(set) var held = false
    private var locked = false
    private var consumed = Set<Int64>()

    init?(arguments: [String]) {
        let keys = arguments.isEmpty ? ["Fn", "Fn+Space"] : arguments
        guard keys.count == 2, keys[1] != "Fn",
              let first = DictationBinding(keys[0]), let second = DictationBinding(keys[1]),
              first != second else { return nil }
        hold = first
        handsFree = second
    }

    mutating func reset() {
        held = false
        locked = false
        consumed.removeAll()
    }

    func missedRelease() -> Bool {
        guard held else { return false }
        let flags = CGEventSource.flagsState(.hidSystemState)
        return !flags.isSuperset(of: hold.flags) ||
            (hold.key != Int64(kVK_Function) && !CGEventSource.keyState(.hidSystemState, key: CGKeyCode(hold.key)))
    }

    mutating func handle(_ type: CGEventType, key: Int64, flags: CGEventFlags,
                         repeated: Bool, timestamp: UInt64 = 0, send: (String) -> Void) -> Bool {
        if type == .flagsChanged {
            if hold.key == Int64(kVK_Function) {
                guard key == hold.key else { return false }
                if flags.contains(.maskSecondaryFn) {
                    guard !held && hold.matches(key, flags) else { return held }
                    held = true
                    locked = false
                    send("down")
                } else {
                    guard held else { return false }
                    held = false
                    // CGEvent timestamps are nanoseconds since boot. A lock
                    // makes this release irrelevant to the eventual stop.
                    let micros = timestamp / 1_000
                    let timed = !locked && micros > 0 && flags.intersection(DictationBinding.modifiers).isEmpty
                    send(timed ? "up:\(micros)" : "up")
                }
                return true
            }
            // Releasing a required modifier ends the hold, but its own release
            // belongs to the foreground app. Still swallow the original key-up.
            if held && !flags.isSuperset(of: hold.flags) {
                held = false
                send("up")
            }
            return false
        }
        if type == .keyUp {
            guard consumed.remove(key) != nil else { return false }
            if held && key == hold.key {
                held = false
                send("up")
            }
            return true
        }
        guard type == .keyDown else { return false }
        if repeated { return consumed.contains(key) }
        consumed.remove(key)
        if hold.matches(key, flags) {
            if !held {
                held = true
                send("down")
            }
        } else {
            // Default Fn+Space needs an actual Globe press, not just a secondaryFn flag.
            if hold.key == Int64(kVK_Function) && handsFree.flags.contains(.maskSecondaryFn) && !held {
                return false
            }
            // While promoting a hold, allow the modifiers still needed by the
            // hold itself. Never drop shared or unrelated modifiers.
            let extra = hold.flags.subtracting(handsFree.flags)
            guard handsFree.matches(key, held ? flags.subtracting(extra) : flags) else { return false }
            if held { locked = true }
            send(held ? "lock" : "toggle")
        }
        consumed.insert(key)
        return true
    }
}

#if !DICTATION_TARGET_TEST
private final class GlobeMonitor {
    var gesture: GlobeGesture
    var tap: CFMachPort?
    // Older hosts only recognize the bare "up" message.
    private let timed = ProcessInfo.processInfo.environment["CROSS_RECORDER_FN_TIMING"] == "1"

    init(_ gesture: GlobeGesture) {
        self.gesture = gesture
    }

    func send(_ message: String) {
        print(message)
        fflush(stdout)
    }

    func reset() {
        gesture.reset()
        send("reset")
    }

    func run() -> Never {
        guard AXIsProcessTrusted() else { exit(1) }
        let mask = [CGEventType.flagsChanged, .keyDown, .keyUp].reduce(CGEventMask(0)) {
            $0 | (CGEventMask(1) << $1.rawValue)
        }
        tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
            options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, context in
                let monitor = Unmanaged<GlobeMonitor>.fromOpaque(context!).takeUnretainedValue()
                if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                    monitor.reset()
                    if let tap = monitor.tap { CGEvent.tapEnable(tap: tap, enable: true) }
                } else if monitor.gesture.handle(type, key: event.getIntegerValueField(.keyboardEventKeycode),
                            flags: event.flags, repeated: event.getIntegerValueField(.keyboardEventAutorepeat) != 0,
                            timestamp: monitor.timed && type == .flagsChanged ? event.timestamp : 0,
                            send: monitor.send) {
                    return nil
                }
                return Unmanaged.passUnretained(event)
            }, userInfo: Unmanaged.passUnretained(self).toOpaque())
        guard let tap = tap, let source = CFMachPortCreateRunLoopSource(nil, tap, 0) else { exit(1) }
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        guard CGEvent.tapIsEnabled(tap: tap) else { exit(1) }
        // A closed pipe also covers an abrupt host exit.
        DispatchQueue.global().async {
            _ = FileHandle.standardInput.readDataToEndOfFile()
            exit(0)
        }
        // Sleep or Secure Input can swallow key-up without disabling the tap.
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.willSleepNotification,
            object: nil, queue: .main) { [self] _ in reset() }
        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [self] _ in
            if gesture.missedRelease() {
                reset()
            }
        }
        send("ready")
        CFRunLoopRun()
        exit(1)
    }
}

if CommandLine.arguments.dropFirst().first == "--watch-fn" {
    guard let gesture = GlobeGesture(arguments: Array(CommandLine.arguments.dropFirst(2))) else { exit(1) }
    GlobeMonitor(gesture).run()
}
let trusted = AXIsProcessTrusted()
// A short String can become inline machine instructions. Keep the exact
// selector available for the host's compatibility check before launch.
let windowTermsFlag: StaticString = "--window-terms"
if CommandLine.arguments.dropFirst().elementsEqual([windowTermsFlag.description]) {
    let terms = focusedWindowTerms(trusted: trusted)
    FileHandle.standardOutput.write((try? JSONEncoder().encode(terms)) ?? Data("[]".utf8))
    exit(0)
}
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
guard let request = InsertionRequest(arguments: CommandLine.arguments.dropFirst()) else { exit(1) }
guard trusted else { print("permission"); exit(0) }
let clipboard = ClipboardGeneration()
func reject(_ reason: String) -> Never {
    print(clipboard.rejection(reason))
    exit(0)
}
guard let originalApp = foregroundApplication() else { reject("focus-unavailable") }
guard request.accepts(foregroundPID: originalApp.pid) else { reject("focus-changed") }
if originalApp.bundleIdentifier != "dev.crossrecorder.app" && IsSecureEventInputEnabled() {
    reject(TargetFailure.protectedField.rawValue)
}
let snapshot = FocusSnapshot()
let bound: (Target, WriteMethod, InsertionPoint)?
switch focusedTarget(in: originalApp, binding: true, snapshot: snapshot) {
case .success(let field):
    switch eligibility(field, in: originalApp) {
    case .success(let method):
        guard let caret = insertionPoint(for: method, read: { readAttribute(field.element, $0) })
        else { reject("unsupported-caret") }
        bound = (field, method, caret)
    case .failure(let reason):
        guard reason == .role, snapshot.allowsShortcut(in: originalApp, failure: .missing)
        else { reject(reason.rawValue) }
        bound = nil
    }
case .failure(let reason):
    guard snapshot.allowsShortcut(in: originalApp, failure: reason) else { reject(reason.rawValue) }
    bound = nil
}
if bound?.1 != .selectedText && snapshot.window == nil {
    do { snapshot.window = try WindowFocus().current(originalApp.pid) }
    catch FocusFailure.busy { /* The foreground PID is the only available identity. */ }
    catch { reject("focus-unavailable") }
}
if bound?.1 == .terminalShortcut && snapshot.window == nil { reject("focus-unavailable") }
if originalApp.bundleIdentifier != "dev.crossrecorder.app" && IsSecureEventInputEnabled() {
    reject(TargetFailure.protectedField.rawValue)
}
guard foregroundApplication() == originalApp else { reject("focus-changed") }
// Keep the direct-write shortcut's release check during binding.
// External targets wait once in shortcutPaste, after receiving the text.
if request != .dictation && bound?.1 == .selectedText && (!waitForPasteRelease() || foregroundApplication() != originalApp) {
    reject("focus-changed")
}
// FileHandle writes directly to the pipe without buffered stdio.
let bindingStatus = clipboard.bindingStatus(for: bound?.1)
FileHandle.standardOutput.write(Data("\(bindingStatus)\n".utf8))
guard bindingStatus == "ready" else { exit(0) }
let input = FileHandle.standardInput.readDataToEndOfFile()
if input.isEmpty { exit(0) }
guard AXIsProcessTrusted() else { reject("permission") }
guard let text = String(data: input, encoding: .utf8),
      text.rangeOfCharacter(from: .controlCharacters.union(.newlines)) == nil
else { reject("failed") }
let release = getenv("CROSS_RECORDER_FN_RELEASE_US").map { String(cString: $0) }
let pasteProbe = PasteTiming(enabled: getenv("CROSS_RECORDER_PASTE_TIMING").map { String(cString: $0) } == "1",
                             request: request, bundle: originalApp.bundleIdentifier, releaseMicros: release)
    .map { PasteProbe($0, app: originalApp, window: snapshot.window, bound: bound, inserted: text.utf16.count) }
func dispatchedPaste() {
    let now = uptimeMicros()
    reportPasteSent()
    pasteProbe?.dispatched(at: now)
}
func reportShortcut(_ status: String) {
    guard status == "paste-sent" else { print(status); return }
    // shortcutPaste has finished clipboard cleanup. Its stdout status stands
    // even when no timing evidence is available or the timing pipe is closed.
    pasteProbe?.report()
}
let preparePaste: (String, () throws -> Void) throws -> TemporaryPaste? = { value, validate in
    try TemporaryPaste.prepare(value, probe: pasteProbe,
                               token: request.pasteToken(for: originalApp.bundleIdentifier, releaseMicros: release),
                               validate: validate)
}
guard let (target, method, caret) = bound else {
    reportShortcut(shortcutPaste(text, in: originalApp, clipboard: clipboard, validate: {
        snapshot.stillUnidentified(in: originalApp)
    }, prepare: preparePaste, onSent: dispatchedPaste))
    exit(0)
}
if method != .selectedText {
    reportShortcut(shortcutPaste(text, in: originalApp, clipboard: clipboard, validate: {
        guard case .success(let current) = focusedTarget(in: originalApp, binding: false),
              current.matches(target), try eligibility(current, in: originalApp).get() == method
        else { return false }
        if let pinned = snapshot.window {
            // focusedTarget confirms a renderer with both system and app focus.
            do { try WindowFocus().check(pinned, pid: originalApp.pid, field: target, appConfirmation: current) }
            catch { return false }
        }
        return insertionPoint(for: method, read: { readAttribute(current.element, $0) }) == caret
    }, prepare: preparePaste, onSent: dispatchedPaste))
    exit(0)
}
guard case .success(let current) = focusedTarget(in: originalApp, binding: false),
      current.matches(target) else { reject("focus-changed") }
switch eligibility(current, in: originalApp) {
case .success(let choice) where choice == method: break
case .success: reject("unsupported-write-access")
case .failure(let reason): reject(reason.rawValue)
}

guard let position = insertionPoint(for: method, read: { readAttribute(target.element, $0) })
else { reject("unsupported-caret") }
guard position == caret,
      foregroundApplication() == originalApp
else { reject("focus-changed") }

// Only the recorder’s own Practice field uses AXSelectedText directly.
// Even a permission error after an attempted write must not trigger local insertion.
switch AXUIElementSetAttributeValue(target.element, kAXSelectedTextAttribute as CFString,
                                   text as CFString) {
case .success: print("inserted")
case .attributeUnsupported, .notImplemented: reject("unsupported-write")
default: print("failed")
}
#endif
#endif
