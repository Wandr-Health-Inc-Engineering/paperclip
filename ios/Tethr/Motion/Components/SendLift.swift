import SwiftUI

/// Signature moment 2, send to think: when you send, your words lift out of the message box and land
/// as your bubble in the chat, one object (references 10, 15, 27; principle 2). While they travel, the
/// box shows nothing (no placeholder over them) and the bubble is hidden; when they land, the bubble
/// is there in the same place.
///
/// Only in full motion, only for a message that goes straight into the chat (not one that waits in the
/// queue behind a running turn, not one that opens a side chat), and only for text. A send that fails
/// puts the words back in the box where they were; a bubble that doesn't show within a few seconds (a
/// slow server) lets them go, and the bubble arrives the usual way.
@MainActor
@Observable
final class SendLift {
    enum Stage { case idle, lifted, flying }

    private(set) var stage: Stage = .idle
    /// The words, as sent (trimmed).
    private(set) var text = ""
    /// Where the words sat in the box, and where the bubble is, on screen.
    private(set) var source: CGRect = .zero
    private(set) var target: CGRect = .zero
    /// 0 in the box, 1 in the bubble.
    private(set) var progress: Double = 0
    /// The run the bubble belongs to, once the server has the message.
    private(set) var runId: String?
    /// The text field's frame, kept up to date by the box (not observed: it changes as you type).
    @ObservationIgnored var fieldFrame: CGRect = .zero
    @ObservationIgnored private var giveUp: Task<Void, Never>?

    var isActive: Bool { stage != .idle }

    /// The bubble for `id` is hidden while the words travel to it.
    func hides(_ id: String) -> Bool { isActive && runId == id }

    /// The box hides its own copy of `draft` while the lifted words stand in for it.
    func hidesDraft(_ draft: String) -> Bool {
        isActive && draft.trimmingCharacters(in: .whitespacesAndNewlines) == text
    }

    /// Send was tapped: the words lift. Returns whether they did (calm motion, no text field yet, a
    /// lift already under way: they don't, and the send goes on as before).
    @discardableResult
    func lift(_ words: String, _ mode: MotionMode) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard mode == .full, stage == .idle, !words.isEmpty, !fieldFrame.isEmpty else { return false }
        text = words
        source = fieldFrame
        target = .zero
        progress = 0
        runId = nil
        stage = .lifted
        giveUp?.cancel()
        giveUp = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4)) // timer: no bubble after 4 s, let the words go
            guard !Task.isCancelled else { return }
            self?.release()
        }
        return true
    }

    /// The server has the message: its bubble may now claim the words.
    func sent(runId: String) {
        guard stage == .lifted else { return }
        self.runId = runId
    }

    /// The bubble for `id` is laid out (or moved, as the chat scrolls to it): the words travel there.
    func bubble(_ id: String, at frame: CGRect, _ mode: MotionMode) {
        guard id == runId, !frame.isEmpty else { return }
        switch stage {
        case .lifted:
            target = frame
            stage = .flying
            withMotion(Motion.morph, mode) { progress = 1 } completion: { [weak self] in self?.land() }
        case .flying:
            target = frame
        case .idle:
            break
        }
    }

    /// The send failed, or nothing came: the words are let go (the box shows its draft again, or the
    /// bubble arrives the usual way).
    func release() {
        guard isActive else { return }
        giveUp?.cancel()
        stage = .idle
        runId = nil
        progress = 0
    }

    private func land() {
        guard stage == .flying else { return }
        release()
    }
}

/// The travelling words, drawn over the chat. Lifted, they look exactly like the text in the box;
/// flying, they gain the bubble's card and move to its place.
struct SendLiftLayer: View {
    var lift: SendLift

    var body: some View {
        GeometryReader { proxy in
            LiftFrame(
                progress: lift.progress,
                text: lift.text,
                source: lift.source,
                target: lift.stage == .flying ? lift.target : nil,
                origin: proxy.frame(in: .global).origin
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// One frame of the lift, worked out from `progress` every frame (Animatable), so the hand-over can
/// run on its own clock inside the flight.
private struct LiftFrame: View, Animatable {
    var progress: Double
    var text: String
    var source: CGRect
    var target: CGRect?
    var origin: CGPoint

    var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    var body: some View {
        let p = CGFloat(progress)
        // Both copies share one path for the text's first letter: from where it sat in the box to where
        // it sits in the bubble. The box's copy (wrapped as the box wrapped it) hands over to the
        // bubble's (wrapped as the bubble wraps it) in the first third, so a line that rewraps never
        // jumps; the bubble's card fills in over the whole flight.
        let inset = CGPoint(x: PersonBubble.inset.width, y: PersonBubble.inset.height)
        let end = target.map { CGPoint(x: $0.minX + inset.x, y: $0.minY + inset.y) } ?? source.origin
        let at = CGPoint(x: source.minX + (end.x - source.minX) * p - origin.x, y: source.minY + (end.y - source.minY) * p - origin.y)
        let handover = min(1, p * 3)
        ZStack(alignment: .topLeading) {
            Text(text)
                .font(Typo.body)
                .foregroundStyle(Ink.text)
                .frame(width: source.width, alignment: .topLeading)
                .fixedSize(horizontal: false, vertical: true)
                .offset(x: at.x, y: at.y)
                .opacity(1 - handover)
            if let target {
                PersonBubble.Card(text: text, surface: p)
                    .frame(width: target.width, height: target.height, alignment: .topLeading)
                    .offset(x: at.x - inset.x, y: at.y - inset.y)
                    .opacity(handover)
            }
        }
    }
}
