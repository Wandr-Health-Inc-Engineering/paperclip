import SwiftUI
import UIKit

/// A 6 pt status dot, one colour per meaning; `paused` and `changes` are hollow rings. A `live` dot
/// sends out a pulse ring. Every live dot pulses in step (they share the clock), on Core Animation,
/// and only while on screen. Under Reduce Motion the dot stands still.
struct StatusDot: View {
    var tone: Tone
    var size: CGFloat = 6
    @Environment(\.motionMode) private var mode

    var body: some View {
        ZStack {
            if tone == .paused || tone == .changes {
                Circle().strokeBorder(tone.color, lineWidth: 1.2)
            } else {
                Circle().fill(tone.color)
            }
            if tone == .live && mode == .full {
                LoopHost(make: { PulseLoopView(spec: tone.spec) }, update: { $0.spec = tone.spec })
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

final class PulseLoopView: LoopView {
    var spec: ColorSpec {
        didSet { if oldValue != spec { setNeedsRebuild() } }
    }

    init(spec: ColorSpec) {
        self.spec = spec
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func build(in rect: CGRect) {
        guard !calm else { return }
        let ring = CAShapeLayer()
        ring.frame = rect
        ring.path = CGPath(ellipseIn: rect.insetBy(dx: 0.5, dy: 0.5), transform: nil)
        ring.lineWidth = 1
        ring.fillColor = nil
        ring.strokeColor = ink(spec, alpha: Ink.Spec.ringAlpha)
        ring.opacity = 0
        layer.addSublayer(ring)

        let grow = CABasicAnimation(keyPath: "transform.scale")
        grow.fromValue = 1
        grow.toValue = 2.4
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.8
        fade.toValue = 0
        let pulse = CAAnimationGroup()
        pulse.animations = [grow, fade]
        pulse.timingFunction = CAMediaTimingFunction(name: .easeOut)
        ring.add(loop(pulse, period: Motion.pulsePeriod), forKey: "pulse")
    }
}

/// Bars standing in for content that is still loading: they breathe softly until the real rows take
/// over (with `.swap`). Under Reduce Motion they stand still.
struct Placeholder: View {
    /// Each bar's width as a share of the row.
    var bars: [CGFloat] = [0.9, 0.7, 0.8, 0.5]
    var barHeight: CGFloat = 10

    var body: some View {
        LoopHost(make: { PlaceholderLoopView(bars: bars, barHeight: barHeight) })
            .frame(height: CGFloat(bars.count) * (barHeight + 10))
            .accessibilityElement()
            .accessibilityLabel("Loading")
    }
}

final class PlaceholderLoopView: LoopView {
    let bars: [CGFloat]
    let barHeight: CGFloat

    init(bars: [CGFloat], barHeight: CGFloat) {
        self.bars = bars
        self.barHeight = barHeight
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func build(in rect: CGRect) {
        let group = CALayer()
        group.frame = rect
        for (i, share) in bars.enumerated() {
            let bar = CALayer()
            bar.frame = CGRect(x: 0, y: CGFloat(i) * (barHeight + 10) + 5, width: rect.width * share, height: barHeight)
            bar.cornerRadius = barHeight / 2
            bar.cornerCurve = .continuous
            bar.backgroundColor = ink(Ink.Spec.inset)
            group.addSublayer(bar)
        }
        group.opacity = 0.8
        layer.addSublayer(group)
        guard !calm else { return }
        let breathe = CABasicAnimation(keyPath: "opacity")
        breathe.fromValue = 0.8
        breathe.toValue = 0.5
        breathe.autoreverses = true
        breathe.duration = Motion.pulsePeriod / 2
        breathe.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        group.add(loop(breathe, period: Motion.pulsePeriod), forKey: "breathe")
    }
}
