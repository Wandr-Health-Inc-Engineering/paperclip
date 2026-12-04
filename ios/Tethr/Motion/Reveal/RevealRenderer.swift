import SwiftUI

/// How far an answer's reveal has got: characters of the whole rendered answer shown so far, and how
/// many characters fade in at once (the speed times the fade time). Animated by `StreamingAnswer`.
struct RevealProgress: Equatable {
    var cursor: Double
    var span: Double
    /// Words start blurred (off under Reduce Motion, and when a big backlog fades many at once).
    var blur: Double

}

/// Draws one piece of an answer's text up to the reveal: glyphs already passed are drawn plainly, the
/// next ones fade in from a small blur, the rest aren't drawn yet. Only drawing changes frame by frame;
/// the text's layout changes only when new text arrives (principle 6).
struct RevealRenderer: TextRenderer, Animatable {
    var progress: RevealProgress
    /// Where this piece starts in the whole answer (characters).
    var start: Int
    /// How many characters this piece has.
    var length: Int

    var animatableData: Double {
        get { progress.cursor }
        set { progress.cursor = newValue }
    }

    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        let local = progress.cursor - Double(start)
        guard local > 0 else { return }
        let span = max(progress.span, 1)
        // Settled: everything in this piece is past the fade.
        if local - span >= Double(length) {
            for line in layout { context.draw(line) }
            return
        }
        var index = 0
        for line in layout {
            // A line wholly past the fade is drawn in one go: a frame's work is the lines around the
            // reveal, however long the piece is.
            let count = line.reduce(0) { $0 + $1.count }
            if local - span >= Double(index + count) {
                context.draw(line)
                index += count
                continue
            }
            for run in line {
                for slice in run {
                    let t = (local - Double(index)) / span
                    if t >= 1 {
                        context.draw(slice)
                    } else if t > 0 {
                        var faded = context
                        faded.opacity = t
                        if progress.blur > 0 { faded.addFilter(.blur(radius: (1 - t) * progress.blur)) }
                        faded.draw(slice)
                    } else {
                        return
                    }
                    index += 1
                }
            }
        }
    }
}

extension Text {
    /// This text revealed from `start` (characters into the answer) as `progress` moves. Without a
    /// reveal it draws as usual.
    @ViewBuilder
    func reveal(_ progress: RevealProgress?, start: Int, length: Int) -> some View {
        if let progress {
            textRenderer(RevealRenderer(progress: progress, start: start, length: length))
        } else {
            self
        }
    }
}
