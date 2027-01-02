import Foundation

struct StatusSnapshot: Decodable {
    static let lineLimit = 16 * 1024
    enum Status: String, Decodable { case ready, starting, recording, saving, transcribing, exporting, busy }
    enum Mode: String, Decodable { case dictation, meeting, recorder }

    struct Choices: Decodable {
        let labels: [String]
        let selected: Int

        var valid: Bool {
            guard labels.count <= 32, selected >= -1, selected < labels.count,
                  Set(labels).count == labels.count else { return false }
            return labels.allSatisfy { label in
                guard (1...96).contains(label.utf8.count),
                      label == label.trimmingCharacters(in: .whitespacesAndNewlines),
                      label.utf8.elementsEqual(label.precomposedStringWithCanonicalMapping.utf8)
                else { return false }
                return label.unicodeScalars.allSatisfy {
                    switch $0.properties.generalCategory {
                    case .control, .format, .surrogate, .lineSeparator, .paragraphSeparator: return false
                    default: return true
                    }
                }
            }
        }
    }

    struct Inputs: Decodable {
        enum Profile: String, Decodable { case voice, meeting }
        let profile: Profile
        let microphones: Choices
        let languages: Choices
    }

    struct Timing: Decodable {
        struct Stats: Decodable {
            let count: Int
            let last: Int?
            let median: Int
            let p95: Int?

            var valid: Bool {
                guard (1...100).contains(count), (0...300_000).contains(median),
                      (p95 != nil) == (count >= 20) else { return false }
                if let p95, !(median...300_000).contains(p95) { return false }
                if let last, !(0...300_000).contains(last) || (count == 1 && last != median) { return false }
                return true
            }

            var fields: Int { 2 + (last == nil ? 0 : 1) + (p95 == nil ? 0 : 1) }
        }

        let sent: Stats
        let changed: Stats?
        let resetFailed: Bool?

        var valid: Bool {
            guard resetFailed != false, sent.valid, let last = sent.last else { return false }
            guard let changed else { return true }
            guard changed.valid, changed.count <= sent.count else { return false }
            if let observed = changed.last { return observed >= last }
            return changed.count < sent.count
        }

        var fields: Int {
            1 + sent.fields + (changed.map { 1 + $0.fields } ?? 0) + (resetFailed == nil ? 0 : 1)
        }
    }

    let id: Int32
    let status: Status
    let mode: Mode
    let canPaste: Bool
    let canQuit: Bool
    let canRestart: Bool
    let version: String
    let inputs: Inputs?
    let timing: Timing?

    // JSONDecoder ignores duplicate and unknown keys. Count only the colons
    // outside quoted strings and require absent optional keys to be omitted.
    private static func fieldCount(_ line: Data) -> Int {
        var bytes = line.makeIterator()
        var quoted = false
        var count = 0
        while let byte = bytes.next() {
            switch byte {
            case UInt8(ascii: "\\") where quoted: _ = bytes.next()
            case UInt8(ascii: "\""): quoted.toggle()
            case UInt8(ascii: ":") where !quoted: count += 1
            default: break
            }
        }
        return count
    }

    static func decode(_ line: Data) -> StatusSnapshot? {
        guard line.count <= lineLimit, !line.contains(0),
              let reply = try? JSONDecoder().decode(Self.self, from: line), reply.id > 0,
              fieldCount(line) == (reply.inputs == nil ? 7 : 15) + (reply.timing.map { 1 + $0.fields } ?? 0),
              (1...64).contains(reply.version.utf8.count),
              reply.version.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || ".-+".contains($0)) })
        else { return nil }
        if let timing = reply.timing {
            guard timing.valid, reply.inputs == nil else { return nil }
        }
        if let inputs = reply.inputs {
            guard inputs.microphones.valid, inputs.languages.valid,
                  inputs.microphones.labels.isEmpty || inputs.microphones.labels.first == "System Default"
            else { return nil }
        }
        return reply
    }
}

struct SnapshotLines {
    private var line = Data()

    mutating func read(_ data: Data, receive: (StatusSnapshot) -> Void) {
        for byte in data {
            if byte == 10 {
                if let reply = StatusSnapshot.decode(line) { receive(reply) }
                line.removeAll(keepingCapacity: true)
            } else if line.count <= StatusSnapshot.lineLimit {
                // One excess byte marks the entire line for discard, including its suffix.
                line.append(byte)
            }
        }
    }
}

enum MenuCommand: Equatable {
    case open, history, paste, restart, quit, pasteTimer, resetTimings
    case microphone(Int)
    case language(Int)
}

struct MenuRow {
    let title: String?
    let command: MenuCommand?
    let enabled: Bool
    let checked: Bool
    let children: [MenuRow]

    init(_ title: String? = nil, _ command: MenuCommand? = nil, enabled: Bool = true,
         checked: Bool = false, children: [MenuRow] = []) {
        self.title = title
        self.command = command
        self.enabled = enabled && (command != nil || !children.isEmpty)
        self.checked = checked
        self.children = children
    }

    init(_ title: String, choices: StatusSnapshot.Choices?, command: (Int) -> MenuCommand) {
        self.init(title, children: choices?.labels.enumerated().map { index, label in
            MenuRow(label, command(index), checked: choices?.selected == index)
        } ?? [])
    }
}

private extension StatusSnapshot.Timing.Stats {
    func rows(_ title: String) -> [MenuRow] {
        let latest = last.map { "\($0) ms" } ?? "unavailable"
        let samples = count == 1 ? "1 sample" : "\(count) samples"
        var summary = "\(samples) · Median \(median) ms"
        if let p95 { summary += " · P95 \(p95) ms" }
        return [MenuRow("\(title) · Last \(latest)"), MenuRow(summary)]
    }
}

struct Inspection {
    enum Purpose: Equatable {
        case info, actions, timings(timerAvailable: Bool), launchTimer

        static func menu(actions: Bool, option: Bool, timerAvailable: Bool) -> Self {
            if actions { return .actions }
            return option ? .timings(timerAvailable: timerAvailable) : .info
        }
    }

    let id: Int32
    let purpose: Purpose
    let deadline = DispatchTime.now() + .milliseconds(250)
    private(set) var pastePID: Int32?

    var query: String {
        switch purpose {
        case .actions: return #"{"action":"inspect","id":\#(id)}"#
        case .timings: return #"{"action":"info","id":\#(id),"option":true}"#
        case .info, .launchTimer: return #"{"action":"info","id":\#(id)}"#
        }
    }

    mutating func checkDestination(_ foreground: Int32?) {
        if foreground != pastePID || (foreground ?? 0) <= 0 { pastePID = nil }
    }

    func accepts(_ reply: StatusSnapshot, now: DispatchTime = .now()) -> Bool {
        reply.id == id && now < deadline
    }

    func allowsTimer(_ reply: StatusSnapshot?) -> Bool {
        (purpose == .timings(timerAvailable: true) || purpose == .launchTimer) &&
            reply?.id == id && reply?.status == .ready
    }

    func rows(_ reply: StatusSnapshot?) -> [MenuRow] {
        guard purpose != .launchTimer else { return [] }
        let snapshot = reply?.id == id ? reply : nil
        let open = MenuRow("Open Cross Recorder", .open)
        if purpose != .actions {
            var rows = [
                MenuRow(snapshot.map { "Cross Recorder \($0.version)" } ?? "Cross Recorder"),
                MenuRow(snapshot.map { "\($0.status.rawValue.capitalized) · \($0.mode.rawValue.capitalized)" }
                        ?? "Status unavailable"),
                MenuRow()
            ]
            if case .timings = purpose, let timing = snapshot?.timing {
                rows += timing.sent.rows("Stop → ⌘V sent")
                rows += timing.changed?.rows("Stop → field change") ?? [MenuRow("Stop → field change · Unavailable")]
                rows.append(MenuRow())
            }
            rows.append(open)
            if allowsTimer(reply) { rows.append(MenuRow("Measure Paste Time…", .pasteTimer)) }
            if case .timings = purpose, let timing = snapshot?.timing {
                let title = timing.resetFailed == true ? "Reset Failed — Try Again" : "Reset Dictation Timings"
                rows.append(MenuRow(title, .resetTimings, enabled: snapshot?.status == .ready))
            }
            return rows
        }
        let idle = snapshot?.status == .ready
        let canPaste = (idle || snapshot?.status == .exporting) && snapshot?.canPaste == true && (pastePID ?? 0) > 0
        let canQuit = idle && snapshot?.canQuit == true
        let inputs = idle ? snapshot?.inputs : nil
        let microphone = inputs.map { "\($0.profile.rawValue.capitalized) Microphone" } ?? "Microphone"
        return [
            open,
            MenuRow("Show History", .history),
            MenuRow("Paste Last Dictation", .paste, enabled: canPaste),
            MenuRow(),
            MenuRow(microphone, choices: inputs?.microphones, command: MenuCommand.microphone),
            MenuRow("Language", choices: inputs?.languages, command: MenuCommand.language),
            MenuRow(),
            MenuRow("Restart", .restart, enabled: canQuit && snapshot?.canRestart == true),
            MenuRow("Quit Cross Recorder Completely", .quit, enabled: canQuit)
        ]
    }

    func message(_ command: MenuCommand, reply: StatusSnapshot?) -> String? {
        guard rows(reply).contains(where: { row in
            row.enabled && (row.command == command || row.children.contains { $0.enabled && $0.command == command })
        }) else { return nil }
        switch command {
        case .pasteTimer: return nil // Handled locally after a fresh idle check.
        case .resetTimings: return #"{"action":"reset-timings","id":\#(id)}"#
        case .open: return #"{"action":"open-recorder"}"#
        case .history: return #"{"action":"open-history"}"#
        case .restart: return #"{"action":"restart-recorder"}"#
        case .quit: return #"{"action":"quit-recorder"}"#
        case .paste: return pastePID.map { #"{"action":"paste-last","pid":\#($0)}"# }
        case .microphone(let index): return #"{"action":"select-microphone","id":\#(id),"index":\#(index)}"#
        case .language(let index): return #"{"action":"select-language","id":\#(id),"index":\#(index)}"#
        }
    }
}

// Resolve the running copy even if the user renamed it or installed several copies.
func pasteTimerURL(executable: String) -> URL? {
    let suffix = "/Contents/Resources/app/native/status-item"
    guard executable.hasPrefix("/"), executable.hasSuffix(suffix), !executable.contains("\0") else { return nil }
    let path = String(executable.dropLast(suffix.count))
    let app = URL(fileURLWithPath: path, isDirectory: true)
    guard app.pathExtension == "app", app.standardizedFileURL.path == path else { return nil }
    return app.appendingPathComponent("Contents/Helpers/Paste Timer.app", isDirectory: true)
}

struct RestartRequest {
    let host: Int32
    let bundle: String

    init?(arguments: ArraySlice<String>, parent: Int32, executable: String) {
        guard arguments.count == 3, arguments.first == "--restart",
              parent > 1, arguments.dropFirst().first == String(parent),
              let path = arguments.last, path.hasPrefix("/"), path.hasSuffix(".app"),
              executable == path + "/Contents/Resources/app/native/status-item" else { return nil }
        host = parent
        bundle = path
    }

    // The host can run inside the launcher or as its bundled Bun child.
    func processes(path: (Int32) -> String?, parent: (Int32) -> Int32?,
                   registered: (Int32, String) -> Bool) -> [Int32]? {
        let launcher = bundle + "/Contents/MacOS/launcher"
        let bun = bundle + "/Contents/MacOS/bun"
        guard let executable = path(host), executable == bun || executable == launcher else { return nil }
        var pids = [host]
        if executable == bun, let pid = parent(host), pid > 1, pid != host, path(pid) == launcher {
            pids.append(pid)
        }
        return pids.contains(where: { registered($0, bundle) }) ? pids : nil
    }

    static func confirmed(by input: FileHandle) -> Bool {
        let arm = Data("restart\n".utf8)
        return input.readData(ofLength: arm.count) == arm && input.readData(ofLength: 1).isEmpty
    }
}

#if !STATUS_ITEM_TEST
import AppKit
import Darwin

private func send(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

// The icon's water surface on a 36-point grid, as a template so macOS tints it for the menu bar.
private func menuBarGlyph() -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
        let scale = NSAffineTransform()
        scale.scale(by: 0.5)
        scale.concat()
        NSBezierPath(rect: NSRect(x: 3, y: 0, width: 30, height: 36)).addClip()
        let water = NSBezierPath()
        water.move(to: NSPoint(x: -1, y: 21.489))
        // Six numbers per curve: both control points, then the end point.
        let curves: [CGFloat] = [
            -0.399, 21.133, 0.179, 20.735, 0.683, 20.253,
            1.188, 19.771, 1.63, 19.226, 2.019, 18.647,
            2.407, 18.067, 2.741, 17.451, 3.032, 16.818,
            3.324, 16.184, 3.572, 15.53, 3.858, 14.894,
            4.143, 14.257, 4.467, 13.635, 4.868, 13.064,
            5.27, 12.494, 5.751, 11.972, 6.328, 11.58,
            6.905, 11.187, 7.585, 10.933, 8.282, 10.915,
            8.98, 10.898, 9.673, 11.121, 10.263, 11.492,
            10.853, 11.864, 11.349, 12.374, 11.761, 12.937,
            12.173, 13.5, 12.503, 14.12, 12.782, 14.759,
            13.062, 15.399, 13.289, 16.06, 13.524, 16.716,
            13.759, 17.373, 14.007, 18.026, 14.299, 18.66,
            14.591, 19.294, 14.924, 19.91, 15.311, 20.49,
            15.698, 21.071, 16.138, 21.618, 16.64, 22.102,
            17.142, 22.587, 17.707, 23.01, 18.329, 23.326,
            18.952, 23.641, 19.633, 23.844, 20.329, 23.899,
            21.024, 23.953, 21.722, 23.847, 22.403, 23.693,
            23.084, 23.54, 23.765, 23.389, 24.455, 23.279,
            25.144, 23.169, 25.838, 23.091, 26.534, 23.047,
            27.231, 23.003, 27.929, 23, 28.627, 23,
            29.324, 23, 30.022, 23, 30.72, 23,
            31.418, 23, 32.116, 23, 32.813, 23,
            33.511, 23, 34.209, 23, 34.907, 23,
            35.604, 23, 36.302, 23, 37, 23
        ]
        for i in stride(from: 0, to: curves.count, by: 6) {
            water.curve(to: NSPoint(x: curves[i + 4], y: curves[i + 5]),
                        controlPoint1: NSPoint(x: curves[i], y: curves[i + 1]),
                        controlPoint2: NSPoint(x: curves[i + 2], y: curves[i + 3]))
        }
        water.line(to: NSPoint(x: 37, y: 26.5))
        water.line(to: NSPoint(x: -1, y: 26.5))
        water.close()
        NSColor.black.setFill()
        water.fill()
        return true
    }
    image.isTemplate = true
    image.accessibilityDescription = "Cross Recorder"
    return image
}

@MainActor
private final class StatusMenu: NSObject {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private var timerURL: URL? {
        guard #available(macOS 13.3, *), let url = executablePath(getpid()).flatMap(pasteTimerURL),
              let bundle = Bundle(url: url), bundle.bundleIdentifier == "dev.crossrecorder.app.paste-timer",
              bundle.executableURL?.resolvingSymlinksInPath().path == url.path + "/Contents/MacOS/PasteTimer"
        else { return nil }
        return url
    }
    private var lastID: Int32 = 0
    private var pending: Inspection?
    private var selection: (command: MenuCommand, foreground: Int32?)?

    func run() {
        guard let button = item.button else { exit(1) }
        button.image = menuBarGlyph()
        button.toolTip = "Cross Recorder — Right-click for quick actions. Option-click for dictation timings."
        button.target = self
        button.action = #selector(clicked)
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])

        // Both watchers can end the accessory even while AppKit is tracking a menu.
        let parent = getppid()
        guard parent > 1 else { exit(1) }
        let watcher = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global())
        watcher.setEventHandler { exit(0) }
        watcher.resume()
        DispatchQueue.global(qos: .userInitiated).async {
            var lines = SnapshotLines()
            while let data = try? FileHandle.standardInput.read(upToCount: 4096), !data.isEmpty {
                lines.read(data) { reply in
                    DispatchQueue.main.async {
                        guard self.pending?.accepts(reply) == true else { return }
                        self.finishInspection(reply)
                    }
                }
            }
            exit(0)
        }
        send(#"{"action":"ready"}"#)
        withExtendedLifetime(watcher) { NSApp.run() }
    }

    private var foreground: Int32? {
        guard let app = NSWorkspace.shared.frontmostApplication, !app.isTerminated,
              app.processIdentifier != getpid() else { return nil }
        return app.processIdentifier
    }

    @objc private func clicked() {
        let event = NSApp.currentEvent
        let actions = event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true
        let option = !actions && event?.type == .leftMouseUp && event?.modifierFlags.contains(.option) == true
        inspect(.menu(actions: actions, option: option, timerAvailable: option && timerURL != nil))
    }

    private func inspect(_ purpose: Inspection.Purpose) {
        guard lastID < Int32.max else { exit(1) }
        lastID += 1
        let actions = purpose == .actions
        let request = Inspection(id: lastID, purpose: purpose, pastePID: actions ? foreground : nil)
        pending = request
        send(request.query)
        DispatchQueue.main.asyncAfter(deadline: request.deadline) {
            if self.pending?.id == request.id { self.finishInspection(nil) }
        }
    }

    @objc private func choose(_ sender: NSMenuItem) {
        guard sender.isEnabled, let command = sender.representedObject as? MenuCommand else { return }
        selection = (command, command == .paste ? foreground : nil)
    }

    private func makeMenu(_ rows: [MenuRow]) -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        for row in rows {
            guard let title = row.title else {
                menu.addItem(.separator())
                continue
            }
            let entry = menu.addItem(withTitle: title, action: row.command == nil ? nil : #selector(choose(_:)),
                                     keyEquivalent: "")
            entry.target = self
            entry.representedObject = row.command
            entry.state = row.checked ? .on : .off
            if !row.children.isEmpty { entry.submenu = makeMenu(row.children) }
            entry.isEnabled = row.enabled
        }
        return menu
    }

    private func finishInspection(_ reply: StatusSnapshot?) {
        guard var request = pending, let button = item.button else { return }
        pending = nil
        if request.purpose == .launchTimer {
            if request.allowsTimer(reply) { openTimer() }
            return
        }
        if request.purpose == .actions { request.checkDestination(foreground) }
        let menu = makeMenu(request.rows(reply))

        // popUp tracks synchronously. Keep the destination app active and
        // dispatch only after the menu has closed.
        selection = nil
        let origin = NSPoint(x: button.bounds.minX, y: button.isFlipped ? button.bounds.maxY : button.bounds.minY)
        menu.popUp(positioning: nil, at: origin, in: button)
        guard lastID == request.id, let selection else { return }
        if selection.command == .pasteTimer, request.allowsTimer(reply) {
            // Recording may have started while AppKit was tracking the menu.
            inspect(.launchTimer)
            return
        }
        if selection.command == .paste {
            request.checkDestination(selection.foreground)
            request.checkDestination(foreground)
        }
        if let line = request.message(selection.command, reply: reply) { send(line) }
    }

    private func openTimer() {
        guard #available(macOS 13.3, *), let url = timerURL else { NSSound.beep(); return }
        NSWorkspace.shared.openApplication(at: url, configuration: .init()) { _, error in
            if let error { DispatchQueue.main.async { _ = NSApp.presentError(error) } }
        }
    }
}

private func executablePath(_ pid: Int32) -> String? {
    var bytes = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
    guard proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0 else { return nil }
    return String(cString: bytes)
}

private func parentPID(_ pid: Int32) -> Int32? {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
    return Int32(exactly: info.pbi_ppid)
}

@MainActor
private func restart(_ request: RestartRequest) -> Never {
    // This detached process has no UI. A veto, an incomplete handshake or a
    // stuck shutdown must never leave a relaunch waiting indefinitely.
    DispatchQueue.global().asyncAfter(deadline: .now() + .seconds(15)) { exit(1) }
    var original = stat()
    guard let pids = request.processes(path: executablePath, parent: parentPID, registered: { pid, bundle in
        guard let app = NSRunningApplication(processIdentifier: pid) else { return false }
        return !app.isTerminated && app.processIdentifier == pid &&
            app.bundleIdentifier == "dev.crossrecorder.app" && app.bundleURL?.path == bundle
    }), lstat(request.bundle, &original) == 0 else { exit(1) }

    let registered = DispatchGroup()
    let exited = DispatchGroup()
    let watchers = pids.map { pid in
        let source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .global())
        registered.enter()
        exited.enter()
        source.setRegistrationHandler { registered.leave() }
        source.setEventHandler { exited.leave() }
        source.resume()
        return source
    }
    withExtendedLifetime(watchers) {
        registered.wait()
        guard getppid() == request.host else { exit(1) }
        send("ready")
        guard RestartRequest.confirmed(by: .standardInput), getppid() == request.host else { exit(1) }
        send("armed")
        exited.wait()
    }

    var current = stat()
    guard lstat(request.bundle, &current) == 0,
          current.st_dev == original.st_dev, current.st_ino == original.st_ino else { exit(1) }
    let open = Process()
    open.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    open.arguments = [request.bundle]
    open.standardInput = FileHandle.nullDevice
    open.standardOutput = FileHandle.nullDevice
    open.standardError = FileHandle.nullDevice
    do { try open.run() } catch { exit(1) }
    open.waitUntilExit()
    exit(open.terminationStatus)
}

MainActor.assumeIsolated {
    let arguments = CommandLine.arguments.dropFirst()
    let menuSelector: StaticString = "--status-menu"
    if arguments.elementsEqual([menuSelector.description]) {
        let app = NSApplication.shared
        guard app.activationPolicy() == .accessory || app.setActivationPolicy(.accessory) else { exit(1) }
        StatusMenu().run()
    } else if let executable = executablePath(getpid()),
              let request = RestartRequest(arguments: arguments, parent: getppid(), executable: executable) {
        restart(request)
    } else {
        exit(1)
    }
}
#endif
