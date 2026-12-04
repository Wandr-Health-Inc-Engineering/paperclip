import SwiftUI

/// tethr's answer, revealed like speech (signature moment 3; principle 6). The text arrives from the
/// server in bursts, at most twice a second; each burst lays the answer out once, and the reveal then
/// moves through it frame by frame, trailing the stream by 0.7 s (more when bursts come further
/// apart, as on a phone network) and fading each new word in from a small blur. What has been read never moves again. A word still arriving waits until it's whole.
///
/// An answer already finished when it first shows (a chat opened later, a row scrolled back) is drawn
/// whole and still. Under Reduce Motion each burst fades in whole over 0.20 s.
struct StreamingAnswer: View {
    /// The answer so far.
    var text: String
    /// The turn is still running (more may come).
    var live: Bool
    var compact = false
    /// Told once when everything there is has been shown and the turn is over: cards may come now.
    var onCaughtUp: () -> Void = {}

    @Environment(\.motionMode) private var mode
    @State private var progress: RevealProgress
    @State private var caughtUp: Bool
    /// The turn is over (kept as state, so a reveal that ends later reads the current value).
    @State private var ended: Bool
    /// Which reveal is the latest; only its end may say the answer is caught up.
    @State private var generation = 0
    /// A reveal is still moving toward its target.
    @State private var revealing = false
    /// When the last burst arrived, and the (smoothed) time between bursts: the reveal trails by a
    /// little more than that, so it never stops between bursts on a slow network.
    @State private var lastBurst: Date?
    @State private var gap = StreamPacer.streamLag

    init(text: String, live: Bool, compact: Bool = false, onCaughtUp: @escaping () -> Void = {}) {
        self.text = text
        self.live = live
        self.compact = compact
        self.onCaughtUp = onCaughtUp
        // What's already there when the answer first shows is drawn at once.
        let shown = Self.limit(StreamPacer.closeOpenMarkdown(text), live: live)
        _progress = State(initialValue: RevealProgress(cursor: Double(shown), span: 1, blur: 0))
        _caughtUp = State(initialValue: !live)
        _ended = State(initialValue: !live)
    }

    private var drawn: String { live ? StreamPacer.closeOpenMarkdown(text) : text }

    var body: some View {
        // Once everything is shown the answer is plain text again (no renderer to run or to read).
        MarkdownView(text: drawn, compact: compact, reveal: caughtUp ? nil : progress)
            .onChange(of: text) { _, _ in
                let now = Date()
                if let lastBurst { gap = StreamPacer.smoothedGap(previous: gap, latest: now.timeIntervalSince(lastBurst)) }
                lastBurst = now
                advance()
            }
            .onChange(of: live) { _, now in
                ended = !now
                advance()
            }
            .onAppear { if caughtUp { onCaughtUp() } }
    }

    /// How far the reveal may go: up to the last whole word while the turn runs, everything after.
    private static func limit(_ text: String, live: Bool) -> Int {
        let layout = MarkdownLayout.of(text)
        return live ? StreamPacer.lastWordBoundary(layout.plain) : layout.total
    }

    private func advance() {
        let target = Double(Self.limit(drawn, live: live))
        guard target > progress.cursor else {
            // Nothing new to show (or the text was replaced): settle where it is. If a reveal is still
            // moving, its end says when the words are all there; cards wait for that.
            if target < progress.cursor { progress.cursor = target }
            if !revealing { finish() }
            return
        }
        let backlog = target - progress.cursor
        generation += 1
        let mine = generation
        revealing = true
        let animation: Animation?
        let lasts: Double
        switch mode {
        case .full:
            let duration = StreamPacer.duration(backlog: backlog, live: live, lag: StreamPacer.lag(forGap: gap))
            let rate = backlog / max(duration, 0.001)
            // A big backlog fades many words at once; blur only a handful (it costs a layer each).
            let span = min(max(rate * StreamPacer.wordFade, 4), 160)
            progress.span = span
            progress.blur = span <= 60 ? StreamPacer.wordBlur : 0
            animation = .linear(duration: duration)
            lasts = duration
        case .calm:
            // The whole burst fades in together.
            progress.span = backlog
            progress.blur = 0
            animation = Motion.fade.animation(.calm)
            lasts = Motion.fade.settles(.calm)
        }
        // If SwiftUI never reports the end (the row left the screen mid-reveal), the deadline does,
        // so the cards under the answer always come.
        animate(animation, lasting: lasts) {
            progress.cursor = target
        } completion: {
            guard mine == generation else { return }
            revealing = false
            finish()
        }
    }

    /// Everything there is has been shown and the turn is over: cards may come now.
    private func finish() {
        guard ended, !caughtUp else { return }
        caughtUp = true
        onCaughtUp()
    }
}
