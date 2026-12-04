import SwiftUI
import UIKit

// The brand's controls. Surfaces are in Surfaces.swift; status dots in Motion/Loops/StatusDot.swift.

/// Mono, spaced caps: micro labels above a value.
struct Eyebrow: View {
    var text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text)
            .textCase(.uppercase)
            .font(Typo.eyebrow)
            .tracking(1.1)
            .foregroundStyle(Ink.text3)
    }
}

/// Pill buttons: primary (ink/bone), glass (the quiet one: a soft fill), ghost, danger (still
/// monochrome text, outlined).
struct PillStyle: ButtonStyle {
    enum Kind { case primary, glass, ghost, danger }
    var kind: Kind = .glass
    var compact = false

    func makeBody(configuration: Configuration) -> some View {
        PillBody(configuration: configuration, kind: kind, compact: compact)
    }
}

/// The pill itself: a view, so it can see whether the button is enabled (a disabled
/// pill is faded, never mistaken for one you can tap).
private struct PillBody: View {
    let configuration: ButtonStyleConfiguration
    let kind: PillStyle.Kind
    let compact: Bool
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.motionMode) private var mode
    @Environment(\.buttonsStacked) private var stacked
    /// One line of the label at the current text size, for the pill's round ends.
    @ScaledMetric(relativeTo: .subheadline) private var bodyLine: CGFloat = 20
    @ScaledMetric(relativeTo: .footnote) private var compactLine: CGFloat = 17

    var body: some View {
        let shape = PillShape(endRadius: max(compact ? 36 : 48, compact ? compactLine : bodyLine) / 2)
        configuration.label
            .font(compact ? Typo.smallMedium : Typo.bodyMedium)
            .multilineTextAlignment(.center)
            .padding(.horizontal, compact ? 14 : 20)
            .frame(minHeight: compact ? 36 : 48)
            .frame(maxWidth: stacked ? .infinity : nil)
            .foregroundStyle(foreground)
            .background(background, in: shape)
            .overlay(shape.strokeBorder(kind == .danger ? Ink.rimStrong : .clear, lineWidth: 1))
            // The pill looks compact; the place you can tap is at least 44pt tall.
            .padding(.vertical, compact ? 4 : 0)
            .contentShape(Rectangle())
            .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
            .scaleEffect(configuration.isPressed && mode == .full ? Motion.pressScale : 1)
            .motion(Motion.press, value: configuration.isPressed)
    }

    private var foreground: Color {
        switch kind {
        case .primary: Ink.onPrimary
        case .danger: Ink.bad
        default: Ink.text
        }
    }

    private var background: AnyShapeStyle {
        switch kind {
        case .primary: AnyShapeStyle(Ink.primary)
        // The quiet button: a soft fill, no outline (it sits on cards and on the ground alike).
        case .glass: AnyShapeStyle(Ink.inset)
        case .ghost, .danger: AnyShapeStyle(Color.clear)
        }
    }
}

extension ButtonStyle where Self == PillStyle {
    static var pill: PillStyle { PillStyle() }
    static var pillPrimary: PillStyle { PillStyle(kind: .primary) }
    static func pill(_ kind: PillStyle.Kind, compact: Bool = false) -> PillStyle { PillStyle(kind: kind, compact: compact) }
}

/// A round icon button (glass).
struct RoundIcon: View {
    var systemName: String
    var label: String
    var badge: Int = 0
    /// What the badge counts, said after its number ("3 unread").
    var badgeWord: String = ""
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(Glyph.font(.p15))
                .foregroundStyle(Ink.text)
                .frame(width: 40, height: 40)
                .floating(in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Circle())
                .overlay(alignment: .topTrailing) {
                    if badge > 0 {
                        RollingNumber(badge > 99 ? "99+" : "\(badge)", value: Double(min(badge, 100)))
                            .font(Typo.badge)
                            .foregroundStyle(Ink.onPrimary)
                            .padding(.horizontal, 5)
                            .frame(minWidth: 17, minHeight: 17)
                            .background(Ink.primary, in: Capsule())
                            .offset(x: 4, y: -3)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(badge > 0 ? "\(badge) \(badgeWord)".trimmingCharacters(in: .whitespaces) : "")
        .accessibilityShowsLargeContentViewer()
    }
}

/// An empty state: a quiet line or two, centred.
struct EmptyNote: View {
    var title: String
    var detail: String?
    var body: some View {
        VStack(spacing: 6) {
            Text(title).font(Typo.bodyMedium).foregroundStyle(Ink.text).multilineTextAlignment(.center)
            if let detail { Text(detail).font(Typo.small).foregroundStyle(Ink.text2).multilineTextAlignment(.center) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 36)
        .padding(.horizontal, 24)
    }
}

/// A section header: a quiet sentence-case label, its count beside it (as in the references:
/// "To-dos 2/4", "Recents"). Never mono capitals.
struct SectionHead: View {
    var title: String
    var trailing: String?
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(title).font(Typo.smallMedium).foregroundStyle(Ink.text2)
            if let trailing { Text(trailing).font(Typo.small.monospacedDigit()).foregroundStyle(Ink.text3) }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The first line of a card: what kind of thing it is, in words, with its status dot, and who it's
/// from on the right.
struct KindLine: View {
    var tone: Tone?
    var text: String
    var trailing: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At accessibility text sizes the trailing tag goes under the label, so neither is cut short.
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 7))
        layout {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                if let tone { StatusDot(tone: tone).onFirstLine(Typo.smallMedium) }
                Text(text).font(Typo.smallMedium).foregroundStyle(Ink.text2).lineLimit(stacked ? 3 : 1)
            }
            if !stacked { Spacer(minLength: 8) }
            if let trailing { Text(trailing).font(Typo.caption).foregroundStyle(Ink.text3).lineLimit(1) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// A choice of a few options: a track with the chosen one lifted out of it (it slides between
/// them on the snap spring). Stacks when the options don't fit side by side.
struct ChoiceBar<Value: Hashable>: View {
    var options: [(value: Value, label: String)]
    @Binding var selection: Value
    @Namespace private var space
    @Environment(\.motionMode) private var mode

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 2) { chips(row: true) }
                .padding(3)
                .background(Ink.inset, in: Capsule())
                .frame(maxWidth: .infinity, alignment: .leading)
            VStack(spacing: 2) { chips(row: false) }
                .padding(3)
                .background(Ink.inset, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        }
    }

    /// In a row each choice is as wide as its words; in a column each is the full width.
    private func chips(row: Bool) -> some View {
        ForEach(options, id: \.value) { option in
            let on = option.value == selection
            Button {
                guard !on else { return }
                Haptic.select.play()
                withMotion(Motion.snap, mode) { selection = option.value }
            } label: {
                Text(option.label)
                    .font(Typo.smallMedium)
                    .foregroundStyle(on ? Ink.text : Ink.text2)
                    .lineLimit(row ? 1 : 3)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: row, vertical: false)
                    .padding(.horizontal, 14)
                    .padding(.vertical, row ? 0 : 6)
                    .frame(maxWidth: row ? nil : .infinity, minHeight: 36)
                    .background {
                        if on {
                            Capsule().fill(Ink.card).overlay(Capsule().strokeBorder(Ink.rim))
                                .matchedGeometryEffect(id: "chosen", in: space)
                        }
                    }
                    .contentShape(Capsule())
                    .padding(.vertical, 4)
            }
            .buttonStyle(.plain)
            .padding(.vertical, -4)
            .accessibilityAddTraits(on ? [.isSelected, .isButton] : .isButton)
        }
    }
}

/// A large page title, as on the web's tethr-display.
struct PageTitle: View {
    var title: String
    var subtitle: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).displayFont(.page).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader)
            if let subtitle { Text(subtitle).font(Typo.small).foregroundStyle(Ink.text2) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// How far along something is: a thin track that fills in ink.
struct Meter: View {
    /// 0 to 1.
    var progress: Double
    var height: CGFloat = 4
    @Environment(\.motionMode) private var mode

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Ink.inset)
                Capsule().fill(Ink.text).frame(width: max(height, geo.size.width * min(max(progress, 0), 1)))
            }
        }
        .frame(height: height)
        .motion(Motion.move, value: progress)
    }
}

/// A plain error line with a retry.
struct ErrorLine: View {
    var message: String
    var retry: (() -> Void)?
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusDot(tone: .bad).onFirstLine(Typo.small)
            Text(message).font(Typo.small).foregroundStyle(Ink.text2)
            Spacer(minLength: 0)
            if let retry { Button("Try again", action: retry).buttonStyle(.pill(.ghost, compact: true)) }
        }
        .padding(14)
        .card(radius: Radius.inner)
        .onAppear { Speak.say(message) }
    }
}

/// A row of buttons that becomes a column when they don't fit side by side (large
/// text sizes, small phones), so no label is ever cut off.
struct ButtonRow<Content: View>: View {
    var spacing: CGFloat = 8
    @ViewBuilder var content: () -> Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: spacing) { content() }
            // Stacked, each button fills the column (as in a system alert): one width, one edge,
            // and the most room a long label can get before it wraps.
            VStack(alignment: .leading, spacing: spacing) { content() }
                .environment(\.buttonsStacked, true)
        }
    }
}

extension EnvironmentValues {
    /// Inside a `ButtonRow` that had to stack its buttons.
    @Entry var buttonsStacked = false
}

/// A mark (a status dot, a small glyph) on the first line of the words beside it, at every text size.
/// It sits in the middle of an invisible line of the same font, so a row aligned on
/// `.firstTextBaseline` puts it level with the first line, however many lines follow.
struct FirstLineMark: ViewModifier {
    var font: Font

    func body(content: Content) -> some View {
        ZStack {
            Text(verbatim: "X").font(font).fixedSize().frame(width: 0).hidden()
            content
        }
    }
}

extension View {
    /// Level with the first line of text set in `font` (in a row aligned on `.firstTextBaseline`).
    func onFirstLine(_ font: Font) -> some View { modifier(FirstLineMark(font: font)) }
}

/// A pill that stays a pill when a large text size wraps its label: a capsule on one line, and on
/// two or three a box with the same round ends, never a swollen oval.
struct PillShape: InsettableShape {
    /// Half the pill's height on one line.
    var endRadius: CGFloat
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let box = rect.insetBy(dx: inset, dy: inset)
        let end = max(0, endRadius - inset)
        if box.height / 2 <= end + 0.5 { return Capsule().path(in: box) }
        return RoundedRectangle(cornerRadius: end, style: .continuous).path(in: box)
    }

    func inset(by amount: CGFloat) -> PillShape {
        var shape = self
        shape.inset += amount
        return shape
    }
}

/// Something you did didn't work: stays until you close it or the next action works.
struct ActionErrorBar: View {
    var message: String
    var dismiss: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            StatusDot(tone: .bad).onFirstLine(Typo.small)
            Text(message).font(Typo.small).foregroundStyle(Ink.text).frame(maxWidth: .infinity, alignment: .leading)
            Button(action: dismiss) {
                Image(systemName: "xmark").font(Glyph.font(.p11, .medium)).foregroundStyle(Ink.text2)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss")
            .padding(.vertical, -12)
            .onFirstLine(Typo.small)
        }
        .padding(.leading, 14)
        .padding(.vertical, 10)
        .card(radius: Radius.inner)
        .accessibilityElement(children: .combine)
        .onAppear { UIAccessibility.post(notification: .announcement, argument: message) }
    }
}

/// An error inside a list: a status dot and plain text (colour is for the dot only).
struct ErrorText: View {
    var message: String
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            StatusDot(tone: .bad).onFirstLine(Typo.small)
            Text(message).font(Typo.small).foregroundStyle(Ink.text2)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Lays out its one child as it is and answers no alignment questions about it. A stack asking where
/// a growing text field's leading or bottom edge is would make the field lay out all its text again,
/// once per question and once per level of stacks; with accessibility on (VoiceOver, UI tests) that
/// became the whole frame on iOS 26. The child sits where its frame says, which is where it sat anyway.
struct AlignmentBarrier: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(proposal) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(bounds.size))
    }

    func explicitAlignment(of guide: HorizontalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGFloat? { nil }

    func explicitAlignment(of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGFloat? { nil }
}

extension View {
    /// See `AlignmentBarrier`: for text fields that grow with their text.
    func alignmentBarrier() -> some View { AlignmentBarrier { self } }
}

/// Something that scrolls sideways (a wide table, a code block, a row of chips). It moves only when
/// what it holds is wider than the screen: a short one doesn't slide under a sideways drag (Mark,
/// 2026-12-03: "I can drag side to side on the chat"). The only horizontal scroller in the app.
struct SidewaysScroll<Content: View>: View {
    var indicators = true
    @ViewBuilder var content: Content
    /// Which sides have more off screen. A soft fade at that edge says so (a table cut off mid-word
    /// looked broken, not scrollable); it goes once you reach that end.
    @State private var more = SidesWithMore()

    var body: some View {
        ScrollView(.horizontal, showsIndicators: indicators) { content }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .onScrollGeometryChange(for: SidesWithMore.self) { g in
                SidesWithMore(
                    leading: g.contentOffset.x > -g.contentInsets.leading + 1,
                    trailing: g.contentOffset.x + g.containerSize.width < g.contentSize.width + g.contentInsets.trailing - 1
                )
            } action: { _, now in more = now }
            .mask {
                HStack(spacing: 0) {
                    Ink.maskRamp.frame(width: more.leading ? 18 : 0)
                    Ink.mask
                    Ink.maskRamp.scaleEffect(x: -1).frame(width: more.trailing ? 28 : 0)
                }
            }
            .motion(Motion.fade, value: more)
    }
}

struct SidesWithMore: Equatable {
    var leading = false
    var trailing = false
}
