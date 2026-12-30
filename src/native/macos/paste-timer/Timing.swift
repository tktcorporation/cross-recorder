import Foundation

// All timestamps use system uptime in seconds. The timer needs no transcript.
struct Timing {
    enum Rejection: Equatable {
        case tooShort, gap, focus, anotherHold, timeout, unexpectedInput, skipped
    }

    enum Phase: Equatable {
        case reset, ready, holding, waiting, rejected(Rejection)
    }

    // TemporaryPaste publishes a UUID alongside its promised string. This is a
    // freshness check, not authentication or a recording identifier.
    struct Paste {
        let generation: Int
        let token: UUID

        init?(generation: Int, marker: Data?) {
            guard let marker, marker.count == 36,
                  let value = String(data: marker, encoding: .utf8),
                  let token = UUID(uuidString: value) else { return nil }
            self.generation = generation
            self.token = token
        }
    }

    // A brief redraw during speech or transcription does not move either
    // endpoint. Keep gaps below the shortest valid hold so a full second
    // gesture cannot fit between observations. Only the release needs 25 ms.
    private static let maxSampleGap = 0.2
    private static let maxReleaseGap = 0.025
    private(set) var phase: Phase = .reset
    private(set) var rejected = 0
    private(set) var times: [Double] = []
    private(set) var uncertainty = 0.0
    private var pressed = 0.0
    private var lastSample = 0.0
    private var released = 0.0
    private var halfGap = 0.0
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
    mutating func sample(down: Bool, at now: Double, generation: @autoclosure () -> Int) {
        guard now.isFinite else { reject(.gap); return }
        defer { lastSample = now }
        switch phase {
        case .reset:
            if !down { phase = .ready }
        case .ready:
            if down {
                pressed = now
                phase = .holding
            }
        case .holding:
            let limit = down ? Self.maxSampleGap : Self.maxReleaseGap
            guard (0...limit).contains(now - lastSample) else { reject(.gap); return }
            if down { return }
            guard now - pressed >= 0.25 else { reject(.tooShort); return }
            // The release lies between the last down and the first up sample.
            // Use the midpoint and report half the interval in milliseconds.
            halfGap = (now - lastSample) * 500
            released = now
            generationAtRelease = generation()
            phase = .waiting
        case .waiting:
            if down { reject(.anotherHold) }
            else if now - released > 120 { reject(.timeout) }
            else if !(0...Self.maxSampleGap).contains(now - lastSample) { reject(.gap) }
        case .rejected:
            break
        }
    }

    func accepts(_ paste: Paste) -> Bool {
        phase == .waiting && paste.generation > generationAtRelease && !consumed.contains(paste.token)
    }

    // Called only for an observed nonempty insertion during the accepted paste.
    mutating func inserted(_ paste: Paste, at now: Double, generation: Int) {
        guard accepts(paste), generation == paste.generation else { reject(.unexpectedInput); return }
        guard now.isFinite, now >= lastSample else { reject(.gap); return }
        guard now - released <= 120 else { reject(.timeout); return }
        consumed.insert(paste.token)
        uncertainty = halfGap
        times.append((now - released) * 1000 + uncertainty)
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
            timing.uncertainty = 2
        }
        return timing
    }
}
#endif
