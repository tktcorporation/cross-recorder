import Foundation

struct StatusSnapshot: Decodable {
    static let lineLimit = 512
    enum Status: String, Decodable { case ready, starting, recording, saving, transcribing, exporting, busy }
    enum Mode: String, Decodable { case dictation, meeting, recorder }

    let id: Int32
    let status: Status
    let mode: Mode
    let canPaste: Bool
    let canQuit: Bool
    let canRestart: Bool
    let version: String

    static func decode(_ line: Data) -> StatusSnapshot? {
        // All seven fields are required scalars with no colons in their values.
        // JSONDecoder alone accepts extra and duplicate keys.
        guard line.count <= lineLimit, !line.contains(0),
              line.lazy.filter({ $0 == UInt8(ascii: ":") }).count == 7,
              let reply = try? JSONDecoder().decode(Self.self, from: line), reply.id > 0,
              (1...64).contains(reply.version.utf8.count),
              reply.version.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || ".-+".contains($0)) })
        else { return nil }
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

enum MenuCommand: String {
    case open = "open-recorder", history = "open-history", paste = "paste-last"
    case restart = "restart-recorder", quit = "quit-recorder"
}

struct MenuRow {
    let title: String?
    let command: MenuCommand?
    let enabled: Bool

    init(_ title: String? = nil, _ command: MenuCommand? = nil, enabled: Bool = true) {
        self.title = title
        self.command = command
        self.enabled = command != nil && enabled
    }
}

struct Inspection {
    let id: Int32
    let actions: Bool
    let deadline = DispatchTime.now() + .milliseconds(250)
    private(set) var pastePID: Int32?

    mutating func checkDestination(_ foreground: Int32?) {
        if foreground != pastePID || (foreground ?? 0) <= 0 { pastePID = nil }
    }

    func accepts(_ reply: StatusSnapshot, now: DispatchTime = .now()) -> Bool {
        reply.id == id && now < deadline
    }

    func rows(_ reply: StatusSnapshot?) -> [MenuRow] {
        let snapshot = reply?.id == id ? reply : nil
        let open = MenuRow("Open Cross Recorder", .open)
        if !actions {
            return [
                MenuRow(snapshot.map { "Cross Recorder \($0.version)" } ?? "Cross Recorder"),
                MenuRow(snapshot.map { "\($0.status.rawValue.capitalized) · \($0.mode.rawValue.capitalized)" }
                        ?? "Status unavailable"),
                MenuRow(),
                open
            ]
        }
        let idle = snapshot?.status == .ready
        let canPaste = (idle || snapshot?.status == .exporting) && snapshot?.canPaste == true && (pastePID ?? 0) > 0
        let canQuit = idle && snapshot?.canQuit == true
        return [
            open,
            MenuRow("Show History", .history),
            MenuRow("Paste Last Dictation", .paste, enabled: canPaste),
            MenuRow(),
            MenuRow("Restart", .restart, enabled: canQuit && snapshot?.canRestart == true),
            MenuRow("Quit Cross Recorder Completely", .quit, enabled: canQuit)
        ]
    }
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

@MainActor
private final class StatusMenu: NSObject {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private var lastID: Int32 = 0
    private var pending: Inspection?
    private var selection: (command: MenuCommand, foreground: Int32?)?

    func run() {
        guard #available(macOS 11, *), let button = item.button,
              let image = NSImage(systemSymbolName: "waveform", accessibilityDescription: "Cross Recorder")
        else { exit(1) }
        image.isTemplate = true
        button.image = image
        button.toolTip = "Cross Recorder — Right-click for quick actions"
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
                        self.show(reply)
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
        guard lastID < Int32.max else { exit(1) }
        lastID += 1
        let event = NSApp.currentEvent
        let actions = event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true
        let request = Inspection(id: lastID, actions: actions, pastePID: actions ? foreground : nil)
        pending = request
        send(#"{"action":"inspect","id":\#(request.id)}"#)
        DispatchQueue.main.asyncAfter(deadline: request.deadline) {
            if self.pending?.id == request.id { self.show(nil) }
        }
    }

    @objc private func choose(_ sender: NSMenuItem) {
        guard sender.isEnabled, let command = sender.representedObject as? MenuCommand else { return }
        selection = (command, command == .paste ? foreground : nil)
    }

    private func show(_ reply: StatusSnapshot?) {
        guard var request = pending, let button = item.button else { return }
        pending = nil
        if request.actions { request.checkDestination(foreground) }
        let menu = NSMenu()
        menu.autoenablesItems = false
        for row in request.rows(reply) {
            guard let title = row.title else { menu.addItem(.separator()); continue }
            let entry = menu.addItem(withTitle: title, action: row.command == nil ? nil : #selector(choose(_:)),
                                     keyEquivalent: "")
            entry.target = self
            entry.representedObject = row.command
            entry.isEnabled = row.enabled
        }

        // popUp tracks synchronously. Keep the destination app active and
        // dispatch only after the menu has closed.
        selection = nil
        let origin = NSPoint(x: button.bounds.minX, y: button.isFlipped ? button.bounds.maxY : button.bounds.minY)
        menu.popUp(positioning: nil, at: origin, in: button)
        guard lastID == request.id, let selection else { return }
        if selection.command == .paste {
            request.checkDestination(selection.foreground)
            request.checkDestination(foreground)
            guard let destination = request.pastePID, reply?.canPaste == true else { return }
            send(#"{"action":"paste-last","pid":\#(destination)}"#)
        } else {
            send(#"{"action":"\#(selection.command.rawValue)"}"#)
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
