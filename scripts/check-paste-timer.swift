import Foundation

@main
struct TimingTests {
    static func main() {
        func delivery(_ kind: Timing.Paste.Kind = .automatic, generation: Int = 2,
                      token: UUID = UUID()) -> Timing.Paste {
            let marker = Data((kind.rawValue + ":" + token.uuidString).utf8)
            return Timing.Paste(generation: generation, marker: marker)!
        }
        let id = UUID().uuidString
        let automatic = Timing.Paste(generation: 2, marker: Data(("auto:" + id).utf8))!
        let retry = Timing.Paste(generation: 3, marker: Data(("retry:" + id).utf8))!
        precondition(automatic.kind == .automatic && retry.kind == .retry && automatic.token == retry.token)
        precondition(Timing.Paste(generation: 2, marker: nil) == nil)
        for invalid in [id, "copy:" + id, "AUTO:" + id, "auto-" + id, "auto:" + id + "\0",
                        "retry:" + String(id.dropLast()), "auto:" + String(repeating: "x", count: 36)] {
            precondition(Timing.Paste(generation: 2, marker: Data(invalid.utf8)) == nil)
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
            insert(delivery(.retry), at: 126)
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
        insert(automatic, at: 0)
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

        // Valid markers are consumed for both helper paths. Only a new,
        // automatic, stable delivery after release can count.
        for invalid in [delivery(.retry), delivery(generation: 0), delivery(generation: 1),
                        delivery(generation: 4, token: automatic.token)] {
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
        precondition(timer.rejected == 20 && timer.times.isEmpty)

        // An overlapping delivery after Skip is ambiguous exactly once.
        timer = Timing()
        release()
        timer.reject(.skipped)
        insert(delivery(.retry))
        precondition(timer.phase == .rejected(.skipped))
        timer.restart()
        release(4)
        insert(delivery(), at: 7)
        precondition(timer.phase == .rejected(.overlap) && timer.times.isEmpty)
        timer.restart()
        release(8)
        insert(delivery(), at: 11)
        precondition(timer.times.count == 1 && timer.rejected == 2)

        // Delivery while skipped settles the pending paste immediately.
        release(12)
        timer.reject(.skipped)
        let discarded = delivery()
        insert(discarded, at: 15)
        precondition(timer.phase == .rejected(.skipped) && timer.times.count == 1)
        timer.restart()
        release(16)
        insert(delivery(), at: 19)
        precondition(timer.times.count == 2)
        release(20)
        insert(delivery(generation: 5, token: discarded.token), at: 23)
        skipped(.unexpectedInput)
        // If a skipped trial never delivered, its window eventually expires.
        release(24)
        timer.reject(.skipped)
        timer.restart()
        release(150)
        insert(delivery(), at: 153)
        precondition(timer.times.count == 3)

        timer = Timing()
        let first = delivery()
        for i in 1...20 {
            let start = Double(i * 10)
            release(start)
            let input = i == 1 ? first : delivery()
            let end = start + 2.002 + Double(i) / 10
            insert(input, at: end)
            insert(input, at: end) // duplicate delivery
            precondition(timer.phase == .reset && timer.times.count == i)
            precondition(abs(timer.uncertainty - 2) < 0.001)
            precondition(abs(timer.times[i - 1] - Double(i * 100)) < 0.001)
            if i < 20 { precondition(timer.p95 == nil) }
            if i == 3 { precondition(timer.median == 200) }
        }
        precondition(timer.median == 1050 && timer.p95 == 1900)
        hold(210)
        sample(false, 212.012)
        insert(delivery(generation: 4, token: first.token), at: 213)
        skipped(.unexpectedInput)
        precondition(timer.rejected == 1 && timer.times.count == 20)
        precondition(abs(timer.uncertainty - 2) < 0.001)

        // Include both reads, from 222.004 through 222.016, in the bound.
        hold(220)
        sample(true, 222.004, until: 222.008)
        sample(false, 222.012, until: 222.016)
        insert(delivery(), at: 223.010)
        precondition(abs(timer.uncertainty - 6) < 0.001)
        precondition(abs(timer.times.last! - 1000) < 0.001)

        // Eight minutes of speech followed by one second of transcription.
        // Neither the duration nor a short redraw changes the release estimate.
        timer = Timing()
        sample(false, 0)
        for i in 1...120_000 where !(500...510).contains(i) {
            sample(true, Double(i) / 250)
        }
        sample(false, 480.004)
        for i in 1...250 where !(80...90).contains(i) {
            sample(false, 480.004 + Double(i) / 250)
        }
        insert(delivery(), at: 481.004)
        precondition(timer.median == 1002 && timer.rejected == 0)
        print("Paste timer checks passed")
    }
}
