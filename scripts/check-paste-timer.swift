import Foundation

@main
struct TimingTests {
    static func main() {
        let marker = Data(UUID().uuidString.utf8)
        let paste = Timing.Paste(generation: 2, marker: marker)!
        precondition(Timing.Paste(generation: 2, marker: nil) == nil)
        precondition(Timing.Paste(generation: 2, marker: Data(repeating: 97, count: 36)) == nil)
        precondition(Timing.Paste(generation: 2, marker: marker + Data([0])) == nil)

        var timer = Timing()
        var generationReads = 0
        func baseline() -> Int {
            generationReads += 1
            return 1
        }
        func sample(_ down: Bool, _ now: Double) {
            timer.sample(down: down, at: now, generation: baseline())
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
            timer.inserted(paste, at: 3, generation: 2)
            sample(false, 4)
            timer.lostFocus()
            precondition(timer.phase == .rejected(reason) && timer.rejected == count)
            timer.restart()
        }

        // An Fn press already in progress, idle focus loss and stray paste
        // cannot arm a measurement or increment the rejected count.
        sample(true, 0)
        precondition(timer.phase == .reset && !timer.accepts(paste))
        sample(false, 0)
        timer.lostFocus()
        sample(true, 0)
        timer.inserted(paste, at: 0, generation: 2)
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
        precondition(generationReads == 0)

        release()
        sample(false, 2.008)
        precondition(generationReads == 1 && !timer.accepts(Timing.Paste(generation: 1, marker: marker)!))
        precondition(!timer.accepts(Timing.Paste(generation: 0, marker: marker)!))
        precondition(timer.accepts(paste))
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
        timer.inserted(paste, at: 123, generation: 2)
        skipped(.timeout)
        release()
        timer.inserted(paste, at: 2.003, generation: 2)
        skipped(.gap)
        release()
        timer.inserted(paste, at: .nan, generation: 2)
        skipped(.gap)
        release()
        timer.inserted(paste, at: 2.010, generation: 3) // clipboard changed during paste
        skipped(.unexpectedInput)
        release()
        timer.reject(.unexpectedInput) // manual paste, typing or no text change
        skipped(.unexpectedInput)
        release()
        timer.reject(.skipped)
        skipped(.skipped)
        precondition(timer.rejected == 14 && timer.times.isEmpty)

        for i in 1...20 {
            let start = Double(i * 10)
            release(start)
            let input = i == 1 ? paste : Timing.Paste(generation: 2, marker: Data(UUID().uuidString.utf8))!
            let end = start + 2.002 + Double(i) / 10
            timer.inserted(input, at: end, generation: 2)
            timer.inserted(input, at: end, generation: 2) // duplicate delivery
            precondition(timer.phase == .reset && timer.times.count == i)
            precondition(abs(timer.uncertainty - 2) < 0.001)
            precondition(abs(timer.times[i - 1] - Double(i * 100)) < 0.001)
            if i < 20 { precondition(timer.p95 == nil) }
            if i == 3 { precondition(timer.median == 200) }
        }
        precondition(timer.median == 1050 && timer.p95 == 1900)
        hold(210)
        sample(false, 212.012)
        let replay = Timing.Paste(generation: 4, marker: marker)!
        precondition(!timer.accepts(replay))
        timer.inserted(replay, at: 213, generation: 4)
        skipped(.unexpectedInput)
        precondition(timer.rejected == 15 && timer.times.count == 20)
        precondition(abs(timer.uncertainty - 2) < 0.001)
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
        timer.inserted(paste, at: 481.004, generation: 2)
        precondition(timer.median == 1002 && timer.rejected == 0)
        print("Paste timer checks passed")
    }
}
