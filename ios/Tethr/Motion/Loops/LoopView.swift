import SwiftUI
import UIKit

// Loops run on Core Animation (docs/design/MOTION_PLAN.md, 4.1): the render server plays them, so a
// busy main thread (parsing an answer) can't make them stutter, and they cost nothing per frame here.
// They ask for 60 Hz (battery); everything that answers a touch runs at the display's full rate.
// The marks in this folder draw with alphas of one ink; that is their look, not new colours.

/// A view that builds Core Animation loops. Subclasses draw in `build(in:)`; the view rebuilds when its
/// size, Day/Night, Increase Contrast or the motion mode changes, and when it returns to a window or
/// the app comes back (the system can drop running animations in the background).
class LoopView: UIView {
    var calm = false {
        didSet { if oldValue != calm { setNeedsRebuild() } }
    }

    private var builtFor: (size: CGSize, style: UIUserInterfaceStyle, contrast: UIAccessibilityContrast, calm: Bool)?
    private var foregroundObserver: NSObjectProtocol?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (view: LoopView, _: UITraitCollection) in
            view.setNeedsRebuild()
        }
        foregroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.builtFor = nil; self?.setNeedsLayout() }
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    deinit {
        if let foregroundObserver { NotificationCenter.default.removeObserver(foregroundObserver) }
    }

    func setNeedsRebuild() {
        builtFor = nil
        setNeedsLayout()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { setNeedsRebuild() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let key = (bounds.size, traitCollection.userInterfaceStyle, traitCollection.accessibilityContrast, calm)
        if let b = builtFor, b.size == key.0, b.style == key.1, b.contrast == key.2, b.calm == key.3 { return }
        guard bounds.width > 0, bounds.height > 0, window != nil else { return }
        builtFor = key
        layer.sublayers?.forEach { $0.removeFromSuperlayer() }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        build(in: bounds)
        CATransaction.commit()
    }

    /// Draw the layers; add animations only when `calm` is false.
    func build(in rect: CGRect) {}

    /// A token's colour as it looks right now, at an extra alpha.
    func ink(_ spec: ColorSpec, alpha: CGFloat = 1) -> CGColor {
        let resolved = spec.uiColor.resolvedColor(with: traitCollection)
        var a: CGFloat = 0
        resolved.getRed(nil, green: nil, blue: nil, alpha: &a)
        return resolved.withAlphaComponent(a * alpha).cgColor
    }

    /// A forever loop at up to 60 Hz, aligned to the global clock so loops of one period keep in step.
    func loop(_ animation: CAAnimation, period: CFTimeInterval, aligned: Bool = true) -> CAAnimation {
        animation.duration = animation.duration > 0 ? animation.duration : period
        animation.repeatCount = .infinity
        animation.isRemovedOnCompletion = false
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
        if aligned {
            let now = CACurrentMediaTime()
            animation.beginTime = layer.convertTime(now - fmod(now, period), from: nil)
        }
        return animation
    }
}

/// Hosts a LoopView in SwiftUI and keeps it in the current motion mode.
struct LoopHost<V: LoopView>: UIViewRepresentable {
    var make: () -> V
    var update: (V) -> Void = { _ in }
    @Environment(\.motionMode) private var mode

    func makeUIView(context: Context) -> V { make() }

    func updateUIView(_ view: V, context: Context) {
        view.calm = mode == .calm
        update(view)
    }
}
