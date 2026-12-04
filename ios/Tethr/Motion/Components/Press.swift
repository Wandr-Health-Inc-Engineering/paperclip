import SwiftUI

/// Pressed state on touch-down: the control sinks to 0.97 on the press spring and comes back when you
/// let go (principle 7). A haptic named here is warmed on touch-down; the action plays it.
struct Pressable: ButtonStyle {
    var haptic: Haptic? = nil

    func makeBody(configuration: Configuration) -> some View {
        PressableBody(configuration: configuration, haptic: haptic)
    }
}

private struct PressableBody: View {
    let configuration: ButtonStyleConfiguration
    let haptic: Haptic?
    @Environment(\.motionMode) private var mode

    var body: some View {
        configuration.label
            .scaleEffect(configuration.isPressed && mode == .full ? Motion.pressScale : 1)
            .motion(Motion.press, value: configuration.isPressed)
            .onChange(of: configuration.isPressed) { _, pressed in
                if pressed { haptic?.prepare() }
            }
    }
}

extension ButtonStyle where Self == Pressable {
    static var pressable: Pressable { Pressable() }
    static func pressable(_ haptic: Haptic) -> Pressable { Pressable(haptic: haptic) }
}

/// One capsule that changes with what it's doing (references 01, 10): its label, then a small orbit
/// while it works, then a drawn check. It narrows to a circle and widens back on the morph spring.
/// The caller plays the haptic when it commits (`.commit` on approve) and `.failure` if it fails.
struct MorphButton: View {
    enum Phase: Equatable { case idle, working, done }
    enum Kind { case primary, glass }

    var title: String
    var phase: Phase
    var kind: Kind = .primary
    /// Idle, it fills the row's width (a form's main button); working, it closes to a circle.
    var stretches = false
    /// The haptic warmed on touch-down (the caller plays it when the action commits).
    var haptic: Haptic = .commit
    /// Told when the check has landed after `phase` turned `.done`.
    var onDone: () -> Void = {}
    var action: () -> Void
    @Environment(\.motionMode) private var mode
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.buttonsStacked) private var stacked
    /// One line of the label at the current text size, for the pill's round ends.
    @ScaledMetric(relativeTo: .subheadline) private var line: CGFloat = 20

    private var height: CGFloat { 40 }
    private var foreground: ColorSpec { kind == .primary ? Ink.Spec.onPrimary : Ink.Spec.text }

    var body: some View {
        Button(action: action) {
            ZStack {
                if phase == .idle {
                    // Wraps rather than cutting a decision short ("Give access, as…") at large text.
                    Text(title)
                        .font(Typo.bodyMedium)
                        .foregroundStyle(foreground.color)
                        .lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 6)
                        .transition(.swap)
                }
                if phase == .working {
                    Orbit(size: 16, ink: foreground).transition(.swap)
                }
                CheckDraw(done: phase == .done, size: 18, ink: foreground, showsRing: false, onDrawn: onDone)
                    .opacity(phase == .done ? 1 : 0)
            }
            .frame(minWidth: height, minHeight: height)
            .frame(maxWidth: (stretches || stacked) && phase == .idle ? .infinity : nil)
            // The quiet kind is the quiet pill's soft fill (no outline, no material), so the same role
            // reads the same on every card, raised or not, with Reduce Transparency or without.
            .background { PillShape(endRadius: max(height, line + 12) / 2).fill(kind == .primary ? Ink.primary : Ink.inset) }
            // The capsule looks 40 pt tall; the place you can tap is at least 44 pt.
            .padding(.vertical, 2)
            .contentShape(PillShape(endRadius: max(height, line + 12) / 2))
        }
        .buttonStyle(.pressable(haptic))
        // Dimmed when it can't be used, like every pill.
        .opacity(isEnabled ? 1 : 0.4)
        .allowsHitTesting(phase == .idle)
        .motion(Motion.morph, value: phase)
        .accessibilityLabel(title)
        .accessibilityValue(phase == .working ? "Working" : phase == .done ? "Done" : "")
    }
}
