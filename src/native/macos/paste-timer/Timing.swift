import Foundation

// All timestamps use system uptime in seconds. The timer needs no transcript.
struct Timing {
    enum Rejection: Equatable {
        case tooShort, gap, focus, anotherHold, timeout, unexpectedInput, skipped, unmatchedRelease
    }

    enum Phase: Equatable {
        case reset, ready, holding, waiting, rejected(Rejection)
    }

    // The helper marks every delivery to this field so that even a Paste Last
    // or hands-free dictation can finish restoring the previous clipboard.
    struct Paste {
        enum Kind: Equatable { case fn(UInt64), automatic, retry }

        let generation: Int
        let kind: Kind
        let token: UUID

        init?(generation: Int, marker: Data?) {
            guard let marker, (41...56).contains(marker.count),
                  let value = String(data: marker, encoding: .ascii) else { return nil }
            let parts = value.split(separator: ":", omittingEmptySubsequences: false)
            guard let id = parts.last, id.count == 36,
                  let token = UUID(uuidString: String(id)), id == token.uuidString else { return nil }
            switch (parts[0], parts.count) {
            case ("fn", 3):
                // The timestamp crosses a JavaScript number boundary in microseconds.
                guard let micros = UInt64(parts[1]), micros > 0, micros <= 9_007_199_254_740_991,
                      String(micros) == parts[1] else { return nil }
                kind = .fn(micros)
            case ("auto", 2): kind = .automatic
            case ("retry", 2): kind = .retry
            default: return nil
            }
            self.generation = generation
            self.token = token
        }
    }

    // A brief redraw during speech or transcription does not move either
    // endpoint. Keep gaps below the shortest valid hold so a full second
    // gesture cannot fit between observations. Only the release needs 25 ms.
    private static let timeout = 120.0
    private static let maxSampleGap = 0.2
    private static let maxReleaseGap = 0.025
    private(set) var phase: Phase = .reset
    private(set) var rejected = 0
    private(set) var times: [Double] = []
    private var pressed = 0.0
    private var lastSample = 0.0
    private var lastDownStart = 0.0
    private var released = 0.0
    private var generationAtRelease = 0
    private var consumed = Set<UUID>()

    mutating func restart() {
        phase = .reset // Require a fresh up → down transition in the focused field.
    }

    mutating func reject(_ reason: Rejection) {
        guard phase == .holding || phase == .waiting else { return }
        phase = .rejected(reason)
        rejected += 1
    }

    mutating func lostFocus() {
        if phase == .ready { restart() }
        reject(.focus)
    }

    // The generation is read once, on release. Never poll the clipboard.
    mutating func sample(down: Bool, from start: Double, to end: Double, generation: @autoclosure () -> Int) {
        guard start.isFinite, end.isFinite, start <= end else { reject(.gap); return }
        defer { lastSample = end }
        switch phase {
        case .reset:
            if !down { phase = .ready }
        case .ready:
            if down {
                pressed = end
                lastDownStart = start
                phase = .holding
            }
        case .holding:
            // The last down observation could have happened at the start of
            // its read and the first up observation at the end of its read.
            let gap = end - lastDownStart
            let limit = down ? Self.maxSampleGap : Self.maxReleaseGap
            guard start >= lastSample, gap <= limit else { reject(.gap); return }
            if down {
                lastDownStart = start
                return
            }
            guard end - pressed >= 0.25 else { reject(.tooShort); return }
            released = end
            generationAtRelease = generation()
            phase = .waiting
        case .waiting:
            if down { reject(.anotherHold) }
            else if end - released > Self.timeout { reject(.timeout) }
            else if start < lastSample || end - lastSample > Self.maxSampleGap { reject(.gap) }
        case .rejected:
            break
        }
    }

    // Called after any marked, nonempty insertion, including discarded samples.
    // Remember all delivered tokens so one replay cannot enter a later trial.
    mutating func inserted(_ paste: Paste, at now: Double, generation: Int, automaticShortcut: Bool) {
        guard consumed.insert(paste.token).inserted, generation == paste.generation,
              phase == .waiting, automaticShortcut, paste.generation > generationAtRelease,
              case .fn(let micros) = paste.kind else { reject(.unexpectedInput); return }
        // The hardware poll corroborates this specific Fn release. Measure
        // from the actual event that stopped dictation, not a polling estimate.
        let event = Double(micros) / 1_000_000
        guard abs(event - released) <= Self.maxReleaseGap else { reject(.unmatchedRelease); return }
        guard now.isFinite, now >= lastSample, now >= event else { reject(.gap); return }
        guard event - pressed >= 0.25 else { reject(.tooShort); return }
        guard now - event <= Self.timeout else { reject(.timeout); return }
        times.append((now - event) * 1000)
        restart()
    }

    var median: Int? {
        guard !times.isEmpty else { return nil }
        let ordered = times.sorted()
        let middle = (ordered[(ordered.count - 1) / 2] + ordered[ordered.count / 2]) / 2
        return Int(middle.rounded())
    }

    var p95: Int? {
        guard times.count >= 20 else { return nil }
        let rank = Int(ceil(0.95 * Double(times.count)))
        return Int(times.sorted()[rank - 1].rounded())
    }
}

#if PASTE_TIMER_PREVIEW
extension Timing {
    static func example(phase: Phase, showResult: Bool) -> Timing {
        var timing = Timing()
        timing.phase = phase
        if case .rejected = phase { timing.rejected = 1 }
        if showResult {
            timing.times = (1...20).map { 250 + Double($0) * 8 }
        }
        return timing
    }
}
#endif
