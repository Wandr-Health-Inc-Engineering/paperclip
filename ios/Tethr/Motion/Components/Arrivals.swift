import SwiftUI

// How things arrive, change and leave in lists and cards (principles 2, 5, 8).

/// A number whose digits roll to their new value (reference 12): badges, counts, figures. Style it from
/// outside (`.font`, `.figureFont`). Under Reduce Motion it crossfades.
struct RollingNumber: View {
    var text: String
    var value: Double
    @Environment(\.motionMode) private var mode

    init(_ text: String, value: Double) {
        self.text = text
        self.value = value
    }

    init(_ value: Int) {
        self.text = "\(value)"
        self.value = Double(value)
    }

    var body: some View {
        Text(text)
            .monospacedDigit()
            .contentTransition(mode == .full ? .numericText(value: value) : .opacity)
            .motion(Motion.snap, value: value)
    }
}

extension View {
    /// Item `index` of a group that arrives leader first once `shown` turns true: 35 ms apart, at most
    /// six staggered, each rising 12 pt from 0.98. Set `shown` once (on first appear) so rows scrolled
    /// back into view don't arrive again.
    func staggered(_ index: Int, shown: Bool) -> some View {
        modifier(Staggered(index: index, shown: shown))
    }
}

private struct Staggered: ViewModifier {
    let index: Int
    let shown: Bool
    @Environment(\.motionMode) private var mode

    func body(content: Content) -> some View {
        let away = !shown && mode == .full
        content
            .opacity(shown ? 1 : 0)
            .offset(y: away ? Motion.Rise.medium.rawValue : 0)
            .scaleEffect(away ? Motion.riseScale : 1)
            .animation(Motion.move.delayed(Motion.staggerDelay(index)).delayedAnimation(mode), value: shown)
    }
}

/// A notice that slides in inside its card (reference 07): the card's height follows on the move
/// spring, a new notice replaces the old one in place, and it folds away when cleared.
struct BannerSlot<Item: Identifiable & Equatable, Banner: View>: View {
    var item: Item?
    @ViewBuilder var banner: (Item) -> Banner

    var body: some View {
        VStack(spacing: 0) {
            if let item {
                banner(item)
                    .id(item.id)
                    .transition(.rise(.small))
            }
        }
        .motion(Motion.move, value: item)
    }
}

/// What a dismissed row becomes for five seconds: what went, and Undo (reference 13). It calls
/// `expire` when the time is up, unless Undo was tapped.
struct UndoRow: View {
    var text: String
    var undo: () -> Void
    var expire: () -> Void
    /// With VoiceOver or Switch Control on, finding the button takes longer than five seconds: the
    /// row waits four times as long, and says Undo is there.
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilitySwitchControlEnabled) private var switchControl

    var body: some View {
        HStack(spacing: 8) {
            Text(text).font(Typo.small).foregroundStyle(Ink.text3).lineLimit(1)
            Spacer(minLength: 8)
            Button {
                Haptic.tap.play()
                undo()
            } label: {
                Label("Undo", systemImage: "arrow.uturn.backward").font(Typo.smallMedium)
            }
            .buttonStyle(.pill(.glass, compact: true))
        }
        .padding(.leading, 12)
        .task {
            let assisted = voiceOver || switchControl
            if assisted { Speak.say("\(text). Undo is available.") }
            try? await Task.sleep(for: .seconds(Motion.undoWindow * (assisted ? 4 : 1))) // timer: the undo window, then the row folds
            if !Task.isCancelled { expire() }
        }
        .accessibilityElement(children: .contain)
    }
}

extension View {
    /// When `active` turns true, a band sweeps across the view (0.35 s), then `done` runs (it removes
    /// the view; give the removal `.transition(.fold)`). Under Reduce Motion `done` runs at once.
    func sweepAway(_ active: Bool, radius: CGFloat = 14, done: @escaping () -> Void) -> some View {
        modifier(SweepAway(active: active, radius: radius, done: done))
    }

    /// Small fades at a scroll view's edges, in the ground's colour, drawn over the content (cheaper
    /// than masking the whole scroll view).
    func edgeFade(top: CGFloat = 18, bottom: CGFloat = 0) -> some View {
        overlay(alignment: .top) {
            if top > 0 { Ink.groundFade.frame(height: top).allowsHitTesting(false) }
        }
        .overlay(alignment: .bottom) {
            if bottom > 0 { Ink.groundFade.scaleEffect(y: -1).frame(height: bottom).allowsHitTesting(false) }
        }
    }
}

private struct SweepAway: ViewModifier {
    let active: Bool
    let radius: CGFloat
    let done: () -> Void
    @State private var progress: CGFloat = 0
    @Environment(\.motionMode) private var mode

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .leading) {
                GeometryReader { g in
                    Rectangle().fill(Ink.inset).frame(width: g.size.width * progress)
                }
                .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                .allowsHitTesting(false)
            }
            .onChange(of: active) { _, now in
                guard now else { progress = 0; return }
                guard mode == .full else { done(); return }
                withMotion(Motion.sweep, mode, { progress = 1 }, completion: done)
            }
    }
}

extension View {
    /// A screen's content rises 6 pt and fades in the first time it shows (a tab opened for the first
    /// time); after that it's simply there.
    func risesOnFirstShow() -> some View { modifier(RisesOnFirstShow()) }
}

private struct RisesOnFirstShow: ViewModifier {
    @State private var shown = false
    @Environment(\.motionMode) private var mode

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown || mode == .calm ? 0 : Motion.Rise.small.rawValue)
            .onAppear {
                guard !shown else { return }
                withMotion(Motion.snap, mode) { shown = true }
            }
    }
}
