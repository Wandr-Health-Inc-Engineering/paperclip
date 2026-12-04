import Foundation

/// The pace of an answer's reveal while it streams (principle 6), after the web chat
/// (`paperclip/ui/src/lib/tethr-stream.ts`): trail the stream by 0.7 s, or a little more than the time
/// between bursts on a slow network (0.35 s once the turn is done),
/// never slower than 40 characters a second, show a live answer only up to its last whole word, and
/// close Markdown that is still open so a half-written answer draws the way it will look.
/// `StreamingAnswer` moves a cursor through the rendered text at this pace and `RevealRenderer` draws
/// up to it.
///
/// The phone counts in characters of the rendered text (what you see, without Markdown marks), since
/// that is what the reveal draws.
enum StreamPacer {
    /// Never reveal slower than this (characters a second), so the tail finishes.
    static let minCharsPerSecond: Double = 40
    /// While the answer is still streaming, trail it by about this much.
    static let streamLag: Double = 0.7
    /// Once the turn is done, catch up with what's left a little faster.
    static let finishLag: Double = 0.35
    /// How long one new word takes to fade in from its blur.
    static let wordFade: Double = 0.28
    /// The blur a new word starts from (points).
    static let wordBlur: Double = 6

    /// The most the reveal trails a slow stream, so the answer is never far behind.
    static let maxLag: Double = 2.5

    /// How far to trail a stream whose bursts arrive `gap` seconds apart: at least `streamLag`, and a
    /// little more than the gap, so the reveal is still moving when the next burst lands. On a slow
    /// network (bursts a second or more apart) a fixed 0.7 s caught up, stopped, then jumped.
    static func lag(forGap gap: Double) -> Double {
        min(max(streamLag, gap * 1.15), maxLag)
    }

    /// The gap between bursts, smoothed: one long pause (tethr using a tool) doesn't slow the rest.
    static func smoothedGap(previous: Double, latest: Double) -> Double {
        previous * 0.6 + min(max(latest, 0), 4) * 0.4
    }

    /// The reveal speed for a backlog of `backlog` characters.
    static func targetRate(backlog: Double, live: Bool, lag: Double = streamLag) -> Double {
        max(minCharsPerSecond, backlog / (live ? lag : finishLag))
    }

    /// How long revealing `backlog` characters takes at the pace for that backlog.
    static func duration(backlog: Double, live: Bool, lag: Double = streamLag) -> Double {
        guard backlog > 0 else { return 0 }
        return backlog / targetRate(backlog: backlog, live: live, lag: lag)
    }

    /// The last whitespace in `text` (0 if there is none): what a live answer can show.
    static func lastWordBoundary(_ text: [Character]) -> Int {
        var i = text.count - 1
        while i >= 0 {
            if text[i].isWhitespace { return i }
            i -= 1
        }
        return 0
    }

    /// Closes Markdown that's open at the end, so a half-written answer renders the way it will look:
    /// an open code fence, inline code or bold gets its closing mark (inline marks are checked in the
    /// last block only).
    static func closeOpenMarkdown(_ md: String) -> String {
        let fences = md.split(separator: "\n", omittingEmptySubsequences: false).filter { line in
            let trimmed = line.drop { $0 == " " }
            // Only ``` fences: the Markdown parser knows no other kind, and the two must agree.
            return line.count - trimmed.count <= 3 && trimmed.hasPrefix("```")
        }.count
        if fences % 2 == 1 { return md + "\n```" }
        let lastBlock: Substring = md.range(of: "\n\n", options: .backwards).map { md[$0.upperBound...] } ?? md[...]
        if lastBlock.filter({ $0 == "`" }).count % 2 == 1 { return md + "`" }
        if lastBlock.components(separatedBy: "**").count % 2 == 0 { return md + "**" }
        return md
    }
}
