import SwiftUI
import UIKit

/// A panel that comes in from the leading edge and pushes the screen across (the chats drawer; Mark,
/// 2026-12-03: a button at the top left must not open something from the bottom). It follows the finger
/// both ways: a swipe to the right anywhere on the screen opens it (as in other chat apps; Mark,
/// 2026-12-03: "can't swipe for a sidebar"), a swipe back (on the panel or the dimmed screen) closes it, and letting go hands the finger's speed on to the settle spring. It can be caught
/// mid-flight: a finger picks it up where it is on screen. Under Reduce Motion nothing travels: the
/// panel fades in over the screen.
struct EdgePanel<Panel: View, Content: View>: View {
    @Binding var isOpen: Bool
    /// Whether a swipe may open it (off while a page is pushed: its back swipe uses the same direction).
    var edgeSwipe: Bool = true
    /// What VoiceOver calls the dimmed screen that closes the panel.
    var closeLabel: String
    /// Told when the panel starts to show (a finger, or opening) and when it is put away.
    var onShown: (Bool) -> Void = { _ in }
    @ViewBuilder var panel: Panel
    @ViewBuilder var content: Content

    @State private var progress: CGFloat = 0
    @State private var dragging = false
    /// The panel is in the view tree only while it shows or is on its way in or out; put away, it
    /// isn't there at all (so nothing in it can be read or reached).
    @State private var visible = false
    @State private var onScreen = OnScreen()
    @Environment(\.motionMode) private var mode

    static func width(for screen: CGFloat) -> CGFloat { min(screen - 64, 340) }

    var body: some View {
        GeometryReader { geo in
            let width = Self.width(for: geo.size.width)
            let travel = mode == .full
            ZStack(alignment: .leading) {
                content
                    .modifier(Travel(progress: progress, width: width, role: .screen, travel: travel, onScreen: onScreen))
                    .accessibilityHidden(isOpen)
                if visible {
                    // The panel and the dimmed screen that closes it are one modal layer for VoiceOver:
                    // the panel first, then "close".
                    ZStack(alignment: .leading) {
                        if isOpen {
                            // Taps on the dimmed screen close the panel; nothing behind it can be reached.
                            Button { settle(open: false, velocity: 0) } label: {
                                Color.clear.contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(closeLabel)
                            .accessibilityIdentifier("edgePanel.close")
                            .accessibilitySortPriority(0)
                        }
                        panel
                            .frame(width: width)
                            .frame(maxHeight: .infinity, alignment: .top)
                            .background(Ink.card.ignoresSafeArea())
                            .overlay(alignment: .trailing) { Rectangle().fill(Ink.rim).frame(width: 1).ignoresSafeArea() }
                            .modifier(Travel(progress: progress, width: width, role: .panel, travel: travel, onScreen: onScreen))
                            .allowsHitTesting(isOpen)
                            .accessibilitySortPriority(1)
                    }
                    // Opened by a button it comes in with the screen's push (same spring); under a
                    // finger it is already in place, off the edge, before anything moves.
                    .transition(.asymmetric(insertion: travel ? .offset(x: -width) : .opacity, removal: .identity))
                    .accessibilityElement(children: .contain)
                    .accessibilityAddTraits(isOpen ? .isModal : [])
                    .accessibilityAction(.escape) { settle(open: false, velocity: 0) }
                }
            }
            .background {
                Swipe(kind: .open, enabled: edgeSwipe && !isOpen) { phase in follow(phase, width: width) }
                Swipe(kind: .across, enabled: isOpen) { phase in follow(phase, width: width) }
            }
        }
        .onChange(of: isOpen) { _, open in
            // A button (or the app) opened or closed it: settle there unless a finger is doing it.
            if !dragging, progress != (open ? 1 : 0) { settle(open: open, velocity: 0) }
            // VoiceOver moves into the panel when it opens and back to the screen when it closes,
            // however that happened.
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }
        .onChange(of: isOpen || dragging) { _, shown in
            if shown {
                // A panel over the screen takes the keyboard away.
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            onShown(shown)
        }
    }

    private func follow(_ phase: Swipe.Phase, width: CGFloat) {
        switch phase {
        case .began:
            dragging = true
            visible = true
            onScreen.start = onScreen.value
            progress = onScreen.start
        case let .moved(dx):
            progress = min(max(onScreen.start + dx / width, 0), 1)
        case let .ended(dx, speed):
            let at = min(max(onScreen.start + dx / width, 0), 1)
            // Where a flick would carry it: a quick swipe decides even when it hasn't crossed half way.
            let carried = at + speed / width * 0.2
            dragging = false
            settle(open: carried > 0.5, velocity: speed / width)
        case .cancelled:
            dragging = false
            settle(open: onScreen.start > 0.5, velocity: 0)
        }
    }

    /// Springs to open or closed, starting at the finger's speed (`velocity` in widths per second).
    private func settle(open: Bool, velocity: CGFloat) {
        let target: CGFloat = open ? 1 : 0
        let distance = target - onScreen.value
        let unit = abs(distance) > 0.01 ? min(max(velocity / distance, -40), 40) : 0
        animate(Motion.settle.animation(mode, velocity: unit), lasting: Motion.settle.settles(mode)) {
            visible = true
            progress = target
        } completion: {
            // Put away: take the panel out of the tree, unless it was reopened or caught meanwhile.
            if !isOpen, !dragging, progress == 0 { visible = false }
        }
        if isOpen != open { isOpen = open }
    }
}

/// Where the panel is on screen right now, mid-animation included (read when a finger catches it).
/// Written frame by frame from `Travel`, on the main thread.
private final class OnScreen {
    var value: CGFloat = 0
    var start: CGFloat = 0
    func record(_ progress: CGFloat) { value = progress }
}

/// Moves the screen and the panel together, frame by frame, from one animated progress value.
private struct Travel: ViewModifier, Animatable {
    enum Role { case screen, panel }
    var progress: CGFloat
    var width: CGFloat
    var role: Role
    var travel: Bool
    let onScreen: OnScreen

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        switch role {
        case .screen:
            let _ = onScreen.record(progress)
            content
                .overlay {
                    Rectangle().fill(Ink.ground).opacity(EdgePanelDim.amount * progress)
                        .ignoresSafeArea().allowsHitTesting(false)
                }
                .offset(x: travel ? progress * width : 0)
        case .panel:
            content
                .offset(x: travel ? (progress - 1) * width : 0)
                .opacity(travel ? 1 : progress)
        }
    }
}

/// How far the screen behind fades back toward the ground when the panel is fully out.
private enum EdgePanelDim {
    static let amount: CGFloat = 0.55
}

/// A horizontal swipe: to the right anywhere on the screen (opening), or across the open panel
/// (following the finger both ways). A mostly vertical drag never starts one, so lists still scroll.
///
/// It is a plain UIKit pan installed on the window, not a SwiftUI gesture: SwiftUI ranks a button or a
/// card under the finger above a gesture on the screen around it, so on iOS 18 a swipe that began on a
/// card never opened the drawer (and the card took it as a tap). On the window it sees every touch
/// that lands on this screen (and only this screen: not a sheet over it, not the dock), and when it
/// starts it cancels whatever else the finger had begun, so a swipe across a card never taps it.
///
/// Opening must also beat the chat's own scrolling: scroll views on this screen wait for it to decide,
/// which it does the moment the finger has moved far enough to tell a sideways swipe from a scroll. It
/// stands aside for something that scrolls sideways and can still go back (a wide table or code block
/// part way along) and for text being edited.
private struct Swipe: UIViewRepresentable {
    enum Kind { case open, across }
    enum Phase {
        case began
        case moved(CGFloat)
        case ended(CGFloat, speed: CGFloat)
        case cancelled
    }

    var kind: Kind
    var enabled: Bool
    var onChange: (Phase) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(kind: kind) }

    func makeUIView(context: Context) -> Anchor {
        let anchor = Anchor()
        anchor.recognizer = context.coordinator.recognizer
        context.coordinator.anchor = anchor
        return anchor
    }

    func updateUIView(_ anchor: Anchor, context: Context) {
        context.coordinator.onChange = onChange
        context.coordinator.recognizer.isEnabled = enabled
    }

    static func dismantleUIView(_ anchor: Anchor, coordinator: Coordinator) {
        anchor.recognizer = nil
    }

    /// Where the swipe lives in the view tree: it puts the recognizer on its window while it is in one,
    /// and takes it off again when it leaves (another tab, the screen closed). It takes no touches itself.
    final class Anchor: UIView {
        var recognizer: UIPanGestureRecognizer? {
            didSet {
                guard oldValue !== recognizer else { return }
                if let old = oldValue { old.view?.removeGestureRecognizer(old) }
                install()
            }
        }

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }

        required init?(coder: NSCoder) { nil }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            install()
        }

        private func install() {
            guard let recognizer else { return }
            if let window {
                if recognizer.view !== window { window.addGestureRecognizer(recognizer) }
            } else {
                recognizer.view?.removeGestureRecognizer(recognizer)
            }
        }

        /// The root of the screen this swipe belongs to: the nearest view a view controller owns.
        var screen: UIView? {
            var view: UIView? = self
            while let current = view {
                if current.next is UIViewController { return current }
                view = current.superview
            }
            return nil
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        let kind: Kind
        let recognizer = UIPanGestureRecognizer()
        weak var anchor: Anchor?
        var onChange: (Phase) -> Void = { _ in }
        /// The finger this swipe follows (to cancel what else it began).
        private weak var touch: UITouch?

        init(kind: Kind) {
            self.kind = kind
            super.init()
            recognizer.addTarget(self, action: #selector(changed(_:)))
            recognizer.delegate = self
            recognizer.maximumNumberOfTouches = 1
        }

        @objc private func changed(_ recognizer: UIPanGestureRecognizer) {
            let dx = recognizer.translation(in: recognizer.view).x
            switch recognizer.state {
            case .began:
                cancelOthers()
                onChange(.began)
                onChange(.moved(dx))
            case .changed: onChange(.moved(dx))
            case .ended: onChange(.ended(dx, speed: recognizer.velocity(in: recognizer.view).x))
            case .cancelled, .failed: onChange(.cancelled)
            default: break
            }
        }

        /// The swipe has begun: a button or card the finger went down on doesn't get a tap from it.
        private func cancelOthers() {
            for other in touch?.gestureRecognizers ?? [] where other !== recognizer && other.isEnabled {
                other.isEnabled = false
                other.isEnabled = true
            }
        }

        /// Only touches on this swipe's own screen (not a sheet over it, not the dock).
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let screen = anchor?.screen, let view = touch.view, view.isDescendant(of: screen) else { return false }
            self.touch = touch
            return true
        }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer, let view = pan.view else { return false }
            let moved = pan.translation(in: view)
            let speed = pan.velocity(in: view)
            // The way the finger has gone so far, or (before it has gone anywhere) the way it is going.
            let way = abs(moved.x) + abs(moved.y) > 1 ? moved : speed
            guard abs(way.x) > abs(way.y) * 1.2 else { return false }
            guard kind == .open else { return true }
            guard way.x > 0 else { return false }
            let down = CGPoint(x: pan.location(in: view).x - moved.x, y: pan.location(in: view).y - moved.y)
            return SwipeStart.isFree(view.hitTest(down, with: nil), within: view)
        }

        // Opening: this screen's scroll views wait for this swipe to decide (it decides at once).
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard kind == .open, other is UIPanGestureRecognizer, let scroll = other.view as? UIScrollView,
                  let screen = anchor?.screen else { return false }
            return scroll.isDescendant(of: screen)
        }

        // Whatever the finger began on (a button's press, a list's scroll) may run until this swipe
        // starts; then it is cancelled (cancelOthers).
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            true
        }
    }
}

/// Whether a sideways swipe that went down on `hit` may open the panel.
enum SwipeStart {
    static func isFree(_ hit: UIView?, within root: UIView) -> Bool {
        var view = hit
        while let current = view, current !== root {
            if let scroll = current as? UIScrollView, scrollsBack(scroll) { return false }
            if (current is UITextView || current is UITextField) && current.isFirstResponder { return false }
            view = current.superview
        }
        return true
    }

    /// Something wider than its frame, scrolled part way along: a swipe to the right scrolls it back.
    static func scrollsBack(_ scroll: UIScrollView) -> Bool {
        scroll.contentSize.width > scroll.bounds.width + 1
            && scroll.contentOffset.x > -scroll.adjustedContentInset.left + 0.5
    }
}
