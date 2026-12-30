import Foundation

@main
struct TimingTests {
    static func main() {
        func delivery(micros: UInt64 = 2_002_000, generation: Int = 2, token: UUID = UUID()) -> Timing.Paste {
            let marker = Data("fn:\(micros):\(token.uuidString)".utf8)
            return Timing.Paste(generation: generation, marker: marker)!
        }
        let id = "123E4567-E89B-12D3-A456-426614174000"
        let automatic = Timing.Paste(generation: 2, marker: Data(("auto:" + id).utf8))!
        let retry = Timing.Paste(generation: 3, marker: Data(("retry:" + UUID().uuidString).utf8))!
        precondition(automatic.kind == .automatic && retry.kind == .retry)
        precondition(delivery(micros: 1).kind == .fn(1))
        precondition(delivery(micros: 9_007_199_254_740_991).kind == .fn(9_007_199_254_740_991))
        precondition(Timing.Paste(generation: 2, marker: nil) == nil)
        for invalid in [id, "copy:" + id, "AUTO:" + id, "auto-" + id, "auto:" + id + "\0",
                        "retry:" + String(id.dropLast()), "auto:" + String(repeating: "x", count: 36),
                        "fn:1:" + id.lowercased(), "fn:1::" + id, "fn:1:" + id + "0"] {
            precondition(Timing.Paste(generation: 2, marker: Data(invalid.utf8)) == nil)
        }
        for invalid in ["", "0", "-1", "01", "+1", "1.1", " 1", "1e3", "9007199254740992"] {
            precondition(Timing.Paste(generation: 2, marker: Data("fn:\(invalid):\(id)".utf8)) == nil)
        }

        var timer = Timing()
        var generationReads = 0
        func baseline() -> Int {
            generationReads += 1
            return 1
        }
        func sample(_ down: Bool, _ start: Double, until end: Double? = nil) {
            timer.sample(down: down, from: start, to: end ?? start, generation: baseline())
        }
        func insert(_ paste: Timing.Paste, at now: Double = 3, generation: Int? = nil, shortcut: Bool = true) {
            timer.inserted(paste, at: now, generation: generation ?? paste.generation, automaticShortcut: shortcut)
        }
        func hold(_ start: Double = 0) {
            sample(false, start)
            precondition(timer.phase == .ready)
            for i in 0...100 { sample(true, start + 1 + Double(i) / 100) }
            precondition(timer.phase == .holding)
        }
        func release(_ start: Double = 0) {
            hold(start)
            sample(false, start + 2.004)
            precondition(timer.phase == .waiting)
        }
        func skipped(_ reason: Timing.Rejection) {
            precondition(timer.phase == .rejected(reason))
            let count = timer.rejected
            let measured = timer.times.count
            // Even a discarded trial can still receive a normal paste, a
            // duplicate and a Paste Last. None can rearm or change its result.
            let late = delivery()
            insert(late, at: 124)
            insert(late, at: 125)
            let marker = Data("retry:\(UUID().uuidString)".utf8)
            insert(Timing.Paste(generation: 3, marker: marker)!, at: 126)
            sample(false, 127)
            timer.lostFocus()
            precondition(timer.phase == .rejected(reason) && timer.rejected == count)
            precondition(timer.times.count == measured)
            timer.restart()
        }

        // An Fn press already in progress, idle focus loss and stray paste
        // cannot arm a measurement or increment the rejected count.
        sample(true, 0)
        precondition(timer.phase == .reset)
        sample(false, 0)
        timer.lostFocus()
        sample(true, 0)
        let idle = delivery()
        insert(idle, at: 0)
        precondition(timer.phase == .reset && timer.rejected == 0)
        precondition(timer.median == nil && timer.p95 == nil)

        sample(false, 0)
        sample(true, 1)
        sample(false, 1.004)
        skipped(.tooShort)
        hold()
        timer.lostFocus()
        skipped(.focus)
        hold()
        sample(true, 2.05)
        precondition(timer.phase == .holding)
        sample(true, 2.3)
        skipped(.gap)
        hold()
        sample(false, 2.05)
        skipped(.gap)
        // An 80 ms stall between reading down and timestamping it cannot
        // masquerade as a 4 ms release interval.
        hold()
        sample(true, 2.004, until: 2.084)
        precondition(timer.phase == .holding)
        sample(false, 2.088)
        skipped(.gap)
        hold()
        sample(false, 2.004, until: 2.084)
        skipped(.gap)
        precondition(generationReads == 0)

        release()
        sample(false, 2.008)
        precondition(generationReads == 1)
        timer.lostFocus()
        skipped(.focus)
        release()
        sample(true, 2.008)
        skipped(.anotherHold)
        release()
        sample(false, 2.054)
        precondition(timer.phase == .waiting)
        sample(false, 2.3)
        skipped(.gap)
        release()
        sample(false, 123)
        skipped(.timeout)
        release()
        insert(delivery(), at: 123)
        skipped(.timeout)
        release()
        insert(delivery(), at: 2.003)
        skipped(.gap)
        release()
        insert(delivery(), at: .nan)
        skipped(.gap)

        // Fn+Space can promote a hold to hands-free. Its later automatic
        // paste and Paste Last are consumable, but neither ended on Fn up.
        for invalid in [automatic, retry, delivery(generation: 0), delivery(generation: 1),
                        delivery(generation: 4, token: idle.token)] {
            release()
            insert(invalid)
            skipped(.unexpectedInput)
        }
        release()
        insert(delivery(), shortcut: false)
        skipped(.unexpectedInput)
        release()
        insert(delivery(), generation: 3) // clipboard changed during paste
        skipped(.unexpectedInput)
        release()
        timer.reject(.unexpectedInput) // typing or no text change
        skipped(.unexpectedInput)
        precondition(timer.rejected == 21 && timer.times.isEmpty)

        // A delayed delivery from a rejected trial must not be mistaken
        // for a new one, even with a fresh UUID and a fresh board generation.
        for reason in [Timing.Rejection.skipped, .focus, .anotherHold] {
            timer = Timing()
            release()
            if reason == .focus { timer.lostFocus() }
            else if reason == .anotherHold { sample(true, 2.008) }
            else { timer.reject(.skipped) }
            precondition(timer.phase == .rejected(reason))
            timer.restart()
            release(4)
            insert(delivery(), at: 7)
            precondition(timer.phase == .rejected(.unmatchedRelease) && timer.times.isEmpty)
            timer.restart()
            release(8)
            insert(delivery(micros: 10_001_500), at: 11)
            precondition(timer.times.count == 1 && timer.rejected == 2)
        }
        // A genuinely new release is accepted immediately after Skip.
        timer = Timing()
        release()
        timer.reject(.skipped)
        timer.restart()
        release(3)
        insert(delivery(micros: 5_002_000), at: 6)
        precondition(timer.times.count == 1 && timer.rejected == 1)

        // Allow 24 ms of disagreement with the observed up transition. The
        // reported duration still starts at the actual key event.
        for micros: UInt64 in [1_980_000, 2_028_000] {
            timer = Timing()
            release()
            insert(delivery(micros: micros))
            precondition(timer.median == (micros == 1_980_000 ? 1020 : 972))
        }
        for micros: UInt64 in [1_978_000, 2_030_000] {
            release()
            insert(delivery(micros: micros))
            skipped(.unmatchedRelease)
        }
        release()
        insert(delivery(micros: 2_020_000), at: 2.010)
        skipped(.gap)

        timer = Timing()
        let first = delivery(micros: 12_001_500)
        for i in 1...20 {
            let start = Double(i * 10)
            release(start)
            let input = i == 1 ? first : delivery(micros: UInt64(i) * 10_000_000 + 2_001_500)
            let end = start + 2.0015 + Double(i) / 10
            insert(input, at: end)
            insert(input, at: end) // duplicate delivery
            precondition(timer.phase == .reset && timer.times.count == i)
            precondition(abs(timer.times[i - 1] - Double(i * 100)) < 0.001)
            if i < 20 { precondition(timer.p95 == nil) }
            if i == 3 { precondition(timer.median == 200) }
        }
        precondition(timer.median == 1050 && timer.p95 == 1900)
        hold(210)
        sample(false, 212.012)
        insert(delivery(micros: 212_009_000, generation: 4, token: first.token), at: 213)
        skipped(.unexpectedInput)
        precondition(timer.rejected == 1 && timer.times.count == 20)
        // The HID bracket confirms the event but its midpoint is not the start time.
        hold(220)
        sample(true, 222.004, until: 222.008)
        sample(false, 222.012, until: 222.016)
        insert(delivery(micros: 222_008_000), at: 223.010)
        precondition(abs(timer.times.last! - 1002) < 0.001)

        // Eight minutes of speech followed by one second of transcription.
        // Neither the duration nor a short redraw changes the result.
        timer = Timing()
        sample(false, 0)
        for i in 1...120_000 where !(500...510).contains(i) {
            sample(true, Double(i) / 250)
        }
        sample(false, 480.004)
        for i in 1...250 where !(80...90).contains(i) {
            sample(false, 480.004 + Double(i) / 250)
        }
        insert(delivery(micros: 480_002_000), at: 481.004)
        precondition(timer.median == 1002 && timer.rejected == 0)
        print("Paste timer checks passed")
    }
}
