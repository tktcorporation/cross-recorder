// cat src/native/macos/status-item.swift scripts/check-status-item.swift | swift -D STATUS_ITEM_TEST -
// Synthetic snapshots and process identities only. No menu, app or clipboard access.
#if STATUS_ITEM_TEST
let valid = #"{"id":8,"status":"ready","mode":"dictation","canPaste":true,"canQuit":true,"canRestart":true,"version":"1.2.3-beta.1+9"}"#
let ready = StatusSnapshot.decode(Data(valid.utf8))!
precondition(StatusSnapshot.decode(valid.data(using: .utf16)!) == nil, "The protocol is UTF-8 only")
for (target, replacement) in [
    (#""id":8"#, #""id":0"#), (#""id":8"#, #""id":2147483648"#), (#""id":8"#, #""id":true"#),
    (#""id":8"#, #""id":8,"id":8"#), (#""id":8"#, #""id":8,"extra":0"#),
    ("ready", "unknown"), ("dictation", "unknown"), ("true", "1"), ("true", #""true""#),
    (#""canPaste":true,"#, ""), ("1.2.3-beta.1+9", ""), ("1.2.3-beta.1+9", String(repeating: "1", count: 65)),
    ("1.2.3-beta.1+9", #"1\n2"#), ("1.2.3-beta.1+9", "1.2.3/")
] {
    let invalid = valid.replacingOccurrences(of: target, with: replacement)
    precondition(StatusSnapshot.decode(Data(invalid.utf8)) == nil, "Discard malformed snapshots")
}
let choices = String(valid.dropLast()) + #","inputs":{"profile":"voice","#
    + #""microphones":{"labels":["System Default","USB: \"入力\"\\A"],"selected":1},"#
    + #""languages":{"labels":["Japanese 日本語","English"],"selected":-1}}}"#
func replacing(_ text: String, with replacement: String) -> StatusSnapshot? {
    StatusSnapshot.decode(Data(choices.replacingOccurrences(of: text, with: replacement).utf8))
}
for (target, replacement) in [
    ("voice", "dictation"), (#""profile":"voice","#, ""),
    (#""inputs":"#, #""inputs":null,"inputs":"#),
    (#""profile":"#, #""profile":"voice","profile":"#),
    (#""languages":"#, #""other":true,"languages":"#),
    (#""selected":1"#, #""selected":1,"selected":1"#),
    (#""selected":1"#, #""selected":1,"extra":1"#),
    (#""selected":1"#, #""selected":2"#), (#""selected":1"#, #""selected":true"#),
    (#""selected":1"#, #""selected":0.5"#), (#""selected":-1"#, #""selected":-2"#),
    (#"["Japanese 日本語","English"]"#, #"["English","English"]"#),
    ("System Default", "Unknown"), ("English", ""), ("English", " English"), ("English", "English "),
    ("English", #"English\u007f"#), ("English", #"English\n"#), ("English", #"English\u202e"#),
    ("English", #"English\u2028"#), ("English", #"e\u0301"#), ("English", String(repeating: "語", count: 33))
] {
    precondition(replacing(target, with: replacement) == nil, "Invalid inputs: \(target) -> \(replacement)")
}
let labels = (1...31).map { "Label \($0)" } + [String(repeating: "語", count: 32)]
let encoded = labels.map { "\"\($0)\"" }.joined(separator: ",")
let full = replacing(#""Japanese 日本語","English""#, with: encoded)!
precondition(replacing(#""English""#, with: encoded) == nil)
precondition(StatusSnapshot.decode(Data((String(valid.dropLast()) + #","inputs":null}"#).utf8)) == nil)

func timed(_ timing: String, snapshot: String = valid) -> StatusSnapshot? {
    StatusSnapshot.decode(Data((String(snapshot.dropLast()) + #","timing":\#(timing)}"#).utf8))
}
let first = #"{"sent":{"count":1,"last":0,"median":0}}"#
let history = #"{"sent":{"count":100,"last":240,"median":260,"p95":300000},"#
    + #""changed":{"count":20,"last":270,"median":310,"p95":420}}"#
let measured = timed(history)!
let failedReset = String(history.dropLast()) + #","resetFailed":true}"#
for value in ["false", "null", "1", #""true""#, #"true,"resetFailed":true"#, #"true,"error":"ignore""#] {
    precondition(timed(failedReset.replacingOccurrences(of: "true", with: value)) == nil,
                 "Only an omitted reset flag or a single true is valid")
}
precondition(timed(first, snapshot: choices) == nil, "Input choices and timings are separate requests")
for invalid in ["null", "{}", #"{"sent":null}"#, #"{"sent":{"count":1,"median":0}}"#,
                #"{"sent":{"count":1,"last":0,"median":1}}"#, #"{"sent":{"count":1,"last":0,"median":0,"p95":0}}"#,
                #"{"sent":{"count":1,"last":0,"median":0},"changed":{"count":1,"median":0}}"#,
                #"{"sent":{"count":1,"last":0,"median":0},"changed":{"count":2,"last":0,"median":0}}"#] {
    precondition(timed(invalid) == nil)
}
for (target, replacement) in [
    (#""sent":"#, #""sent":null,"sent":"#), (#""changed":"#, #""extra":"ignore","changed":"#),
    (#""last":240"#, #""last":240,"last":240"#), (#""last":240"#, #""last":null"#),
    (#""last":270"#, #""last":null"#), (#""last":270"#, #""last":239"#),
    ("100", "101"), ("20,", "0,"), ("20,", "19,"), ("240", "true"), ("240", "-1"),
    ("260", "0.5"), ("310", #""310""#), ("300000", "300001"), ("420", "309"), (#","p95":420"#, "")
] {
    precondition(timed(history.replacingOccurrences(of: target, with: replacement)) == nil,
                 "Invalid timing: \(target) -> \(replacement)")
}

var lines = SnapshotLines()
var received = [Int32]()
func read(_ chunk: String) {
    lines.read(Data(chunk.utf8)) { received.append($0.id) }
}
read(String(valid.prefix(12)))
precondition(received.isEmpty, "Ignore partial lines until a newline")
read(String(valid.dropFirst(12)) + "\nmalformed\n" + valid + "\n")
precondition(received == [8, 8], "Accept multiple replies and skip malformed lines")
precondition(StatusSnapshot.lineLimit == 16 * 1024)
read(String(repeating: " ", count: StatusSnapshot.lineLimit + 1 - valid.utf8.count) + valid + "\n")
precondition(received == [8, 8], "Skip the complete oversized line")
read(String(repeating: " ", count: StatusSnapshot.lineLimit - valid.utf8.count) + valid + "\n")
precondition(received == [8, 8, 8], "Resume parsing at the next line")
var streamed = [StatusSnapshot]()
for byte in (choices + "\n").utf8 {
    lines.read(Data([byte])) { streamed.append($0) }
}
precondition(streamed.count == 1, "Handle splits inside UTF-8 and escaped characters")
let offered = streamed[0]

var actions = Inspection(id: 8, purpose: .actions, pastePID: 123)
let info = Inspection(id: 8, purpose: .info, pastePID: nil)
let stale = Inspection(id: 9, purpose: .actions, pastePID: 123)
precondition(actions.accepts(ready, now: actions.deadline - .milliseconds(1)))
precondition(!actions.accepts(ready, now: actions.deadline) && !stale.accepts(ready))
precondition(info.rows(ready).map(\.title) == ["Cross Recorder 1.2.3-beta.1+9", "Ready · Dictation",
                                               nil, "Open Cross Recorder"])
precondition(info.rows(nil).map(\.title) == ["Cross Recorder", "Status unavailable", nil, "Open Cross Recorder"])
precondition(actions.rows(ready).map(\.title) == ["Open Cross Recorder", "Show History", "Paste Last Dictation",
                                                  nil, "Microphone", "Language", nil, "Restart",
                                                  "Quit Cross Recorder Completely"])
func enabled(_ rows: [MenuRow]) -> [MenuCommand] {
    rows.filter(\.enabled).compactMap(\.command)
}
precondition(enabled(info.rows(ready)) == [.open])
precondition(enabled(actions.rows(ready)) == [.open, .history, .paste, .restart, .quit])
precondition(enabled(actions.rows(nil)) == [.open, .history] && enabled(stale.rows(ready)) == [.open, .history])
precondition(Inspection.Purpose.menu(actions: false, option: false, timerAvailable: true) == .info)
precondition(Inspection.Purpose.menu(actions: true, option: true, timerAvailable: true) == .actions)
let option = Inspection.Purpose.menu(actions: false, option: true, timerAvailable: true)
let timerMenu = Inspection(id: 8, purpose: option, pastePID: nil)
let launch = Inspection(id: 9, purpose: .launchTimer, pastePID: nil)
precondition(enabled(timerMenu.rows(ready)) == [.open, .pasteTimer])
precondition(timerMenu.rows(ready).last?.title == "Measure Paste Time…")
precondition(timerMenu.message(.pasteTimer, reply: ready) == nil, "The timer never sends a paste command")
precondition(!actions.allowsTimer(ready) && !info.allowsTimer(ready))
precondition(enabled(timerMenu.rows(nil)) == [.open])
precondition(!launch.allowsTimer(nil) && !launch.allowsTimer(ready), "Require a fresh idle reply")
let stillReady = replacing(#""id":8"#, with: #""id":9"#)!
precondition(enabled(timerMenu.rows(stillReady)) == [.open] && launch.allowsTimer(stillReady))
precondition(launch.rows(stillReady).isEmpty, "The second inspection must not reopen the menu")
let noTimer = Inspection(id: 8, purpose: .menu(actions: false, option: true, timerAvailable: false), pastePID: nil)
precondition(info.query == #"{"action":"info","id":8}"# && launch.query == #"{"action":"info","id":9}"#)
precondition(actions.query == #"{"action":"inspect","id":8}"#)
precondition(timerMenu.query == #"{"action":"info","id":8,"option":true}"# && noTimer.query == timerMenu.query)
precondition(noTimer.rows(ready).map(\.title) == info.rows(ready).map(\.title))
precondition(noTimer.rows(timed(first)).map(\.title) == [
    "Cross Recorder 1.2.3-beta.1+9", "Ready · Dictation", nil,
    "Stop → ⌘V sent · Last 0 ms", "1 sample · Median 0 ms",
    "Stop → field change · Unavailable", nil, "Open Cross Recorder", "Reset Dictation Timings"
])
let immediate = timed(#"{"sent":{"count":1,"last":0,"median":0},"changed":{"count":1,"last":0,"median":0}}"#)!
precondition(noTimer.rows(immediate)[5].title == "Stop → field change · Last 0 ms")
precondition(timerMenu.rows(measured).map(\.title) == [
    "Cross Recorder 1.2.3-beta.1+9", "Ready · Dictation", nil,
    "Stop → ⌘V sent · Last 240 ms", "100 samples · Median 260 ms · P95 300000 ms",
    "Stop → field change · Last 270 ms", "20 samples · Median 310 ms · P95 420 ms",
    nil, "Open Cross Recorder", "Measure Paste Time…", "Reset Dictation Timings"
])
let partialTiming = timed(#"{"sent":{"count":20,"last":140,"median":200,"p95":290},"changed":{"count":19,"median":250}}"#)!
precondition(noTimer.rows(partialTiming)[3...6].map(\.title) == [
    "Stop → ⌘V sent · Last 140 ms", "20 samples · Median 200 ms · P95 290 ms",
    "Stop → field change · Last unavailable", "19 samples · Median 250 ms"
], "Never substitute a previous field change for the latest one")
precondition(enabled(noTimer.rows(measured)) == [.open, .resetTimings])
precondition(enabled(timerMenu.rows(measured)) == [.open, .pasteTimer, .resetTimings])
precondition(noTimer.message(.resetTimings, reply: measured) == #"{"action":"reset-timings","id":8}"#)
let retry = timed(failedReset)!
for menu in [timerMenu, noTimer] {
    precondition(menu.rows(retry).dropLast().map(\.title) == menu.rows(measured).dropLast().map(\.title))
    precondition(menu.rows(retry).last?.title == "Reset Failed — Try Again")
    precondition(menu.message(.resetTimings, reply: retry) == #"{"action":"reset-timings","id":8}"#)
}
precondition(timerMenu.message(.resetTimings, reply: ready) == nil)
precondition(timerMenu.message(.resetTimings, reply: nil) == nil)
precondition(timerMenu.message(.resetTimings, reply: timed(history, snapshot: valid.replacingOccurrences(
    of: #""id":8"#, with: #""id":9"#))) == nil)
for ordinary in [info, actions] {
    precondition(ordinary.rows(measured).map(\.title) == ordinary.rows(ready).map(\.title))
    precondition(ordinary.message(.resetTimings, reply: measured) == nil)
}
for snapshot in [ready, nil] {
    precondition(actions.rows(snapshot)[4...5].allSatisfy { !$0.enabled && $0.children.isEmpty })
    precondition(actions.message(.microphone(0), reply: snapshot) == nil)
}
let rows = actions.rows(offered)
precondition(rows[4].enabled && rows[4].title == "Voice Microphone")
precondition(rows[4].children.map(\.title) == ["System Default", #"USB: "入力"\A"#])
precondition(rows[4].children.map(\.checked) == [false, true])
precondition(enabled(rows[4].children) == [.microphone(0), .microphone(1)])
precondition(rows[5].enabled && rows[5].title == "Language")
precondition(rows[5].children.map(\.title) == ["Japanese 日本語", "English"])
precondition(rows[5].children.allSatisfy { !$0.checked })
precondition(enabled(rows[5].children) == [.language(0), .language(1)])
precondition(actions.rows(replacing("voice", with: "meeting"))[4].title == "Meeting Microphone")
let noLanguages = replacing(#"["Japanese 日本語","English"]"#, with: "[]")!
precondition(actions.rows(noLanguages)[4].enabled && !actions.rows(noLanguages)[5].enabled)
precondition(actions.message(.language(0), reply: noLanguages) == nil)
let noMicrophones = replacing(#"["System Default","USB: \"入力\"\\A"],"selected":1"#, with: #"[],"selected":-1"#)!
precondition(!actions.rows(noMicrophones)[4].enabled && actions.rows(noMicrophones)[5].enabled)
precondition(actions.message(.microphone(0), reply: noMicrophones) == nil)
let missing = replacing(#""selected":1"#, with: #""selected":-1"#)!
precondition(actions.rows(missing)[4].children.allSatisfy { !$0.checked })
let selected = replacing(#""selected":-1"#, with: #""selected":0"#)!
precondition(actions.rows(selected)[5].children.map(\.checked) == [true, false])
precondition(actions.message(.microphone(0), reply: offered) == #"{"action":"select-microphone","id":8,"index":0}"#)
precondition(actions.message(.language(31), reply: full) == #"{"action":"select-language","id":8,"index":31}"#)
precondition(actions.message(.language(32), reply: full) == nil)
precondition(actions.message(.microphone(-1), reply: offered) == nil)
precondition(actions.message(.microphone(2), reply: offered) == nil)
precondition(stale.message(.microphone(0), reply: offered) == nil)
precondition(info.message(.language(0), reply: offered) == nil)
precondition(actions.message(.paste, reply: offered) == #"{"action":"paste-last","pid":123}"#)
precondition(actions.message(.open, reply: nil) == #"{"action":"open-recorder"}"#)
precondition(actions.message(.history, reply: nil) == #"{"action":"open-history"}"#)
precondition(actions.message(.restart, reply: ready) == #"{"action":"restart-recorder"}"#)
precondition(actions.message(.quit, reply: ready) == #"{"action":"quit-recorder"}"#)
for state: StatusSnapshot.Status in [.starting, .recording, .saving, .transcribing, .busy] {
    let busy = StatusSnapshot(id: 8, status: state, mode: .meeting, canPaste: true, canQuit: true,
                              canRestart: true, version: "1.2", inputs: offered.inputs, timing: nil)
    precondition(info.rows(busy)[1].title == "\(state.rawValue.capitalized) · Meeting")
    precondition(enabled(actions.rows(busy)) == [.open, .history], "Busy snapshots must disable unsafe actions")
    precondition(actions.rows(busy)[4...5].allSatisfy { !$0.enabled && $0.children.isEmpty })
    precondition(actions.message(.language(0), reply: busy) == nil)
}
for state: StatusSnapshot.Status in [.starting, .recording, .saving, .transcribing, .exporting, .busy] {
    let busy = valid.replacingOccurrences(of: "ready", with: state.rawValue)
    let changed = busy.replacingOccurrences(of: #""id":8"#, with: #""id":9"#)
    precondition(enabled(timerMenu.rows(StatusSnapshot.decode(Data(busy.utf8))!)) == [.open])
    let withTiming = timed(first, snapshot: busy)!
    precondition(enabled(timerMenu.rows(withTiming)) == [.open])
    precondition(timerMenu.rows(withTiming).last?.command == .resetTimings)
    precondition(timerMenu.message(.resetTimings, reply: withTiming) == nil)
    let failed = timed(failedReset, snapshot: busy)!
    precondition(timerMenu.rows(failed).last?.title == "Reset Failed — Try Again")
    precondition(timerMenu.message(.resetTimings, reply: failed) == nil)
    precondition(!launch.allowsTimer(StatusSnapshot.decode(Data(changed.utf8))!))
}
let limited = StatusSnapshot(id: 8, status: .ready, mode: .recorder, canPaste: false, canQuit: true,
                             canRestart: false, version: "1.2", inputs: nil, timing: nil)
precondition(enabled(actions.rows(limited)) == [.open, .history, .quit])
precondition(enabled(timerMenu.rows(limited)) == [.open, .pasteTimer], "No previous dictation is needed")
let exporting = StatusSnapshot.decode(Data(valid.replacingOccurrences(of: "ready", with: "exporting").utf8))!
precondition(enabled(actions.rows(exporting)) == [.open, .history, .paste])
actions.checkDestination(123)
precondition(actions.pastePID == 123)
for pid: Int32? in [nil, 0, -1, 4321] {
    var changed = actions
    changed.checkDestination(pid)
    changed.checkDestination(123)
    precondition(!enabled(changed.rows(ready)).contains(.paste), "A changed destination stays disqualified")
    precondition(changed.message(.paste, reply: offered) == nil)
}

let bundle = "/Applications/Cross Recorder.app"
let helper = bundle + "/Contents/Resources/app/native/status-item"
precondition(pasteTimerURL(executable: helper)?.path == bundle + "/Contents/Helpers/Paste Timer.app")
let renamed = "/Volumes/Installer.app/Cross Recorder (2).app"
precondition(pasteTimerURL(executable: renamed + "/Contents/Resources/app/native/status-item")?.path ==
             renamed + "/Contents/Helpers/Paste Timer.app")
for path in ["/build/native/status-item", String(helper.dropFirst()), helper + ".other", "/../" + helper,
             "/.app/Contents/Resources/app/native/status-item", "/Other/Contents/Resources/app/native/status-item"] {
    precondition(pasteTimerURL(executable: path) == nil, "Reject an unrecognized menu helper location")
}
let bun = bundle + "/Contents/MacOS/bun"
let launcher = bundle + "/Contents/MacOS/launcher"
let restart = RestartRequest(arguments: ["--restart", "217", bundle], parent: 217, executable: helper)!
for args in [["--restart"], ["--restart", "217"], ["--restart", "217", "/Applications/Other.app"],
             ["--restart", "218", bundle], ["--restart", "+217", bundle], ["--restart", "217", bundle, "extra"]] {
    precondition(RestartRequest(arguments: args[...], parent: 217, executable: helper) == nil)
}
func watched(_ paths: [Int32: String], registered: Int32) -> [Int32]? {
    restart.processes(path: { paths[$0] }, parent: { _ in 216 },
                      registered: { pid, path in pid == registered && path == bundle })
}
precondition(watched([217: launcher], registered: 217) == [217])
precondition(watched([217: bun], registered: 217) == [217])
precondition(watched([217: bun, 216: launcher], registered: 216) == [217, 216])
precondition(watched([217: bun, 216: launcher], registered: 215) == nil)
precondition(watched([217: bun, 216: "/Other.app/Contents/MacOS/launcher"], registered: 216) == nil)
precondition(watched([217: "/Other.app/Contents/MacOS/bun", 216: launcher], registered: 216) == nil)
for command in ["", "restart", "restart\n", "restart\n\n", "restart\nother", "ready\n"] {
    let pipe = Pipe()
    pipe.fileHandleForWriting.write(Data(command.utf8))
    pipe.fileHandleForWriting.closeFile()
    precondition(RestartRequest.confirmed(by: pipe.fileHandleForReading) == (command == "restart\n"),
                 "Require one exact restart command and EOF")
}
print("Menu bar helper checks passed")
#endif
