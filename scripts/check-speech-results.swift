// Run on macOS or Linux with Swift installed:
// cat src/native/macos/transcribe-audio.swift scripts/check-speech-results.swift | swift -D SPEECH_TEST -
// These are synthetic file callbacks. No speech engine or authorization is needed.
do {
    let status = ["--check-speech-transcriber", "--language", "ja-JP"]
    let install = ["--install-speech-transcriber", "--language", "zh-Hant-TW"]
    let recognize = ["--local-only=音声 1.wav", "--language", "en-US", "--speech-transcriber"]
    let terms = ["--window-terms-stdin"]
    precondition(SpeechTranscriberRequest(status)?.action == .status)
    precondition(SpeechTranscriberRequest(install)?.action == .install)
    precondition(SpeechTranscriberRequest(install)?.language == "zh-Hant-TW")
    precondition(SpeechTranscriberRequest([status[0], "--language", "es-419"])?.action == .status)
    precondition(SpeechTranscriberRequest(recognize)?.action == .transcribe(file: "音声 1.wav", windowTerms: false))
    precondition(SpeechTranscriberRequest(recognize + terms)?.action == .transcribe(file: "音声 1.wav", windowTerms: true))
    let invalid: [[String]] = [
        [], Array(status.dropLast()), status + terms, install + ["audio.wav"], status + install,
        ["--install-speech-transcriber", "--language", ""], ["--check-speech-transcriber", "--language", "--check"],
        [status[0], "--language", "ja-JP-hepburn"], [status[0], "--language", "de-DE-1996"],
        ["audio.wav"] + Array(recognize.dropFirst()), ["--local-only="] + Array(recognize.dropFirst()),
        Array(recognize.dropLast()), recognize + terms + terms, recognize + ["--strict-file-locale"],
        recognize + ["--request-speech-access"], recognize + ["--check"], recognize + ["--language", "ja-JP"],
    ]
    for bad in invalid {
        precondition(SpeechTranscriberRequest(bad) == nil)
    }

    // Neither a path nor permission to read stdin is available on denial.
    for args in [recognize, recognize + terms] {
        let request = SpeechTranscriberRequest(args)!
        precondition(request.permittedAction(authorized: false) == nil)
        precondition(request.permittedAction(authorized: true) == request.action)
    }
    func unexpectedPermissionCheck() -> Bool { fatalError("Model management needs no speech authorization") }
    for args in [status, install] {
        let request = SpeechTranscriberRequest(args)!
        precondition(request.permittedAction(authorized: unexpectedPermissionCheck()) == request.action)
    }

    if #available(macOS 10.15, *) {
        for args in [status, install, recognize + terms] {
            let action = SpeechTranscriberRequest(args)!.action
            for reserved in [false, true] {
                for pending in [false, true] {
                    var calls: [String] = []
                    let state = try await action.supportedAssets(
                        reserved: reserved,
                        reserve: { calls.append("reserve"); return true },
                        release: { calls.append("release") },
                        request: { calls.append("check"); return pending ? "model" : nil },
                        download: { _ in calls.append("download"); return .ready }
                    )
                    if args == install {
                        let expected = (reserved ? [] : ["reserve"]) + ["check"] + (pending ? ["download"] : [])
                        precondition(state == .ready && calls == expected)
                    } else {
                        precondition(state == (reserved && !pending ? .ready : .download))
                        precondition(calls == (reserved ? ["check"] : []))
                    }
                }
            }
        }

        enum InstallFailure: Error { case request, transfer }
        for (reserved, acquired) in [(true, false), (false, true), (false, false)] {
            for failure in [InstallFailure.request, .transfer, nil] {
                var releases = 0
                let state = try await SpeechTranscriberRequest.Action.install.supportedAssets(
                    reserved: reserved,
                    reserve: { precondition(!reserved); return acquired },
                    release: { releases += 1 },
                    request: { () throws -> String? in
                        if failure == .request { throw InstallFailure.request }
                        return "model"
                    },
                    download: { _ in
                        if failure == .transfer { throw InstallFailure.transfer }
                        return .downloading
                    }
                )
                precondition(state == (failure == nil ? .downloading : .error))
                precondition(releases == (acquired && failure != nil ? 1 : 0))
            }
        }
    }
}

do {
    typealias Segment = FileTranscript.FinalSegment
    func joinFinals(_ segments: [Segment], language: String = "ja-JP") -> FileTranscript.Result? {
        try? FileTranscript.joinFinals(segments, language: language, duration: 45)
    }
    let first = Segment(start: 0, end: 1, text: " 📆", words: [.init(offset: 1, start: 0.1, end: 0.9, length: 2)])
    let repeated = Segment(start: 1, end: 2, text: "はい。", words: [.init(offset: 0, start: 1, end: 2)])
    let pause = Segment(start: 2, end: 17, text: " ", words: [])
    let missing = Segment(start: 2, end: 17, text: " ", words: [], hasSpeechAlternative: true)
    let again = Segment(start: 17, end: 18, text: "はい。", words: [.init(offset: 0, start: 17, end: 18)])
    let amount = Segment(start: 41, end: 42, text: "15", words: [.init(offset: 0, start: 41, end: 42, length: 2)])
    let tail = Segment(start: 44, end: 45, text: "0  ", words: [.init(offset: 0, start: 44, end: 44.9)])
    let joined = joinFinals([first, repeated, pause, again, amount, tail, pause])
    precondition(joinFinals([repeated, missing, again]) == nil)
    precondition(joined?.text == "📆はい。はい。15 0")
    precondition(joined?.first == 0.1 && joined?.end == 44.9)
    precondition(joined?.words.map { $0.offset } == [0, 2, 5, 8, 11])
    let status = joined?.completion(engine: "speech-transcriber")
    precondition(status?["engine"] as? String == "speech-transcriber")
    precondition(status?["status"] as? String == "completed")
    precondition(joined?.completion()["engine"] == nil)
    if #available(macOS 13, *) {
        precondition(status?["firstWord"] as? Double == 0.1 && status?["lastWordEnd"] as? Double == 44.9)
        precondition(status?["words"] as? [[Double]] == [
            [0, 0.1, 0.9], [2, 1, 2], [5, 17, 18], [8, 41, 42], [11, 44, 44.9],
        ])
    }
    let spaced = Segment(start: 1, end: 2, text: "  API.", words: [.init(offset: 2, start: 1, end: 2)])
    let english = joinFinals([first, spaced], language: "en-US")
    precondition(english?.text == "📆  API." && english?.words.last?.offset == 4)

    // Never publish a prefix when a later final has invalid timing or UTF-16 offsets.
    precondition(joinFinals([]) == nil && joinFinals([pause]) == nil)
    let invalidSegments: [Segment] = [
        first, Segment(start: 1, end: 1, text: "話", words: []),
        Segment(start: 1, end: 2, text: "話", words: []),
        Segment(start: 1, end: 2, text: "📆", words: [.init(offset: 1, start: 1, end: 2)]),
        Segment(start: 1, end: 2, text: "📆", words: [.init(offset: 0, start: 1, end: 2)]),
        Segment(start: 1, end: 2, text: "話", words: [.init(offset: -1, start: 1, end: 2)]),
        Segment(start: 1, end: 2, text: "話", words: [.init(offset: 0, start: 1, end: 2, length: Int.max)]),
        Segment(start: 1, end: 2, text: "話", words: [.init(offset: 0, start: 1, end: .nan)]),
        Segment(start: 1, end: 2, text: "話", words: [.init(offset: 0, start: 1, end: 1)]),
        Segment(start: 1, end: 2, text: "話", words: [.init(offset: 0, start: 1, end: 3)]),
        Segment(start: 1, end: 2, text: "話す", words: [
            .init(offset: 0, start: 1.5, end: 2), .init(offset: 1, start: 1, end: 1.5),
        ]),
        Segment(start: 44, end: 46, text: "話", words: [.init(offset: 0, start: 44, end: 46)]),
    ]
    for (index, bad) in invalidSegments.enumerated() {
        precondition(joinFinals([first, bad]) == nil, "Accepted invalid final segment at index \(index)")
    }
}

#if os(macOS) && compiler(>=6.2)
if #available(macOS 26.0, *) {
    var text = AttributedString(" 📆 API。")
    let second = CMTime(value: 1, timescale: 1)
    text[text.range(of: "📆")!].audioTimeRange = CMTimeRange(start: .zero, duration: second)
    text[text.range(of: " API")!].audioTimeRange = CMTimeRange(start: second, duration: second)
    let range = CMTimeRange(start: .zero, duration: CMTime(value: 2, timescale: 1))
    let final = try FileTranscript.FinalSegment(text, range: range)
    precondition(final.words.map { $0.offset } == [1, 4])
    precondition(final.words.map { $0.start } == [0, 1] && final.words.last?.end == 2)
    precondition((try? FileTranscript.FinalSegment(AttributedString("No time"), range: range)) == nil)
    let blank = AttributedString(" ")
    let pause = try FileTranscript.FinalSegment(blank, range: range, alternatives: [blank, blank])
    precondition(!pause.hasSpeechAlternative)
    for candidates in [[blank, blank, text], [text]] {
        let missing = try FileTranscript.FinalSegment(blank, range: range, alternatives: candidates)
        precondition(missing.hasSpeechAlternative)
    }
}
#endif

if #available(macOS 13, *) {
    for (requested, actual) in [("ja-JP", "ja_JP"), ("fr-CA", "fr_CA"),
                                ("zh-CN", "zh-Hans_CN"), ("zh-Hant", "zh_TW"), ("en", "en_GB")] {
        precondition(matchesFileLanguage(requested: requested, actual: actual))
    }
    for (requested, actual) in [("ja-JP", "en_US"), ("en-GB", "en_US"),
                                ("zh-Hant", "zh-Hans_CN"), ("sr-Latn", "sr_RS"),
                                ("es-419", "es_ES"), ("", "en_US"), ("und", "und")] {
        precondition(!matchesFileLanguage(requested: requested, actual: actual))
    }
}

func contextualTerms(_ json: String) -> [String] {
    speechWindowTerms(requested: "ja-JP", actual: "ja_JP", supportsOnDevice: true,
                      requiresOnDevice: true) { Data(json.utf8) }
}
precondition(contextualTerms(#"["pnpm","TypeScript","Node.js"]"#) == ["pnpm", "TypeScript", "Node.js"])
precondition(contextualTerms(#"["C++","C#","F#"]"#) == ["C++", "C#", "F#"])
precondition(contextualTerms(#"["OAuth2","IPv6","k8s"]"#) == ["OAuth2", "IPv6", "k8s"])
precondition(contextualTerms(#"["KeyboardShortcuts"]"#).isEmpty)
precondition(contextualTerms(#"["KeyboardLayout","pnpm"]"#) == ["KeyboardLayout", "pnpm"])
precondition(contextualTerms(#"["VirtualKeyboard","pnpm"]"#) == ["VirtualKeyboard", "pnpm"])
precondition(contextualTerms(#"["MonkeyType","HotkeyHandler"]"#) == ["MonkeyType", "HotkeyHandler"])
precondition(contextualTerms(#"["KEYS","TypeScript"]"#) == ["KEYS", "TypeScript"])
precondition(contextualTerms(#"["UserKeyboard","ClientKeynote"]"#) == ["UserKeyboard", "ClientKeynote"])
precondition(contextualTerms(#"["AVCaptureSession","HTTPCookie","GitHub"]"#) == ["AVCaptureSession", "HTTPCookie", "GitHub"])
precondition(contextualTerms(#"["useHotKeyHandler","KeyDown","k8s"]"#) == ["useHotKeyHandler", "KeyDown", "k8s"])
precondition(contextualTerms(#"["Vue.js","Next.js","i18n"]"#) == ["Vue.js", "Next.js", "i18n"])
precondition(contextualTerms(#"["SpeechRecognizer","NativeRecognizer","WindowRecognizer"]"#) ==
             ["SpeechRecognizer", "NativeRecognizer", "WindowRecognizer"])
precondition(contextualTerms(#"["IDisposable","UIDevice","C#"]"#) == ["IDisposable", "UIDevice", "C#"])
for invalid in [#"["IDname"]"#, #"["IDvalue"]"#, #"["IDnumber"]"#, #"["IDabc3"]"#,
                #"["ABcde7"]"#, #"["q9z"]"#, #"["f17q"]"#,
                "", "malformed", #"["full window title"]"#, #"["SQL","sql"]"#,
                #"["One","Two","Three","Four"]"#, #"["SpeechRecognizers"]"#,
                #"["SQL","pnpm","C++","C#"]"#, #"["TooLongForAnIdentifier"]"#,
                #"["k8s","pnpm-lock.yaml"]"#, #"["C++","C++"]"#, #"["C#","APIKey"]"#,
                #"["Bearer","C++"]"#, #"["Credential"]"#, #"["OAuth2","AccessToken"]"#,
                #"["C+++"]"#, #"["A#"]"#, #"["C++17"]"#, #"["IDcode7"]"#, #"["i018n"]"#,
                #"["ClientID"]"#, #"["AccountId"]"#, #"["AccessCode"]"#, #"["x1z"]"#,
                #"["SSHKey"]"#, #"["PrivateKeyValue"]"#, #"["keyValue"]"#, #"["UserKey"]"#,
                #"["OAuth20"]"#, #"["k8s\n"]"#, #"["Notes"]"#, #"["project"]"#,
                #"["abc@example.test"]"#, #"["SQL"]"# + String(repeating: " ", count: 128)] {
    precondition(contextualTerms(invalid).isEmpty)
}
for (locale, supports, required) in [("ja_JP", false, true), ("ja_JP", true, false),
                                     ("en_US", true, true), ("en_GB", false, false)] {
    let terms = speechWindowTerms(requested: "ja-JP", actual: locale, supportsOnDevice: supports,
                                  requiresOnDevice: required) {
        fatalError("Never read contextual input for an unsupported request")
    }
    precondition(terms.isEmpty)
}

#if canImport(Speech)
if #available(macOS 10.15, *) {
    for local in [false, true] {
        for terms in [false, true] {
            precondition(fileSpeechAccess(.authorized, localOnly: local, windowTerms: terms) == (false, terms))
            precondition(fileSpeechAccess(.notDetermined, localOnly: local, windowTerms: terms) == (!local, false))
            precondition(fileSpeechAccess(.denied, localOnly: local, windowTerms: terms) == (false, false))
            precondition(fileSpeechAccess(.restricted, localOnly: local, windowTerms: terms) == (false, false))
        }
    }
}
#endif

for local in [false, true] {
    for requested in [false, true] {
        for applied in [false, true] {
            let status = recognitionStarted(localOnly: local, windowTerms: requested, withTerms: applied)
            precondition(status["status"] as? String == "started")
            precondition(status.count == (local && requested ? 2 : 1))
            precondition(status["windowTermsApplied"] as? Bool == (local && requested ? applied : nil))
        }
    }
}

let paused = FileTranscript(language: "ja-JP")
precondition(paused.receive("東京駅。", 0, 1, final: false) == nil)
precondition(paused.receive("図書館。", 3, 4, final: false) == nil)
let complete = paused.receive("青い空。", 6, 7, final: true)
precondition(complete?.text == "東京駅。図書館。青い空。")
precondition(complete?.first == 0 && complete?.end == 7)
precondition(paused.receive("青い空。", 6, 7, final: true) == nil)

// The formatted string uses UTF-16 offsets. A superseded hypothesis must
// not leave timing metadata behind, even when the old phrase was longer.
let timed = FileTranscript(language: "en")
_ = timed.receive(" 📆. ", 1, 2, final: false, words: [
    .init(offset: 1, start: 1, end: 2),
])
_ = timed.receive("Old words", 3, 4, final: false, words: [
    .init(offset: 0, start: 3, end: 3.5), .init(offset: 4, start: 3.5, end: 4),
])
let replacement = timed.receive("New.", 3, 4, final: true, words: [
    .init(offset: 0, start: 3, end: 4),
])
precondition(replacement?.text == "📆. New.")
precondition(replacement?.words.map { $0.offset } == [0, 4])
precondition(replacement?.words.map { $0.start } == [1, 3])

// A computed end can round past the next start, even in the first second
// where an overlap would make the entire file's timestamps suspect.
for (start, duration, boundary) in [(1.1, 0.6, 1.7), (0.1, 0.2, 0.3)] {
    let end = start + duration
    let adjacent = FileTranscript(language: "en")
    _ = adjacent.receive("📆.", start, end, final: false, words: [
        .init(offset: 0, start: start, end: end),
    ])
    let joined = adjacent.receive("Next.", boundary, 2, final: true, words: [
        .init(offset: 0, start: boundary, end: 2),
    ])
    precondition(joined?.text == "📆. Next.")
    precondition(joined?.first == start && joined?.end == 2)
    precondition(joined?.words.map { $0.offset } == [0, 4])
    precondition(joined?.words.map { $0.start } == [start, boundary])
    precondition(joined?.words.map { $0.end } == [end, 2])
}

let repetitions = FileTranscript(language: "ja-JP")
_ = repetitions.receive("はい。", 1.1, 1.1 + 0.6, final: false)
precondition(repetitions.receive("はい。", 1.7, 2.3, final: true)?.text == "はい。はい。")

// Once file times have advanced, a correction can still arrive in the first second.
for finish in [0.7, 0.8] {
    let early = FileTranscript(language: "en")
    _ = early.receive("Go.", 0.1, 0.1 + 0.2, final: false)
    _ = early.receive("To", 0.1 + 0.2, 0.3 + 0.4, final: false)
    let earlyRevision = early.receive("Two.", 0.3, finish, final: true)
    precondition(earlyRevision?.text == "Go. Two.")
    precondition(earlyRevision?.first == 0.1 && earlyRevision?.end == finish)
}

// Both a correction with the same end and a one-frame overlap replace the old result.
let frame = 1.0 / 48_000
for (start, end) in [(1.1, 1.7), (1.7 - frame, 2.0)] {
    let revision = FileTranscript(language: "en")
    _ = revision.receive("To", 1.1, 1.1 + 0.6, final: false)
    let revised = revision.receive("Two.", start, end, final: true)
    precondition(revised?.text == "Two.")
    precondition(revised?.first == start && revised?.end == end)
}

// Only the suffix overlaps. Keep punctuation and spacing from the original,
// including a UTF-16 surrogate pair before the corrected word.
for (locale, original, boundary, stop, offset, revised, expected) in [
    ("en", "Turn right.", 1.1, 1.7, 5, "left.", "Turn left."),
    ("ja", "📆、  明日。", 0.3, 0.9, 5, "今日。", "📆、  今日。"),
] {
    let suffix = FileTranscript(language: locale)
    _ = suffix.receive(original, 0.1, boundary + 0.6, final: false, words: [
        .init(offset: 0, start: 0.1, end: boundary),
        .init(offset: offset, start: boundary, end: boundary + 0.6),
    ])
    let final = suffix.receive(revised, boundary, stop, final: true, words: [
        .init(offset: 0, start: boundary, end: stop),
    ])
    precondition(final?.text == expected && final?.first == 0.1)
    precondition(final?.words.map { $0.offset } == [0, offset])
    precondition(final?.words.map { $0.start } == [0.1, boundary])
}

// The anchors of a suffix do not depend on earlier word durations.
for overlap in [0.0, frame, 0.03] {
    for (onset, start) in [(0.7, 0.7), (1.2, 1.2), (1.2, 1.19), (1.2, 1.21), (1.2, 1.24)] {
        let phrase = FileTranscript(language: "en")
        _ = phrase.receive("Do not wait.", 0.1, 1.7, final: false, words: [
            .init(offset: 0, start: 0.1, end: 0.4 + overlap, length: 2),
            .init(offset: 3, start: 0.4, end: onset + overlap, length: 3),
            .init(offset: 7, start: onset, end: 1.7, length: 4),
        ])
        let revised = phrase.receive("send.", start, 1.8, final: true, words: [
            .init(offset: 0, start: start, end: 1.8, length: 4),
        ])
        precondition(revised?.text == "Do not send.")
        precondition(revised?.words.map { $0.offset } == [0, 3, 7])
        precondition(revised?.words.map { $0.start } == [0.1, 0.4, start])
    }
}

// Grouping the same words into multiple callbacks must not change which
// word is corrected, even if the new onset crosses a callback boundary.
for start in [1.19, 1.2 - frame, 1.2, 1.2 + frame, 1.24] {
    let file = FileTranscript(language: "en")
    _ = file.receive("Do not", 0.1, 1.2, final: false, words: [
        .init(offset: 0, start: 0.1, end: 0.4, length: 2),
        .init(offset: 3, start: 0.4, end: 1.2, length: 3),
    ])
    _ = file.receive("wait.", 1.2, 1.7, final: false, words: [.init(offset: 0, start: 1.2, end: 1.7, length: 4)])
    let revised = file.receive("send.", start, 1.8, final: true, words: [
        .init(offset: 0, start: start, end: 1.8, length: 4),
    ])
    precondition(revised?.text == "Do not send." && revised?.words.map { $0.offset } == [0, 3, 7])
    precondition(revised?.words.map { $0.start } == [0.1, 0.4, start])
}

// No earlier word has finished, but neither onset uniquely identifies the cut.
let tied = FileTranscript(language: "en")
_ = tied.receive("Never wait.", 1.0, 1.7, final: false, words: [
    .init(offset: 0, start: 1.0, end: 1.41, length: 5),
    .init(offset: 6, start: 1.4, end: 1.7, length: 4),
])
let uncertain = tied.receive("Send.", 1.2, 1.8, final: true, words: [
    .init(offset: 0, start: 1.2, end: 1.8, length: 4),
])
precondition(uncertain?.text == "Never wait. Send." && uncertain?.words.isEmpty == true)

// A full revision can correct the same overlapping word durations. Keep
// the accepted clock so the gap before the next phrase remains visible.
for (oldOverlap, newOverlap) in [(frame, 0.0), (0.0, frame), (0.03, frame)] {
    func words(_ overlap: Double) -> [FileTranscript.Word] {
        [.init(offset: 0, start: 0.1, end: 0.4 + overlap, length: 2),
         .init(offset: 3, start: 0.4, end: 1.2 + overlap, length: 3),
         .init(offset: 7, start: 1.2, end: 1.7, length: 4)]
    }
    let file = FileTranscript(language: "en")
    _ = file.receive("Do not wait.", 0.1, 1.7, final: false, words: words(oldOverlap))
    _ = file.receive("Do not send.", 0.1, 1.7, final: false, words: words(newOverlap))
    let final = file.receive("Again.", 9.7, 10.2, final: true, words: [.init(offset: 0, start: 9.7, end: 10.2)])
    precondition(final?.text == "Do not send. Again.")
    precondition(final?.words.map { $0.offset } == [0, 3, 7, 13])
    precondition(final?.words.map { $0.end } == [0.4 + newOverlap, 1.2 + newOverlap, 1.7, 10.2])
}

// Punctuation may already be covered by the previous timed range.
for firstLength in [2, 3] {
    for newOffset in [0, 1] {
        let phrase = FileTranscript(language: "ja")
        _ = phrase.receive("私は、東京", 0.1, 1.7, final: false, words: [
            .init(offset: 0, start: 0.1, end: 0.5, length: firstLength),
            .init(offset: 3, start: 1.2, end: 1.7, length: 2),
        ])
        let revised = phrase.receive("、福岡", 1.2, 1.8, final: true, words: [
            .init(offset: newOffset, start: 1.2, end: 1.8, length: 3 - newOffset),
        ])
        precondition(revised?.text == "私は、福岡")
        precondition(revised?.words.map { $0.offset } == [0, max(firstLength, 2 + newOffset)])
        precondition(revised?.words.last?.endOffset == 5)
    }
}

// A quote can be inside or outside the timed word in either callback.
// Realign all following UTF-16 positions, even after emoji.
for (original, oldOffset, update, leading, expected, newOffset) in [
    ("次は「赤」", 3, "「青色」", 1, "次は「青色」", 3),
    ("次は「赤」", 3, "「青色」", 0, "次は「青色」", 2),
    ("次は「赤」", 2, "「青色」", 1, "次は「青色」", 3),
    ("次は「赤」", 2, "「青色」", 0, "次は「青色」", 2),
    ("📆 “赤”", 4, "“青色”", 0, "📆 “青色”", 3),
    ("📆 “赤”", 4, "“青色”", 1, "📆 “青色”", 4),
    ("次は赤", 2, "「青色」", 1, "次は「青色」", 3),
    ("次は「赤」", 3, "青色」", 0, "次は「青色」", 3),
    ("次は「赤」", 2, "青色」", 0, "次は「青色」", 3),
    ("次は「赤」", 3, "『青色』", 1, "次は『青色』", 3),
    ("次は「『赤』」", 3, "『青色』」", 1, "次は「『青色』」", 4),
    ("次は「『赤』」", 4, "「『青色』」", 0, "次は「『青色』」", 2),
    ("次は「赤」", 3, "青色", 0, "次は青色", 2),
] {
    let quote = FileTranscript(language: "ja")
    _ = quote.receive(original, 0.1, 1.7, final: false, words: [
        .init(offset: 0, start: 0.1, end: 0.5), .init(offset: oldOffset, start: 1.2, end: 1.7),
    ])
    let fixed = quote.receive(update, 1.2, 1.8, final: true, words: [
        .init(offset: leading, start: 1.2, end: 1.5),
        .init(offset: (update as NSString).range(of: "色").location, start: 1.5, end: 1.8),
    ])
    let last = (expected as NSString).range(of: "色").location
    precondition(fixed?.text == expected && fixed?.words.map { $0.offset } == [0, newOffset, last])
}

// A number's sign and the punctuation around a contraction must appear
// once, even if the word starts after the symbol in the original string.
for (original, oldOffset, update, leading, expected, newOffset) in [
    ("(10 + 30) − 15", 12, "20", 0, "(10 + 30) − 20", 12),
    ("（10＋30） ＋ 15", 8, "20", 0, "（10＋30） ＋ 20", 10),
    ("残額は−15円", 4, "−20円", 1, "残額は−20円", 4),
    ("残額は− 15円", 5, "−20円", 1, "残額は−20円", 4),
    ("残額は−15円", 4, "+20円", 1, "残額は+20円", 4),
    ("残額は− 15円", 5, "＋ 20円", 2, "残額は＋ 20円", 5),
    ("Total: −$15", 9, "+€20", 2, "Total: +€20", 9),
    ("価格は￥15", 4, "$20", 0, "価格は$20", 3),
    ("価格は「−15円」", 5, "「+20円」", 2, "価格は「+20円」", 5),
    ("価格は「−15円」", 5, "「20円」", 1, "価格は「20円」", 4),
    ("価格は「−15円」", 4, "20円」", 0, "価格は「20円」", 4),
    ("価格は「−15円」", 5, "20円」", 0, "価格は「20円」", 4),
    ("価格は「−15円」", 5, "20円", 0, "価格は20円", 3),
    ("残額は−15円", 4, "20円", 0, "残額は20円", 3),
    ("残額は−15円から＋20円まで", 4, "20円から＋30円まで", 0, "残額は20円から＋30円まで", 3),
    ("残額は−15円。甲＋乙＝2", 4, "20円。甲＋乙＝2", 0, "残額は20円。甲＋乙＝2", 3),
    ("10–15", 3, "20", 0, "10–20", 3),
    ("10 + 15", 5, "20", 0, "10 + 20", 5),
    ("X=15", 2, "20", 0, "X=20", 2),
    ("X ≤ −15", 5, "20", 0, "X ≤ 20", 4),
    ("X=−15", 3, "+20", 1, "X=+20", 3),
    ("X+15", 2, "20", 0, "X+20", 2),
    ("X + 15", 4, "20", 0, "X + 20", 4),
    ("残高 + 15", 5, "20", 0, "残高 + 20", 5),
    ("残高 + $15", 6, "￥20", 1, "残高 + ￥20", 6),
    ("X + $15", 5, "20", 0, "X + 20", 4),
    ("10 + $15", 6, "$20", 1, "10 + $20", 6),
    ("10 + $15", 5, "$20", 1, "10 + $20", 6),
    ("10 + −$15", 7, "$20", 1, "10 + $20", 6),
    ("10 + −$15", 6, "€20", 1, "10 + €20", 6),
    ("10 − −$15", 7, "−$20", 2, "10 − −$20", 7),
    ("10 − −$15", 5, "−$20", 0, "10 − −$20", 5),
    ("10 − −$15", 5, "− −$20", 0, "10 − −$20", 3),
    ("10 − 15", 5, "−20", 1, "10 −20", 4),
    ("10−15", 3, "−20", 1, "10−20", 3),
    ("10－15", 2, "−20", 0, "10−20", 2),
    ("10＋15", 3, "+20", 1, "10+20", 3),
    ("10-15", 2, "－20", 0, "10－20", 2),
    ("10／15", 2, "/20", 0, "10/20", 2),
    ("10－−15", 3, "−20", 0, "10－−20", 3),
    ("10－−15", 2, "-−20", 0, "10-−20", 2),
    ("C＋＋ 15", 4, "+20", 1, "C＋＋ +20", 5),
    ("X + +15", 5, "+20", 1, "X + +20", 5),
    ("C++ 15", 4, "+20", 1, "C++ +20", 5),
    ("X + −15", 5, "20", 0, "X + 20", 4),
    ("X = −$15", 6, "$20", 1, "X = $20", 5),
    ("4+$15", 3, "$20", 1, "4+$20", 3),
    ("C++ 15", 4, "20", 0, "C++ 20", 4),
    ("Total −15", 7, "20", 0, "Total 20", 6),
    ("価格は￥15", 4, "￥20", 0, "価格は￥20", 3),
    ("Say “no”", 5, "“don’t”", 1, "Say “don’t”", 5),
    ("Say “no”", 5, "don’t”", 0, "Say “don’t”", 5),
    ("Say “no”", 5, "don’t", 0, "Say don’t", 4),
    ("Say \"no\"", 5, "yes", 0, "Say yes", 4),
    ("Say \"no\"", 4, "yes\"", 0, "Say \"yes\"", 5),
    ("Say \"no\"", 5, "\"yes\"", 1, "Say \"yes\"", 5),
    ("Say 'no'", 5, "don't", 0, "Say don't", 4),
    ("Say 'no'", 4, "don't'.", 0, "Say 'don't'.", 5),
    ("次は＂赤＂", 3, "青", 0, "次は青", 2),
    ("次は＇赤＇", 2, "青＇。", 0, "次は＇青＇。", 3),
] {
    let phrase = FileTranscript(language: "en")
    _ = phrase.receive(original, 0.1, 1.7, final: false, words: [
        .init(offset: 0, start: 0.1, end: 0.5), .init(offset: oldOffset, start: 1.2, end: 1.7),
    ])
    let fixed = phrase.receive(update, 1.2, 1.8, final: true, words: [
        .init(offset: leading, start: 1.2, end: 1.8),
    ])
    precondition(fixed?.text == expected && fixed?.words.map { $0.offset } == [0, newOffset])
}

// Amount symbols may have their own timing or be inside the previous
// word. Only the surviving part of its range belongs in the revision.
for prefix in ["価格は", "📆 予算は", "C++ "] {
    for affix in ["￥", "−", "−$", "￥\u{00a0}"] {
        let width = prefix.utf16.count
        let start = width + affix.utf16.count
        for split in [false, true] {
            for update in ["￥20", "$20", "+20", "20"] {
                let file = FileTranscript(language: "ja")
                var words = [FileTranscript.Word(offset: 0, start: 0.1, end: 0.5, length: split ? width : start)]
                if split { words.append(.init(offset: width, start: 0.6, end: 1, length: start - width)) }
                words.append(.init(offset: start, start: 1.2, end: 1.7, length: 2))
                _ = file.receive(prefix + affix + "15", 0.1, 1.7, final: false, words: words)
                let end = split ? 1.69 : 1.8
                _ = file.receive(update, 1.2, end, final: false, words: [
                    .init(offset: 0, start: 1.2, end: end, length: update.utf16.count),
                ])
                let result = file.receive("以上", end + 8, end + 9, final: true, words: [
                    .init(offset: 0, start: end + 8, end: end + 9, length: 2),
                ])
                precondition(result?.text == prefix + update + "以上", "\(prefix)\(affix)15 → \(update)")
                precondition(result?.words.map { $0.offset } == [0, width, width + update.utf16.count])
                precondition(result?.words.map { $0.length } == [width, update.utf16.count, 2])
                precondition(result?.words.map { $0.start } == [0.1, 1.2, end + 8])
            }
        }
    }
}

// A variable and the corrected amount can have distinct timestamps.
for op in ["＋", "−"] {
    let file = FileTranscript(language: "ja")
    _ = file.receive("総額＝残高" + op + "15円", 0.1, 1.7, final: false, words: [
        .init(offset: 0, start: 0.1, end: 0.3, length: 2),
        .init(offset: 3, start: 0.3, end: 0.5, length: 2),
        .init(offset: 6, start: 1.2, end: 1.7, length: 3),
    ])
    let revised = file.receive("20円", 1.2, 1.7, final: true, words: [
        .init(offset: 0, start: 1.2, end: 1.7, length: 3),
    ])
    precondition(revised?.text == "総額＝残高" + op + "20円")
    precondition(revised?.words.map { $0.offset } == [0, 3, 6])
}

// An expression may start with a variable. Use the original formatted
// expression even when the operator is inside the corrected word's range.
for variable in ["甲", "残高", "رصيد", "X", "100", "（残高）"] {
    for op in ["＋", "−", "-", "+", " −", " +"] {
        let prefix = variable + op
        for cut in [variable.utf16.count, prefix.utf16.count] {
            let file = FileTranscript(language: "ja")
            _ = file.receive(prefix + "15円＝合計額", 0.1, 1.7, final: false, words: [
                .init(offset: 0, start: 0.1, end: 0.5, length: variable.utf16.count),
                .init(offset: cut, start: 1.2, end: 1.5, length: prefix.utf16.count + 3 - cut),
                .init(offset: prefix.utf16.count + 4, start: 1.5, end: 1.7, length: 3),
            ])
            let result = file.receive("20円＝合計額", 1.2, 1.7, final: true, words: [
                .init(offset: 0, start: 1.2, end: 1.5, length: 3),
                .init(offset: 4, start: 1.5, end: 1.7, length: 3),
            ])
            precondition(result?.text == prefix + "20円＝合計額")
            precondition(result?.words.map { $0.offset } == [0, prefix.utf16.count, prefix.utf16.count + 4])
        }
    }
}

// The start of the timed word does not determine who owns the operator.
for left in ["10", "10円", "𝟙𝟘", "100米ドル", "X", "総額＝残高", "x = 仕入額", "ق=رصيد",
             "総額＝（残高", "z = [ ( 取引額", "合計＊（原価"] {
    for op in ["+", "−", "＝", "×", " / ", " + "] {
        for sign in ["", "￥", "−$"] {
            let prefix = left + op
            let old = prefix + sign + "15"
            for cut in left.utf16.count...(prefix + sign).utf16.count {
                let file = FileTranscript(language: "ja")
                _ = file.receive(old, 0.1, 1.7, final: false, words: [
                    .init(offset: 0, start: 0.1, end: 0.5, length: left.utf16.count),
                    .init(offset: cut, start: 1.2, end: 1.7, length: old.utf16.count - cut),
                ])
                let revised = file.receive("20", 1.2, 1.8, final: true, words: [
                    .init(offset: 0, start: 1.2, end: 1.8, length: 2),
                ])
                precondition(revised?.text == prefix + "20")
                precondition(revised?.words.map { $0.offset } == [0, prefix.utf16.count])
            }
        }
    }
}

// A suffix can repeat the operator together with the number, even when
// the two have a single timestamp. A quantity can have a different unit.
for (lhs, unit) in [("10", ""), ("3か月", "日"), ("3ヶ月", "日"), ("4 か月", "週間"), ("10kg", "g")] {
    for op in ["−", "+", "×", "/", "＝"] {
        for suffix in [op + "15", op + "20", "20"] {
            let file = FileTranscript(language: "ja")
            let start = lhs.utf16.count
            let old = op + "15" + unit
            _ = file.receive(lhs + old, 0.1, 1.7, final: false, words: [
                .init(offset: 0, start: 0.1, end: 0.5, length: start),
                .init(offset: start, start: 1.2, end: 1.7, length: old.utf16.count),
            ])
            let revised = file.receive(suffix + unit, 1.2, 1.7, final: true, words: [
                .init(offset: 0, start: 1.2, end: 1.7, length: (suffix + unit).utf16.count),
            ])
            let prefix = suffix.hasPrefix(op) ? lhs : lhs + op
            precondition(revised?.text == prefix + suffix + unit)
            precondition(revised?.words.map { $0.offset } == [0, prefix.utf16.count])
        }
    }
}

// The same separator may be timed with either word or left between
// them. Replaying a suffix must give the same spelling in every case.
for (left, separator, old, revised) in [
    ("15", ".", "5", "6"), ("予算は15", ",", "000", "300"), ("１０", "：", "１５", "２０"),
    ("10", ":", "15", "20"), ("1", "/", "5", "2"), ("3つ", "−", "1個", "2個"),
    ("3か月", "−", "1週", "2週"), ("5こ", "+", "3箱", "4箱"),
    ("Node", ".", "js", "ts"), ("https", "://", "old", "new"), ("user", "@", "old", "new"),
    ("語", "、", "後", "続"), ("First", ", ", "now", "next"), ("📅", " / ", "A", "B"),
] {
    let from = left.utf16.count
    let to = from + separator.utf16.count
    for (leftEnd, rightStart) in [(from, from), (from, to), (to, to)] {
        for suffix in [revised, separator + revised] where suffix.first?.isWhitespace != true {
            let file = FileTranscript(language: "ja")
            let source = left + separator + old
            _ = file.receive(source, 0.1, 1.7, final: false, words: [
                .init(offset: 0, start: 0.1, end: 0.5, length: leftEnd),
                .init(offset: rightStart, start: 1.2, end: 1.7, length: source.utf16.count - rightStart),
            ])
            let leading = suffix.utf16.count - revised.utf16.count
            let result = file.receive(suffix, 1.2, 1.7, final: true, words: [
                .init(offset: leading, start: 1.2, end: 1.7, length: revised.utf16.count),
            ])
            precondition(result?.text == left + separator + revised, "Unexpected separator in \(source) → \(suffix)")
            precondition(result?.words.map { $0.offset } == [0, to])
            precondition(result?.words.map { $0.start } == [0.1, 1.2])
        }
    }
}

// Even compound units can be split into several timed segments.
for (gap, unit) in [("", "円"), (" ", "円"), ("\u{202F}", "分"), ("\u{3000}", "キロ"),
                    ("\u{00A0}", "㎏"), ("\t", "%"), ("", "元"), (" ", "つ"),
                    ("", "米ドル"), (" ", "平方メートル"), ("", "キロメートル")] {
    for op in ["+", "−", "＋", "－"] {
        let amount = FileTranscript(language: "ja")
        let start = 3 + gap.utf16.count
        let prefix = "100" + gap + unit + op
        let pos = prefix.utf16.count
        var words = [FileTranscript.Word(offset: 0, start: 0.1, end: 0.4, length: 3)]
        for index in unit.indices {
            let time = words.last!.end
            words.append(.init(offset: start + index.utf16Offset(in: unit), start: time,
                               end: time + 0.1, length: String(unit[index]).utf16.count))
        }
        words += [
            .init(offset: pos, start: 1.2, end: 1.5, length: 2),
            .init(offset: pos + 2, start: 1.5, end: 1.7, length: unit.utf16.count),
        ]
        _ = amount.receive(prefix + "15" + unit, 0.1, 1.7, final: false, words: words)
        let updated = amount.receive("20" + unit, 1.2, 1.8, final: true, words: [
            .init(offset: 0, start: 1.2, end: 1.6, length: 2),
            .init(offset: 2, start: 1.6, end: 1.8, length: unit.utf16.count),
        ])
        precondition(updated?.text == prefix + "20" + unit && updated?.words.map { $0.offset } == words.map { $0.offset })
    }
}

// A date followed by a particle is not the left operand of a subtraction.
for (prefix, split) in [("3月の残額は", 3), ("3月は", 1), ("3月は", 2), ("3 月も", 2),
                        ("10月は約", 3), ("3月の残額", 2), ("2日で合計", 2)] {
    for sign in ["", "+"] {
        let dated = FileTranscript(language: "ja")
        let end = prefix.utf16.count
        _ = dated.receive(prefix + "−15円", 0.1, 1.7, final: false, words: [
            .init(offset: 0, start: 0.1, end: 0.4, length: split),
            .init(offset: split, start: 0.4, end: 0.5, length: end - split),
            .init(offset: end + 1, start: 1.2, end: 1.7, length: 3),
        ])
        let updated = dated.receive(sign + "20円", 1.2, 1.8, final: true, words: [
            .init(offset: sign.utf16.count, start: 1.2, end: 1.8, length: 3),
        ])
        precondition(updated?.text == prefix + sign + "20円")
        precondition(updated?.words.map { $0.offset } == [0, split, end + sign.utf16.count])
    }
}

// A timed range can include outer whitespace trimmed from the callback.
let padded = FileTranscript(language: "en")
_ = padded.receive("  Do not wait. ", 0.1, 1.7, final: false, words: [
    .init(offset: 0, start: 0.1, end: 0.4, length: 4),
    .init(offset: 5, start: 0.4, end: 1.2, length: 3),
    .init(offset: 9, start: 1.2, end: 1.7, length: 6),
])
let trimmed = padded.receive(" send. ", 1.2, 1.8, final: true, words: [
    .init(offset: 0, start: 1.2, end: 1.8, length: 7),
])
precondition(trimmed?.text == "Do not send.")
precondition(trimmed?.words.map { $0.offset } == [0, 3, 7] && trimmed?.words.map { $0.length } == [2, 3, 5])

// Symbols inside a previous word belong to that word, including after
// trimming the callback and shifting its positions across a second revision.
for term in ["C++", "C#", "📆 C++"] {
    let amount = FileTranscript(language: "en")
    let width = term.utf16.count
    _ = amount.receive("  " + term + " 15", 0.1, 1.7, final: false, words: [
        .init(offset: 2, start: 0.1, end: 0.5, length: width),
        .init(offset: width + 3, start: 1.2, end: 1.7, length: 2),
    ])
    _ = amount.receive("−20", 1.2, 1.8, final: false, words: [
        .init(offset: 1, start: 1.2, end: 1.8, length: 2),
    ])
    let fixed = amount.receive("+30", 1.2, 1.9, final: true, words: [
        .init(offset: 1, start: 1.2, end: 1.9, length: 2),
    ])
    precondition(fixed?.text == term + " +30")
    precondition(fixed?.words.map { $0.offset } == [0, width + 2])
    precondition(fixed?.words.map { $0.length } == [width, 2])
}

// A repeated operator inside a timed name belongs to that name even
// immediately before the currency. A separately spoken sign can change.
for (stem, symbol, expected) in [("C++", "$", "C++"), ("X", "−− $ ", "X−")] {
    let file = FileTranscript(language: "ja")
    let old = stem + symbol
    _ = file.receive(old + "15", 0.1, 1.7, final: false, words: [
        .init(offset: 0, start: 0.1, end: 0.5, length: stem.utf16.count),
        .init(offset: old.utf16.count, start: 1.2, end: 1.7, length: 2),
    ])
    let result = file.receive("20", 1.2, 1.8, final: true, words: [
        .init(offset: 0, start: 1.2, end: 1.8, length: 2),
    ])
    precondition(result?.text == expected + "20")
}

// A complete revision starting in the first second can share the first
// word and the next boundary. A restarted clock alone is not enough.
for (value, boundary, expected) in [
    ("Turn left.", 0.5, "Turn left."),
    ("Walk left.", 0.5, "Turn right. Walk left."),
    ("Turn left.", 0.6, "Turn right. Turn left."),
] {
    let full = FileTranscript(language: "en")
    _ = full.receive("Turn right.", 0.1, 1.1, final: false, words: [
        .init(offset: 0, start: 0.1, end: 0.4), .init(offset: 5, start: 0.5, end: 1.1),
    ])
    let revised = full.receive(value, 0.1, 1.1, final: true, words: [
        .init(offset: 0, start: 0.1, end: 0.4), .init(offset: 5, start: boundary, end: 1.1),
    ])
    precondition(revised?.text == expected)
    precondition(revised?.words.map { $0.offset } == (expected == value ? [0, 5] : []))
}

// The same words can arrive in one response or in separate ones.
// An updated ending can extend the last word in either case.
for (language, first, second, finalText, offset) in [
    ("en", "Turn", "right.", "Turn left.", 5),
    ("ja", "📆明日、", "晴れ。", "📆明日、雨。", 5),
] {
    let firstWord = FileTranscript.Word(offset: 0, start: 0.1, end: 0.5)
    for split in [false, true] {
        for stop in [1.7, 1.8] {
            let file = FileTranscript(language: language)
            if split {
                _ = file.receive(first, 0.1, 0.5, final: false, words: [firstWord])
                _ = file.receive(second, 1.2, 1.7, final: false, words: [.init(offset: 0, start: 1.2, end: 1.7)])
            } else {
                let sentence = first + (language == "en" ? " " : "") + second
                _ = file.receive(sentence, 0.1, 1.7, final: false, words: [
                    firstWord, .init(offset: offset, start: 1.2, end: 1.7),
                ])
            }
            let revised = file.receive(finalText, 0.1, stop, final: true, words: [
                firstWord, .init(offset: offset, start: 1.2, end: stop),
            ])
            precondition(revised?.text == finalText && revised?.first == 0.1 && revised?.end == stop)
            precondition(revised?.words.map { $0.offset } == [0, offset])
        }
    }
}

// A correction can shorten an intermediate word. Preserve the clock for
// the next utterance so a subsequent eight-second gap stays detectable.
for (firstEnd, middleEnd) in [(0.5, 1.0), (0.45, 1.1), (0.55, 1.15)] {
    let file = FileTranscript(language: "en")
    _ = file.receive("Turn right", 0.1, 1.1, final: false, words: [
        .init(offset: 0, start: 0.1, end: 0.5), .init(offset: 5, start: 0.6, end: 1.1),
    ])
    _ = file.receive("now.", 1.2, 1.7, final: false, words: [.init(offset: 0, start: 1.2, end: 1.7)])
    _ = file.receive("Turn left now.", 0.1, 1.7, final: false, words: [
        .init(offset: 0, start: 0.1, end: firstEnd), .init(offset: 5, start: 0.6, end: middleEnd),
        .init(offset: 10, start: 1.2, end: 1.7),
    ])
    let result = file.receive("Again.", 9.7, 10.2, final: true, words: [.init(offset: 0, start: 9.7, end: 10.2)])
    precondition(result?.text == "Turn left now. Again." && result?.first == 0.1 && result?.end == 10.2)
    precondition(result?.words.map { $0.offset } == [0, 5, 10, 15])
    precondition(result?.words.map { $0.end } == [firstEnd, middleEnd, 1.7, 10.2])
}

// Speech's first range may start after a quote in the formatted string.
for (original, replacement, firstOffset, revisedOffset) in [
    ("「明日晴れ」", "「明日雨」", 1, 1),
    ("明日晴れ", "「明日雨」", 0, 1),
    ("「明日晴れ」", "明日雨", 1, 0),
] {
    let quoted = FileTranscript(language: "ja")
    _ = quoted.receive(original, 0.1, 1.7, final: false, words: [
        .init(offset: firstOffset, start: 0.1, end: 0.5), .init(offset: firstOffset + 2, start: 1.2, end: 1.7),
    ])
    let revised = quoted.receive(replacement, 0.1, 1.7, final: true, words: [
        .init(offset: revisedOffset, start: 0.1, end: 0.5), .init(offset: revisedOffset + 2, start: 1.2, end: 1.7),
    ])
    precondition(revised?.text == replacement && revised?.words.map { $0.offset } == [revisedOffset, revisedOffset + 2])
}

// An apparent match at the beginning must not erase a later utterance
// when no word in the new result accounts for it.
let resetAfterOpening = FileTranscript(language: "en")
let matchedOpening = FileTranscript.Word(offset: 0, start: 0.1, end: 0.5)
_ = resetAfterOpening.receive("Turn", 0.1, 0.5, final: false, words: [matchedOpening])
_ = resetAfterOpening.receive("right.", 1.2, 1.7, final: false, words: [.init(offset: 0, start: 1.2, end: 1.7)])
_ = resetAfterOpening.receive("Wait.", 2.2, 2.7, final: false, words: [.init(offset: 0, start: 2.2, end: 2.7)])
let notCumulative = resetAfterOpening.receive("Turn left.", 0.1, 2.7, final: true, words: [
    matchedOpening, .init(offset: 5, start: 1.2, end: 2.7),
])
precondition(notCumulative?.text == "Turn right. Wait. Turn left." && notCumulative?.first == nil)

// Extending the last word does not turn the next repetition into a duplicate.
for hasTiming in [false, true] {
    let extended = FileTranscript(language: "en")
    _ = extended.receive("Yes", 0.1, 0.5, final: false,
                         words: hasTiming ? [.init(offset: 0, start: 0.1, end: 0.5)] : [])
    _ = extended.receive("Yes.", 0.1, 0.6, final: false,
                         words: hasTiming ? [.init(offset: 0, start: 0.1, end: 0.6)] : [])
    let both = extended.receive("Yes.", 0.6, 1.0, final: true,
                                words: hasTiming ? [.init(offset: 0, start: 0.6, end: 1)] : [])
    precondition(both?.text == "Yes. Yes." && both?.first == 0.1 && both?.end == 1)
    precondition(both?.words.map { $0.offset } == (hasTiming ? [0, 5] : []))
}

// Revising punctuation at the same time must not disable the file clock:
// the same words at the next time really were spoken twice.
for (firstText, finalText, oldOffset, newOffset) in [("Yes please.", "Yes, please.", 4, 5), ("Yes", "Yes.", 0, 0)] {
    let punctuation = FileTranscript(language: "en")
    _ = punctuation.receive(firstText, 0.1, 1.1, final: false, words: oldOffset == 0 ? [] : [
        .init(offset: 0, start: 0.1, end: 0.4), .init(offset: oldOffset, start: 0.5, end: 1.1),
    ])
    _ = punctuation.receive(finalText, 0.1, 1.1, final: false, words: newOffset == 0 ? [] : [
        .init(offset: 0, start: 0.1, end: 0.4), .init(offset: newOffset, start: 0.5, end: 1.1),
    ])
    let result = punctuation.receive(finalText, 1.1, 2.1, final: true, words: newOffset == 0 ? [] : [
        .init(offset: 0, start: 1.1, end: 1.4), .init(offset: newOffset, start: 1.5, end: 2.1),
    ])
    precondition(result?.text == finalText + " " + finalText && result?.first == 0.1 && result?.end == 2.1)
    if newOffset != 0 { precondition(result?.words.map { $0.offset } == [0, 5, 13, 18]) }
}

// Separate numeric utterances before assigning the final UTF-16
// offsets. A single callback with two timed ranges keeps its spelling.
for language in ["ja", "zh-Hant"] {
    for (left, right, expected) in [("15", "0", "15 0"), ("📆１５", "０円", "📆１５ ０円"),
                                     ("15,", "000円", "15, 000円"), ("15.", "5円", "15. 5円"),
                                     ("３：", "００", "３： ００"), ("二点", "五", "二点 五"),
                                     ("15", ",000円", "15 ,000円"), ("５", "．５０", "５ ．５０"),
                                     ("今日は、", "5日", "今日は、5日"), ("v1。", "2", "v1。2"),
                                     ("十五", "三", "十五 三"), ("pnpm", "install", "pnpm install"),
                                     ("東京", "駅", "東京駅"), ("15", "円", "15円")] {
        let file = FileTranscript(language: language)
        _ = file.receive(left, 0.1, 1.1, final: false, words: [
            .init(offset: 0, start: 0.1, end: 1.1, length: left.utf16.count),
        ])
        let separate = file.receive(right, 3, 4.1, final: true, words: [
            .init(offset: 0, start: 3, end: 4.1, length: right.utf16.count),
        ])
        precondition(separate?.text == expected)
        precondition(separate?.words.map { $0.offset } == [0, expected.utf16.count - right.utf16.count])
        let single = FileTranscript(language: language)
        let together = single.receive(left + right, 0.1, 4.1, final: true, words: [
            .init(offset: 0, start: 0.1, end: 1.1, length: left.utf16.count),
            .init(offset: left.utf16.count, start: 3, end: 4.1, length: right.utf16.count),
        ])
        precondition(together?.text == left + right)
    }
}

// The last duration can shrink on a correction. The same words spoken
// again much later must not be lost to a reset of the file clock.
for start in [0.1, 1.2] {
    for suffix in [false, true] {
        let file = FileTranscript(language: "en")
        _ = file.receive("Yes please.", start, 2.1, final: false, words: [
            .init(offset: 0, start: start, end: start + 0.3, length: 3),
            .init(offset: 4, start: start + 0.4, end: 2.1, length: 6),
        ])
        let next = suffix ? "please." : "Yes, please."
        var words = [FileTranscript.Word(offset: suffix ? 0 : 5, start: start + 0.4, end: 2.09, length: 6)]
        if !suffix { words.insert(.init(offset: 0, start: start, end: start + 0.3, length: 3), at: 0) }
        _ = file.receive(next, words[0].start, 2.09, final: false, words: words)
        let end = file.receive("Yes, please.", 10.1, 11.1, final: true, words: [
            .init(offset: 0, start: 10.1, end: 10.4), .init(offset: 5, start: 10.5, end: 11.1),
        ])
        let corrected = suffix ? "Yes please." : "Yes, please."
        precondition(end?.text == corrected + " Yes, please." && end?.first == start && end?.end == 11.1)
        precondition(end?.words.map { $0.start } == [start, start + 0.4, 10.1, 10.5])
        precondition(end?.words[1].end == 2.09)
    }
}

// The previous timed word can also anchor a shorter one-word revision
// when the recognizer places it in a separate callback.
for divided in [true, false] {
    let file = FileTranscript(language: "en")
    let first = FileTranscript.Word(offset: 0, start: 0.1, end: 0.4, length: 4)
    let last = FileTranscript.Word(offset: 0, start: 0.5, end: 1.1, length: 5)
    if divided {
        _ = file.receive("Turn", 0.1, 0.4, final: false, words: [first])
        _ = file.receive("right.", 0.5, 1.1, final: false, words: [last])
    } else {
        _ = file.receive("Turn right.", 0.1, 1.1, final: false, words: [first, last.shifted(by: 5)])
    }
    let corrected = file.receive("left.", 0.5, 1.09, final: true, words: [
        .init(offset: 0, start: 0.5, end: 1.09, length: 4),
    ])
    precondition(corrected?.text == "Turn left." && corrected?.words.map { $0.offset } == [0, 5])
}

// A one-word hypothesis can grow while its estimated duration shrinks.
// The first start and the opening still identify that utterance.
for start in [0.1, 1.2] {
    let file = FileTranscript(language: "en")
    _ = file.receive("Yes", start, start + 0.8, final: false, words: [
        .init(offset: 0, start: start, end: start + 0.8, length: 3),
    ])
    func words(_ at: Double) -> [FileTranscript.Word] { [
        .init(offset: 0, start: at, end: at + 0.3, length: 3),
        .init(offset: 5, start: at + 0.4, end: at + 0.79, length: 6),
    ] }
    _ = file.receive("Yes, please.", start, start + 0.79, final: false, words: words(start))
    let later = start + 0.79 + 8
    let result = file.receive("Yes, please.", later, later + 0.79, final: true, words: words(later))
    precondition(result?.text == "Yes, please. Yes, please.")
    precondition(result?.words.map { $0.start } == [start, start + 0.4, later, later + 0.4])
}

// A revision can move a frame across an earlier callback. Join the
// revised words, never reuse a space chosen for the superseded text.
for (left, old, update, expected) in [
    ("予算は15", "円", "0円", "予算は15 0円"), ("📆１５", "円", "０円", "📆１５ ０円"),
    ("15,", "円", "000円", "15, 000円"), ("pnpm", "で", "install", "pnpm install"),
    ("15", "0円", "円", "15円"), ("今日は", "晴れ", "雨", "今日は雨"),
] {
    for start in [1.19, 1.2 - frame, 1.20, 1.21] {
        let recording = FileTranscript(language: "ja")
        _ = recording.receive(left, 0.1, 1.2, final: false, words: [
            .init(offset: 0, start: 0.1, end: 1.2, length: left.utf16.count),
        ])
        _ = recording.receive(old, 1.2, 1.7, final: false, words: [
            .init(offset: 0, start: 1.2, end: 1.7, length: old.utf16.count),
        ])
        let words = [FileTranscript.Word(offset: 0, start: start, end: 1.8, length: update.utf16.count)]
        _ = recording.receive(update, start, 1.8, final: false, words: words)
        let result = recording.receive(update, start, 1.8, final: true, words: words)
        precondition(result?.text == expected, "Unexpected join at \(start): \(result?.text ?? "")")
        precondition(result?.words.map { $0.offset } == [0, expected.utf16.count - update.utf16.count])
        precondition(result?.words.map { $0.start } == [0.1, start])
    }
}

// A correction can start in an earlier utterance and cover the latest one too.
let across = FileTranscript(language: "en")
_ = across.receive("Turn right", 0.1, 0.6, final: false, words: [
    .init(offset: 0, start: 0.1, end: 0.3), .init(offset: 5, start: 0.3, end: 0.6),
])
_ = across.receive("now.", 0.6, 1.1, final: false, words: [.init(offset: 0, start: 0.6, end: 1.1)])
let spanning = across.receive("left now.", 0.3, 1.1, final: true, words: [
    .init(offset: 0, start: 0.3, end: 0.6), .init(offset: 5, start: 0.6, end: 1.1),
])
precondition(spanning?.text == "Turn left now.")
precondition(spanning?.words.map { $0.offset } == [0, 5, 10])
precondition(spanning?.words.map { $0.start } == [0.1, 0.3, 0.6])

// A restarted utterance can begin during a pause in the first result.
let restarted = FileTranscript(language: "en")
_ = restarted.receive("Keep this.", 0, 0.8, final: false, words: [
    .init(offset: 0, start: 0, end: 0.2), .init(offset: 5, start: 0.5, end: 0.8),
])
let separate = restarted.receive("Another.", 0.3, 1.5, final: true)
precondition(separate?.text == "Keep this. Another." && separate?.first == nil)

// Advancing into a second utterance does not disambiguate a clock reset.
for second in [0.3, 2.0] {
    let restartedOpening = FileTranscript(language: "ja")
    _ = restartedOpening.receive("はい。", 0, 0.3, final: false, words: [.init(offset: 0, start: 0, end: 0.3)])
    _ = restartedOpening.receive("次。", second, second + 0.4, final: false, words: [
        .init(offset: 0, start: second, end: second + 0.4),
    ])
    let fresh = restartedOpening.receive("別件。", 0, second + 0.9, final: true, words: [
        .init(offset: 0, start: 0, end: second + 0.9),
    ])
    precondition(fresh?.text == "はい。次。別件。" && fresh?.first == nil && fresh?.words.isEmpty == true)
}

// A clock that moves back a full frame still invalidates file times.
let backwards = FileTranscript(language: "en")
_ = backwards.receive("One.", 1.1, 1.7, final: false)
let earlierEnd = backwards.receive("Two.", 1.1, 1.7 - frame, final: true)
precondition(earlierEnd?.text == "One. Two.")
precondition(earlierEnd?.first == nil && earlierEnd?.end == nil)

let repeated = FileTranscript(language: "en-US")
_ = repeated.receive("Yes.", 0, 1, final: false)
_ = repeated.receive("Yes.", 3, 4, final: false)
precondition(repeated.receive("Yes.", 3, 4, final: true)?.text == "Yes. Yes.")

let corrected = FileTranscript(language: "en")
_ = corrected.receive("First.", 0, 1, final: false)
_ = corrected.receive("To", 3, 3.7, final: false)
precondition(corrected.receive("Two.", 3.1, 4, final: true)?.text == "First. Two.")

let cumulative = FileTranscript(language: "ja")
_ = cumulative.receive("最初", 0, 1, final: false)
_ = cumulative.receive("最後", 3, 4, final: false)
precondition(cumulative.receive("最初と最後。", 0, 4.1, final: true)?.text == "最初と最後。")

let repeatedOpening = FileTranscript(language: "ja")
_ = repeatedOpening.receive("はい。", 0, 0.4, final: false)
_ = repeatedOpening.receive("はい。", 0.4, 0.8, final: false)
precondition(repeatedOpening.receive("はい。", 0, 1, final: true)?.text == "はい。はい。")

// A reset with "logo" cannot claim the previous word "Go". Even when
// the outer words match, do not lose a different utterance between them.
for (middle, value, expected) in [
    (false, "No logo.", "No. Go. No logo."),
    (true, "No go.", "No. Wait. Go. No go."),
    (true, "No. Wait to go.", "No. Wait to go."),
] {
    let opening = FileTranscript(language: "en")
    _ = opening.receive("No.", 0, 0.3, final: false)
    if middle { _ = opening.receive("Wait.", 0.3, 0.5, final: false) }
    _ = opening.receive("Go.", 0.5, 0.7, final: false)
    precondition(opening.receive(value, 0, 1.2, final: true)?.text == expected)
}

let invalid = FileTranscript(language: "en")
_ = invalid.receive("Test", 0, 0, final: false)
_ = invalid.receive("Test test", nil, nil, final: false)
let untimed = invalid.receive("Test test.", 0, 0, final: true)
precondition(untimed?.text == "Test test." && untimed?.first == nil && untimed?.end == nil)

let trailing = FileTranscript(language: "ja-JP")
_ = trailing.receive("結論。", 2, 3, final: false)
_ = trailing.receive("", nil, nil, final: false)
let afterSilence = trailing.receive(" ", nil, nil, final: true)
precondition(afterSilence?.text == "結論。")
precondition(afterSilence?.noSpeechFailure(onDevice: true) == nil)
let empty = FileTranscript(language: "ja").receive("  ", nil, nil, final: true)
for local in [false, true] {
    let failure = empty?.noSpeechFailure(onDevice: local)
    precondition(failure?["error"] as? String == "No speech detected")
    precondition(failure?["reason"] as? String == "no-speech")
    precondition(failure?["onDevice"] as? Bool == local)
}

for duration in [0.0, 1.0] {
    let relative = FileTranscript(language: "ja-JP")
    _ = relative.receive("東京駅。", 0, duration, final: false)
    _ = relative.receive("図書館。", 0, duration, final: false)
    let merged = relative.receive("青い空。", 0, duration, final: true)
    precondition(merged?.text == "東京駅。図書館。青い空。")
    precondition(merged?.first == nil && merged?.end == nil)

    let duplicates = FileTranscript(language: "en")
    _ = duplicates.receive("One.", 0, duration, final: false)
    _ = duplicates.receive("Two", 0, duration, final: false)
    precondition(duplicates.receive("Two.", 0, duration, final: true)?.text == "One. Two.")

    let resetCumulative = FileTranscript(language: "en")
    _ = resetCumulative.receive("One", 0, duration, final: false)
    _ = resetCumulative.receive("Two", 0, duration, final: false)
    precondition(resetCumulative.receive("One, two, three.", 0, duration, final: true)?.text == "One, two, three.")
}

let reset = FileTranscript(language: "ja")
_ = reset.receive("赤", 0, 1, final: false)
_ = reset.receive("青", 0, 1, final: false)
_ = reset.receive("緑", 0, 1, final: false)
precondition(reset.receive("赤と緑", 0, 1, final: true)?.text == "赤青緑赤と緑")

let shifted = FileTranscript(language: "ja")
_ = shifted.receive("一。", 0, 2, final: false)
_ = shifted.receive("二。", 0, 2, final: false)
_ = shifted.receive("三。", 0.1, 2.1, final: false)
precondition(shifted.receive("四。", 0, 0, final: true)?.text == "一。二。三。四。")

let distinct = FileTranscript(language: "en")
_ = distinct.receive("I", 0, 0, final: false)
_ = distinct.receive("need this", 0, 0, final: false)
precondition(distinct.receive("it will need this", 0, 0, final: true)?.text == "I need this it will need this")

let overlapping = FileTranscript(language: "en")
_ = overlapping.receive("A", 0.1, 1, final: false)
_ = overlapping.receive("B", 2.2, 3, final: false)
precondition(overlapping.receive("B revised", 2.1, 3.2, final: true)?.text == "A B revised")

let nearZero = FileTranscript(language: "ja")
_ = nearZero.receive("東京駅。", 0.2, 2, final: false)
let restored = nearZero.receive("図書館。", 0.1, 1, final: true)
precondition(restored?.text == "東京駅。図書館。")
precondition(restored?.first == nil && restored?.end == nil)

let wordBoundary = FileTranscript(language: "en")
_ = wordBoundary.receive("No.", nil, nil, final: false)
precondition(wordBoundary.receive("Nobody came.", nil, nil, final: true)?.text == "No. Nobody came.")

let phraseBoundary = FileTranscript(language: "en")
_ = phraseBoundary.receive("I", 0, 0, final: false)
_ = phraseBoundary.receive("go", 0, 0, final: false)
precondition(phraseBoundary.receive("I got here.", 0, 0, final: true)?.text == "I go I got here.")
let assistant = "kAFAssistantErrorDomain"
let description = [NSLocalizedDescriptionKey: "音声が検出されませんでした"]
let noSpeech = NSError(domain: assistant, code: 1110, userInfo: description)
let privateFailure = recognitionFailure(noSpeech, onDevice: true, redact: true)
precondition(privateFailure["error"] as? String == "Transcription failed")
precondition(privateFailure["reason"] as? String == "no-speech")
precondition(privateFailure["onDevice"] as? Bool == true)
for local in [false, true] {
    let expired = FileTranscript(language: "ja")
    guard let timeout = expired.timeout(onDevice: local) else { fatalError("expected timeout") }
    precondition(expired.receive("遅れた結果", 0, 1, final: true) == nil)
    precondition(expired.timeout(onDevice: local) == nil)
    let completed = FileTranscript(language: "ja")
    precondition(completed.receive("先に完了", 0, 1, final: true)?.text == "先に完了")
    precondition(completed.timeout(onDevice: local) == nil)
    precondition(timeout["error"] as? String == "Transcription timed out after 5 minutes")
    if local {
        precondition(timeout["reason"] as? String == "recognition" && timeout["onDevice"] as? Bool == true)
    } else {
        precondition(timeout["reason"] == nil && timeout["onDevice"] == nil)
    }
    let status = recognitionFailure(noSpeech, onDevice: local)
    precondition(status["error"] as? String == "Transcription failed: 音声が検出されませんでした")
    precondition(status["reason"] as? String == "no-speech")
    precondition(status["onDevice"] as? Bool == local)
}
for error in [NSError(domain: "Other", code: 1110, userInfo: description),
              NSError(domain: assistant, code: 1101, userInfo: description)] {
    let status = recognitionFailure(error, onDevice: true)
    precondition(status["error"] as? String == "Transcription failed: 音声が検出されませんでした")
    precondition(status["reason"] as? String == "recognition" && status["onDevice"] as? Bool == true)
    precondition(recognitionFailure(error, onDevice: false)["reason"] == nil)
    let local = recognitionFailure(error, onDevice: true, redact: true)
    precondition(local["reason"] as? String == "recognition" && local["onDevice"] as? Bool == true)
    precondition(local["error"] as? String == "Transcription failed")
}
print("Speech file callback checks passed")
