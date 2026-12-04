import SwiftUI
import UIKit

/// tethr's mark: two soft spiral arms around a bright core, three motes on faint tilted orbits. It
/// turns while tethr works and sits still otherwise. Monochrome, like the web's Nebula.tsx.
///
/// The still mark is drawn once with SwiftUI. The turning mark runs on Core Animation: its arms and
/// its glow are rendered once from the same drawing code (so it looks exactly the same) and then only
/// rotated and scaled; the motes travel their orbits. Under Reduce Motion it is always still.
struct Nebula: View {
    var size: CGFloat = 28
    var animating = true
    /// B17: the nebula draws in `primary`, the orbit in `text` (waiting on Mark).
    var ink: ColorSpec = Ink.Spec.primary
    @Environment(\.motionMode) private var mode

    var body: some View {
        Group {
            if animating && mode == .full {
                LoopHost(make: { NebulaLoopView(ink: ink) }, update: { $0.ink = ink })
            } else {
                NebulaCanvas(t: NebulaShape.stillTime, color: ink.color)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The mark's geometry and speeds (its own character, not app motion).
enum NebulaShape {
    /// Arms turn at this many radians a second.
    static let spin = 0.9
    /// The core breathes at this many radians a second: 0.85 +/- 0.15 of its size.
    static let breathe = 2.4
    /// The moment the still mark shows.
    static let stillTime = 1.3

    struct Mote {
        let tilt, rx, ry, speed, phase, dot: Double
    }

    static let motes: [Mote] = [
        Mote(tilt: 0.5, rx: 0.44, ry: 0.2, speed: 1.1, phase: 0.0, dot: 0.07),
        Mote(tilt: -0.9, rx: 0.4, ry: 0.17, speed: 0.8, phase: 2.1, dot: 0.055),
        Mote(tilt: 2.1, rx: 0.47, ry: 0.13, speed: 1.4, phase: 4.0, dot: 0.045),
    ]

    /// Where a mote is at angle `a`, around centre `c`, in a box `w` wide.
    static func point(_ m: Mote, angle a: Double, w: Double, c: CGPoint) -> CGPoint {
        let p = CGPoint(x: w * m.rx * cos(a), y: w * m.ry * sin(a)).applying(CGAffineTransform(rotationAngle: m.tilt))
        return CGPoint(x: c.x + p.x, y: c.y + p.y)
    }

    static func orbitPath(_ m: Mote, w: Double, c: CGPoint) -> CGPath {
        let rx = w * m.rx, ry = w * m.ry
        var t = CGAffineTransform(translationX: c.x, y: c.y).rotated(by: m.tilt)
        return CGPath(ellipseIn: CGRect(x: -rx, y: -ry, width: rx * 2, height: ry * 2), transform: &t)
    }
}

/// The mark drawn at one moment `t`. `parts` lets the turning mark render its pieces separately.
struct NebulaCanvas: View {
    enum Part { case arms, glow, dot, orbits, motes }

    var t: Double
    var color: Color
    var parts: Set<Part> = [.arms, .glow, .dot, .orbits, .motes]

    var body: some View {
        Canvas { ctx, size in
            let w = min(size.width, size.height)
            let c = CGPoint(x: size.width / 2, y: size.height / 2)

            if parts.contains(.arms) {
                // Two arms: soft arcs turning around the core.
                var arms = ctx
                arms.addFilter(.blur(radius: w * 0.07))
                for k in 0..<2 {
                    let base = t * NebulaShape.spin + Double(k) * .pi
                    var arm = Path()
                    arm.addArc(center: c, radius: w * 0.25, startAngle: .radians(base), endAngle: .radians(base + 2.2), clockwise: false)
                    arms.stroke(arm, with: .color(color.opacity(0.55)), style: StrokeStyle(lineWidth: w * 0.16, lineCap: .round))
                }
            }

            if parts.contains(.glow) {
                // The core: a glow that breathes.
                let coreR = w * 0.16 * (0.85 + 0.15 * sin(t * NebulaShape.breathe))
                ctx.fill(
                    Path(ellipseIn: CGRect(x: c.x - coreR * 2, y: c.y - coreR * 2, width: coreR * 4, height: coreR * 4)),
                    with: .radialGradient(Gradient(colors: [color.opacity(0.9), color.opacity(0.25), color.opacity(0)]), center: c, startRadius: 0, endRadius: coreR * 2)
                )
            }
            if parts.contains(.dot) {
                ctx.fill(Path(ellipseIn: CGRect(x: c.x - w * 0.05, y: c.y - w * 0.05, width: w * 0.1, height: w * 0.1)), with: .color(color))
            }

            // Three motes on tilted orbits.
            for m in NebulaShape.motes {
                if parts.contains(.orbits) {
                    ctx.stroke(Path(NebulaShape.orbitPath(m, w: w, c: c)), with: .color(color.opacity(0.12)), lineWidth: max(0.5, w * 0.008))
                }
                if parts.contains(.motes) {
                    let p = NebulaShape.point(m, angle: t * m.speed + m.phase, w: w, c: c)
                    let d = w * m.dot
                    ctx.fill(Path(ellipseIn: CGRect(x: p.x - d / 2, y: p.y - d / 2, width: d, height: d)), with: .color(color.opacity(0.9)))
                }
            }
        }
    }
}

/// The turning mark on Core Animation.
final class NebulaLoopView: LoopView {
    var ink: ColorSpec {
        didSet { if oldValue != ink { setNeedsRebuild() } }
    }

    init(ink: ColorSpec) {
        self.ink = ink
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func build(in rect: CGRect) {
        let w = min(rect.width, rect.height)
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let color = Color(cgColor: ink(ink))

        // Arms, rendered once at angle 0, then turned.
        let arms = imageLayer(NebulaCanvas(t: 0, color: color, parts: [.arms]), rect: rect)
        layer.addSublayer(arms)
        // The glow, rendered at its fullest, then breathing between 0.7 and 1.0 of that.
        let glow = imageLayer(NebulaCanvas(t: .pi / 2 / NebulaShape.breathe, color: color, parts: [.glow]), rect: rect)
        layer.addSublayer(glow)
        // The bright centre and the faint orbits don't move.
        layer.addSublayer(imageLayer(NebulaCanvas(t: 0, color: color, parts: [.dot, .orbits]), rect: rect))

        var motes: [CALayer] = []
        for m in NebulaShape.motes {
            let d = w * m.dot
            let dot = CALayer()
            dot.bounds = CGRect(x: 0, y: 0, width: d, height: d)
            dot.cornerRadius = d / 2
            dot.backgroundColor = ink(ink, alpha: 0.9)
            dot.position = NebulaShape.point(m, angle: NebulaShape.stillTime * m.speed + m.phase, w: w, c: c)
            layer.addSublayer(dot)
            motes.append(dot)
        }

        guard !calm else { return }

        let turn = CABasicAnimation(keyPath: "transform.rotation.z")
        turn.fromValue = 0
        turn.toValue = Double.pi * 2
        arms.add(loop(turn, period: 2 * .pi / NebulaShape.spin, aligned: false), forKey: "turn")

        let breathe = CABasicAnimation(keyPath: "transform.scale")
        breathe.fromValue = 0.7
        breathe.toValue = 1.0
        breathe.autoreverses = true
        breathe.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        breathe.duration = .pi / NebulaShape.breathe
        glow.add(loop(breathe, period: 2 * .pi / NebulaShape.breathe, aligned: false), forKey: "breathe")

        for (m, dot) in zip(NebulaShape.motes, motes) {
            // The canvas moves a mote by angle, not by distance: sample the angle evenly.
            let steps = 48
            let travel = CAKeyframeAnimation(keyPath: "position")
            travel.values = (0...steps).map { i in
                NSValue(cgPoint: NebulaShape.point(m, angle: m.phase + 2 * .pi * Double(i) / Double(steps), w: w, c: c))
            }
            travel.calculationMode = .linear
            let period = 2 * .pi / m.speed
            travel.duration = period
            dot.add(loop(travel, period: period, aligned: false), forKey: "travel")
        }
    }

    private func imageLayer<V: View>(_ view: V, rect: CGRect) -> CALayer {
        let renderer = ImageRenderer(content: view.frame(width: rect.width, height: rect.height))
        renderer.scale = traitCollection.displayScale
        let l = CALayer()
        l.frame = rect
        l.contents = renderer.cgImage
        l.contentsScale = traitCollection.displayScale
        return l
    }
}

/// The working loop beside a running turn: a body circling a centre on a hairline tether with a
/// fading trail (web: Orbit.tsx). The whole figure turns as one, so Core Animation only rotates it.
struct Orbit: View {
    var size: CGFloat = 16
    /// The ink it draws in (onPrimary inside a filled button).
    var ink: ColorSpec = Ink.Spec.text

    var body: some View {
        LoopHost(make: { OrbitLoopView(ink: ink) }, update: { $0.ink = ink })
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

final class OrbitLoopView: LoopView {
    var ink: ColorSpec {
        didSet { if oldValue != ink { setNeedsRebuild() } }
    }

    init(ink: ColorSpec) {
        self.ink = ink
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func build(in rect: CGRect) {
        let s = min(rect.width, rect.height)
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let r = s * 0.36

        let figure = CALayer()
        figure.frame = rect
        // The trail: eight dots behind the body, smaller and fainter.
        for i in 0..<8 {
            let back = -CGFloat(i) * 0.22
            let d = max(1, s * 0.2 * (1 - CGFloat(i) / 8))
            let dot = CALayer()
            dot.bounds = CGRect(x: 0, y: 0, width: d, height: d)
            dot.cornerRadius = d / 2
            dot.position = CGPoint(x: c.x + r * cos(back), y: c.y + r * sin(back))
            dot.backgroundColor = ink(ink, alpha: 0.9 - Double(i) * 0.11)
            figure.addSublayer(dot)
        }
        let tether = CAShapeLayer()
        let line = CGMutablePath()
        line.move(to: c)
        line.addLine(to: CGPoint(x: c.x + r, y: c.y))
        tether.path = line
        tether.strokeColor = ink(ink, alpha: 0.35)
        tether.lineWidth = 0.6
        figure.addSublayer(tether)
        layer.addSublayer(figure)

        let centre = CALayer()
        centre.bounds = CGRect(x: 0, y: 0, width: 2.4, height: 2.4)
        centre.cornerRadius = 1.2
        centre.position = c
        centre.backgroundColor = ink(ink, alpha: 0.6)
        layer.addSublayer(centre)

        guard !calm else { return }
        let turn = CABasicAnimation(keyPath: "transform.rotation.z")
        turn.fromValue = 0
        turn.toValue = Double.pi * 2
        figure.add(loop(turn, period: Motion.orbitPeriod), forKey: "turn")
    }
}
