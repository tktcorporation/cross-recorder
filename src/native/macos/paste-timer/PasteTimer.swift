import AppKit

// The field is an ordinary external ⌘V destination. Only AppKit's paste
// operation should request the promised text from dictation-target.
@MainActor
private final class Receiver: NSTextView {
    weak var session: PasteTimer?
    var prompt = ""
    private var receiving = false
    private var insertedAt: Double?

    override func paste(_ sender: Any?) {
        guard let session, !receiving, session.beginPaste(), string.isEmpty,
              let event = NSApp.currentEvent, event.type == .keyDown, !event.isARepeat,
              event.modifierFlags.intersection([.command, .shift, .control, .option, .function]) == .command,
              event.characters?.lowercased() == "v" || event.charactersIgnoringModifiers?.lowercased() == "v",
              !CGEventSource.flagsState(.hidSystemState).contains(.maskCommand)
        else { self.session?.rejectInput(); return }

        let board = NSPasteboard.general
        let type = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
        let generation = board.changeCount
        guard let paste = Timing.Paste(generation: generation, marker: board.data(forType: type)),
              session.timing.accepts(paste), board.changeCount == generation, session.canReceive
        else { session.rejectInput(); return }

        insertedAt = nil
        receiving = true
        super.paste(sender)
        receiving = false
        let changed = !string.isEmpty
        clearField()
        guard let insertedAt, changed, session.canReceive else { session.rejectInput(); return }
        session.inserted(paste, at: insertedAt, generation: board.changeCount)
    }

    override func shouldChangeText(in range: NSRange, replacementString: String?) -> Bool {
        guard receiving else { session?.rejectInput(); return false }
        return super.shouldChangeText(in: range, replacementString: replacementString)
    }

    override func didChangeText() {
        let now = ProcessInfo.processInfo.systemUptime
        super.didChangeText()
        guard !string.isEmpty else { return }
        if receiving {
            insertedAt = now
        } else {
            clearField()
            session?.rejectInput()
        }
    }

    private func clearField() {
        guard let textStorage else { return }
        textStorage.replaceCharacters(in: NSRange(location: 0, length: textStorage.length), with: "")
        setSelectedRange(NSRange(location: 0, length: 0))
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        session?.lostFocus()
        return true
    }

    // Never paint transient text, even if AppKit redraws during a paste.
    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        NSBezierPath(rect: dirtyRect).fill()
        let focused = window?.isKeyWindow == true && window?.firstResponder === self
        let border = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 6, yRadius: 6)
        NSColor.textBackgroundColor.setFill()
        border.fill()
        (focused ? NSColor.keyboardFocusIndicatorColor : NSColor.separatorColor).setStroke()
        border.lineWidth = focused ? 2 : 1
        border.stroke()
        let label = NSAttributedString(string: prompt, attributes: [
            .font: NSFont.systemFont(ofSize: NSFont.systemFontSize), .foregroundColor: NSColor.labelColor
        ])
        label.draw(at: NSPoint(x: (bounds.width - label.size().width) / 2,
                               y: (bounds.height - label.size().height) / 2))
    }
}

@MainActor
private final class TimerView: NSView {
    private let japanese: Bool
    private let status = NSTextField(labelWithString: "")
    private let detail = NSTextField(labelWithString: "")
    private let metrics = (0..<4).map { _ in NSTextField(labelWithString: "") }
    let field: Receiver
    let action = NSButton(title: "", target: nil, action: nil)
    override var isFlipped: Bool { true }

    init(japanese: Bool) {
        self.japanese = japanese
        let frame = NSRect(x: 0, y: 0, width: 472, height: 264)
        let inset: CGFloat = 24
        let width = frame.width - 2 * inset
        func row(_ y: CGFloat, _ height: CGFloat) -> NSRect {
            NSRect(x: inset, y: y, width: width, height: height)
        }

        field = Receiver(frame: row(112, 40))
        super.init(frame: frame)
        let title = NSTextField(labelWithString: japanese ? "Fn を離してから貼り付けまで" : "Fn release to paste")
        title.frame = row(20, 20)
        title.textColor = .secondaryLabelColor
        status.frame = row(42, 36)
        status.font = .monospacedDigitSystemFont(ofSize: 23, weight: .semibold)
        detail.frame = row(80, 20)
        action.frame = NSRect(x: bounds.width - inset - 108, y: 44, width: 108, height: 32)
        action.refusesFirstResponder = true
        action.keyEquivalentModifierMask = []
        for item in [title, status, detail, action] as [NSView] { addSubview(item) }

        field.prompt = japanese ? "貼り付けたテキストはすぐに消えます" : "Pasted text clears immediately"
        field.setAccessibilityLabel(field.prompt)
        field.isRichText = false
        field.allowsUndo = false
        field.isVerticallyResizable = false
        field.isContinuousSpellCheckingEnabled = false
        field.isGrammarCheckingEnabled = false
        field.isAutomaticTextReplacementEnabled = false
        field.isAutomaticTextCompletionEnabled = false
        field.isAutomaticSpellingCorrectionEnabled = false
        field.isAutomaticDataDetectionEnabled = false
        field.isAutomaticLinkDetectionEnabled = false
        field.isAutomaticQuoteSubstitutionEnabled = false
        field.isAutomaticDashSubstitutionEnabled = false
        field.insertionPointColor = .clear
        addSubview(field)

        let names = japanese ? ["成功", "除外", "中央値", "95パーセンタイル"] : ["Measured", "Skipped", "Median", "95th percentile"]
        let column = width / CGFloat(metrics.count)
        for (i, value) in metrics.enumerated() {
            let label = NSTextField(labelWithString: names[i])
            label.frame = NSRect(x: inset + CGFloat(i) * column, y: 168, width: column, height: 20)
            label.font = .systemFont(ofSize: 12)
            label.textColor = .secondaryLabelColor
            value.frame = label.frame.offsetBy(dx: 0, dy: 20)
            value.font = .monospacedDigitSystemFont(ofSize: 15, weight: .medium)
            value.setAccessibilityLabel(names[i])
            for item in [label, value] {
                item.alignment = .center
                addSubview(item)
            }
        }
        metrics.last?.toolTip = japanese ? "20 回成功すると表示されます" : "Available after 20 successful pastes"
        let note = NSTextField(labelWithString: japanese ? "音声と文字起こしは Cross Recorder のライブラリに残ります。"
                                                        : "Cross Recorder saves dictations in Library as usual.")
        note.frame = row(224, 20)
        note.textColor = .secondaryLabelColor
        addSubview(note)
    }

    required init?(coder: NSCoder) { nil }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        NSBezierPath(rect: dirtyRect).fill()
    }

    private func explanation(_ reason: Timing.Rejection) -> String {
        switch reason {
        case .tooShort:
            return japanese ? "短すぎました。Fn を押したまま一言話してください。" : "Hold Fn long enough to say a short phrase."
        case .gap:
            return japanese ? "計測が途切れました。もう一度お試しください。" : "Timing was interrupted. Try again."
        case .focus:
            return japanese ? "貼り付けが終わるまでこの画面を選択してください。" : "Keep this window active until the paste finishes."
        case .anotherHold:
            return japanese ? "貼り付けが終わってから次の計測を始めてください。" : "Wait for the paste before holding Fn again."
        case .timeout:
            return japanese ? "2 分以内に貼り付けられませんでした。" : "No paste arrived within two minutes."
        case .unexpectedInput:
            return japanese ? "音声入力の自動貼り付けを確認できませんでした。" : "Couldn’t confirm an automatic dictation paste."
        case .skipped:
            return japanese ? "音声入力が終わってから再開してください。" : "Wait for dictation to finish before trying again."
        }
    }

    func show(_ timing: Timing, announce: Bool = false) {
        action.isHidden = true
        switch timing.phase {
        case .reset, .ready:
            if let last = timing.times.last {
                let error = Int(ceil(timing.uncertainty))
                status.stringValue = "\(Int(last.rounded())) ms"
                detail.stringValue = japanese ? "Fn を離した時刻の誤差は ±\(error) ms。再計測は Fn 長押し。"
                                              : "Fn release estimate ±\(error) ms. Hold Fn to measure again."
            } else {
                status.stringValue = japanese ? "Fn を押しながら話す" : "Hold Fn while you speak"
                detail.stringValue = japanese ? "音声入力を有効にし、長押しキーを Fn に設定してください。"
                                              : "Turn on Dictation and set Hold to Fn in Cross Recorder."
            }
        case .holding:
            status.stringValue = japanese ? "話し終えたら Fn を離す" : "Release Fn when you finish"
            detail.stringValue = japanese ? "貼り付けが終わるまでこの画面を選択してください。"
                                          : "Keep this window active until the paste finishes."
        case .waiting:
            status.stringValue = japanese ? "貼り付けを待っています…" : "Waiting for a paste…"
            detail.stringValue = japanese ? "この画面のまま最長 2 分お待ちください。" : "Keep this window active for up to two minutes."
            action.title = japanese ? "スキップ" : "Skip timing"
            action.keyEquivalent = "\u{1b}"
            action.isHidden = false
        case .rejected(let reason):
            status.stringValue = japanese ? "計測を除外しました" : "Measurement skipped"
            detail.stringValue = explanation(reason)
            action.title = japanese ? "もう一度" : "Try Again"
            action.keyEquivalent = "\r"
            action.isHidden = false
        }
        status.frame.size.width = action.isHidden ? detail.frame.width : action.frame.minX - status.frame.minX - 12
        metrics[0].stringValue = String(timing.times.count)
        metrics[1].stringValue = String(timing.rejected)
        metrics[2].stringValue = timing.median.map { "\($0) ms" } ?? "—"
        metrics[3].stringValue = timing.p95.map { "\($0) ms" } ?? "—"
        field.needsDisplay = true
        if announce {
            NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
                .announcement: status.stringValue + ". " + detail.stringValue,
                .priority: NSAccessibilityPriorityLevel.medium.rawValue
            ])
        }
    }
}

@main @MainActor
final class PasteTimer: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let japanese = Locale.preferredLanguages.first?.hasPrefix("ja") == true
    private lazy var view = TimerView(japanese: japanese)
    private var window: NSWindow!
    private var timer: Timer?
    private(set) var timing = Timing()

    static func main() throws {
        let app = NSApplication.shared
        #if PASTE_TIMER_PREVIEW
        app.setActivationPolicy(.prohibited)
        try TimerView.renderPreviews()
        #else
        let delegate = PasteTimer()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
        #endif
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let name = japanese ? "貼り付けタイマー" : "Paste Timer"
        let menu = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: japanese ? "貼り付けタイマーを終了" : "Quit Paste Timer",
                        action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(withTitle: name, action: nil, keyEquivalent: "").submenu = appMenu
        let edit = NSMenu(title: japanese ? "編集" : "Edit")
        edit.addItem(withTitle: japanese ? "ペースト" : "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        menu.addItem(withTitle: edit.title, action: nil, keyEquivalent: "").submenu = edit
        let file = NSMenu(title: japanese ? "ウインドウ" : "Window")
        file.addItem(withTitle: japanese ? "閉じる" : "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        menu.addItem(withTitle: file.title, action: nil, keyEquivalent: "").submenu = file
        NSApp.mainMenu = menu

        window = NSWindow(contentRect: view.bounds, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = name
        window.isRestorable = false
        window.isReleasedWhenClosed = false
        window.delegate = self
        view.field.session = self
        view.action.target = self
        view.action.action = #selector(handleAction)
        view.show(timing)
        window.contentView = view
        window.initialFirstResponder = view.field
        window.center()
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(willSleep),
                                                          name: NSWorkspace.willSleepNotification, object: nil)
        window.makeKeyAndOrderFront(nil)
    }

    private var focused: Bool {
        NSApp.isActive && window.isKeyWindow && window.firstResponder === view.field
    }

    // A queued key event can be delivered before an overdue polling timer.
    func beginPaste() -> Bool {
        guard timing.phase == .waiting else { return false }
        tick()
        return canReceive
    }

    var canReceive: Bool {
        focused && timing.phase == .waiting && !CGEventSource.flagsState(.hidSystemState).contains(.maskSecondaryFn)
    }

    func inserted(_ paste: Timing.Paste, at end: Double, generation: Int) {
        timing.inserted(paste, at: end, generation: generation)
        update()
    }

    func rejectInput() {
        timing.reject(.unexpectedInput)
        update()
    }

    func lostFocus() {
        timing.lostFocus()
        update()
    }

    @objc private func willSleep(_ notification: Notification) {
        // System uptime excludes time asleep.
        lostFocus()
    }

    func windowDidResignKey(_ notification: Notification) {
        stopPolling()
        lostFocus()
    }

    func windowDidBecomeKey(_ notification: Notification) {
        view.field.needsDisplay = true
        if case .rejected = timing.phase { return }
        startPolling()
    }

    func windowWillClose(_ notification: Notification) {
        stopPolling()
        NSApp.terminate(nil)
    }

    @objc private func handleAction() {
        switch timing.phase {
        case .waiting:
            timing.reject(.skipped)
        case .rejected:
            timing.restart()
            startPolling()
        default:
            return
        }
        update()
    }

    private func startPolling() {
        if window.firstResponder !== view.field { window.makeFirstResponder(view.field) }
        guard timer == nil else { return }
        let poll = Timer(timeInterval: 0.004, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
        RunLoop.main.add(poll, forMode: .common)
        timer = poll
    }

    private func stopPolling() {
        timer?.invalidate()
        timer = nil
    }

    @objc private func tick() {
        guard focused else {
            if timing.phase != .reset { lostFocus() }
            return
        }
        let previous = timing.phase
        let down = CGEventSource.flagsState(.hidSystemState).contains(.maskSecondaryFn)
        timing.sample(down: down, at: ProcessInfo.processInfo.systemUptime, generation: NSPasteboard.general.changeCount)
        if timing.phase != previous && previous != .reset { update() }
    }

    private func update() {
        if case .rejected = timing.phase { stopPolling() }
        view.show(timing, announce: focused)
    }
}

#if PASTE_TIMER_PREVIEW
// Render synthetic states offscreen. Never activate a field, sample Fn, or
// access the clipboard, recording devices, services or history.
private extension TimerView {
    static func renderPreviews() throws {
        guard CommandLine.arguments.count == 2 else { throw CocoaError(.fileWriteInvalidFileName) }
        let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let states: [(String, Timing.Phase)] = [
            ("ready", .ready), ("holding", .holding), ("waiting", .waiting),
            ("focus", .rejected(.focus)), ("timeout", .rejected(.timeout)),
            ("input", .rejected(.unexpectedInput)), ("result", .ready)
        ]
        for language in ["en", "ja"] {
            for (theme, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
                let view = TimerView(japanese: language == "ja")
                let window = NSWindow(contentRect: view.bounds, styleMask: [.borderless], backing: .buffered, defer: false)
                window.appearance = NSAppearance(named: appearance)
                window.contentView = view
                defer { window.contentView = nil }
                for (name, phase) in states {
                    view.show(.example(phase: phase, showResult: name == "result"))
                    view.layoutSubtreeIfNeeded()
                    for label in view.subviews.compactMap({ $0 as? NSTextField }) {
                        precondition(label.intrinsicContentSize.width <= label.frame.width,
                                     "Clipped label in \(language)-\(name): \(label.stringValue)")
                    }
                    guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
                        throw CocoaError(.fileWriteUnknown)
                    }
                    view.cacheDisplay(in: view.bounds, to: bitmap)
                    let url = directory.appendingPathComponent("\(language)-\(theme)-\(name).png")
                    guard let data = bitmap.representation(using: .png, properties: [:]) else {
                        throw CocoaError(.fileWriteUnknown)
                    }
                    try data.write(to: url)
                }
            }
        }
    }
}
#endif
