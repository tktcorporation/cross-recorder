// transcribe-audio.swift
// macOS の Speech.framework を使用して音声ファイルを文字起こしする。
// API キー不要・オフラインで動作可能（macOS 13+ のオンデバイスモデル使用時）。
//
// Usage: transcribe-audio <wav-file-path> [--language ja-JP] [--check]
//        transcribe-audio --local-only=<wav-file-path> --language ja-JP --strict-file-locale
//        transcribe-audio --local-only=<wav-file-path> --language ja-JP --speech-transcriber [--window-terms-stdin]
//        transcribe-audio --check-speech-transcriber --language ja-JP
//        transcribe-audio --install-speech-transcriber --language ja-JP
//        transcribe-audio --request-speech-access
// Output: 文字起こしテキストを stdout に出力
// Status: JSON メッセージを stderr に出力 ({"status":"started"}, {"error":"..."})
// macOS 10.15+ 必須（Speech.framework の要件）

import Foundation

enum SpeechAssetState: String {
    case ready, download, downloading, unsupported, error
}

// Recognize these commands before the legacy parser, which ignores unknown
// options and can request permission for a positional file.
struct SpeechTranscriberRequest {
    enum Action: Equatable {
        case status, install
        case transcribe(file: String, windowTerms: Bool)

        // Only installation may reserve a new locale or run a download.
        // A reserved locale on macOS 27 may still be marked .supported
        // when the inventory has nothing left to install.
        @available(macOS 10.15, *)
        func supportedAssets<Request>(
            reserved: Bool, reserve: () async throws -> Bool, release: () async -> Void,
            request: () async throws -> Request?,
            download: (Request) async throws -> SpeechAssetState
        ) async throws -> SpeechAssetState {
            guard reserved || self == .install else { return .download }
            let acquired = reserved ? false : try await reserve()
            let state: SpeechAssetState
            do {
                guard let pending = try await request() else { return .ready }
                guard self == .install else { return .download }
                state = try await download(pending)
            } catch {
                state = .error
            }
            // Reservation slots are limited. Only return a slot this operation
            // acquired, and keep it while the system is still downloading.
            if acquired && state != .ready && state != .downloading {
                await release()
            }
            return state
        }
    }

    let action: Action
    let language: String

    init?(_ args: [String]) {
        guard args.count >= 3, args[1] == "--language",
              args[2].range(of: #"^[A-Za-z]{2,3}(?:[-_][A-Za-z]{4})?(?:[-_](?:[A-Za-z]{2}|[0-9]{3}))?\z"#,
                            options: .regularExpression) != nil else { return nil }
        language = args[2]
        switch args[0] {
        case "--check-speech-transcriber" where args.count == 3: action = .status
        case "--install-speech-transcriber" where args.count == 3: action = .install
        default:
            guard args[0].hasPrefix("--local-only="),
                  args.count == 4 || args.count == 5 && args[4] == "--window-terms-stdin",
                  args[3] == "--speech-transcriber" else { return nil }
            let file = String(args[0].dropFirst("--local-only=".count))
            guard file.lowercased().hasSuffix(".wav") else { return nil }
            action = .transcribe(file: file, windowTerms: args.count == 5)
        }
    }

    // Only release the path and the option to read private input after authorization.
    func permittedAction(authorized: @autoclosure () -> Bool) -> Action? {
        if case .transcribe = action, !authorized() { return nil }
        return action
    }
}

// A file request can produce one result per utterance, with only the last
// callback marked final. Serialize updates on the recognizer's callback queue.
final class FileTranscript {
    struct Word {
        let offset: Int // UTF-16 position in formattedString
        let start: Double
        let end: Double
        var length = 1 // UTF-16 length. Older callback fixtures supply only the onset.
        var endOffset: Int { offset + length }

        func shifted(by delta: Int) -> Word {
            Word(offset: offset + delta, start: start, end: end, length: length)
        }

        func clipped(to visible: NSRange) -> Word? {
            let kept = NSIntersectionRange(visible, NSRange(location: offset, length: length))
            guard kept.length > 0 else { return nil }
            return Word(offset: kept.location - visible.location, start: start, end: end, length: kept.length)
        }
    }

    struct Result {
        let text: String
        let first: Double?
        let end: Double?
        let words: [Word]

        // Only an empty aggregate confirms no speech. A final callback alone
        // can be empty after earlier utterances have already supplied words.
        func noSpeechFailure(onDevice: Bool) -> [String: Any]? {
            guard text.isEmpty else { return nil }
            return ["error": "No speech detected", "reason": "no-speech", "onDevice": onDevice]
        }

        func completion(engine: String? = nil) -> [String: Any] {
            var status: [String: Any] = ["status": "completed"]
            if let engine { status["engine"] = engine }
            // Permit a local retry only with on-device recognition. Keep words off stderr.
            if #available(macOS 13, *), let first, let end {
                status["firstWord"] = first
                status["lastWordEnd"] = end
                status["words"] = words.map { [Double($0.offset), $0.start, $0.end] }
            }
            return status
        }
    }

    private let separator: String
    private var utterances: [Result] = []
    private var fileTimes = true
    private(set) var finished = false

    // Claim the terminal result before cancelling. Speech can report the
    // cancellation on the callback queue while the timeout is being written.
    func timeout(onDevice: Bool) -> [String: Any]? {
        guard !finished else { return nil }
        finished = true
        return recognitionTaskFailure("Transcription timed out after 5 minutes", onDevice: onDevice)
    }

    init(language: String) {
        let code = language.lowercased().prefix(2)
        separator = code == "ja" || code == "zh" ? "" : " "
    }

    private func key(_ text: String) -> String {
        // Keep the separator in spaced languages so "Nobody" never supersedes "No.".
        let words = text.lowercased().split { !$0.isLetter && !$0.isNumber }
        return (words.isEmpty ? text : words.joined(separator: separator)) + separator
    }

    // A cumulative response can extend one utterance or combine several.
    // Match each once in order, including both word boundaries in English.
    private func isCumulative(_ text: String) -> Bool {
        guard let first = utterances.first else { return false }
        let next = key(text)
        let opening = key(first.text)
        guard next.hasPrefix(opening) else { return false }
        var remaining = next.dropFirst(opening.count)
        for part in utterances.dropFirst() {
            let words = key(part.text)
            if remaining.hasPrefix(words) {
                remaining = remaining.dropFirst(words.count)
            } else if let match = remaining.range(of: separator + words) {
                remaining = remaining[match.upperBound...]
            } else {
                return false
            }
        }
        return true
    }

    // Some recognizers restart timestamps at each utterance, or supply (0, 0).
    // With partial reporting disabled, retain distinct utterances, but replace
    // repeated or extended hypotheses. Never report local times as file times.
    private func mergeWithoutFileTimes(_ result: Result) {
        fileTimes = false
        let next = key(result.text)
        let previous = utterances.map { $0.text }.joined(separator: separator)
        if utterances.count > 1 && next.hasPrefix(key(previous)) {
            utterances.removeAll()
        } else if let last = utterances.last, next.hasPrefix(key(last.text)) {
            utterances.removeLast()
        }
        utterances.append(result)
    }

    // Match SpeechChunks.ts for rounding of timestamp + duration in a
    // 45-second clip. The tolerance is far smaller than one PCM frame.
    private let timeTolerance = 2 * 45 * Double.ulpOfOne

    private func isEarlier(_ time: Double, than end: Double) -> Bool {
        return time < end - timeTolerance
    }

    // Compare only the operator at the join. Normalizing the transcript
    // itself would change both spelling and UTF-16 offsets.
    private func operatorKey(_ c: Character) -> Character {
        switch c {
        case "－", "−", "﹣", "➖": return "-"
        case "＋", "﹢", "➕": return "+"
        case "／": return "/"
        case "＝": return "="
        default: return c
        }
    }

    private func isSign(_ c: Character) -> Bool {
        "+-±∓".contains(operatorKey(c))
    }

    private func isAmountSymbol(_ c: Character) -> Bool {
        c.unicodeScalars.first?.properties.generalCategory == .currencySymbol || isSign(c)
    }

    private func containsParticle(_ text: Substring) -> Bool {
        ["は", "が", "も", "に", "で", "の", "を", "へ", "と", "から", "まで"].contains(where: text.contains)
    }

    // A variable may start an expression (残高＋15円＝合計額) or be
    // inside one (合計額＝（残高＋15円）). Look for the neighboring
    // operation on either side without depending on letter case.
    private func inExpression(_ left: Substring, _ amount: Substring) -> Bool {
        func operation(_ c: Character) -> Bool {
            isSign(c) || c.unicodeScalars.first?.properties.generalCategory == .mathSymbol || "/／*＊".contains(c)
        }
        guard let last = left.last, last.isLetter || last.isNumber ||
                last.unicodeScalars.first?.properties.generalCategory == .closePunctuation else { return false }
        if let boundary = left.lastIndex(where: { !$0.unicodeScalars.allSatisfy { $0.properties.isXIDContinue } }),
           let op = left[...boundary].last(where: {
               !$0.isWhitespace && $0.unicodeScalars.first?.properties.generalCategory != .openPunctuation
           }), operation(op) { return true }
        for index in amount.indices {
            let c = amount[index]
            if c.isNewline { return false }
            if operation(c) { return !containsParticle(amount[..<index]) }
            if c.isLetter || c.isNumber || c.isWhitespace ||
                c.unicodeScalars.first?.properties.generalCategory == .closePunctuation ||
                c.unicodeScalars.first?.properties.generalCategory == .currencySymbol || "%％‰‱٪".contains(c) { continue }
            // Decimal and grouping marks between digits belong to the number.
            if ".,．，٫٬".contains(c), amount[..<index].last?.isNumber == true,
               amount[amount.index(after: index)...].first?.isNumber == true { continue }
            return false
        }
        return false
    }

    // In 100 米ドル+15米ドル even the unit can have several timestamps.
    // Read the contiguous unit in the formatted string, regardless of
    // how Speech divides it. Only the space before the unit is optional.
    private func endsInOperand(_ prefix: Substring, before amount: Substring, attachedSign: Bool) -> Bool {
        var left = prefix
        while let c = left.last, c.isWhitespace && !c.isNewline { left.removeLast() }
        guard let last = left.last else { return false }
        if inExpression(left, amount) { return true }
        if attachedSign { return false }
        if last.isNumber || last.unicodeScalars.first?.properties.generalCategory == .closePunctuation { return true }
        let end = left.endIndex
        while let c = left.last, !c.isNumber && !c.isWhitespace {
            let category = c.unicodeScalars.first?.properties.generalCategory
            guard !isSign(c),
                  c.isLetter || category == .otherSymbol || category == .currencySymbol ||
                  "%％‰‱٪/／".contains(c) else { return false }
            left.removeLast()
        }
        let unit = prefix[left.endIndex..<end]
        // 円/月 is a unit. A division followed by the currency of the
        // next amount (円/￥−15) is not.
        if let slash = unit.lastIndex(where: { "/／".contains($0) }) {
            guard slash != unit.startIndex, unit[unit.index(after: slash)...].first?.isLetter == true else { return false }
        }
        while let c = left.last, c.isWhitespace && !c.isNewline { left.removeLast() }
        guard left.last?.isNumber == true else { return false }
        // A particle ends the unit even when prose follows (3月は約−15円).
        // Do not require two counters to have the same spelling (3つ−1個).
        return !containsParticle(unit)
    }

    // A separator can be timed with either word or neither. Read through
    // it in the original string (15.5, 10:15, Node.js). Only a sign and
    // currency belonging to the new operand move with a number.
    private func replacementStart(in text: String, at cut: String.Index, previousEnd: Int) -> String.Index {
        let content = text[cut...].drop { c in
            c.isWhitespace || c.isPunctuation || isAmountSymbol(c) ||
                c.unicodeScalars.first?.properties.generalCategory == .mathSymbol
        }
        guard let first = content.first else { return cut }
        guard first.isNumber else { return first.isLetter ? content.startIndex : cut }
        var left = text[..<content.startIndex]
        var start = content.startIndex
        var sign = false, currency = false
        while let c = left.last {
            left.removeLast()
            if c.isNewline { break }
            if c.isWhitespace { continue }
            guard isAmountSymbol(c) else { break }
            if isSign(c) {
                guard !sign else { break }
                // Keep the operator in X + $15 or 10+15, and the suffix
                // in C++ 15. A sign can follow a Japanese particle directly.
                let before = left.last(where: { !$0.isWhitespace })
                let spaceBefore = left.last?.isWhitespace == true
                let spaceAfter = text[text.index(after: left.endIndex)].isWhitespace
                if endsInOperand(left, before: content, attachedSign: spaceBefore && !spaceAfter) { break }
                if spaceBefore && spaceAfter {
                    if before?.isLetter == true { break }
                } else if !spaceBefore, let before {
                    if before.isCased { break }
                    if operatorKey(before) == operatorKey(c), left.dropLast().last?.isCased == true,
                       left.utf16.count < previousEnd || (spaceAfter && !currency) { break }
                }
                sign = true
            } else {
                guard !currency else { break }
                currency = true
            }
            start = left.endIndex
        }
        return start
    }

    // The first timed range may start on the opening quote or on the
    // following letter. Find punctuation in the formatted string itself.
    private func leadingPunctuation(_ text: String) -> Substring {
        text.prefix { $0.isPunctuation || $0.isWhitespace || isAmountSymbol($0) }
    }

    // Straight quotes have the same character on both sides of a word.
    // Ignore apostrophes in contractions like don't without treating
    // unspaced quotes in 次は＇赤＇ as part of the surrounding words.
    private func delimiter(in text: String, at i: String.Index) -> Int {
        let character = text[i]
        let previous = text[..<i].last
        let next = text[text.index(after: i)...].first
        if (character == "’" || character == "'" || character == "＇"),
           previous?.isCased == true, next?.isCased == true { return 0 }
        if character == "\"" || character == "＂" || character == "'" || character == "＇" {
            guard let next, !next.isWhitespace else { return -1 }
            return next.isPunctuation && previous?.isWhitespace == false ? -1 : 1
        }
        switch character.unicodeScalars.first?.properties.generalCategory {
        case .openPunctuation, .initialPunctuation: return 1
        case .closePunctuation, .finalPunctuation: return -1
        default: return 0
        }
    }

    private func requiredOpenings(_ text: String) -> Int {
        var count = 0
        for i in text.indices.reversed() {
            count = max(0, count - delimiter(in: text, at: i))
        }
        return count
    }

    // Match the punctuation in the two formatted strings. A symbol can
    // belong to the next amount even if it is timed with the previous word.
    private func prefixBeforeCorrection(_ text: String, cut wordStart: String.Index,
                                        previousEnd: Int, update: String) -> Substring {
        let cut = replacementStart(in: text, at: wordStart, previousEnd: previousEnd)
        // If Speech repeats the operator with the right operand (10−15
        // then −20), the replacement starts at that operator. A separate
        // unary sign in 10−−15 and a symbol in C++ remain independent.
        if let op = update.first, let kind = op.unicodeScalars.first?.properties.generalCategory,
           isSign(op) || kind == .mathSymbol || kind == .dashPunctuation || "/／".contains(op),
           let i = text[..<cut].lastIndex(where: { !$0.isWhitespace }),
           operatorKey(text[i]) == operatorKey(op), text[..<i].last.map(operatorKey) != operatorKey(op) {
            func hasSign(_ operand: Substring) -> Bool {
                operand.prefix(while: { $0.isWhitespace || isAmountSymbol($0) }).contains(where: isSign)
            }
            if !hasSign(text[cut...]) || hasSign(update.dropFirst()) { return text[..<i] }
        }
        // At 次は「『赤』」 the cut can be before, inside or after 「『.
        // If the update is 『青』」 it still needs the original outer 「.
        var end = cut
        while end < text.endIndex && delimiter(in: text, at: end) == 1 { end = text.index(after: end) }
        var prefix = text[..<end]
        while !prefix.isEmpty, delimiter(in: text, at: text.index(before: prefix.endIndex)) == 1 {
            prefix.removeLast()
        }
        if prefix.endIndex < end {
            let inherited = text[prefix.endIndex..<end].prefix(requiredOpenings(update))
            return text[..<inherited.endIndex]
        }
        // replacementStart already accounted for the sign and currency exactly
        // once. Matching them again could remove an operator in 10 − −$15.
        var leading = update.prefix { $0.isPunctuation && !isAmountSymbol($0) }
        var stem = prefix
        while stem.last?.isWhitespace == true { stem.removeLast() }
        while !leading.isEmpty {
            if stem.hasSuffix(leading) { return stem.dropLast(leading.count) }
            leading.removeLast()
        }
        return prefix
    }

    // Search across callbacks but keep the result and its local word
    // together. A correction can change how two distinct results join.
    private func revisionStart(from index: Int, at start: Double,
                               needsExactStart: Bool) -> (part: Int, word: Int)? {
        guard let first = utterances[index].first, isEarlier(first, than: start) else { return nil }
        // Durations can overlap and a revised onset can move in either
        // direction. Among words not yet finished, use the unique closest
        // onset. Cutting at the first overlapping duration can erase "not"
        // from "Do not wait." when only "wait" is revised.
        var closest: (part: Int, word: Int)?
        var distance = Double.infinity
        var previousStart = -Double.infinity
        for i in index..<utterances.count {
            let part = utterances[i]
            guard part.words.first?.start == part.first, part.words.last?.end == part.end else { return nil }
            var endOffset = 0
            for (j, word) in part.words.enumerated() {
                guard endOffset <= word.offset, isEarlier(previousStart, than: word.start) else { return nil }
                previousStart = word.start
                endOffset = word.endOffset
                guard isEarlier(start, than: word.end) else { continue }
                let delta = abs(start - word.start)
                if isEarlier(delta, than: distance) {
                    closest = (i, j)
                    distance = delta
                } else if !isEarlier(distance, than: delta) {
                    closest = nil
                }
            }
        }
        return needsExactStart && distance > timeTolerance ? nil : closest
    }

    // Slice only the affected response. Earlier utterances keep their
    // boundaries until combinedResult determines the final spacing.
    private func replacingSuffix(of old: Result, with update: Result, at index: Int) -> Result? {
        if index == 0 { return update }
        guard let range = Range(NSRange(location: 0, length: old.words[index].offset), in: old.text) else { return nil }
        let prefix = prefixBeforeCorrection(old.text, cut: range.upperBound,
                                            previousEnd: old.words[index - 1].endOffset, update: update.text)
        let offset = prefix.utf16.count
        // A repeated separator may already be timed with the previous word.
        // Keep its timing once. Clip away any replaced sign or currency.
        let repeated = update.text.prefix { $0.isPunctuation && !isAmountSymbol($0) }
        var keep = offset
        if !repeated.isEmpty, old.text[prefix.endIndex...].hasPrefix(repeated) {
            keep = max(keep, min(old.words[index - 1].endOffset, offset + repeated.utf16.count))
        }
        let retained = old.words.prefix(index).compactMap { $0.clipped(to: NSRange(location: 0, length: keep)) }
        let visible = NSRange(location: keep - offset, length: update.text.utf16.count - (keep - offset))
        let revised = update.words.compactMap { $0.clipped(to: visible)?.shifted(by: keep) }
        guard let onset = retained.first?.start ?? revised.first?.start else { return nil }
        return Result(text: String(prefix) + update.text, first: onset, end: update.end,
                      words: retained + revised)
    }

    // A restarted clock can look like a revision. Require matching word
    // starts, anchored by a retained word or a shared opening.
    private func matchesRevision(_ old: Result, with update: Result, from index: Int, at word: Int = 0) -> Bool {
        // Compare the original timed suffix to the incoming response
        // before transferring punctuation. A symbol in the retained prefix
        // may have a timestamp of its own that disappears on replacement.
        let replaced = old.words.dropFirst(word)
        guard utterances[index...].allSatisfy({ !$0.words.isEmpty }),
              !replaced.isEmpty, replaced.count <= update.words.count,
              old.words.first?.start == old.first, update.words.first?.start == update.first,
              old.words.last?.end == old.end, update.words.last?.end == update.end else { return false }
        // A duration can extend beyond the next onset in either response.
        // Only distinct, ordered starts can identify the same spoken words.
        var oldStart = -Double.infinity, newStart = -Double.infinity
        for (before, after) in zip(replaced, update.words) {
            guard before.end > before.start, after.end > after.start,
                  isEarlier(oldStart, than: before.start), isEarlier(newStart, than: after.start),
                  abs(before.start - after.start) <= timeTolerance else { return false }
            oldStart = before.start
            newStart = after.start
        }
        if word > 0 { return true }
        if index > 0, let prior = utterances[index - 1].words.last,
           prior.end > prior.start, !isEarlier(old.words[0].start, than: prior.end) { return true }
        if old.words.count == 1 { return key(update.text).hasPrefix(key(old.text)) }
        let first = old.words[0], next = old.words[1]
        let other = update.words[0], following = update.words[1]
        guard next.offset > first.offset, following.offset > other.offset,
              let a = Range(NSRange(location: first.offset, length: next.offset - first.offset), in: old.text),
              let b = Range(NSRange(location: other.offset, length: following.offset - other.offset), in: update.text),
              first.offset <= leadingPunctuation(old.text).utf16.count,
              other.offset <= leadingPunctuation(update.text).utf16.count
        else { return false }
        return key(String(old.text[a])) == key(String(update.text[b]))
    }

    private func merge(_ result: Result) {
        guard fileTimes, let start = result.first, let stop = result.end,
              start >= 0, stop.isFinite, stop > start else { return mergeWithoutFileTimes(result) }
        guard let last = utterances.last, let end = last.end,
              isEarlier(start, than: end) else {
            // Identical words at disjoint times are actual repetitions.
            utterances.append(result)
            return
        }
        let shorter = isEarlier(stop, than: end)
        var index = utterances.count - 1
        while index > 0, let priorEnd = utterances[index - 1].end, isEarlier(start, than: priorEnd) {
            index -= 1
        }
        // The revised onset can cross a callback boundary. Compare words
        // throughout the affected tail, independent of how Speech split it.
        let needsAnchor = start < 1
        let point = revisionStart(from: index, at: start, needsExactStart: needsAnchor || shorter)
        if let point { index = point.part }
        let target = combinedResult(from: index)
        let revision = point.flatMap { replacingSuffix(of: utterances[$0.part], with: result, at: $0.word) }
        // If an update starts inside a timed phrase, a missing or ambiguous
        // cut cannot authorize erasing the entire phrase.
        if revision == nil, !target.words.isEmpty, let first = target.first, isEarlier(first, than: start) {
            return mergeWithoutFileTimes(result)
        }
        let revised = revision ?? result
        if shorter {
            // A change in duration alone is not a clock reset. A shorter
            // response without the previous onsets could be another phrase.
            guard matchesRevision(target, with: result, from: index, at: point?.word ?? 0)
            else { return mergeWithoutFileTimes(result) }
        } else if needsAnchor && revision == nil {
            // A later utterance can anchor a revision. A return to the
            // first utterance could also be a clock reset.
            guard let first = target.first, abs(start - first) <= timeTolerance,
                  index > 0 || isCumulative(result.text) || matchesRevision(target, with: result, from: index)
            else { return mergeWithoutFileTimes(result) }
        }
        utterances.replaceSubrange(index..., with: [revised])
    }

    func receive(_ value: String, _ first: Double?, _ end: Double?, final: Bool, words: [Word] = []) -> Result? {
        guard !finished else { return nil }
        finished = final
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty {
            let visible = (value as NSString).range(of: text)
            let aligned = words.compactMap { word -> Word? in
                guard word.offset >= 0, word.length > 0,
                      word.length <= value.utf16.count - word.offset,
                      word.start.isFinite, word.end.isFinite else { return nil }
                return word.clipped(to: visible)
            }
            let result = Result(text: text, first: first, end: end, words: aligned)
            merge(result)
        }
        return final ? combinedResult() : nil
    }

    // A decimal or thousands separator can be on either side of a cut.
    // Inspect only the join, never split a number within one response.
    private func separatesValues(_ left: String, _ right: String) -> Bool {
        guard let a = left.last, let b = right.first else { return false }
        if a.isCased && b.isCased || a.isNumber && b.isNumber { return true }
        let infix = ".,:/'’．，：／٫٬点點"
        return (b.isNumber && infix.contains(a) && left.dropLast().last?.isNumber == true) ||
               (a.isNumber && infix.contains(b) && right.dropFirst().first?.isNumber == true)
    }

    private func combinedResult(from index: Int = 0) -> Result {
        // A final callback after trailing silence can itself be empty.
        // Use only accepted hypotheses. Their offsets must match the joined
        // stdout string, including punctuation and inter-utterance separators.
        let parts = utterances[index...]
        if fileTimes, parts.count == 1, let only = parts.first { return only }
        var text = ""
        var offset = 0
        var aligned: [Word] = []
        for part in parts {
            // In Japanese and Chinese most phrases can touch. Never turn
            // separate values ("15", "0") into a new number or run two
            // Latin words together. Leave each response's spelling intact.
            if !text.isEmpty, text.last?.isWhitespace != true, part.text.first?.isWhitespace != true {
                let join = separator.isEmpty && separatesValues(text, part.text) ? " " : separator
                text += join
                offset += join.utf16.count
            }
            if fileTimes {
                for word in part.words {
                    aligned.append(word.shifted(by: offset))
                }
            }
            text += part.text
            offset += part.text.utf16.count
        }
        return Result(text: text,
                      first: fileTimes ? parts.first?.first : nil,
                      end: fileTimes ? parts.last?.end : nil, words: aligned)
    }

    struct FinalSegment {
        let start, end: Double
        let text: String
        let words: [Word]
        var hasSpeechAlternative = false
    }

    // SpeechTranscriber emits independent finals. Never run their text
    // through the revision logic for SFSpeechRecognizer callbacks.
    static func joinFinals(_ segments: [FinalSegment], language: String, duration: Double) throws -> Result {
        let transcript = FileTranscript(language: language)
        var through = 0.0
        for segment in segments {
            if segment.text.allSatisfy(\.isWhitespace) {
                // A blank primary with another reading is not silence. Retry
                // the file instead of silently losing or guessing this phrase.
                if segment.hasSpeechAlternative { throw InvalidSpeechResult() }
                continue
            }
            guard segment.start >= 0, !transcript.isEarlier(segment.start, than: through),
                  segment.start < segment.end, segment.end <= duration + 0.5, duration.isFinite,
                  let first = segment.words.first, let last = segment.words.last
            else { throw InvalidSpeechResult() }
            through = segment.end
            // Foundation can represent a range inside a surrogate pair on
            // some platforms. Neither end of a word may split a scalar.
            let units = Array(segment.text.utf16)
            var offset = 0, time = segment.start
            for word in segment.words {
                guard word.offset >= offset, word.length > 0, word.length <= units.count - word.offset,
                      !UTF16.isTrailSurrogate(units[word.offset]), !UTF16.isLeadSurrogate(units[word.endOffset - 1]),
                      Range(NSRange(location: word.offset, length: word.length), in: segment.text) != nil,
                      word.start >= time, word.start < duration, word.start < word.end, word.end <= through
                else { throw InvalidSpeechResult() }
                offset = word.endOffset
                time = word.start
            }
            transcript.utterances.append(Result(text: segment.text, first: first.start, end: last.end,
                                                words: segment.words))
        }
        // Keep whitespace within the transcript. The host trims stdout
        // before interpreting UTF-16 offsets, so trim the outer edges once.
        let joined = transcript.combinedResult()
        let text = joined.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { throw InvalidSpeechResult() }
        let visible = (joined.text as NSString).range(of: text, options: .literal)
        let words = joined.words.compactMap { $0.clipped(to: visible) }
        guard words.count == joined.words.count else { throw InvalidSpeechResult() }
        return Result(text: text, first: joined.first, end: joined.end, words: words)
    }
}

struct InvalidSpeechResult: Error {}

// Match only the language, script and region the user chose. Speech can
// spell a script implicitly (e.g. zh_TW for a Traditional Chinese model).
@available(macOS 13, *)
func matchesFileLanguage(requested: String, actual: String) -> Bool {
    let choice = Locale.Language.Components(identifier: requested)
    let model = Locale.Language(identifier: actual)
    guard let code = choice.languageCode, code.identifier != "und", code == model.languageCode else { return false }
    return (choice.region == nil || choice.region == model.region) &&
           (choice.script == nil || choice.script == model.script)
}

// Both helpers build independently. Keep these forms aligned with NativeTranscription.
// Allow acronyms, consonant abbreviations, mixed-case identifiers and .js names.
// Only known spellings can contain digits or symbols. A shape alone can also match a private code.
private func isWindowTerm(_ term: String) -> Bool {
    let name = #"^(?:[A-Z]{2,6}|[bcdfghjklmnpqrstvwxyz]{3,7}|(?=[A-Za-z]*[a-z])[A-Za-z]+[A-Z][A-Za-z]*|[A-Z][A-Za-z]+\.js)\z"#
    let structured: Set<String> = ["C++", "C#", "F#", "OAuth2", "IPv4", "IPv6", "k8s", "i18n", "a11y", "l10n"]
    let sensitive = #"(?i)pass(?:word|code|phrase)|secret|token|bearer|credential|(?:cookie|session)(?:id|value|key)|(?:^|[^a-z])(?:cookie|session)(?![a-z])"# +
                    #"|(?:api|access|private)[ -]?key|(?:public|ssh|client|auth|license|encryption|signing|service|user|account|customer)[ -]?key(?:id|value|file|name)?(?![a-z])"# +
                    #"|(?:access|verification|recovery|auth|login)[ -]?code(?![a-z])|(?:^|[^a-z])(?:key|id|otp|pwd|pin|jwt)(?![a-z])"# +
                    #"|(?:^|[^a-z])(?:key|id)(?:name|value|number|code)(?![a-z])|(?:user|account|client|customer|login)[ -]?id(?![a-z])|(?:^|[^a-z])id[a-z]+[0-9]"#
    guard (2...16).contains(term.utf8.count),
          term.range(of: sensitive, options: .regularExpression) == nil else { return false }
    return term.range(of: name, options: .regularExpression) != nil ||
           structured.contains(term)
}

// Speech can substitute a different locale. Don't even read the private
// input unless the requested recognizer can run entirely on this Mac.
func speechWindowTerms(requested: String, actual: String, supportsOnDevice: Bool,
                       requiresOnDevice: Bool, input: () -> Data) -> [String] {
    func localeKey(_ value: String) -> String {
        value.replacingOccurrences(of: "_", with: "-").lowercased()
    }
    guard supportsOnDevice, requiresOnDevice, !requested.isEmpty,
          localeKey(requested) == localeKey(actual) else { return [] }
    let data = input()
    guard data.count <= 128, let terms = try? JSONDecoder().decode([String].self, from: data),
          terms.count <= 3, Set(terms.map { $0.lowercased() }).count == terms.count,
          terms.allSatisfy(isWindowTerm) else { return [] }
    return terms
}

func recognitionStarted(localOnly: Bool, windowTerms: Bool, withTerms: Bool) -> [String: Any] {
    var status: [String: Any] = ["status": "started"]
    if localOnly && windowTerms { status["windowTermsApplied"] = withTerms }
    return status
}

func recognitionTaskFailure(_ message: String, onDevice: Bool) -> [String: Any] {
    // A failed local task may have an earlier usable result. A setup error cannot.
    guard onDevice else { return ["error": message] }
    return ["error": message, "reason": "recognition", "onDevice": true]
}

func recognitionFailure(_ error: NSError, onDevice: Bool, redact: Bool = false) -> [String: Any] {
    // A framework diagnostic can include request data.
    let message = redact ? "Transcription failed" : "Transcription failed: \(error.localizedDescription)"
    if error.domain == "kAFAssistantErrorDomain" && error.code == 1110 {
        return ["error": message, "reason": "no-speech", "onDevice": onDevice]
    }
    return recognitionTaskFailure(message, onDevice: onDevice)
}

#if canImport(Speech)
import Speech

// A first-use permission request covers the audio only. Decide about terms before asking.
@available(macOS 10.15, *)
func fileSpeechAccess(_ status: SFSpeechRecognizerAuthorizationStatus, localOnly: Bool,
                      windowTerms: Bool) -> (request: Bool, useTerms: Bool) {
    (!localOnly && status == .notDetermined, windowTerms && status == .authorized)
}
#endif

#if os(macOS) && compiler(>=6.2)
import AVFoundation
import CoreMedia

@available(macOS 26.0, *)
extension FileTranscript.FinalSegment {
    init(_ attributed: AttributedString, range: CMTimeRange,
         alternatives: @autoclosure () -> [AttributedString] = []) throws {
        let text = String(attributed.characters)
        var words: [FileTranscript.Word] = []
        for (time, run) in attributed.runs[\.audioTimeRange] {
            guard let indices = Range(run, in: text) else { throw InvalidSpeechResult() }
            let fragment = text[indices]
            // Separators and punctuation may have no time attribute.
            guard let time else {
                if fragment.contains(where: { $0.isLetter || $0.isNumber }) { throw InvalidSpeechResult() }
                continue
            }
            guard let first = fragment.firstIndex(where: { !$0.isWhitespace }) else { continue }
            let span = NSRange(first..<indices.upperBound, in: text)
            words.append(.init(offset: span.location, start: time.start.seconds,
                               end: time.end.seconds, length: span.length))
        }
        self.init(start: range.start.seconds, end: range.end.seconds, text: text, words: words)
        if text.allSatisfy(\.isWhitespace) {
            hasSpeechAlternative = alternatives().contains { candidate in
                candidate.characters.contains { !$0.isWhitespace }
            }
        }
    }
}
#endif

#if !SPEECH_TEST
// Report only this process’s speech authorization, without prompting.
@available(macOS 10.15, *)
func printPermissionStatus() {
    let speech: String
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: speech = "granted"
    case .denied: speech = "denied"
    case .restricted: speech = "restricted"
    case .notDetermined: speech = "prompt"
    @unknown default: speech = "unknown"
    }
    let permissions = ["speech": speech]
    if let data = try? JSONSerialization.data(withJSONObject: permissions) {
        FileHandle.standardOutput.write(data)
    }
}

// MARK: - Configuration

struct Config {
    var filePath: String = ""
    var language: String = "ja-JP"
    var checkOnly: Bool = false
    var localOnly = false
    var strictFileLocale = false
    var windowTerms = false
}

func parseArgs() -> Config {
    var config = Config()
    let args = CommandLine.arguments
    var i = 1
    while i < args.count {
        switch args[i] {
        case "--language":
            i += 1
            if i < args.count {
                config.language = args[i]
            }
        case "--check":
            config.checkOnly = true
        case "--strict-file-locale":
            config.strictFileLocale = true
        case "--window-terms-stdin":
            config.windowTerms = true
        case let option where option.hasPrefix("--local-only="):
            // Older helpers ignore the entire option and see no file.
            config.filePath = String(option.dropFirst("--local-only=".count))
            config.localOnly = true
        default:
            // 最初の非オプション引数をファイルパスとして扱う
            if !args[i].hasPrefix("--") && config.filePath.isEmpty {
                config.filePath = args[i]
            }
        }
        i += 1
    }
    return config
}

func writeStatus(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict),
       let str = String(data: data, encoding: .utf8) {
        FileHandle.standardError.write(Data((str + "\n").utf8))
    }
}

// MARK: - On-device SpeechTranscriber

extension SpeechTranscriberRequest {
    func finish(_ state: SpeechAssetState) -> Never {
        if case .transcribe = action {
            // Never expose a file path, a window term, or partial speech on failure.
            writeStatus(recognitionTaskFailure("Transcription failed", onDevice: true))
            exit(1)
        }
        print(state.rawValue)
        exit(0)
    }
}

#if os(macOS) && compiler(>=6.2)
@available(macOS 26.0, *)
func speechAssets(_ module: SpeechTranscriber, locale: Locale,
                  action: SpeechTranscriberRequest.Action) async throws -> SpeechAssetState {
    switch await AssetInventory.status(forModules: [module]) {
    case .installed: return .ready
    case .downloading: return .downloading
    case .unsupported: return .unsupported
    case .supported:
        let reserved = await AssetInventory.reservedLocales
        return try await action.supportedAssets(
            reserved: reserved.contains { $0.identifier(.bcp47) == locale.identifier(.bcp47) },
            reserve: { try await AssetInventory.reserve(locale: locale) },
            release: { _ = await AssetInventory.release(reservedLocale: locale) },
            request: { try await AssetInventory.assetInstallationRequest(supporting: [module]) },
            download: { request in
                try await request.downloadAndInstall()
                return try await speechAssets(module, locale: locale, action: .status)
            }
        )
    @unknown default: return .error
    }
}

@available(macOS 26.0, *)
extension SpeechTranscriberRequest {
    func run() async -> Never {
        guard let action = permittedAction(authorized: SFSpeechRecognizer.authorizationStatus() == .authorized) else {
            writeStatus(["error": "Speech recognition permission required", "reason": "speech-permission"])
            exit(1)
        }
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)),
              matchesFileLanguage(requested: language, actual: locale.identifier)
        else { finish(.unsupported) }
        let module = SpeechTranscriber(locale: locale, preset: .timeIndexedTranscriptionWithAlternatives)
        guard module.selectedLocales.count == 1, let selected = module.selectedLocales.first,
              matchesFileLanguage(requested: language, actual: selected.identifier)
        else { finish(.unsupported) }

        do {
            let state = try await speechAssets(module, locale: selected, action: action)
            guard case let .transcribe(path, windowTerms) = action, state == .ready else { finish(state) }
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
            guard file.length > 0 else { finish(.error) }
            let duration = Double(file.length) / file.processingFormat.sampleRate
            let analyzer = SpeechAnalyzer(modules: [module])
            let terms = windowTerms ? speechWindowTerms(
                requested: language, actual: selected.identifier, supportsOnDevice: true, requiresOnDevice: true
            ) { FileHandle.standardInput.readData(ofLength: 129) } : []
            if !terms.isEmpty {
                let context = AnalysisContext()
                context.contextualStrings[.general] = terms
                try await analyzer.setContext(context)
            }
            writeStatus(recognitionStarted(localOnly: true, windowTerms: windowTerms, withTerms: !terms.isEmpty))
            let results = module.results
            try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
            var segments: [FileTranscript.FinalSegment] = []
            for try await result in results where result.isFinal {
                segments.append(try .init(result.text, range: result.range, alternatives: result.alternatives))
            }
            // Releasing the analyzer early closes the stream before delayed finals arrive.
            withExtendedLifetime(analyzer) {}
            let complete = try FileTranscript.joinFinals(segments, language: language, duration: duration)
            FileHandle.standardOutput.write(Data(complete.text.utf8))
            writeStatus(complete.completion(engine: "speech-transcriber"))
            exit(0)
        } catch {
            finish(.error)
        }
    }
}
#endif

// MARK: - Transcription

/// SFSpeechRecognizer を使用してローカルで音声ファイルを文字起こしする。
/// macOS 13+ ではオンデバイスモデルが利用可能で、ネットワーク不要。
/// それ以前のバージョンでは Apple のサーバーに音声が送信される。
@available(macOS 10.15, *)
func transcribeFile(filePath: String, language: String, localOnly: Bool, strictFileLocale: Bool, windowTerms: Bool) {
    let fileURL = URL(fileURLWithPath: filePath)

    guard FileManager.default.fileExists(atPath: filePath) else {
        writeStatus(["error": strictFileLocale ? "File not found" : "File not found: \(filePath)"])
        exit(1)
    }

    func unavailableLanguage() -> Never {
        writeStatus(["error": "On-device speech language unavailable", "reason": "language"])
        exit(1)
    }

    let locale = Locale(identifier: language)
    guard let recognizer = SFSpeechRecognizer(locale: locale) else {
        if strictFileLocale { unavailableLanguage() }
        writeStatus(["error": "Speech recognizer not available for language: \(language)"])
        exit(1)
    }

    if strictFileLocale {
        guard #available(macOS 13, *), recognizer.supportsOnDeviceRecognition,
              matchesFileLanguage(requested: language, actual: recognizer.locale.identifier)
        else { unavailableLanguage() }
    }

    guard recognizer.isAvailable else {
        writeStatus(["error": "Speech recognizer is not available. Check system settings."])
        exit(1)
    }

    // 権限チェック
    if localOnly {
        guard #available(macOS 13, *), recognizer.supportsOnDeviceRecognition else {
            writeStatus(["error": "On-device speech recognition unavailable"])
            exit(1)
        }
    }

    var authStatus = SFSpeechRecognizer.authorizationStatus()
    let access = fileSpeechAccess(authStatus, localOnly: localOnly, windowTerms: windowTerms)
    if access.request {
        let semaphore = DispatchSemaphore(value: 0)
        SFSpeechRecognizer.requestAuthorization { status in
            authStatus = status
            semaphore.signal()
        }
        semaphore.wait()
    }

    guard authStatus == .authorized else {
        let reason: String
        switch authStatus {
        case .denied:
            reason = "Speech recognition permission denied. Enable in System Settings > Privacy & Security > Speech Recognition."
        case .restricted:
            reason = "Speech recognition is restricted on this device."
        case .notDetermined:
            reason = "Speech recognition permission not determined."
        default:
            reason = "Speech recognition authorization failed."
        }
        writeStatus(["error": reason, "reason": "speech-permission"])
        exit(1)
    }

    let request = SFSpeechURLRecognitionRequest(url: fileURL)
    request.shouldReportPartialResults = false

    // macOS 13+ ではオンデバイス認識を強制し、プライバシーを保護
    if #available(macOS 13, *) {
        request.requiresOnDeviceRecognition = true
        request.addsPunctuation = true
        if access.useTerms {
            request.contextualStrings = speechWindowTerms(
                requested: language, actual: recognizer.locale.identifier,
                supportsOnDevice: recognizer.supportsOnDeviceRecognition,
                requiresOnDevice: request.requiresOnDeviceRecognition
            ) { FileHandle.standardInput.readData(ofLength: 129) }
        }
    }

    let onDevice = request.requiresOnDeviceRecognition
    if strictFileLocale && !onDevice { unavailableLanguage() }
    let withTerms = !request.contextualStrings.isEmpty
    writeStatus(recognitionStarted(localOnly: localOnly, windowTerms: windowTerms, withTerms: withTerms))

    let resultSemaphore = DispatchSemaphore(value: 0)

    // Keep Speech callbacks independent of the thread waiting for completion.
    let callbacks = OperationQueue()
    callbacks.name = "dev.crossrecorder.app.speech"
    callbacks.maxConcurrentOperationCount = 1
    recognizer.queue = callbacks
    let transcript = FileTranscript(language: language)
    let resultLock = NSLock()
    var remainingCallbacks = 512 // An app-generated file is at most 45 seconds.
    let task = recognizer.recognitionTask(with: request) { result, error in
        resultLock.lock()
        defer { resultLock.unlock() }
        guard !transcript.finished else { return }
        if let error = error {
            writeStatus(recognitionFailure(error as NSError, onDevice: onDevice, redact: withTerms || strictFileLocale))
            exit(1)
        }

        guard let result = result else { return }
        guard remainingCallbacks > 0 else {
            writeStatus(recognitionTaskFailure("Too many speech recognition callbacks", onDevice: onDevice))
            exit(1)
        }
        remainingCallbacks -= 1

        let best = result.bestTranscription
        let segments = best.segments
        let start = segments.first?.timestamp
        let end = segments.last.map { $0.timestamp + $0.duration }
        let words = segments.map {
            FileTranscript.Word(offset: $0.substringRange.location, start: $0.timestamp,
                                end: $0.timestamp + $0.duration, length: $0.substringRange.length)
        }
        guard let complete = transcript.receive(best.formattedString, start, end, final: result.isFinal, words: words)
        else { return }
        if let failure = complete.noSpeechFailure(onDevice: onDevice) {
            writeStatus(failure)
            exit(1)
        }
        FileHandle.standardOutput.write(Data(complete.text.utf8))
        writeStatus(complete.completion())
        resultSemaphore.signal()
    }

    // 完了を待つ（最大5分）
    let waitResult = withExtendedLifetime(task) {
        resultSemaphore.wait(timeout: .now() + 300)
    }
    if waitResult == .timedOut {
        resultLock.lock()
        let failure = transcript.timeout(onDevice: onDevice)
        resultLock.unlock()
        guard let failure = failure else { return }
        task.cancel()
        writeStatus(failure)
        exit(1)
    }
}

// MARK: - Main

@available(macOS 10.15, *)
func run() {
    let config = parseArgs()

    if config.strictFileLocale && (!config.localOnly || config.checkOnly || config.windowTerms) {
        writeStatus(["error": "Invalid local file request"])
        exit(1)
    }

    if config.checkOnly {
        // --check: Speech.framework の利用可否を確認して終了
        let semaphore = DispatchSemaphore(value: 0)

        SFSpeechRecognizer.requestAuthorization { status in
            switch status {
            case .authorized:
                // 指定言語のサポートも確認
                let recognizer = SFSpeechRecognizer(locale: Locale(identifier: config.language))
                if let recognizer = recognizer, recognizer.isAvailable {
                    writeStatus(["check": "ok"])
                } else {
                    writeStatus([
                        "check": "ok",
                        "warning": "Language '\(config.language)' may not be fully supported"
                    ])
                }
            case .denied:
                writeStatus([
                    "check": "error",
                    "reason": "Permission denied",
                    "hint": "System Settings > Privacy & Security > Speech Recognition"
                ])
            case .restricted:
                writeStatus(["check": "error", "reason": "Speech recognition is restricted"])
            case .notDetermined:
                writeStatus(["check": "error", "reason": "Permission not determined"])
            @unknown default:
                writeStatus(["check": "error", "reason": "Unknown authorization status"])
            }
            semaphore.signal()
        }

        semaphore.wait()
        exit(0)
    }

    // ファイルパスが必須
    guard !config.filePath.isEmpty else {
        writeStatus(["error": "Usage: transcribe-audio <wav-file-path> [--language ja-JP] [--check]"])
        exit(1)
    }

    transcribeFile(filePath: config.filePath, language: config.language, localOnly: config.localOnly,
                   strictFileLocale: config.strictFileLocale, windowTerms: config.windowTerms)
}

if #available(macOS 10.15, *) {
    let args = CommandLine.arguments.dropFirst()
    if args.contains(where: { $0.hasPrefix("--speech-transcriber") || $0.hasPrefix("--check-speech-transcriber") ||
                               $0.hasPrefix("--install-speech-transcriber") }) {
        guard let request = SpeechTranscriberRequest(Array(args)) else { exit(1) }
        #if os(macOS) && compiler(>=6.2)
        if #available(macOS 26.0, *) {
            Task.detached { await request.run() }
            dispatchMain()
        }
        #endif
        request.finish(.unsupported)
    }
    if args.contains("--request-speech-access") {
        // No audio file, recognizer, or input stream is needed for authorization.
        guard args.elementsEqual(["--request-speech-access"]),
              SFSpeechRecognizer.authorizationStatus() == .notDetermined else { exit(1) }
        DispatchQueue.global().asyncAfter(deadline: .now() + 23) { exit(1) }
        SFSpeechRecognizer.requestAuthorization { _ in
            print("requested")
            exit(0)
        }
        dispatchMain()
    }
    if args.contains("--permission-status") {
        guard args.elementsEqual(["--permission-status"]) else { exit(1) }
        printPermissionStatus()
        exit(0)
    }
    // Authorization may deliver its completion on the main queue as well.
    DispatchQueue.global(qos: .userInitiated).async {
        run()
        exit(0)
    }
    dispatchMain()
} else {
    writeStatus(["error": "macOS 10.15 or later is required for speech recognition"])
    exit(1)
}
#endif
