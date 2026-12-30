#if DICTATION_TARGET_TEST
func expect(_ result: @autoclosure () -> Bool, _ message: String) {
    if !result() { fatalError(message) }
}

expect(InsertionRequest(arguments: []) == .dictation, "Allow ordinary dictation")
expect(InsertionRequest(arguments: ["--paste-last"]) == .pasteLast, "Keep the existing shortcut")
let menuPaste = InsertionRequest(arguments: ["--paste-last-pid=1234"])
expect(menuPaste?.accepts(foregroundPID: 1234) == true, "Allow only the original menu destination")
expect(menuPaste?.accepts(foregroundPID: 4321) == false, "Refuse to rebind after a focus change")
expect(InsertionRequest(arguments: ["--paste-last-pid=2147483647"]) == .menuPaste(.max),
       "Accept the largest positive signed process identifier")
for value in ["", "0", "-1", "+1", "01", "1.0", " 1", "1 ", "1\n", "1e2", "１２３", "2147483648"] {
    expect(InsertionRequest(arguments: ["--paste-last-pid=\(value)"]) == nil, "Require a positive decimal PID")
}
for args in [["--unknown"], ["--paste-last-pid"], ["--paste-last-pid", "1"],
             ["--paste-last", "--paste-last-pid=1"], ["--paste-last-pid=1", "--paste-last-pid=1"]] {
    expect(InsertionRequest(arguments: args[...]) == nil, "Reject unknown or additional selectors")
}

let timerBundle = "dev.crossrecorder.app.paste-timer"
let deliveries: [(InsertionRequest, String)] = [(.dictation, "auto:"), (.pasteLast, "retry:"), (.menuPaste(1234), "retry:")]
for (request, prefix) in deliveries {
    let id = UUID()
    expect(request.pasteToken(for: timerBundle, id: id) == Data((prefix + id.uuidString).utf8),
           "Keep untimed automatic and retry deliveries distinct")
    let timed = request == .dictation ? "fn:123456:" : prefix
    expect(request.pasteToken(for: timerBundle, releaseMicros: "123456", id: id) == Data((timed + id.uuidString).utf8),
           "Only automatic dictation can carry a release time")
    for invalid in ["", "0", "-1", "+1", "01", "1.0", " 1", "1\n", "42:3", "9007199254740992"] {
        expect(request.pasteToken(for: timerBundle, releaseMicros: invalid, id: id) == Data((prefix + id.uuidString).utf8),
               "Invalid release metadata must still allow a normal paste")
    }
    for bundle in ["com.apple.TextEdit", "dev.crossrecorder.app", timerBundle + ".other"] {
        expect(request.pasteToken(for: bundle, releaseMicros: "123456", id: id) == Data(id.uuidString.utf8),
               "All other destinations keep the bare UUID")
    }
}

func checkPasteTiming() {
    func sample(_ release: String? = "1000", enabled: Bool = true, request: InsertionRequest = .dictation,
                bundle: String = "com.apple.TextEdit") -> PasteTiming? {
        PasteTiming(enabled: enabled, request: request, bundle: bundle, releaseMicros: release)
    }
    expect(sample(enabled: false) == nil && sample(request: .pasteLast) == nil &&
           sample(request: .menuPaste(42)) == nil && sample(bundle: timerBundle) == nil &&
           sample(bundle: "dev.crossrecorder.app") == nil, "Time only opted-in ordinary external dictations")
    var timing = sample()!
    expect(timing.line(restored: true, verified: true) == nil, "Never report a rejected paste")
    timing.dispatched(at: 1_250)
    let dispatch = "paste-timing:250:-\n"
    expect(timing.line(restored: true, verified: true) == dispatch, "Dispatch alone cannot confirm a change")
    for release in [nil, "", "0", "+1", "01", "1.0", "1\n", "1251", "9007199254740992"] {
        var untimed = sample(release)!
        untimed.dispatched(at: 1_250)
        expect(untimed.line(restored: false, verified: false) == "paste-timing:-:-\n",
               "Never include an untrusted release or the destination")
    }
    var stale = sample()!
    stale.dispatched(at: 300_001_001)
    expect(stale.line(restored: true, verified: true) == "paste-timing:-:-\n", "Ignore an expired release")
    var automatic = sample(nil)!
    automatic.dispatched(at: 1_250)
    automatic.supplied(at: 1_300)
    expect(automatic.observed(at: 2_001_250) && automatic.line(restored: true, verified: true) ==
           "paste-timing:-:2000000\n", "Keep a corroborated change even when the host owns the stop clock")

    var before = sample()!
    before.supplied(at: 1_200)
    before.dispatched(at: 1_250)
    before.supplied(at: 1_300)
    expect(!before.observed(at: 1_400), "A request before dispatch invalidates all subsequent changes")
    var reordered = timing
    expect(!reordered.observed(at: 1_300), "Ignore an edit before the promised text was requested")
    reordered.supplied(at: 1_310)
    expect(!reordered.observed(at: 1_320), "A second edit cannot salvage an unrelated first edit")
    timing.supplied(at: 1_300)
    expect(timing.line(restored: true, verified: true) == dispatch, "A clipboard manager can request the promise")
    var duplicateRead = timing
    duplicateRead.supplied(at: 1_301)
    expect(!duplicateRead.observed(at: 1_302), "Reject multiple delivery requests")
    for invalid in [UInt64(1_299), 2_001_251] {
        var invalidChange = timing
        expect(!invalidChange.observed(at: invalid), "Require a timely change after the provider request")
    }
    expect(timing.observed(at: 1_400), "Allow exactly one post-delivery notification")
    expect(timing.line(restored: false, verified: true) == dispatch, "Exclude a new copy or self-materialization")
    expect(timing.line(restored: true, verified: false) == dispatch, "Do not wait for missing AX evidence")
    expect(timing.line(restored: true, verified: true) == "paste-timing:250:150\n",
           "Report microseconds at the notification, independent of cleanup")
    expect(!timing.observed(at: 1_401) && timing.line(restored: true, verified: true) == dispatch,
           "An additional edit invalidates even an already verified observation")
    var zero = sample()!
    zero.dispatched(at: 1_000)
    zero.supplied(at: 1_000)
    expect(zero.observed(at: 1_000) && zero.line(restored: true, verified: true) == "paste-timing:0:0\n",
           "Keep legitimate zero intervals")
    zero.dispatched(at: 2_000)
    expect(zero.line(restored: true, verified: true) == "paste-timing:0:-\n",
           "Never rebind an observation to a second dispatch")
    let edit = PasteTiming.Edit(caret: 4, length: 7, inserted: "a🌊".utf16.count)
    expect(edit.matches(caret: 7, length: 10), "Measure both deltas in UTF-16 units")
    for (caret, length) in [(nil, 10), (7, nil), (6, 10), (7, 9), (8, 11), (NSNotFound, NSNotFound)] {
        expect(!edit.matches(caret: caret, length: length), "Reject absent or inconsistent metadata")
    }
    expect(!PasteTiming.Edit(caret: 8, length: 7, inserted: 1).matches(caret: 9, length: 8) &&
           !PasteTiming.Edit(caret: 1, length: Int.max, inserted: Int.max).matches(caret: 2, length: 3),
           "Malformed AX numbers cannot overflow or authorize timing")
}
checkPasteTiming()

expect(windowTerms(from: "pnpmでTypeScriptを使う | GitHub") == ["pnpm", "TypeScript", "GitHub"],
       "Preserve Latin terms next to Japanese text")
expect(windowTerms(from: "New Tab — SQL sql CSS Node.js pnpm") == ["SQL", "CSS", "Node.js"],
       "Deduplicate ignoring case and keep at most three terms")
for title in ["", "Read the notes for our next meeting", "https://example.test/GitHub",
              "UserName@example.test", "/Users/PrivateName/Notes", "ghp_PrivateValue",
              "API key PrivateValue", "Password: PrivateValue", "Bearer PrivateValue",
              "LongIdentifierThatShouldStayPrivate", String(repeating: "日本語", count: 100) + "SQL"] {
    expect(windowTerms(from: title).isEmpty, "Ignore prose, sensitive tokens and long titles")
}

expect(windowTerms(from: "pnpm-lock.yaml — project — Visual Studio Code") == ["pnpm"],
       "Keep the package manager spelling without adding editor or filename words")
expect(windowTerms(from: "【npm-lock.json】pnpm-lock.ymlとPNPM") == ["npm", "pnpm"],
       "Recognize the lockfile shape and preserve the first spelling")
expect(windowTerms(from: "pnpm、TypeScriptとNode.js") == ["pnpm", "TypeScript", "Node.js"],
       "Handle Japanese punctuation and particles without a space")
expect(windowTerms(from: "「C++」とC#、F#") == ["C++", "C#", "F#"],
       "Keep language symbols intact")
expect(windowTerms(from: "OAuth2をIPv6とk8sで試す") == ["OAuth2", "IPv6", "k8s"],
       "Keep short version numbers and numeronyms")
expect(windowTerms(from: "TypeScript — Keyboard Shortcuts") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — User Keyboard Shortcuts") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — CUSTOMER KEYBOARD") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — Client Keynote") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — Login CodeEditor") == ["TypeScript", "CodeEditor"] &&
       windowTerms(from: "TypeScript — KEYBOARD SHORTCUTS") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — HOTKEYS") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — MONKEYTYPE") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — useKeyboard.ts") == ["TypeScript"] &&
       windowTerms(from: "VirtualKeyboard") == ["VirtualKeyboard"] &&
       windowTerms(from: "TypeScript — useHotkeyHandler.ts") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — useHotKeyHandler.ts") == ["TypeScript"] &&
       windowTerms(from: "TypeScript — KeyDown") == ["TypeScript", "KeyDown"] &&
       windowTerms(from: "MonkeyType") == ["MonkeyType"] &&
       windowTerms(from: "pnpm — Keynote") == ["pnpm"] &&
       windowTerms(from: "KeyboardLayout（OAuth2）") == ["KeyboardLayout", "OAuth2"],
       "Ordinary words containing key must not suppress the other hints")
expect(windowTerms(from: "OAuth2０ C++１７ pnpm-lock.yaml．bak C#７ TypeScriptＸ") == [],
       "Width variants must not split identifiers into plausible fragments")
expect(windowTerms(from: "C++١٧ OAuth2٠ C#७ ๑pnpm-lock.yaml") == [],
       "Keep non-ASCII number extensions attached until validation")
expect(windowTerms(from: "TypeScript一覧 GitHub一覧 pnpm-lock.yaml一覧") == ["TypeScript", "GitHub", "pnpm"],
       "Japanese words that begin with a Han numeral still delimit a term")
expect(windowTerms(from: "Vue.js、Next.js、i18n、a11y") == ["Vue.js", "Next.js", "i18n"],
       "Limit the combined forms to three in title order")
expect(windowTerms(from: "pnpm-lock.yaml PNPM C++ C++ C# Node.js") == ["pnpm", "C++", "C#"],
       "Deduplicate before applying the limit")
expect(windowTerms(from: "SpeechRecognizer SpeechRecognizers") == ["SpeechRecognizer"],
       "Keep 16-byte terms without truncating longer names")
expect(windowTerms(from: "C# IDisposable — TypeScript") == ["C#", "IDisposable", "TypeScript"] &&
       windowTerms(from: "UIDevice") == ["UIDevice"],
       "ID within a type name is not an identifier label")
expect(windowTerms(from: "TypeScript！pnpm？C++！") == ["TypeScript", "pnpm", "C++"],
       "Question and exclamation marks separate names in Japanese text")
expect(windowTerms(from: "a11y、l10n、IPv4") == ["a11y", "l10n", "IPv4"],
       "Allow known technical spellings with digits")
expect(windowTerms(from: "AVCaptureSession と GitHub") == ["AVCaptureSession", "GitHub"] &&
       windowTerms(from: "URLSession、HTTPCookie") == ["URLSession", "HTTPCookie"],
       "Framework type names are not standalone session or cookie labels")
for title in ["report-lock.json", "ReleasePlan-lock.yaml", "pnpm.yaml", "pnpm-lock.yaml.bak",
              "ABcde7 q9z f17q", "パスコード ABcde7", "APIキー ABcde7",
              "pnpm-private-lock.yaml", "pnpm-lock.jsonl", ".pnpm-lock.yaml", "pnpm-lock.YAML",
              "C+ C+++ C#7 A# C++17", "OAuth20 OAuth0 Ab123 2359 a012b x0y x1z x95y",
              "Ｃ＋＋ ｐｎｐｍ ｋ８ｓ",
              "customer42 UserID4 build-123 example.net npm.test", "Next.js.example", "foo.js"] {
    expect(windowTerms(from: title).isEmpty, "Never mine arbitrary files, domains, IDs or symbol fragments")
}
for sensitive in ["https://example.test", "UserName@example.test", "example＠example.test",
                  "OAuth2 / C#", "a\\b", "foo_bar", "name=value", "a%20b", "app:note", "\n",
                  "API key", "ＡＰＩ ｋｅｙ", "key", "Access-Key", "SSHKey", "clientSecret", "SessionID", "Token",
                  "sshkey", "PrivateKeyValue", "keyValue", "UserKey", "client-key", "APIKEYFILE",
                  "UserID", "AccountId", "IDcode7", "IDname", "IDvalue", "IDnumber", "IDabc3", "AccessCode", "verification-code", "JWT",
                  "Session", "cookie", "SessionId", "userSessionID", "cookieValue",
                  "credentials.json", ".env.local", "private.pem", "pwd-lock.yaml", "OTP", "ID",
                  "パスワード", "パスコード", "ﾊﾟｽｺｰﾄﾞ", "ワンタイム", "暗証番号", "認証",
                  "APIキー", "ＡＰＩ キー", "API キー", "アクセスキー", "アクセスコード", "サインインコード",
                  "確認コード", "トークン", "秘密鍵", "機密"] {
    expect(windowTerms(from: "pnpm-lock.yaml C++ k8s " + sensitive).isEmpty,
           "An unsafe suffix must veto even a complete set of candidates")
}
let boundedTitle = "C++" + String(repeating: " ", count: 253)
expect(windowTerms(from: boundedTitle) == ["C++"] && windowTerms(from: boundedTitle + "X").isEmpty,
       "Keep the title byte limit")

#if canImport(AppKit)
import AppKit

var globe = GlobeGesture(arguments: [])!
var gestures: [String] = []
func keyEvent(_ type: CGEventType, _ key: Int64, _ flags: CGEventFlags = [], repeatKey: Bool = false,
              timestamp: UInt64 = 0) -> Bool {
    globe.handle(type, key: key, flags: flags, repeated: repeatKey, timestamp: timestamp, send: { gestures.append($0) })
}
expect(!keyEvent(.keyDown, 123, .maskSecondaryFn), "Arrow keys are not Globe")
expect(!keyEvent(.keyDown, 49, .maskSecondaryFn), "A stray secondaryFn flag cannot lock the default hold")
expect(!keyEvent(.flagsChanged, 63, [.maskCommand, .maskSecondaryFn]), "Leave modified Fn alone")
expect(!keyEvent(.keyDown, 49), "Allow normal spaces")
expect(keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Start with Fn")
expect(keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Ignore duplicate Fn")
expect(!keyEvent(.keyDown, 9, [.maskCommand, .maskSecondaryFn]), "Allow Paste while held")
expect(keyEvent(.flagsChanged, 63), "Release ends a hold")
expect(keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Start another hold")
expect(keyEvent(.keyDown, 49, .maskSecondaryFn), "Consume Fn Space")
expect(keyEvent(.flagsChanged, 63, timestamp: 123456789), "Release Fn first")
expect(keyEvent(.keyDown, 49, repeatKey: true), "Suppress space repeat after Fn release")
expect(keyEvent(.keyUp, 49), "Consume matching space release")
expect(!keyEvent(.keyDown, 49), "Leave subsequent spaces alone")
expect(gestures == ["down", "up", "down", "lock", "up"], "Forward only the requested gestures")
gestures.removeAll()
expect(keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Begin an independent Fn hold after locking")
expect(keyEvent(.flagsChanged, 63, timestamp: 123456789), "Stop on the physical Fn release")
expect(keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Begin the next hold")
expect(keyEvent(.flagsChanged, 63, .maskShift, timestamp: 246812345), "Keep modified releases untimed")
expect(gestures == ["down", "up:123456", "down", "up"], "Only a clean Fn release carries whole microseconds")

for invalid in [["Fn"], ["Fn", "Fn"], ["Alt+I", "Alt+I"], ["I", "Alt+Space"], ["Shift+F", "F1"],
                ["Alt+I", "Fn"], ["Alt+Alt+I", "F1"], ["F21", "Fn+Space"], ["F1", "CommandOrControl+V"]] {
    expect(GlobeGesture(arguments: invalid) == nil, "Reject invalid shortcuts before installing the monitor")
}

globe = GlobeGesture(arguments: ["Alt+I", "Control+Space"])!
gestures.removeAll()
expect(!keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Release the old Fn binding")
expect(!keyEvent(.keyDown, 49, .maskSecondaryFn), "Release the old Fn+Space binding")
expect(!keyEvent(.keyDown, 34, [.maskAlternate, .maskShift]), "Other combinations must pass through")
expect(!keyEvent(.keyDown, 34, .maskAlternate, repeatKey: true), "Never start mid-repeat")
expect(keyEvent(.keyDown, 34, .maskAlternate), "Start Option+I")
expect(!keyEvent(.flagsChanged, 58), "Propagate Option release even when it stops the hold")
expect(keyEvent(.keyDown, 34, repeatKey: true), "Do not type I after releasing Option")
expect(keyEvent(.keyUp, 34), "Consume the matching key release")
expect(!keyEvent(.keyDown, 34), "Do not consume normal typing")
expect(!keyEvent(.keyUp, 34), "Do not consume normal releases")
expect(keyEvent(.keyDown, 49, .maskControl), "Start hands-free directly")
expect(keyEvent(.keyDown, 49, .maskControl, repeatKey: true), "Never toggle on repeat")
expect(keyEvent(.keyUp, 49), "Consume hands-free key release")
expect(keyEvent(.keyDown, 49, .maskControl), "Stop hands-free directly")
expect(keyEvent(.keyUp, 49), "Consume second release")
expect(gestures == ["down", "up", "toggle", "toggle"], "No release event for hands-free")

gestures.removeAll()
expect(!keyEvent(.keyDown, 49, [.maskAlternate, .maskControl]), "Outside a hold, require exact modifiers")
expect(keyEvent(.keyDown, 34, .maskAlternate), "Start Option+I")
expect(!keyEvent(.keyDown, 49, [.maskAlternate, .maskControl, .maskShift]), "Extra Shift must pass through")
expect(!keyEvent(.keyDown, 49, .maskAlternate), "Control is required even during the hold")
expect(keyEvent(.keyDown, 49, [.maskAlternate, .maskControl]), "Promote with Control+Space while Option stays down")
expect(keyEvent(.keyUp, 49, .maskAlternate), "Consume the matching hands-free release")
expect(keyEvent(.keyUp, 34), "Release Option+I")
expect(gestures == ["down", "lock", "up"], "Promote once across different modifier combinations")

globe = GlobeGesture(arguments: ["Alt+I", "Alt+Space"])!
gestures.removeAll()
expect(keyEvent(.keyDown, 34, .maskAlternate), "Start hold with a shared modifier")
expect(!keyEvent(.keyDown, 49), "Never drop shared modifiers from the hands-free binding")
expect(keyEvent(.keyDown, 49, .maskAlternate), "Accept shared modifiers")
expect(gestures == ["down", "lock"], "Promote with the shared modifier still held")

globe = GlobeGesture(arguments: ["Alt+I", "Fn+Space"])!
gestures.removeAll()
expect(!keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Leave unassigned Globe alone")
expect(keyEvent(.keyDown, 49, .maskSecondaryFn), "Fn+Space works independently with a custom hold")
expect(gestures == ["toggle"], "Standalone Fn+Space starts hands-free directly")

globe = GlobeGesture(arguments: ["F1", "CommandOrControl+Shift+1"])!
gestures.removeAll()
expect(keyEvent(.keyDown, 122, .maskSecondaryFn), "F1 is a physical key even with secondaryFn")
expect(!keyEvent(.flagsChanged, 56, .maskShift), "Modifiers alone do not end a bare F1 hold")
expect(keyEvent(.keyDown, 18, [.maskCommand, .maskShift]), "Lock a custom hold")
expect(keyEvent(.keyUp, 122), "Release the hold before the lock key")
expect(keyEvent(.keyUp, 18), "Consume the second release as well")
expect(gestures == ["down", "lock", "up"], "Lock without starting another dictation")
globe.reset()
expect(keyEvent(.keyDown, 122), "Reset retains custom settings")
globe.reset()
expect(!keyEvent(.keyUp, 122), "Reset also forgets held keys")

globe = GlobeGesture(arguments: ["Fn+Space", "Alt+I"])!
gestures.removeAll()
expect(!keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Fn alone is unassigned")
expect(keyEvent(.keyDown, 49, .maskSecondaryFn), "Use Fn+Space as a hold")
expect(!keyEvent(.flagsChanged, 63, timestamp: 123456789), "End on Fn release")
expect(keyEvent(.keyUp, 49), "Consume space release")
expect(gestures == ["down", "up"], "Release either key to stop holding")

globe = GlobeGesture(arguments: ["Fn", "Alt+I"])!
gestures.removeAll()
expect(keyEvent(.flagsChanged, 63, .maskSecondaryFn), "Hold Globe")
expect(!keyEvent(.keyDown, 49, .maskSecondaryFn), "Do not intercept an unassigned Space")
expect(keyEvent(.keyDown, 34, [.maskSecondaryFn, .maskAlternate]), "Lock with a custom key while holding Fn")
expect(gestures == ["down", "lock"], "Do not toggle twice")

let customRoles = [kAXGroupRole, "AXWebArea", kAXComboBoxRole]
for role in [kAXTextAreaRole, kAXTextFieldRole] + customRoles {
    expect(reportsEnabledField(role: role, status: .attributeUnsupported, enabled: nil),
           "Allow omitted AXEnabled to proceed to the editability check for \(role)")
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

do {
    let pinned = AXUIElementCreateApplication(5678)
    var active = pinned
    var app = front
    var secure = false
    var owned = true
    var afterTitle: () -> Void = {}
    var reads: [String] = []
    let windows = WindowFocus(read: { element, key in
        reads.append(key)
        switch key {
        case kAXFocusedWindowAttribute: return active
        case kAXTitleAttribute:
            expect(CFEqual(element, pinned), "Only read the pinned window title")
            afterTitle()
            return "pnpmの使い方" as CFString
        default: fatalError("The title probe must not inspect fields or selections")
        }
    }, owned: { _, pid in owned && pid == front.pid })
    func probe(trusted: Bool = true) -> [String] {
        focusedWindowTerms(trusted: trusted, foreground: { app }, secureInput: { secure }, windows: windows)
    }
    expect(probe(trusted: false).isEmpty, "Skip the lookup without Accessibility access")
    app = own
    expect(probe().isEmpty, "Skip the recorder's own window")
    app = front
    secure = true
    expect(probe().isEmpty && reads.isEmpty, "Skip AX reads during Secure Input")
    secure = false
    owned = false
    expect(probe().isEmpty && reads == [kAXFocusedWindowAttribute], "Never inspect a foreign window")
    owned = true
    expect(probe() == ["pnpm"], "Read a stable foreground title")
    afterTitle = { secure = true }
    expect(probe().isEmpty, "Discard terms if Secure Input starts")
    secure = false
    afterTitle = { app = other }
    expect(probe().isEmpty, "Discard terms on a foreground switch")
    app = front
    afterTitle = { active = AXUIElementCreateApplication(6789) }
    expect(probe().isEmpty, "Discard terms on a same-app window switch")
}
let field = Target(element: AXUIElementCreateApplication(front.pid), pid: front.pid)
let webArea = Target(element: AXUIElementCreateSystemWide(), pid: front.pid)
let renderer = Target(element: AXUIElementCreateApplication(other.pid), pid: other.pid)

// Exercise raw AX replies through the same decoder and write policy as a focused text control.
typealias FieldReply = (AXError, CFTypeRef?)
func fieldResult(in app: ForegroundApplication = front, role: String = kAXTextAreaRole,
                 status: AXError = .success, writable: Bool = true, explicitlyEnabled: Bool = true,
                 sameProcess: Bool = true, replies: [String: FieldReply] = [:]) -> Result<WriteMethod, TargetFailure> {
    fieldWriteMethod(in: app, role: role, status: status, writable: writable, explicitlyEnabled: explicitlyEnabled,
                     sameProcess: sameProcess, read: { replies[$0] ?? (.attributeUnsupported, nil) })
}
let absentFlags: [String: FieldReply] = [kAXSubroleAttribute: (.noValue, nil),
                                         "AXProtectedContent": (.noValue, nil), "AXEditable": (.noValue, nil)]
let editable: [String: FieldReply] = ["AXEditable": (.success, kCFBooleanTrue)]
let readOnly: [String: FieldReply] = ["AXEditable": (.success, kCFBooleanFalse)]
// Renderer profiles assume both system and application focus confirmed the same element.
let profiles: [(String, String, Bool)] = [
    ("test.appkit", kAXTextAreaRole, true),
    ("test.search", kAXTextFieldRole, true),
    ("test.web", kAXTextAreaRole, false),
    ("com.google.Chrome", kAXTextFieldRole, false),
    ("test.electron.editor", kAXTextAreaRole, true),
    ("test.generic", kAXTextFieldRole, true)
]
for (identifier, role, sameProcess) in profiles {
    let app = ForegroundApplication(pid: front.pid, bundleIdentifier: identifier)
    var flags = absentFlags
    if identifier == "test.search" {
        flags[kAXSubroleAttribute] = (.success, "AXSearchField" as CFString)
        flags["AXProtectedContent"] = (.success, kCFBooleanFalse)
    }
    for status: AXError in [.success, .attributeUnsupported] {
        for replies: [String: FieldReply] in [flags, editable, [:]] {
            expect(fieldResult(in: app, role: role, status: status, writable: false,
                               sameProcess: sameProcess, replies: replies) == .success(.shortcut),
                   "\(identifier) accepts Paste without a direct AX write")
        }
    }
    expect(fieldResult(in: app, role: role, sameProcess: sameProcess, replies: flags) == .success(.shortcut),
           "\(identifier) uses Paste even with writable selected text")
    flags[kAXSubroleAttribute] = (.success, "AXSecureTextField" as CFString)
    expect(fieldResult(in: app, role: role, sameProcess: sameProcess, replies: flags) == .failure(.protectedField),
           "Block secure fields in \(identifier)")
}
expect(fieldResult(role: kAXButtonRole, replies: editable) == .failure(.role), "Reject unrelated roles")
for role in customRoles {
    let failure: TargetFailure = role == kAXComboBoxRole ? .writeAccess : .role
    expect(fieldResult(role: role, writable: false) == .failure(failure), "Require editing evidence for \(role)")
    expect(fieldResult(role: role, status: .attributeUnsupported, writable: false, replies: editable) == .success(.shortcut),
           "Accept explicitly editable \(role)")
    expect(fieldResult(role: role) == .success(.shortcut), "Accept writable selected text in \(role)")
    expect(fieldResult(role: role, replies: readOnly) == .failure(.writeAccess), "Reject read-only \(role)")
    expect(fieldResult(role: role, replies: ["AXProtectedContent": (.success, kCFBooleanTrue)]) == .failure(.protectedField),
           "Reject protected \(role)")
}
expect(fieldResult(writable: false, explicitlyEnabled: false) == .failure(.writeAccess),
       "Require editing evidence when AXEnabled is absent")
expect(fieldResult(writable: false, explicitlyEnabled: false, replies: editable) == .success(.shortcut),
       "Editing evidence can establish eligibility when AXEnabled is absent")
for status: AXError in [.cannotComplete, .noValue, .apiDisabled, .failure, .invalidUIElement] {
    expect(fieldResult(status: status, writable: false, replies: editable) == .failure(.writeAccess),
           "Failed write checks cannot authorize paste")
}
expect(fieldResult(in: own) == .success(.selectedText), "Practice writes selected text directly")
expect(fieldResult(in: own, sameProcess: false) == .failure(.writeAccess), "Require the Practice process")
for status: AXError in [.success, .attributeUnsupported] {
    expect(fieldResult(in: own, status: status, writable: false, replies: editable) == .failure(.writeAccess),
           "Never send Command-V to Practice")
}
for writable in [false, true] {
    expect(fieldResult(writable: writable, replies: [kAXSubroleAttribute: (.success, "AXSecureTextField" as CFString),
                                                    "AXProtectedContent": (.noValue, nil)]) == .failure(.protectedField),
           "Secure fields remain protected regardless of write capability")
    expect(fieldResult(writable: writable, replies: [kAXSubroleAttribute: (.noValue, nil),
                                                    "AXProtectedContent": (.success, kCFBooleanTrue)]) == .failure(.protectedField),
           "An absent subrole cannot override a protection flag")
    expect(fieldResult(writable: writable, replies: readOnly) == .failure(.writeAccess),
           "Never paste into a read-only control")
}
for key in [kAXSubroleAttribute, "AXProtectedContent", "AXEditable"] {
    let failure: TargetFailure = key == "AXEditable" ? .writeAccess : .protectionUnknown
    let malformed: CFTypeRef = NSNumber(value: 2)
    let payload: CFTypeRef
    switch key {
    case kAXSubroleAttribute: payload = "AXSearchField" as CFString
    case "AXProtectedContent": payload = kCFBooleanFalse
    default: payload = kCFBooleanTrue
    }
    for reply: FieldReply in [(.noValue, payload), (.attributeUnsupported, payload), (.success, nil),
                               (.success, malformed), (.cannotComplete, nil), (.apiDisabled, nil), (.invalidUIElement, nil)] {
        expect(fieldResult(replies: [key: reply]) == .failure(failure),
               "Malformed or unreadable \(key) must block insertion without claiming protection")
    }
}

expect(focusResult(.cannotComplete, value: field.element, owner: { _ in (.success, front.pid) }).0 == .failure,
       "An error accompanied by a value is not an empty busy reply")
expect(focusResult(.success, value: field.element, owner: { _ in (.cannotComplete, 0) }).0 == .failure,
       "Never replace a field whose owner could not be determined")

typealias FocusRead = (AXError, Target?)
final class FocusProbe {
    var snapshot = FocusSnapshot()
    var current = front
    var system: [FocusRead] = []
    var local: [FocusRead] = []
    var electron = true
    var enableStatus: AXError = .success
    var enables = 0
    var waits = 0
    var elapsed: TimeInterval = 0
    var active = false
    var failure: FocusFailure?
    var window: AXUIElement? = AXUIElementCreateApplication(5678)
    lazy var parent: AXUIElement? = self.window
    var parentError: FocusFailure?
    var direct: CFTypeRef?
    var nested: CFTypeRef?
    var focused: CFTypeRef? = kCFBooleanTrue
    var role = kAXTextAreaRole
    var currentWindowError: FocusFailure?
    var windowError: FocusFailure?
    var afterWindow: () -> Void = {}
    var roleReads: [pid_t] = []
    var afterRole: () -> Void = {}

    func readRole(_ pid: pid_t) {
        roleReads.append(pid)
        afterRole()
    }

    var afterSystem: () -> Void = {}
    var afterLocal: () -> Void = {}
    var afterWait: () -> Void = {}

    func resolve(_ app: ForegroundApplication = front, binding: Bool = true) -> Target? {
        snapshot = FocusSnapshot()
        let result = resolveFocusedTarget(
            in: app, binding: binding, snapshot: snapshot, foreground: { self.current },
            readRole: readRole,
            systemFocus: {
                defer { self.afterSystem() }
                expect(!self.system.isEmpty, "Unexpected system focus lookup")
                return self.system.removeFirst()
            },
            appFocus: { pid in
                expect(pid == app.pid, "Ask only the original foreground app")
                defer { self.afterLocal() }
                expect(!self.local.isEmpty, "Unexpected app focus lookup")
                return self.local.removeFirst()
            },
            window: WindowFocus(read: { node, key in
                switch key {
                case kAXFocusedWindowAttribute:
                    if let error = self.currentWindowError { throw error }
                    return self.window
                case kAXWindowAttribute:
                    if let error = self.parentError { throw error }
                    return self.parent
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

let roleSwitch = FocusProbe()
roleSwitch.afterRole = { roleSwitch.current = other }
roleSwitch.system = [(.noValue, nil)]
expect(roleSwitch.resolve() == nil && roleSwitch.failure == .changed && roleSwitch.enables == 0,
       "Recheck the foreground after reading the role before app focus")
for status: AXError in [.noValue, .attributeUnsupported, .cannotComplete] {
    let movedDuringRole = FocusProbe()
    movedDuringRole.system = [(status, nil)]
    movedDuringRole.afterRole = { movedDuringRole.window = AXUIElementCreateApplication(6789) }
    expect(movedDuringRole.resolve() == nil && movedDuringRole.failure == .changed &&
           movedDuringRole.roleReads == [front.pid] && movedDuringRole.waits == 0,
           "Reject a same-app window switch during the role read before looking up app focus")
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
    expect(insertion.resolve(binding: false) == nil && insertion.enables == 0 && insertion.roleReads.isEmpty,
           "Never prepare at insertion")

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
       existing.enables == 0 && existing.roleReads.isEmpty, "Check existing fields without preparing accessibility")
let practice = FocusProbe()
practice.current = own
practice.system = [(.success, field), (.noValue, nil)]
expect(practice.resolve(own)?.pid == own.pid && practice.resolve(own) == nil && practice.roleReads.isEmpty,
       "Allow recorder practice only through system focus")
let browser = FocusProbe()
browser.system = [(.success, renderer), (.success, renderer), (.noValue, nil)]
browser.local = [(.success, renderer), (.success, field), (.success, renderer)]
expect(browser.resolve()?.pid == renderer.pid, "Allow a renderer confirmed in both scopes")
expect(browser.resolve() == nil && browser.resolve() == nil, "Reject unconfirmed foreign fields")

func browserRetry() -> FocusProbe {
    let probe = FocusProbe()
    probe.electron = false
    probe.system = [(.cannotComplete, nil), (.success, renderer)]
    probe.local = [(.cannotComplete, nil), (.success, renderer)]
    return probe
}
let recoveredRenderer = browserRetry()
expect(recoveredRenderer.resolve()?.matches(renderer) == true && recoveredRenderer.waits == 1 &&
       recoveredRenderer.roleReads == [front.pid] && recoveredRenderer.enables == 0,
       "Recover the same renderer in both scopes in the original window after a busy read")
for parent: AXUIElement? in [nil, renderer.element, AXUIElementCreateApplication(6789)] {
    let invalidParent = browserRetry()
    invalidParent.parent = parent
    expect(invalidParent.resolve() == nil && invalidParent.failure == .changed,
           "Require an app-owned AXWindow matching the pinned window")
}
for reply: FocusRead in [(.success, Target(element: field.element, pid: renderer.pid)),
                         (.success, Target(element: renderer.element, pid: front.pid)),
                         (.success, Target(element: renderer.element, pid: 0)), (.noValue, nil)] {
    let unconfirmed = browserRetry()
    unconfirmed.local[1] = reply
    expect(unconfirmed.resolve() == nil && unconfirmed.waits == 1, "Require exact renderer confirmation on retry")
}
let unreadableLocal = FocusProbe()
unreadableLocal.system = [(.noValue, nil)]
unreadableLocal.local = [(.success, field)]
unreadableLocal.parentError = .busy
expect(unreadableLocal.resolve() == nil && unreadableLocal.failure == .busy && unreadableLocal.waits == 0,
       "Never retry after an app field is known but its AXWindow is busy")
let unreadableRenderer = browserRetry()
unreadableRenderer.parentError = .busy
expect(unreadableRenderer.resolve() == nil && unreadableRenderer.failure == .busy && unreadableRenderer.waits == 1,
       "Never replace a confirmed renderer when its window cannot be verified")
let movedRenderer = browserRetry()
movedRenderer.parent = movedRenderer.window
movedRenderer.afterLocal = {
    if movedRenderer.waits == 1 { movedRenderer.window = AXUIElementCreateApplication(6789) }
}
expect(movedRenderer.resolve() == nil && movedRenderer.failure == .changed,
       "Recheck the active window after renderer confirmation")
let recoveredLocal = FocusProbe()
recoveredLocal.system = [(.noValue, nil), (.noValue, nil)]
recoveredLocal.local = [(.success, webArea), (.success, field)]
expect(recoveredLocal.resolve()?.pid == front.pid && recoveredLocal.enables == 1,
       "Recover an app field when system focus stays absent")
let retryError = FocusProbe()
retryError.system = [(.noValue, nil), (.cannotComplete, nil), (.noValue, nil), (.success, field)]
retryError.local = [(.noValue, nil), (.cannotComplete, nil), (.cannotComplete, nil)]
expect(retryError.resolve()?.pid == front.pid && retryError.waits == 3 && retryError.enables == 1,
       "Restart both focus reads after a transient error")
let transient = FocusProbe()
transient.system = [(.cannotComplete, nil), (.success, field)]
transient.local = [(.cannotComplete, nil)]
expect(transient.resolve()?.pid == front.pid && transient.waits == 1 && transient.enables == 0,
       "Recover a transient system error in the same window")
let moved = FocusProbe()
moved.system = [(.cannotComplete, nil), (.success, field)]
moved.local = [(.noValue, nil)]
moved.afterWait = { moved.window = AXUIElementCreateApplication(6789) }
expect(moved.resolve() == nil && moved.failure == .changed && moved.system.count == 1,
       "Do not follow focus to another window after a busy first read")
let unknownWindow = FocusProbe()
unknownWindow.system = [(.noValue, nil)]
unknownWindow.local = [(.cannotComplete, nil)]
unknownWindow.window = nil
expect(unknownWindow.resolve() == nil && unknownWindow.failure == .missing && unknownWindow.waits == 0 &&
       unknownWindow.roleReads.isEmpty && unknownWindow.local.count == 1,
       "Absent system focus needs a known window before preparing the app")
let transientBeforeEnable = FocusProbe()
transientBeforeEnable.system = [(.cannotComplete, nil), (.noValue, nil), (.success, field)]
transientBeforeEnable.local = [(.cannotComplete, nil), (.noValue, nil)]
expect(transientBeforeEnable.resolve()?.pid == front.pid && transientBeforeEnable.enables == 1,
       "Pinning a window must not suppress the Electron request")

func busyProbe(_ local: FocusRead, count: Int = 1) -> FocusProbe {
    let probe = FocusProbe()
    probe.system = Array(repeating: (.cannotComplete, nil), count: count)
    probe.local = Array(repeating: local, count: count)
    return probe
}
for binding in [true, false] {
    let recovered = busyProbe((.success, field))
    if !binding { recovered.direct = field.element }
    let result = recovered.resolve(binding: binding)
    expect(result?.matches(field) == true && recovered.waits == 0 && recovered.enables == 0,
           "Recover the exact app field immediately during binding and insertion")
}
expect(!field.matches(Target(element: field.element, pid: other.pid)) && !field.matches(webArea),
       "A different PID or AX element cannot replace the bound field at insertion")
for invalid: FocusRead in [(.success, renderer), (.success, nil), (.cannotComplete, field), (.apiDisabled, nil)] {
    let probe = busyProbe(invalid)
    expect(probe.resolve() == nil && probe.waits == 0 && probe.enables == 0,
           "Busy system focus cannot excuse a foreign, malformed or denied app reply")
}
let busyUnknown = busyProbe((.success, field))
busyUnknown.window = nil
expect(busyUnknown.resolve() == nil && busyUnknown.failure == .missing && busyUnknown.waits == 0,
       "Require a known window before accepting app focus")
let busyMoved = busyProbe((.success, field))
busyMoved.afterLocal = { busyMoved.window = AXUIElementCreateApplication(6789) }
expect(busyMoved.resolve() == nil && busyMoved.failure == .changed,
       "Pin the original window before asking the app")
let busySwitched = busyProbe((.success, field))
busySwitched.afterLocal = { busySwitched.current = other }
expect(busySwitched.resolve() == nil && busySwitched.failure == .changed,
       "Reject a foreground switch during busy recovery")
let busyParent = busyProbe((.success, field))
busyParent.parent = nil
expect(busyParent.resolve() == nil, "Require the app field's AXWindow at initial binding")
let busyRecheck = busyProbe((.success, field))
busyRecheck.parent = nil
expect(busyRecheck.resolve(binding: false)?.matches(field) == true,
       "Allow revalidation of the same local field with a missing parent")
for active in [true, false] {
    let container = busyProbe((.success, webArea))
    container.active = active
    container.parent = AXUIElementCreateApplication(6789)
    expect(container.resolve() == nil && container.failure == .changed &&
           container.waits == 0 && container.enables == 0,
           "Reject a web area from another window before enabling or retrying")
}
let busyConflict = busyProbe((.success, field))
busyConflict.direct = AXUIElementCreateApplication(6789)
expect(busyConflict.resolve() == nil && busyConflict.failure == .changed, "Reject conflicting window focus")
let busyValidation = busyProbe((.success, field))
busyValidation.windowError = .busy
expect(busyValidation.resolve() == nil && busyValidation.failure == .busy && busyValidation.waits == 0,
       "Do not retry against another field if validation of a known field fails")
let busyStale = busyProbe((.success, field))
busyStale.focused = kCFBooleanFalse
expect(busyStale.resolve(binding: false) == nil, "Recheck AXFocused before insertion")
let busyPractice = FocusProbe()
busyPractice.current = own
busyPractice.system = Array(repeating: (.cannotComplete, nil), count: 4)
expect(busyPractice.resolve(own) == nil && busyPractice.failure == .busy && busyPractice.waits == 3,
       "Recorder practice retries system focus only three times without querying app focus")
let recoveredPractice = FocusProbe()
recoveredPractice.current = own
recoveredPractice.system = [(.cannotComplete, nil), (.success, field), (.cannotComplete, nil)]
expect(recoveredPractice.resolve(own)?.matches(field) == true && recoveredPractice.waits == 1,
       "Recorder practice can recover transient system focus")
expect(recoveredPractice.resolve(own, binding: false) == nil && recoveredPractice.failure == .busy &&
       recoveredPractice.waits == 1, "Never retry recorder practice focus at insertion")
let firstWindowBusy = busyProbe((.cannotComplete, nil))
firstWindowBusy.currentWindowError = .busy
expect(firstWindowBusy.resolve() == nil && firstWindowBusy.failure == .windowBusy &&
       firstWindowBusy.waits == 0 && firstWindowBusy.local.count == 1,
       "Stop immediately when the initial window cannot be pinned")
for system: FocusRead in [(.cannotComplete, nil), (.noValue, nil), (.success, webArea)] {
    let warmup = busyProbe((.cannotComplete, nil), count: 2)
    warmup.system = Array(repeating: system, count: 2)
    warmup.afterWait = {
        if warmup.enables == 1 {
            warmup.system.append(system)
            warmup.local.append((.success, field))
        }
    }
    expect(warmup.resolve()?.matches(field) == true && warmup.waits == 2 && warmup.enables == 1,
           "Request accessibility once after consecutive busy app replies in Electron")

    let insertion = busyProbe((.cannotComplete, nil))
    insertion.system = [system]
    insertion.direct = field.element
    expect(insertion.resolve(binding: false) == nil && insertion.failure == .appBusy &&
           insertion.waits == 0 && insertion.enables == 0,
           "Never use a window-only field or wait for busy app focus during insertion")
}
let persistent = busyProbe((.cannotComplete, nil), count: 4)
persistent.direct = field.element
expect(persistent.resolve() == nil && persistent.failure == .appBusy &&
       persistent.waits == 3 && persistent.enables == 1,
       "Report persistent app focus failure without repeating setup or using window focus")
let lastBusy = busyProbe((.cannotComplete, nil), count: 3)
lastBusy.system.append((.cannotComplete, nil))
lastBusy.local.append((.noValue, nil))
expect(lastBusy.resolve() == nil && lastBusy.failure == .busy,
       "Report the final busy scope even after earlier app focus failures")
let activeBusy = busyProbe((.cannotComplete, nil), count: 2)
activeBusy.active = true
activeBusy.system = [(.noValue, nil), (.noValue, nil), (.success, field)]
activeBusy.direct = field.element
expect(activeBusy.resolve()?.matches(field) == true && activeBusy.waits == 2 && activeBusy.enables == 0,
       "Wait for explicit focus in an active app without restarting accessibility")
for status: AXError in [.apiDisabled, .failure] {
    let deniedBusy = busyProbe((.cannotComplete, nil), count: 2)
    deniedBusy.enableStatus = status
    expect(deniedBusy.resolve() == nil && deniedBusy.failure == (status == .apiDisabled ? .permission : .access) &&
           deniedBusy.waits == 1 && deniedBusy.enables == 1, "Preserve setup failures after busy focus")
}
let movedWhileBusy = busyProbe((.cannotComplete, nil), count: 2)
movedWhileBusy.afterLocal = {
    if movedWhileBusy.waits == 1 { movedWhileBusy.window = AXUIElementCreateApplication(6789) }
}
expect(movedWhileBusy.resolve() == nil && movedWhileBusy.failure == .changed && movedWhileBusy.enables == 0,
       "Recheck the pinned window before setup after a busy app read")
let switchedWhileBusy = busyProbe((.cannotComplete, nil), count: 2)
switchedWhileBusy.afterLocal = { if switchedWhileBusy.waits == 1 { switchedWhileBusy.current = other } }
expect(switchedWhileBusy.resolve() == nil && switchedWhileBusy.failure == .changed && switchedWhileBusy.enables == 0,
       "Stop on a foreground switch before setup after a busy app read")
let delayed = busyProbe((.cannotComplete, nil), count: 3)
delayed.system.append((.cannotComplete, nil))
delayed.local.append((.success, field))
expect(delayed.resolve()?.pid == front.pid && delayed.waits == 3 && delayed.enables == 1 && delayed.roleReads == [front.pid],
       "Allow Electron to publish app focus after transient failures while system focus stays busy")
let busy = busyProbe((.noValue, nil), count: 4)
expect(busy.resolve() == nil && busy.failure == .busy && busy.waits == 3 && busy.enables == 1 &&
       busy.elapsed < 0.2, "Keep persistent busy replies within the Electron startup budget")
let nativeBusy = busyProbe((.cannotComplete, nil), count: 4)
nativeBusy.electron = false
expect(nativeBusy.resolve() == nil && nativeBusy.failure == .appBusy && nativeBusy.enables == 0 && nativeBusy.waits == 3 &&
       nativeBusy.elapsed < 0.2 && nativeBusy.roleReads == [front.pid], "Read the app role just once across retries")
let delayedWebArea = busyProbe((.success, webArea), count: 3)
delayedWebArea.system.append((.success, field))
expect(delayedWebArea.resolve()?.matches(field) == true && delayedWebArea.enables == 1,
       "Do not restart Electron's debounce while a web area waits for its field")
let busyInsertion = busyProbe((.noValue, nil))
busyInsertion.direct = field.element
expect(busyInsertion.resolve(binding: false) == nil && busyInsertion.waits == 0 && busyInsertion.enables == 0,
       "Never wait or substitute a window-only field during busy insertion")

let failed = FocusProbe()
failed.system = [(.noValue, nil), (.noValue, nil)]
failed.local = failed.system
failed.enableStatus = .apiDisabled
expect(failed.resolve() == nil && failed.failure == .permission && failed.waits == 0, "Report revoked permission")
failed.enableStatus = .failure
expect(failed.resolve() == nil && failed.failure == .access && failed.waits == 0, "Stop if enable fails")
let exhausted = FocusProbe()
exhausted.system = Array(repeating: (.noValue, nil), count: 4)
exhausted.local = exhausted.system
expect(exhausted.resolve() == nil && exhausted.failure == .missing && exhausted.enables == 1 &&
       exhausted.waits == 3 && exhausted.elapsed < 0.2, "Bound retries without repeating the accessibility request")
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

for probe in [busy, persistent, firstWindowBusy, unknownWindow, failed, exhausted] {
    expect(probe.snapshot.allowsShortcut(in: front, failure: probe.failure!),
           "Unidentified focus can use a PID-scoped shortcut")
}
for probe in [busyValidation, unreadableLocal, unreadableRenderer, invalidRole] {
    expect(!probe.snapshot.allowsShortcut(in: front, failure: probe.failure!, safe: { _ in false }),
           "A known control must survive failed validation as a veto")
}
for reason: FocusFailure in [.permission, .changed, .unavailable] {
    expect(!FocusSnapshot().allowsShortcut(in: front, failure: reason),
           "Denied, changed or malformed focus is never eligible")
}
expect(!busyPractice.snapshot.allowsShortcut(in: own, failure: .busy), "Never send Paste to practice")
let containers = FocusSnapshot()
containers.observe(webArea)
expect(containers.allowsShortcut(in: front, failure: .missing, safe: { $0.matches(webArea) }),
       "Accept a validated web container")
containers.observe(field)
expect(!containers.allowsShortcut(in: front, failure: .busy, safe: { _ in true }),
       "Reject conflicting AX identities")
for role in ["AXWebArea", kAXGroupRole] {
    expect(plainContainer { $0 == kAXRoleAttribute ? role as CFString : nil }, "Plain containers allow paste")
}
var selection = CFRange(location: 3, length: 1)
let selectedRange = AXValueCreate(.cfRange, &selection)!
func point(_ replies: [String: FieldReply], method: WriteMethod = .terminalShortcut) -> InsertionPoint? {
    insertionPoint(for: method) { replies[$0] ?? (.attributeUnsupported, nil) }
}
func emptyRange(_ location: Int) -> AXValue {
    var range = CFRange(location: location, length: 0)
    return AXValueCreate(.cfRange, &range)!
}
let singular = kAXSelectedTextRangeAttribute
let plural = kAXSelectedTextRangesAttribute
let zero = emptyRange(0)
func observedCaretMatches(_ replies: [String: FieldReply]) -> Bool {
    PasteTiming.Edit(caret: 1, length: 4, inserted: 3).matches(length: 7) { key in
        expect(key == singular || key == plural, "Timing must never request field contents or selected text")
        return replies[key] ?? (.attributeUnsupported, nil)
    }
}
expect(observedCaretMatches([singular: (.success, emptyRange(4))]), "Accept the expected collapsed caret")
for replies: [String: FieldReply] in [
    [:], [singular: (.success, selectedRange)], [singular: (.cannotComplete, nil)],
    [singular: (.success, emptyRange(4)), plural: (.success, [zero] as NSArray)],
    [singular: (.success, emptyRange(4)), plural: (.success, [zero, zero] as NSArray)]
] {
    expect(!observedCaretMatches(replies), "Drop timing for uncertain selection metadata")
}
for attributes: [String: FieldReply] in [
    [:], [singular: (.noValue, nil), plural: (.noValue, nil)],
    [plural: (.success, [] as NSArray), kAXSelectedTextAttribute: (.success, "" as CFString)]
] {
    expect(point(attributes) == .terminal, "A console may omit its cursor")
    expect(point(attributes, method: .shortcut) == .unknown, "Allow missing external caret information")
    expect(point(attributes, method: .selectedText) == nil, "Practice requires a known caret")
}
let pluralOnly: [String: FieldReply] = [plural: (.success, [zero] as NSArray)]
expect(point(pluralOnly, method: .shortcut) == .caret(0), "Pin a caret exposed only through the ranges array")
expect(point(pluralOnly, method: .selectedText) == nil, "Practice requires the singular selection range")
expect(point([singular: (.success, zero)], method: .selectedText) == .caret(0), "Keep direct Practice insertion")
expect(point([singular: (.success, zero), plural: (.success, [zero] as NSArray)], method: .shortcut) == .caret(0),
       "Accept matching selection ranges")
for location in [0, 42, NSNotFound] {
    let attributes: [String: FieldReply] = [singular: (.success, emptyRange(location))]
    expect(point(attributes) == .terminal, "Output may advance the terminal cursor")
    expect(point(attributes, method: .shortcut) == (location == NSNotFound ? nil : .caret(location)),
           "Editors must retain the exact caret")
}
for attributes: [String: FieldReply] in [
    [singular: (.success, selectedRange)],
    [singular: (.success, zero), plural: (.success, [selectedRange] as NSArray)],
    [singular: (.success, zero), plural: (.success, [zero, zero] as NSArray)],
    [singular: (.success, zero), plural: (.success, [emptyRange(1)] as NSArray)],
    [plural: (.success, [selectedRange] as NSArray)],
    [plural: (.success, ["invalid"] as NSArray)],
    [singular: (.success, zero), kAXSelectedTextAttribute: (.success, "offscreen" as CFString)],
    [kAXSelectedTextAttribute: (.success, "selection" as CFString)],
    [singular: (.success, emptyRange(-1))]
] {
    expect(point(attributes) == nil && point(attributes, method: .shortcut) == nil,
           "Reject selections and inconsistent ranges")
}
for key in [singular, plural, kAXSelectedTextAttribute] {
    for reply: FieldReply in [(.cannotComplete, nil), (.success, nil), (.success, kCFBooleanTrue),
                              (.noValue, zero), (.attributeUnsupported, zero)] {
        expect(point([key: reply]) == nil && point([key: reply], method: .shortcut) == nil,
               "Reject failed or malformed selection reads")
    }
}

let unsafeAttributes: [(String, CFTypeRef)] = [
    (kAXRoleAttribute, kAXButtonRole as CFString), (kAXRoleAttribute, kAXTextAreaRole as CFString),
    (kAXEnabledAttribute, kCFBooleanFalse), (kAXEnabledAttribute, "true" as CFString),
    (kAXSubroleAttribute, "AXSecureTextField" as CFString), ("AXProtectedContent", kCFBooleanTrue),
    ("AXEditable", kCFBooleanTrue), (kAXFocusedUIElementAttribute, field.element),
    (kAXSelectedTextAttribute, "selection" as CFString),
    (kAXSelectedTextRangeAttribute, selectedRange),
    (kAXSelectedTextRangesAttribute, [selectedRange] as NSArray)
]
for (key, value) in unsafeAttributes {
    expect(!plainContainer { attribute in
        if attribute == key { return value }
        return attribute == kAXRoleAttribute ? kAXGroupRole as CFString : nil
    }, "Reject unsafe container attribute \(key)")
}
expect(!plainContainer { key in
    if key == kAXRoleAttribute { return kAXGroupRole as CFString }
    throw FocusFailure.busy
}, "A failed protection check cannot authorize a shortcut")

let pinned = AXUIElementCreateApplication(6789)
// At paste time an exact same-process target can omit its parent if the pinned window stays active.
func validatesWindow(_ target: Target, confirmation: Target?, active: AXUIElement? = pinned,
                     parent: AXUIElement? = nil, error: FocusFailure? = nil) -> Bool {
    let windows = WindowFocus(read: { _, key in
        if key == kAXFocusedWindowAttribute { return active }
        expect(key == kAXWindowAttribute, "Only inspect the target parent and active window")
        if let error { throw error }
        return parent
    }, owned: { _, _ in true })
    do {
        try windows.check(pinned, pid: front.pid, field: target, appConfirmation: confirmation)
        return true
    } catch { return false }
}
expect(validatesWindow(field, confirmation: field), "Revalidate the same field without AXWindow")
expect(!validatesWindow(field, confirmation: webArea) && !validatesWindow(field, confirmation: nil),
       "Require exact field confirmation without AXWindow")
expect(!validatesWindow(renderer, confirmation: renderer), "A renderer still needs its parent window")
expect(!validatesWindow(field, confirmation: field, active: nil) &&
       !validatesWindow(field, confirmation: field, active: webArea.element),
       "Never lose the original active window")
expect(!validatesWindow(field, confirmation: field, parent: webArea.element) &&
       !validatesWindow(field, confirmation: field, error: .busy),
       "Conflicting or unreadable parents must block paste")
func recheck(_ active: AXUIElement?, _ response: FocusRead, original: AXUIElement? = pinned) -> Bool {
    let snapshot = FocusSnapshot()
    snapshot.window = original
    let windows = WindowFocus(read: { _, key in key == kAXFocusedWindowAttribute ? active : nil },
                              owned: { _, _ in true })
    return snapshot.stillUnidentified(in: front, windows: windows, focus: { _ in response })
}
for busyKey in [kAXFocusedUIElementAttribute, kAXFocusedWindowAttribute] {
    let snapshot = FocusSnapshot()
    snapshot.window = pinned
    let windows = WindowFocus(read: { _, key in
        if key == busyKey { throw FocusFailure.busy }
        return pinned
    }, owned: { _, _ in true })
    expect(snapshot.stillUnidentified(in: front, windows: windows, focus: { _ in (.cannotComplete, nil) })
           == (busyKey == kAXFocusedUIElementAttribute), "Require window identity even if field lookup stays busy")
}
expect(recheck(pinned, (.cannotComplete, nil)), "Busy focus may persist in the original window")
expect(recheck(nil, (.noValue, nil), original: nil), "An app may expose no AX window")
expect(!recheck(nil, (.noValue, nil)), "Never lose an already known window")
expect(!recheck(field.element, (.noValue, nil)), "Reject a different window of the original app")
for reply: FocusRead in [(.apiDisabled, nil), (.cannotComplete, field), (.success, nil), (.success, renderer)] {
    expect(!recheck(pinned, reply), "Stop on denied, malformed or foreign replies after stdin")
}

do {
    var count = 5
    let clipboard = ClipboardGeneration(count: { count })
    expect(clipboard.rejection("focus-busy") == "focus-busy", "Preserve the field error with no copy")
    expect(clipboard.bindingStatus(for: .shortcut) == "ready", "Allow binding with no copy")
    count += 1
    for method: WriteMethod? in [nil, .shortcut, .terminalShortcut] {
        expect(clipboard.bindingStatus(for: method) == "pasteboard-changed", "Veto fallback before sending ready")
    }
    expect(clipboard.bindingStatus(for: .selectedText) == "ready", "Practice writes directly")
    expect(clipboard.rejection("focus-busy") == "pasteboard-changed", "Protect a copy during field lookup")
}

func checkShortcut(app: ForegroundApplication = front, allowed: Bool = true, clipboard: Bool = true,
                   changeOwner: Bool = false, switchApp: Bool = false, loseFocus: Bool = false,
                   key: CGKeyCode? = 9, switchLayout: Bool = false, cancel: Bool = false,
                   secure: Bool = false, secureDuringPrepare: Bool = false, secureAfterPrepare: Bool = false,
                   copyDuringBinding: Bool = false, releaseAfter: Int = 0, copyWhileWaiting: Bool = false, switchWhileWaiting: Bool = false,
                   loseFocusWhileWaiting: Bool = false, secureWhileWaiting: Bool = false,
                   pressDuringPrepare: Bool = false, pressAfterPrepare: Bool = false,
                   rejection: TargetFailure? = nil, expected: String) {
    var pauses = 0
    var generation = 1
    var current = app
    var prepares = 0
    var events: [CGEvent] = []
    var finishes: [Bool] = []
    var dispatches = 0
    var activated = false
    let snapshot = ClipboardGeneration(count: { generation })
    if copyDuringBinding { generation += 1 }
    let result = shortcutPaste("a🌊", in: app, clipboard: snapshot, validate: {
            expect(!activated, "Never query AX while holding the clipboard")
            if cancel && prepares > 0 { raise(SIGTERM) }
            if let rejection, prepares > 0 { throw rejection }
            if loseFocusWhileWaiting && pauses > 0 { return false }
            return !loseFocus || prepares == 0
        },
        foreground: { current }, authorized: { allowed },
        secureInput: {
            secure || (secureWhileWaiting && pauses > 0) ||
                (secureDuringPrepare && prepares > 0) || (secureAfterPrepare && activated)
        },
        modifiersReleased: {
            pauses >= releaseAfter && !(pressDuringPrepare && prepares > 0) && !(pressAfterPrepare && activated)
        },
        pause: {
            expect(prepares == 0, "Wait before preparing the clipboard")
            pauses += 1
            if copyWhileWaiting { generation += 1 }
            if switchWhileWaiting { current = other }
        },
        prepare: { text, validate in
            expect(text == "a🌊", "Keep clipboard text unchanged")
            prepares += 1
            guard clipboard else { return nil }
            try validate()
            activated = true
            if switchApp { current = other }
            return TemporaryPaste(owns: { !changeOwner }, finish: { sent in
                expect(events.count == (sent ? 4 : 0), "Release both keys before restoring the clipboard")
                finishes.append(sent)
            })
        },
        resolveKey: { switchLayout && prepares > 0 ? 47 : key },
        post: { event, pid in
            expect(pid == front.pid, "Address only the original process")
            events.append(event)
        }, onSent: {
            expect(events.count == 4 && finishes.isEmpty, "Cue after key release and before clipboard cleanup")
            dispatches += 1
        })
    expect(dispatches == (expected == "paste-sent" ? 1 : 0), "Only dispatched pastes signal the host")
    expect(result == expected && prepares <= 1, "Report dispatch separately from confirmed insertion")
    expect(pauses == min(releaseAfter, 75), "Stop polling immediately on release or after 750 ms")
    if !allowed || app == own || app.pid <= 0 || key == nil || secure || releaseAfter > 75 ||
        copyDuringBinding || copyWhileWaiting || switchWhileWaiting || loseFocusWhileWaiting || secureWhileWaiting {
        expect(prepares == 0, "Reject before clipboard access")
    }
    if pressDuringPrepare { expect(!activated, "Reject held modifiers before replacing clipboard contents") }
    if pressAfterPrepare { expect(activated && finishes == [false], "Restore the clipboard without posting") }
    if secureDuringPrepare { expect(!activated, "Recheck secure input before replacing clipboard contents") }
    if expected == "paste-sent" {
        expect(prepares == 1 && finishes == [true], "Complete one temporary paste")
        expect(events.map { $0.getIntegerValueField(.keyboardEventKeycode) } == [55, Int64(key!), Int64(key!), 55],
               "Post one Command-V chord without Return")
        expect(events[1].type == .keyDown && events[2].type == .keyUp &&
               events[1].flags == .maskCommand && events[2].flags == .maskCommand && events[3].flags.isEmpty,
               "Hold Command for V down and up, then release")
    } else {
        expect(events.isEmpty, "Never send a partial shortcut")
        expect(finishes == (activated ? [false] : []), "Clean up every prepared paste")
    }
}
checkShortcut(copyDuringBinding: true, expected: "pasteboard-changed")
checkShortcut(allowed: false, copyDuringBinding: true, expected: "pasteboard-changed")
checkShortcut(releaseAfter: 3, expected: "paste-sent")
checkShortcut(releaseAfter: 75, expected: "paste-sent")
checkShortcut(releaseAfter: 76, expected: "pasteboard-unavailable")
checkShortcut(releaseAfter: 76, copyWhileWaiting: true, expected: "pasteboard-changed")
checkShortcut(releaseAfter: 1, copyWhileWaiting: true, expected: "pasteboard-changed")
checkShortcut(releaseAfter: 1, switchWhileWaiting: true, expected: "focus-changed")
checkShortcut(releaseAfter: 1, copyWhileWaiting: true, switchWhileWaiting: true, expected: "pasteboard-changed")
checkShortcut(releaseAfter: 1, loseFocusWhileWaiting: true, expected: "focus-changed")
checkShortcut(releaseAfter: 1, secureWhileWaiting: true, expected: "unsupported-protected")
checkShortcut(releaseAfter: 1, pressDuringPrepare: true, expected: "pasteboard-unavailable")
checkShortcut(releaseAfter: 1, pressAfterPrepare: true, expected: "pasteboard-unavailable")
expect(pasteKey { _ in 0x76 } == 9, "Prefer the standard V key when it translates to v")
let dvorak = pasteKey { $0 == 47 ? 0x56 : 0x6B }
expect(dvorak == 47, "Find V on Dvorak when Command plus key 9 would type K")
expect(pasteKey { $0 == 36 ? 0x76 : nil } == nil, "Never dispatch Return even on a custom layout")
for identifier in ["com.apple.Terminal", "com.mitchellh.ghostty"] {
    let terminal = ForegroundApplication(pid: front.pid, bundleIdentifier: identifier)
    func consoleResult(role: String = kAXTextAreaRole, status: AXError = .success,
                       sameProcess: Bool = true, enabledReported: Bool = true,
                       replies: [String: FieldReply] = [:]) -> Result<WriteMethod, TargetFailure> {
        fieldResult(in: terminal, role: role, status: status, writable: false,
                    explicitlyEnabled: enabledReported, sameProcess: sameProcess, replies: replies)
    }
    expect(consoleResult(replies: readOnly) == .success(.terminalShortcut), "Paste into a terminal transcript")
    expect(consoleResult(status: .attributeUnsupported, enabledReported: false) == .success(.terminalShortcut),
           "Console may omit enabled, editability and write support")
    expect(consoleResult(replies: absentFlags) == .success(.terminalShortcut), "Allow absent optional flags")
    expect(consoleResult(role: kAXTextFieldRole, replies: readOnly) == .failure(.writeAccess),
           "Do not relax terminal search fields")
    expect(consoleResult(sameProcess: false) == .failure(.writeAccess), "Require the terminal process")
    expect(consoleResult(replies: ["AXProtectedContent": (.success, kCFBooleanTrue)]) == .failure(.protectedField),
           "Block a protected terminal")
    expect(consoleResult(replies: [kAXSubroleAttribute: (.success, "AXSecureTextField" as CFString)]) ==
           .failure(.protectedField), "Block a secure subrole")
    for status: AXError in [.cannotComplete, .apiDisabled, .noValue, .failure] {
        expect(consoleResult(status: status) == .failure(.writeAccess), "Reject failed write checks")
    }
    for reply: FieldReply in [(.cannotComplete, nil), (.success, nil), (.success, "false" as CFString)] {
        expect(consoleResult(replies: ["AXEditable": reply]) == .failure(.writeAccess), "Require valid flags")
    }
    checkShortcut(app: terminal, expected: "paste-sent")
    checkShortcut(app: terminal, secure: true, expected: "unsupported-protected")
    checkShortcut(app: terminal, secureAfterPrepare: true, expected: "unsupported-protected")
    checkShortcut(app: terminal, switchApp: true, expected: "focus-changed")
    checkShortcut(app: terminal, loseFocus: true, expected: "focus-changed")
}
expect(!ForegroundApplication(pid: front.pid, bundleIdentifier: "com.mitchellh.ghostty.debug").isTerminal,
       "Use exact terminal identifiers")
checkShortcut(secure: true, expected: "unsupported-protected")
checkShortcut(secureDuringPrepare: true, expected: "unsupported-protected")
checkShortcut(secureAfterPrepare: true, expected: "unsupported-protected")
checkShortcut(expected: "paste-sent")
checkShortcut(key: dvorak, expected: "paste-sent")
checkShortcut(key: nil, expected: "unsupported-write")
checkShortcut(switchLayout: true, expected: "unsupported-write")
checkShortcut(app: own, expected: "focus-changed")
checkShortcut(app: ForegroundApplication(pid: 0, bundleIdentifier: "invalid"), expected: "focus-changed")
checkShortcut(allowed: false, expected: "permission")
checkShortcut(cancel: true, expected: "pasteboard-changed")
checkShortcut(clipboard: false, expected: "pasteboard-unavailable")
checkShortcut(changeOwner: true, expected: "pasteboard-changed")
checkShortcut(switchApp: true, expected: "focus-changed")
checkShortcut(loseFocus: true, expected: "focus-changed")
checkShortcut(rejection: .protectedField, expected: "unsupported-protected")
checkShortcut(rejection: .protectionUnknown, expected: "protection-unknown")
checkShortcut(changeOwner: true, switchApp: true, expected: "pasteboard-changed")
// Check AppKit's direct-write capability separately from external paste eligibility.
let editor = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 80))
let selector = NSSelectorFromString("setAccessibilitySelectedText:")
editor.isEditable = true
expect(editor.isAccessibilitySelectorAllowed(selector), "Editable AppKit text view must permit selected text writes")
editor.isEditable = false
expect(!editor.isAccessibilitySelectorAllowed(selector), "Read-only AppKit text view must reject selected text writes")

// Simulate the field change and focus verdict. Exercise the real provider,
// private pasteboard restoration and timing pipe without contacting an app.
private extension PasteProbe {
    static func checkDelivery(externalRead: Bool) {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        board.clearContents()
        expect(board.setString("prior", forType: .string), "Seed the private timing pasteboard")
        let app = ForegroundApplication(pid: 42, bundleIdentifier: "example.editor")
        let sample = PasteTiming(enabled: true, request: .dictation, bundle: app.bundleIdentifier, releaseMicros: nil)!
        let probe = PasteProbe(sample, app: app, window: nil, bound: nil, inserted: 3)
        var context = CFRunLoopSourceContext()
        context.perform = { _ in }
        let source = CFRunLoopSourceCreate(nil, 0, &context)!
        var sent: UInt64 = 0
        var change: UInt64?
        let paste = TemporaryPaste.prepare("a🌊", on: board, probe: probe, validate: {}) { _ in
            guard externalRead, change == nil else { return }
            expect(board.string(forType: .string) == "a🌊", "Request the promised text after dispatch")
            let now = uptimeMicros()
            probe.lock.withLock { probe.verified = probe.timing.observed(at: now) }
            change = now - sent
        }!
        sent = uptimeMicros()
        probe.dispatched(at: sent)
        probe.attach(source)
        expect(CFRunLoopContainsSource(CFRunLoopGetCurrent(), source, .defaultMode), "Observe during cleanup")
        paste.finish(true)
        expect(!CFRunLoopContainsSource(CFRunLoopGetCurrent(), source, .defaultMode),
               "Detach the observer on restoration and timeout")
        if !externalRead {
            let armed = probe.lock.withLock { probe.timing.observed(at: uptimeMicros()) }
            expect(!armed, "The helper's own fallback read cannot arm a change")
        }
        expect(board.string(forType: .string) == (externalRead ? "prior" : "a🌊"), "Preserve clipboard recovery")
        let pipe = Pipe()
        probe.report(to: pipe.fileHandleForWriting.fileDescriptor) { $0 == app }
        pipe.fileHandleForWriting.closeFile()
        let expected = change.map(String.init) ?? "-"
        expect((change != nil) == externalRead &&
               pipe.fileHandleForReading.readDataToEndOfFile() == Data("paste-timing:-:\(expected)\n".utf8),
               "Emit one timing line with a field change only after an external read and safe restoration")
    }
}
PasteProbe.checkDelivery(externalRead: true)
PasteProbe.checkDelivery(externalRead: false)

func checkTemporaryPaste() {
    let board = NSPasteboard.withUniqueName()
    defer { board.releaseGlobally() }
    board.clearContents()
    let text = "a🌊"
    let empty = TemporaryPaste.prepare(text, on: board, validate: {}, wait: { _ in })
    expect(empty?.owns() == true, "Prepare on an empty pasteboard")
    empty?.finish(false)
    expect(board.pasteboardItems?.isEmpty == true, "Restore an empty pasteboard")

    let marker = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
    for (request, _) in deliveries {
        let token = request.pasteToken(for: timerBundle, releaseMicros: "123456")
        let prepared = TemporaryPaste.prepare(text, on: board, token: token, validate: {}, wait: { _ in })
        expect(prepared?.owns() == true && board.data(forType: marker) == token && board.string(forType: .string) == text,
               "Keep the delivery marker separate from the promised text")
        prepared?.finish(false)
        expect(board.pasteboardItems?.isEmpty == true, "Restore the board after a marked paste")
    }

    let rich = NSPasteboardItem()
    let rtf = Data("{\\rtf1 original}".utf8)
    let file = NSPasteboardItem()
    let url = "file:///tmp/example"
    expect(rich.setString("original", forType: .string) && rich.setData(rtf, forType: .rtf) &&
           file.setString(url, forType: .fileURL) && board.writeObjects([rich, file]), "Seed multiple items")
    let original = board.changeCount
    do {
        _ = try TemporaryPaste.prepare(text, on: board, validate: {
            expect(board.changeCount == original, "Validate while the original clipboard is still live")
            throw PasteRejection.focus
        })
        fatalError("Propagate a failed focus check")
    } catch PasteRejection.focus {
        expect(board.changeCount == original, "Rejected focus must not replace the original clipboard")
    } catch { fatalError("Unexpected paste rejection") }
    var elapsed: TimeInterval = 0
    var read: String?
    let paste = TemporaryPaste.prepare(text, on: board, validate: {}) { delay in
        elapsed += delay
        if elapsed >= 0.7 && read == nil { read = board.string(forType: .string) }
    }
    expect(paste?.owns() == true && elapsed == 0, "Keep temporary text available through dispatch")
    paste?.finish(true)
    let restored = board.pasteboardItems ?? []
    expect(read == text && elapsed >= 0.8 && elapsed < 1 && restored.count == 2 &&
           restored[0].string(forType: .string) == "original" &&
           restored[0].data(forType: .rtf) == rtf && restored[1].string(forType: .fileURL) == url,
           "Restore all representations in item order after a delayed read")

    elapsed = 0
    let slow = TemporaryPaste.prepare(text, on: board, validate: {}) { elapsed += $0 }
    slow?.finish(true)
    expect(abs(elapsed - 1.5) < 0.001 && board.string(forType: .string) == text,
           "Leave the transcript available if no reader arrives before timeout")
    board.clearContents()
    expect(board.setString("prior", forType: .string), "Seed text before a competing copy")
    for replacement in ["new copy", text] {
        var generation = -1
        let interrupted = TemporaryPaste.prepare(text, on: board, validate: {}) { _ in
            board.clearContents()
            expect(board.setString(replacement, forType: .string), "Simulate user copy")
            generation = board.changeCount
        }
        interrupted?.finish(true)
        expect(board.changeCount == generation && board.string(forType: .string) == replacement &&
               interrupted?.owns() == false, "Preserve a new copy even when its text matches")
    }

    do {
        let raced = try TemporaryPaste.prepare(text, on: board, validate: {
            board.clearContents()
            expect(board.setString("new", forType: .string), "Copy while validating focus")
            throw PasteRejection.focus
        })
        expect(raced == nil && board.string(forType: .string) == "new", "Preserve copies made during validation")
    } catch { fatalError("A newer copy must veto the host's automatic copy fallback") }
    board.clearContents()
    let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
    expect(board.setData(Data(), forType: concealed), "Seed concealed content")
    let generation = board.changeCount
    expect(TemporaryPaste.prepare(text, on: board, validate: {}, wait: { _ in }) == nil && board.changeCount == generation,
           "Leave concealed content untouched")
}
checkTemporaryPaste()

print("macOS dictation target eligibility checks passed")
#else
print("Dictation target selector checks passed")
#endif
#endif
