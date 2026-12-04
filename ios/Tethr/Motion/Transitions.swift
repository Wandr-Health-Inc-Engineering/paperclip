import SwiftUI

// How things enter, leave and change (docs/design/MOTION_PLAN.md, 4.1). Each reads the motion mode:
// under Reduce Motion nothing travels, scales or blurs; it only fades.
// The animation comes from the change that inserts or removes the view (`withMotion` / `.motion`).

/// Entering: fades in, rises, and grows from 0.98. Leaving: fades and shrinks a little, without travel.
struct RiseTransition: Transition {
    var distance: CGFloat = Motion.Rise.medium.rawValue
    var blur: CGFloat = 0

    func body(content: Content, phase: TransitionPhase) -> some View {
        RiseBody(content: content, phase: phase, distance: distance, blur: blur)
    }
}

private struct RiseBody<C: View>: View {
    let content: C
    let phase: TransitionPhase
    let distance: CGFloat
    let blur: CGFloat
    @Environment(\.motionMode) private var mode

    var body: some View {
        let moving = mode == .full && !phase.isIdentity
        content
            .opacity(phase.isIdentity ? 1 : 0)
            .offset(y: moving && phase == .willAppear ? distance : 0)
            .scaleEffect(moving ? Motion.riseScale : 1)
            .blur(radius: moving ? blur : 0)
    }
}

/// Folding away (or open): the content fades fast and flattens toward its top edge while the views
/// around it close the gap with the change's own animation.
struct FoldTransition: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        FoldBody(content: content, phase: phase)
    }
}

private struct FoldBody<C: View>: View {
    let content: C
    let phase: TransitionPhase
    @Environment(\.motionMode) private var mode

    var body: some View {
        content
            .opacity(phase.isIdentity ? 1 : 0)
            .scaleEffect(x: 1, y: mode == .full && !phase.isIdentity ? 0.92 : 1, anchor: .top)
    }
}

/// Content changing in place inside the same frame: the old blurs out as the new blurs in.
/// Use with `.id(value)` on the changing content.
struct SwapTransition: Transition {
    func body(content: Content, phase: TransitionPhase) -> some View {
        SwapBody(content: content, phase: phase)
    }
}

private struct SwapBody<C: View>: View {
    let content: C
    let phase: TransitionPhase
    @Environment(\.motionMode) private var mode

    var body: some View {
        content
            .opacity(phase.isIdentity ? 1 : 0)
            .blur(radius: mode == .full && !phase.isIdentity ? 4 : 0)
    }
}

/// A panel that slides in from its edge (the chats drawer).
struct EdgePanelTransition: Transition {
    var edge: HorizontalEdge = .leading

    func body(content: Content, phase: TransitionPhase) -> some View {
        EdgePanelBody(content: content, phase: phase, edge: edge)
    }
}

private struct EdgePanelBody<C: View>: View {
    let content: C
    let phase: TransitionPhase
    let edge: HorizontalEdge
    @Environment(\.motionMode) private var mode

    var body: some View {
        let away = mode == .full && !phase.isIdentity
        let sign: CGFloat = edge == .leading ? -1 : 1
        content
            .opacity(mode == .calm && !phase.isIdentity ? 0 : 1)
            .visualEffect { c, proxy in
                c.offset(x: away ? sign * proxy.size.width : 0)
            }
    }
}

extension Transition where Self == RiseTransition {
    /// Entering: rise 12 pt from 0.98.
    static var rise: RiseTransition { RiseTransition() }
    /// Entering with a rise of your choice.
    static func rise(_ rise: Motion.Rise) -> RiseTransition { RiseTransition(distance: rise.rawValue) }
    /// Entering cards: rise and sharpen from a blur.
    static var riseBlur: RiseTransition { RiseTransition(distance: Motion.Rise.medium.rawValue, blur: Motion.riseBlurCard) }
}

extension Transition where Self == FoldTransition {
    static var fold: FoldTransition { FoldTransition() }
}

extension Transition where Self == SwapTransition {
    static var swap: SwapTransition { SwapTransition() }
}

extension Transition where Self == EdgePanelTransition {
    static func edgePanel(_ edge: HorizontalEdge = .leading) -> EdgePanelTransition { EdgePanelTransition(edge: edge) }
}

// MARK: - Opening from the element you tapped (iOS 18 zoom)

extension View {
    /// Mark the element a sheet or a pushed screen opens from.
    func motionSource<ID: Hashable>(_ id: ID, in namespace: Namespace.ID) -> some View {
        matchedTransitionSource(id: id, in: namespace)
    }

    /// Put on the presented content: it zooms out of its source, and returns to it when dragged down.
    /// Under Reduce Motion it uses the system's own crossfade.
    func opensFromSource<ID: Hashable>(_ id: ID, in namespace: Namespace.ID) -> some View {
        modifier(OpensFromSource(id: id, namespace: namespace))
    }
}

private struct OpensFromSource<ID: Hashable>: ViewModifier {
    let id: ID
    let namespace: Namespace.ID
    @Environment(\.motionMode) private var mode

    func body(content: Content) -> some View {
        if mode == .full {
            content.navigationTransition(.zoom(sourceID: id, in: namespace))
        } else {
            content
        }
    }
}
