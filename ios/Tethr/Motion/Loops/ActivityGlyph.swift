import SwiftUI
import UIKit

/// What tethr is doing right now, as a small monochrome loop with its word beside it (references 03,
/// 04). The word always says it too: under Reduce Motion the glyph stands still on a frame that
/// still reads as its activity.
enum Activity: String, CaseIterable, Equatable {
    case thinking, reading, searching, writing, connection, waiting

    /// The word beside the glyph.
    var words: String {
        switch self {
        case .thinking: "Thinking"
        case .reading: "Reading"
        case .searching: "Searching"
        case .writing: "Writing"
        case .connection: "Using a connection"
        case .waiting: "Waiting on you"
        }
    }
}

struct ActivityGlyph: View {
    var activity: Activity
    var size: CGFloat = 16

    var body: some View {
        Group {
            if activity == .thinking {
                Orbit(size: size)
            } else {
                LoopHost(make: { ActivityLoopView(activity: activity) }, update: { $0.activity = activity })
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

final class ActivityLoopView: LoopView {
    var activity: Activity {
        didSet { if oldValue != activity { setNeedsRebuild() } }
    }

    init(activity: Activity) {
        self.activity = activity
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func build(in rect: CGRect) {
        let s = min(rect.width, rect.height)
        switch activity {
        case .thinking: break // drawn by Orbit
        case .reading: reading(s, rect)
        case .searching: searching(s, rect)
        case .writing: writing(s, rect)
        case .connection: connection(s, rect)
        case .waiting: waiting(s, rect)
        }
    }

    private func line(from a: CGPoint, to b: CGPoint, width: CGFloat, alpha: CGFloat) -> CAShapeLayer {
        let l = CAShapeLayer()
        let p = CGMutablePath()
        p.move(to: a)
        p.addLine(to: b)
        l.path = p
        l.lineWidth = width
        l.lineCap = .round
        l.strokeColor = ink(Ink.Spec.text, alpha: alpha)
        l.fillColor = nil
        return l
    }

    private func dot(_ d: CGFloat, at p: CGPoint, alpha: CGFloat) -> CALayer {
        let l = CALayer()
        l.bounds = CGRect(x: 0, y: 0, width: d, height: d)
        l.cornerRadius = d / 2
        l.position = p
        l.backgroundColor = ink(Ink.Spec.text, alpha: alpha)
        return l
    }

    /// Three lines of text; a bright bar scans them in turn.
    private func reading(_ s: CGFloat, _ rect: CGRect) {
        let w = s * 0.12
        let ys = [0.3, 0.5, 0.7].map { rect.minY + s * $0 }
        let x0 = rect.minX + s * 0.15, x1 = rect.minX + s * 0.85
        for y in ys { layer.addSublayer(line(from: CGPoint(x: x0, y: y), to: CGPoint(x: x1, y: y), width: w, alpha: 0.22)) }
        let bar = line(from: CGPoint(x: 0, y: 0), to: CGPoint(x: s * 0.22, y: 0), width: w, alpha: 0.9)
        bar.position = CGPoint(x: x0, y: ys[0])
        layer.addSublayer(bar)
        guard !calm else { return }
        let scan = CAKeyframeAnimation(keyPath: "position")
        var points: [CGPoint] = []
        for y in ys { points += [CGPoint(x: x0, y: y), CGPoint(x: x1 - s * 0.22, y: y)] }
        points.append(points[points.count - 1])
        scan.values = points.map { NSValue(cgPoint: $0) }
        // Across a line, a quick jump to the next, and a short rest at the end.
        scan.keyTimes = [0, 0.3, 0.33, 0.63, 0.66, 0.96, 1].map { NSNumber(value: $0) }
        scan.calculationMode = .linear
        bar.add(loop(scan, period: Motion.pulsePeriod), forKey: "scan")
    }

    /// A lens moving in a small circle.
    private func searching(_ s: CGFloat, _ rect: CGRect) {
        let lens = CAShapeLayer()
        let r = s * 0.2
        let shape = CGMutablePath()
        shape.addEllipse(in: CGRect(x: -r, y: -r, width: r * 2, height: r * 2))
        shape.move(to: CGPoint(x: r * 0.72, y: r * 0.72))
        shape.addLine(to: CGPoint(x: r * 1.55, y: r * 1.55))
        lens.path = shape
        lens.lineWidth = max(1, s * 0.09)
        lens.lineCap = .round
        lens.fillColor = nil
        lens.strokeColor = ink(Ink.Spec.text, alpha: 0.9)
        let c = CGPoint(x: rect.midX - s * 0.06, y: rect.midY - s * 0.06)
        lens.position = c
        layer.addSublayer(lens)
        guard !calm else { return }
        let path = CGMutablePath()
        path.addEllipse(in: CGRect(x: c.x - s * 0.12, y: c.y - s * 0.12, width: s * 0.24, height: s * 0.24))
        let wander = CAKeyframeAnimation(keyPath: "position")
        wander.path = path
        wander.calculationMode = .paced
        lens.add(loop(wander, period: Motion.orbitPeriod), forKey: "wander")
    }

    /// Three lines writing themselves in turn, then starting over.
    private func writing(_ s: CGFloat, _ rect: CGRect) {
        let w = s * 0.12
        let x0 = rect.minX + s * 0.15
        let rows: [(y: CGFloat, length: CGFloat)] = [(0.3, 0.7), (0.5, 0.6), (0.7, 0.38)]
        for (i, row) in rows.enumerated() {
            let l = line(from: CGPoint(x: x0, y: rect.minY + s * row.y), to: CGPoint(x: x0 + s * row.length, y: rect.minY + s * row.y), width: w, alpha: 0.9)
            layer.addSublayer(l)
            guard !calm else { continue }
            let draw = CAKeyframeAnimation(keyPath: "strokeEnd")
            let start = Double(i) * 0.25
            draw.values = [0, 0, 1, 1, 0]
            draw.keyTimes = [0, start, start + 0.25, 0.9, 1].map { NSNumber(value: $0) }
            l.add(loop(draw, period: Motion.pulsePeriod), forKey: "write")
        }
    }

    /// Two ends of a line; a dot travels from one to the other.
    private func connection(_ s: CGFloat, _ rect: CGRect) {
        let y = rect.midY
        let a = CGPoint(x: rect.minX + s * 0.15, y: y), b = CGPoint(x: rect.maxX - s * 0.15, y: y)
        layer.addSublayer(line(from: a, to: b, width: max(0.6, s * 0.05), alpha: 0.22))
        layer.addSublayer(dot(s * 0.18, at: a, alpha: 0.5))
        layer.addSublayer(dot(s * 0.18, at: b, alpha: 0.5))
        let runner = dot(s * 0.2, at: CGPoint(x: rect.midX, y: y), alpha: 0.95)
        layer.addSublayer(runner)
        guard !calm else { return }
        let run = CABasicAnimation(keyPath: "position.x")
        run.fromValue = a.x
        run.toValue = b.x
        run.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        runner.add(loop(run, period: Motion.orbitPeriod), forKey: "run")
    }

    /// One dot, breathing: the work is waiting.
    private func waiting(_ s: CGFloat, _ rect: CGRect) {
        let d = dot(s * 0.34, at: CGPoint(x: rect.midX, y: rect.midY), alpha: 0.9)
        layer.addSublayer(d)
        guard !calm else { return }
        let breathe = CABasicAnimation(keyPath: "transform.scale")
        breathe.fromValue = 0.8
        breathe.toValue = 1.1
        breathe.autoreverses = true
        breathe.duration = Motion.pulsePeriod / 2
        breathe.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        d.add(loop(breathe, period: Motion.pulsePeriod), forKey: "breathe")
    }
}
