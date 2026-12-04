import SwiftUI

/// The tab dock (Mark, 2026-12-03: the system tab bar read as years old). A floating capsule
/// (Liquid Glass on iOS 26, a material before it), thin icons, and the chosen tab grown into an ink
/// pill with its name: one shape that slides and resizes on the morph spring as you move between
/// tabs. The same on every iOS version.
struct Dock: View {
    @Binding var tab: AppModel.Tab
    var needsYou: Int
    @Namespace private var space
    @Environment(\.motionMode) private var mode

    struct Item: Identifiable {
        let tab: AppModel.Tab
        let id: String
        let title: String
        let symbol: String
    }

    static let items: [Item] = [
        Item(tab: .chat, id: "chat", title: "Chat", symbol: "bubble.left"),
        Item(tab: .needsYou, id: "needs", title: "Needs you", symbol: "hand.raised"),
        Item(tab: .team, id: "team", title: "Team", symbol: "person.2"),
        Item(tab: .analytics, id: "analytics", title: "Analytics", symbol: "chart.line.uptrend.xyaxis"),
        Item(tab: .more, id: "more", title: "More", symbol: "ellipsis"),
    ]

    /// Dock height plus the gap above it: what a screen leaves free at its foot.
    static let reserve: CGFloat = 70

    var body: some View {
        HStack(spacing: 2) {
            ForEach(Self.items) { item in button(item) }
        }
        .padding(5)
        .floating(in: Capsule())
        // Chrome stays chrome: past this size the long-press viewer shows each tab large.
        .dynamicTypeSize(...DynamicTypeSize.large)
        .accessibilityElement(children: .contain)
    }

    private func button(_ item: Item) -> some View {
        let on = tab == item.tab
        let badge = item.tab == .needsYou ? needsYou : 0
        return Button {
            guard !on else { return }
            Haptic.select.play()
            withMotion(Motion.morph, mode) { tab = item.tab }
        } label: {
            HStack(spacing: 7) {
                Image(systemName: item.symbol)
                    .font(Glyph.font(.p20))
                    .frame(width: 24, height: 24)
                    .overlay(alignment: .topTrailing) {
                        if badge > 0 && !on { count(badge, inverted: false).offset(x: 9, y: -7) }
                    }
                if on {
                    Text(item.title)
                        .font(Typo.smallMedium)
                        .lineLimit(1)
                        .fixedSize()
                        .transition(.swap)
                    if badge > 0 { count(badge, inverted: true).transition(.swap) }
                }
            }
            .foregroundStyle(on ? Ink.onPrimary : Ink.text2)
            .padding(.horizontal, on ? 16 : 12)
            .frame(minWidth: 48, minHeight: 46)
            .background {
                if on {
                    Capsule().fill(Ink.primary).matchedGeometryEffect(id: "chosen", in: space)
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.title)
        .accessibilityValue(badge > 0 ? "\(badge) waiting" : "")
        .accessibilityAddTraits(on ? [.isSelected, .isButton] : .isButton)
        .accessibilityIdentifier("dock.\(item.id)")
        .accessibilityShowsLargeContentViewer { Label(item.title, systemImage: item.symbol) }
    }

    /// A count: ink on the glass, or bone inside the chosen (ink) pill.
    private func count(_ n: Int, inverted: Bool) -> some View {
        RollingNumber(n > 99 ? "99+" : "\(n)", value: Double(min(n, 100)))
            .font(Typo.badge)
            .foregroundStyle(inverted ? Ink.primary : Ink.onPrimary)
            .padding(.horizontal, 5)
            .frame(minWidth: 17, minHeight: 17)
            .background(inverted ? Ink.onPrimary : Ink.primary, in: Capsule())
            .accessibilityHidden(true)
    }
}

extension EnvironmentValues {
    /// How much room a screen leaves at its foot for the dock (0 while the keyboard is up).
    @Entry var dockRoom: CGFloat = 0
}

/// Leaves the dock's room at a screen's foot. Applied inside each navigation stack (a stack
/// doesn't pass a safe-area inset from outside it on to its pages).
struct DockRoom: ViewModifier {
    @Environment(\.dockRoom) private var room
    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: room).allowsHitTesting(false) }
    }
}

extension View {
    func dockRoom() -> some View { modifier(DockRoom()) }
}
