import SwiftUI

// tethr's motion tokens (docs/design/TETHR_VISION.md, principles 3 to 6). Outside Tethr/Motion no file
// types a curve, a duration or a delay: scripts/motion-lint.sh fails the build on one.
//
// Springs move things (position, size, shape) and can be interrupted, keeping their speed. Fades change
// ink (opacity, blur, colour). Every token has a calm version for Reduce Motion: no overshoot, no travel,
// 0.20 s or less.

/// How a token animates.
enum Curve: Equatable {
    case spring(response: Double, damping: Double)
    case easeOut(Double)
    case easeIn(Double)
    case easeInOut(Double)
    case linear(Double)

    var animation: Animation {
        switch self {
        case let .spring(response, damping): .spring(response: response, dampingFraction: damping)
        case let .easeOut(d): .easeOut(duration: d)
        case let .easeIn(d): .easeIn(duration: d)
        case let .easeInOut(d): .easeInOut(duration: d)
        case let .linear(d): .linear(duration: d)
        }
    }

    /// Roughly how long until it looks finished (a spring settles in about its response).
    var duration: Double {
        switch self {
        case let .spring(response, _): response
        case let .easeOut(d), let .easeIn(d), let .easeInOut(d), let .linear(d): d
        }
    }

    /// How long until it has surely finished: a spring's whole settling time, a fade's length.
    var settles: Double {
        switch self {
        case let .spring(response, damping): Spring(response: response, dampingRatio: damping).settlingDuration
        case let .easeOut(d), let .easeIn(d), let .easeInOut(d), let .linear(d): d
        }
    }
}

/// One motion token: its full curve and what it becomes under Reduce Motion.
struct MotionToken: Equatable {
    var name: String
    var full: Curve
    /// nil: under Reduce Motion the change happens at once.
    var calm: Curve?

    func animation(_ mode: MotionMode) -> Animation? {
        let a: Animation? = switch mode {
        case .full: full.animation
        case .calm: calm?.animation
        }
        #if DEBUG
        if Motion.debugSpeed != 1 { return a?.speed(Motion.debugSpeed) }
        #endif
        return a
    }

    /// The same token starting `seconds` later (for staggered groups).
    func delayed(_ seconds: Double) -> MotionToken {
        MotionToken(name: name, full: full, calm: calm, delay: seconds)
    }

    var delay: Double = 0

    init(name: String, full: Curve, calm: Curve?, delay: Double = 0) {
        self.name = name
        self.full = full
        self.calm = calm
        self.delay = delay
    }

    /// How long, at most, this token takes in `mode`, its delay included (0 when it doesn't animate).
    func settles(_ mode: MotionMode) -> Double {
        guard let curve = mode == .full ? full : calm else { return 0 }
        let seconds = (mode == .full ? delay : 0) + curve.settles
        #if DEBUG
        return seconds / Motion.debugSpeed
        #else
        return seconds
        #endif
    }

    func delayedAnimation(_ mode: MotionMode) -> Animation? {
        guard let a = animation(mode) else { return nil }
        return delay > 0 && mode == .full ? a.delay(delay) : a
    }

    /// This token's spring starting at a finger's speed, so letting go never jerks. `velocity` is in
    /// changes per second: a finger crossing the whole distance in one second is 1. A fade, and the
    /// calm version, ignore it.
    func animation(_ mode: MotionMode, velocity: Double) -> Animation? {
        guard mode == .full, case let .spring(response, damping) = full else { return animation(mode) }
        let a = Animation.interpolatingSpring(Spring(response: response, dampingRatio: damping), initialVelocity: velocity)
        #if DEBUG
        if Motion.debugSpeed != 1 { return a.speed(Motion.debugSpeed) }
        #endif
        return a
    }
}

enum Motion {
    #if DEBUG
    /// The Motion Gallery's speed control (1 = real time, 0.25 = a quarter speed for review). The
    /// `-motionSpeed 0.25` launch argument starts the whole app at that speed, for review captures.
    nonisolated(unsafe) static var debugSpeed: Double = {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "-motionSpeed"), i + 1 < args.count, let speed = Double(args[i + 1]), speed > 0, speed <= 4 else { return 1 }
        return speed
    }()
    #endif

    // Springs (response / damping).
    /// Touch down and up, switches.
    static let press = MotionToken(name: "press", full: .spring(response: 0.20, damping: 0.90), calm: .easeOut(0.12))
    /// Chips, small swaps, counters.
    static let snap = MotionToken(name: "snap", full: .spring(response: 0.28, damping: 0.88), calm: .easeOut(0.12))
    /// The default: layout change, insert, remove, fold.
    static let move = MotionToken(name: "move", full: .spring(response: 0.38, damping: 0.86), calm: .easeInOut(0.20))
    /// Shape changes: the composer becoming the working pill, a card folding to its line, a menu from its button.
    static let morph = MotionToken(name: "morph", full: .spring(response: 0.46, damping: 0.82), calm: .easeInOut(0.20))
    /// Screen-size surfaces: the drawer, sheet content, switching chats.
    static let settle = MotionToken(name: "settle", full: .spring(response: 0.58, damping: 0.90), calm: .easeInOut(0.20))
    /// The one bouncy spring, only for finishing something: a check drawn, a ring closed.
    static let tick = MotionToken(name: "tick", full: .spring(response: 0.32, damping: 0.62), calm: .easeOut(0.12))
    /// The launch mark, once per launch.
    static let hero = MotionToken(name: "hero", full: .spring(response: 0.90, damping: 0.80), calm: .easeOut(0.20))
    /// Anything under a finger; the release hands its speed on.
    static let drag = MotionToken(name: "drag", full: .spring(response: 0.28, damping: 0.86), calm: nil)

    // Fades: ease-out in; out is ease-in at three quarters of the way-in time.
    static let fadeFast = MotionToken(name: "fadeFast", full: .easeOut(0.12), calm: .easeOut(0.12))
    static let fade = MotionToken(name: "fade", full: .easeOut(0.20), calm: .easeOut(0.20))
    static let fadeSlow = MotionToken(name: "fadeSlow", full: .easeOut(0.35), calm: .easeOut(0.20))
    /// The way out of a fade.
    static func exit(_ fade: MotionToken) -> MotionToken {
        MotionToken(name: fade.name + ".exit", full: .easeIn(fade.full.duration * 0.75), calm: fade.calm.map { .easeIn($0.duration * 0.75) })
    }

    /// Drawing a stroke (a check's ring, a chart's line).
    static let draw = MotionToken(name: "draw", full: .easeOut(0.28), calm: nil)
    static let drawShort = MotionToken(name: "drawShort", full: .easeOut(0.18), calm: nil)
    static let drawLong = MotionToken(name: "drawLong", full: .easeOut(0.60), calm: nil)
    /// A dismissed row's sweep.
    static let sweep = MotionToken(name: "sweep", full: .easeInOut(0.35), calm: .easeOut(0.20))
    /// Scrolling the transcript to a place (under Reduce Motion it jumps).
    static let scroll = MotionToken(name: "scroll", full: .easeOut(0.25), calm: nil)

    static let all: [MotionToken] = [press, snap, move, morph, settle, tick, hero, drag, fadeFast, fade, fadeSlow, draw, drawShort, drawLong, sweep, scroll]

    // Groups and entrances (principle 5).
    /// Between items in a group.
    static let stagger: Double = 0.035
    /// Items after this many arrive with the last one.
    static let staggerLimit = 6
    /// How far entering things rise.
    enum Rise: CGFloat { case small = 6, medium = 12, large = 20 }
    /// Entering things start this small.
    static let riseScale: CGFloat = 0.98
    /// Blur on entering text and cards.
    static let riseBlurText: CGFloat = 6
    static let riseBlurCard: CGFloat = 10
    /// Pressed state.
    static let pressScale: CGFloat = 0.97
    /// How long a dismissed row offers Undo.
    static let undoWindow: Double = 5
    /// How long a finished item stays struck before it leaves.
    static let resolveHold: Double = 0.35
    /// How long a control that changed role under the finger (Send to Stop) ignores taps, so a
    /// double tap on the old role never reaches the new one.
    static let doubleTapGuard: Double = 0.6
    /// How long past an animation's own length its next step waits for SwiftUI to say it finished,
    /// before going on anyway (see `animate`).
    static let completionGrace: Double = 0.25

    // Loops (run on Core Animation; see Tethr/Motion/Loops).
    /// One turn of an orbit.
    static let orbitPeriod: Double = 1.6
    /// One breath of a pulse.
    static let pulsePeriod: Double = 1.8

    /// The delay for item `index` of a staggered group: six items 35 ms apart (a 175 ms tail), and
    /// every item after the sixth arrives with it.
    static func staggerDelay(_ index: Int) -> Double {
        Double(min(max(index, 0), staggerLimit - 1)) * stagger
    }
}

extension View {
    /// Animate changes to `value` with a motion token, in the current motion mode.
    func motion<V: Equatable>(_ token: MotionToken, value: V) -> some View {
        modifier(MotionValue(token: token, value: value))
    }
}

private struct MotionValue<V: Equatable>: ViewModifier {
    var token: MotionToken
    var value: V
    @Environment(\.motionMode) private var mode

    func body(content: Content) -> some View {
        content.animation(token.delayedAnimation(mode), value: value)
    }
}

/// Run a state change with a motion token. Reads the mode from the caller (views pass their
/// `@Environment(\.motionMode)`; stores use `MotionMode.current`).
@MainActor
func withMotion<Result>(_ token: MotionToken, _ mode: MotionMode, _ body: () throws -> Result) rethrows -> Result {
    try withAnimation(token.delayedAnimation(mode), body)
}

/// The same, in the current system mode (for code that has no view environment).
@MainActor
func withMotion<Result>(_ token: MotionToken, _ body: () throws -> Result) rethrows -> Result {
    try withAnimation(token.delayedAnimation(MotionMode.current), body)
}

/// The same, then `completion` once the change looks finished (at once when the mode has no animation
/// for the token). Use it to sequence one motion after another instead of sleeping.
@MainActor
func withMotion(_ token: MotionToken, _ mode: MotionMode, _ body: () -> Void, completion: @escaping () -> Void) {
    animate(token.delayedAnimation(mode), lasting: token.settles(mode), body, completion: completion)
}

/// Run `body` with `animation`, then `completion` exactly once: when SwiftUI says the change has
/// finished, or `seconds` (and a short grace) after it began, whichever comes first. SwiftUI doesn't
/// always say: a row that leaves the screen mid-animation, a transaction another change replaced, or
/// the app going to the background can lose the report, and a step that waited on it alone would
/// wait for ever (a card that never folds, a panel left in place, cards that never arrive). Every
/// motion that sequences the next one goes through here.
@MainActor
func animate(_ animation: Animation?, lasting seconds: Double, _ body: () -> Void, completion: @escaping () -> Void) {
    guard let animation else {
        body()
        completion()
        return
    }
    let once = Once(completion)
    withAnimation(animation, completionCriteria: .logicallyComplete, body) { once.run() }
    Task { @MainActor in
        try? await Task.sleep(for: .seconds(max(seconds, 0) + Motion.completionGrace)) // timer: the end SwiftUI may not report
        once.run()
    }
}

/// An action that runs at most once, whoever calls it first.
@MainActor
final class Once {
    private var action: (() -> Void)?
    init(_ action: @escaping () -> Void) { self.action = action }
    func run() {
        let action = self.action
        self.action = nil
        action?()
    }
}
