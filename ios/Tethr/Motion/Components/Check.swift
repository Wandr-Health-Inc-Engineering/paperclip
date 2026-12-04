import SwiftUI

/// A check drawn in a ring: the ring closes (0.28 s), then the tick draws (0.18 s) and lands with the
/// one bouncy spring (principle 4). It plays when `done` turns true, never on appear: a row scrolled
/// back into view, or a card loaded already decided, shows it drawn and still.
struct CheckDraw: View {
    var done: Bool
    var size: CGFloat = 18
    var ink: ColorSpec = Ink.Spec.text
    var showsRing = true
    /// The ring's colour; nil = a faint ink ring.
    var ring: ColorSpec? = nil
    /// Told once the check has landed after `done` turned true (not when it shows drawn from the start).
    var onDrawn: () -> Void = {}

    @Environment(\.motionMode) private var mode
    @State private var ringEnd: CGFloat
    @State private var tickEnd: CGFloat
    @State private var landing: CGFloat = 1

    init(done: Bool, size: CGFloat = 18, ink: ColorSpec = Ink.Spec.text, showsRing: Bool = true, ring: ColorSpec? = nil, onDrawn: @escaping () -> Void = {}) {
        self.done = done
        self.size = size
        self.ink = ink
        self.showsRing = showsRing
        self.ring = ring
        self.onDrawn = onDrawn
        _ringEnd = State(initialValue: done ? 1 : 0)
        _tickEnd = State(initialValue: done ? 1 : 0)
    }

    var body: some View {
        ZStack {
            if showsRing {
                Circle()
                    .trim(from: 0, to: ringEnd)
                    .stroke((ring ?? ink.at(alpha: Ink.Spec.ringAlpha)).color, lineWidth: 1)
                    .rotationEffect(.degrees(-90))
            }
            CheckShape()
                .trim(from: 0, to: tickEnd)
                .stroke(ink.color, style: StrokeStyle(lineWidth: max(1.2, size * 0.09), lineCap: .round, lineJoin: .round))
                .frame(width: size * 0.48, height: size * 0.48)
                .scaleEffect(landing)
        }
        .frame(width: size, height: size)
        .onChange(of: done) { _, now in play(now) }
        .accessibilityHidden(true)
    }

    private func play(_ now: Bool) {
        guard now else {
            withMotion(Motion.fadeFast, mode) { ringEnd = 0; tickEnd = 0 }
            return
        }
        guard mode == .full else {
            withMotion(Motion.fade, mode, { ringEnd = 1; tickEnd = 1 }, completion: onDrawn)
            return
        }
        let drawTick = {
            landing = 0.82
            withMotion(Motion.drawShort, mode) { tickEnd = 1 }
            withMotion(Motion.tick, mode, { landing = 1 }, completion: onDrawn)
        }
        if showsRing {
            withMotion(Motion.draw, mode, { ringEnd = 1 }, completion: drawTick)
        } else {
            ringEnd = 1
            drawTick()
        }
    }
}

/// The tick inside a check.
struct CheckShape: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY + rect.height * 0.55))
        p.addLine(to: CGPoint(x: rect.minX + rect.width * 0.38, y: rect.maxY - rect.height * 0.08))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + rect.height * 0.12))
        return p
    }
}

/// Progress you can count (references 08, 24): a ring that fills one step at a time and, when it
/// closes, hands over to a drawn check.
struct ProgressRing: View {
    /// 0 to 1.
    var progress: Double
    var size: CGFloat = 18
    @Environment(\.motionMode) private var mode

    private var clamped: Double { min(max(progress, 0), 1) }

    var body: some View {
        ZStack {
            Circle().stroke(Ink.rimStrong, lineWidth: 1.5)
            Circle()
                .trim(from: 0, to: clamped)
                .stroke(Ink.text, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                .rotationEffect(.degrees(-90))
            CheckDraw(done: clamped >= 1, size: size, showsRing: false)
        }
        .frame(width: size, height: size)
        .motion(Motion.move, value: clamped)
        .accessibilityElement()
        .accessibilityLabel("Progress")
        .accessibilityValue("\(Int((clamped * 100).rounded())) percent")
    }
}
