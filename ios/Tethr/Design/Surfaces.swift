import SwiftUI

// The brand's surfaces (2026-12-03 pass, Mark: "a 2027 app, not an iPhone 4S"):
//   ground (the app stage) · card (the one surface for content: solid card colour and a hairline,
//   never a shadow: things in the flow don't float) · floating chrome (the dock, the composer, round
//   header buttons: Liquid Glass on iOS 26, a material before it, with a shadow because they float) ·
//   well (a recessed area inside a card).
// With Reduce Transparency on, every translucent surface becomes the solid card colour (principle 8).

/// Corner radii. Not brand-locked (B10); one scale so nothing is off by two points.
enum Radius {
    /// Small boxes inside a card: copy boxes, code.
    static let small: CGFloat = 8
    /// Tiles, wells, fields and chips inside a card.
    static let inner: CGFloat = 14
    /// Cards and grouped lists.
    static let card: CGFloat = 22
}

/// A card: content on the page.
struct CardSurface: ViewModifier {
    var radius: CGFloat = Radius.card

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(Ink.card, in: shape)
            .overlay(shape.strokeBorder(Ink.rim, lineWidth: 1))
    }
}

/// Chrome that floats over the content. The shadow is cast by the shape alone.
struct FloatingSurface<S: InsettableShape>: ViewModifier {
    var shape: S
    @Environment(\.surfaceMode) private var surface

    func body(content: Content) -> some View {
        if surface == .solid {
            content
                .background { shape.fill(Ink.card).shadow(color: Ink.shadow, radius: 18, y: 8) }
                .overlay(shape.strokeBorder(Ink.rimStrong, lineWidth: 1))
        } else if #available(iOS 26.0, *) {
            content.glassEffect(.regular, in: shape)
        } else {
            content
                .background { shape.fill(.ultraThinMaterial).shadow(color: Ink.shadow, radius: 18, y: 8) }
                .overlay(shape.strokeBorder(Ink.rim, lineWidth: 1))
        }
    }
}

/// A frost tile: a quiet translucent panel (the prototype's page surface; kept for the gallery and
/// small tiles).
struct Frost: ViewModifier {
    var radius: CGFloat = 14
    @Environment(\.surfaceMode) private var surface

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(surface == .solid ? Ink.card : Ink.frost, in: shape)
            .overlay(shape.strokeBorder(Ink.rim, lineWidth: 1))
    }
}

/// The prototype's glass card (blur, gradient rim, shadow over the whole card). Screens now use
/// `card()` for content and `floating(in:)` for chrome; this stays for the gallery's comparison.
struct GlassSurface: ViewModifier {
    var radius: CGFloat = 16
    @Environment(\.surfaceMode) private var surface

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background {
                if surface == .solid {
                    shape.fill(Ink.card)
                } else {
                    shape.fill(.ultraThinMaterial)
                }
            }
            .overlay(shape.strokeBorder(LinearGradient(colors: [Ink.rimHi, Ink.rim], startPoint: .top, endPoint: .bottom), lineWidth: 1))
            .shadow(color: Ink.shadow, radius: 18, y: 8)
    }
}

/// A well: a recessed area inside a card.
struct Inset: ViewModifier {
    var radius: CGFloat = 10
    func body(content: Content) -> some View {
        content.background(Ink.inset, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
}

extension View {
    func card(radius: CGFloat = Radius.card) -> some View { modifier(CardSurface(radius: radius)) }
    func floating<S: InsettableShape>(in shape: S) -> some View { modifier(FloatingSurface(shape: shape)) }
    func frost(radius: CGFloat = 14) -> some View { modifier(Frost(radius: radius)) }
    func glass(radius: CGFloat = 16) -> some View { modifier(GlassSurface(radius: radius)) }
    func inset(radius: CGFloat = 10) -> some View { modifier(Inset(radius: radius)) }
    /// The app's stage behind every screen.
    func tethrGround() -> some View { background(Ink.ground.ignoresSafeArea()) }
    /// For a page with no navigation bar: the clock and battery stay clear of what scrolls under them.
    func statusBarScrim() -> some View { overlay(alignment: .top) { StatusBarScrim() } }
    /// List rows on the brand's card colour instead of the system's white or black.
    func brandRows() -> some View { listRowBackground(Ink.cardVeil) }
    /// The page's side margins and top, the same on every screen.
    func pageMargins() -> some View { padding(.horizontal, Page.margin).padding(.top, 8).padding(.bottom, 24) }
}

/// Page layout numbers.
enum Page {
    static let margin: CGFloat = 20
    /// Between sections of a page.
    static let sectionGap: CGFloat = 28
    /// Inside a card.
    static let cardPadding: CGFloat = 18
}

/// The ground drawn behind the status bar, solid behind the clock and fading out at the bar's foot, so
/// text scrolled up under it never runs into the time. It stays inside the status bar's own height.
private struct StatusBarScrim: View {
    var body: some View {
        // A frame with no height at the top of the safe area that grows up into the status bar only.
        Ink.ground
            .mask {
                LinearGradient(stops: [.init(color: Ink.mask, location: 0), .init(color: Ink.mask, location: 0.7), .init(color: .clear, location: 1)],
                               startPoint: .top, endPoint: .bottom)
            }
            .ignoresSafeArea(edges: .top)
            .frame(height: 0)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
