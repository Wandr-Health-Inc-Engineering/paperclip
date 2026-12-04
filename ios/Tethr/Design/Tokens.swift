import SwiftUI
import UIKit

// tethr's brand, "Smoked Glass" (paperclip ui/src/styles/tethr-theme.css): warm neutrals only,
// frosted panels over warm ink, thin type and big light figures. Colour appears only as small status
// dots, one meaning each.
//
// This is the ONLY file that builds a Color or a Font (scripts/brand-lint.sh fails the build on one
// built anywhere else; the marks in Tethr/Motion/Loops draw with alphas of these inks). Every value is
// locked in docs/design/brand-lock.json and checked by TethrTests/BrandLockTests.swift.
//
// Values marked "B<n>" wait on Mark (docs/design/MOTION_PLAN.md, section 4.7). They are kept exactly as
// the prototype had them; don't fold or rename them until he answers.

// MARK: - Colour

/// A colour with a Day and a Night value. With Increase Contrast on, `highDay`/`highNight` (text)
/// replace the colour, and `highDayAlpha`/`highNightAlpha` (hairlines, frost) replace the alpha.
struct ColorSpec: Equatable {
    var day: UInt32
    var night: UInt32
    var dayAlpha: CGFloat = 1
    var nightAlpha: CGFloat = 1
    var highDay: UInt32? = nil
    var highNight: UInt32? = nil
    var highDayAlpha: CGFloat? = nil
    var highNightAlpha: CGFloat? = nil

    /// The colour and alpha for one appearance.
    func resolved(dark: Bool, high: Bool) -> (hex: UInt32, alpha: CGFloat) {
        let hex = dark ? (high ? highNight ?? night : night) : (high ? highDay ?? day : day)
        let alpha = dark ? (high ? highNightAlpha ?? nightAlpha : nightAlpha) : (high ? highDayAlpha ?? dayAlpha : dayAlpha)
        return (hex, alpha)
    }

    /// The same colour at another alpha (both appearances).
    func at(alpha: CGFloat) -> ColorSpec {
        ColorSpec(day: day, night: night, dayAlpha: alpha, nightAlpha: alpha, highDay: highDay, highNight: highNight)
    }

    var uiColor: UIColor {
        let spec = self
        return UIColor { traits in
            let r = spec.resolved(dark: traits.userInterfaceStyle == .dark, high: traits.accessibilityContrast == .high)
            return UIColor(hex: r.hex, alpha: r.alpha)
        }
    }

    var color: Color { Color(uiColor: uiColor) }
}

extension UIColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

enum Ink {
    /// Every colour token, by the name brand-lock.json uses.
    enum Spec {
        /// The app's stage, a shade under the page (web: --tethr-ground). Also the launch screen.
        static let ground = ColorSpec(day: 0xD9D6D1, night: 0x0F0D0B)
        /// The web's page colour (--background). B2: unused in the app; waiting on Mark.
        static let page = ColorSpec(day: 0xE9E7E3, night: 0x0B0A09)
        /// Opaque reading surfaces (web: --card).
        static let card = ColorSpec(day: 0xF4F3F0, night: 0x151311)
        static let text = ColorSpec(day: 0x161412, night: 0xEEE9E2)
        // Day text2/text3 are a step darker than the web's so small text on the stage passes 4.5:1.
        static let text2 = ColorSpec(day: 0x4E4943, night: 0xA39C92, highDay: 0x3A3632, highNight: 0xC4BDB2)
        static let text3 = ColorSpec(day: 0x605B54, night: 0x857E75, highDay: 0x4E4943, highNight: 0xA39C92)
        /// The brightest neutral: ink on Day, bone on Night (B3, B4: near twins of text and card).
        static let primary = ColorSpec(day: 0x161412, night: 0xECE6DC)
        static let onPrimary = ColorSpec(day: 0xF4F2EE, night: 0x12100E)
        static let rim = ColorSpec(day: 0x161412, night: 0xFFF4E6, dayAlpha: 0.09, nightAlpha: 0.10, highDayAlpha: 0.3, highNightAlpha: 0.32)
        static let rimStrong = ColorSpec(day: 0x161412, night: 0xFFF4E6, dayAlpha: 0.17, nightAlpha: 0.18, highDayAlpha: 0.45, highNightAlpha: 0.45)
        static let rimHi = ColorSpec(day: 0xFFFFFF, night: 0xFFF4E6, dayAlpha: 0.85, nightAlpha: 0.08)
        /// Frost: translucent panels on the ground (web: tethr-panel).
        static let frost = ColorSpec(day: 0xFFFFFF, night: 0xFFF4E6, dayAlpha: 0.46, nightAlpha: 0.035, highDayAlpha: 0.7, highNightAlpha: 0.09)
        static let inset = ColorSpec(day: 0x161412, night: 0x000000, dayAlpha: 0.045, nightAlpha: 0.28)

        // Status dots only, one meaning each.
        static let ok = ColorSpec(day: 0x2F6B45, night: 0x8FB59A)
        static let warn = ColorSpec(day: 0x8A5A12, night: 0xD9AE6A)
        static let bad = ColorSpec(day: 0x9A3B25, night: 0xD98A73)
        static let live = ColorSpec(day: 0x2D63B5, night: 0x8FB0E3)
        static let idle = ColorSpec(day: 0x8C867E, night: 0x7A746C)

        // One-off values in the prototype, kept exactly (B14: waiting on Mark to name or fold them).
        /// The shadow under glass cards.
        static let shadow = ColorSpec(day: 0x000000, night: 0x000000, dayAlpha: 0.10, nightAlpha: 0.10)
        /// List rows on the card colour, slightly see-through.
        static let cardVeil = card.at(alpha: 0.78)
        /// The analytics trend's fill: text at 12% fading to nothing.
        static let chartFillTop = text.at(alpha: 0.12)
        static let chartFillBottom = text.at(alpha: 0)
        /// The rings around a status mark: the dot's colour at half strength (status dots only).
        static let ringAlpha: CGFloat = 0.5

        /// Every token by name, for the lock test.
        static let all: [String: ColorSpec] = [
            "ground": ground, "page": page, "card": card, "text": text, "text2": text2, "text3": text3,
            "primary": primary, "onPrimary": onPrimary, "rim": rim, "rimStrong": rimStrong, "rimHi": rimHi,
            "frost": frost, "inset": inset, "ok": ok, "warn": warn, "bad": bad, "live": live, "idle": idle,
            "shadow": shadow, "cardVeil": cardVeil, "chartFillTop": chartFillTop, "chartFillBottom": chartFillBottom,
        ]
    }

    static let ground = Spec.ground.color
    static let page = Spec.page.color
    static let card = Spec.card.color
    static let text = Spec.text.color
    static let text2 = Spec.text2.color
    static let text3 = Spec.text3.color
    static let primary = Spec.primary.color
    static let onPrimary = Spec.onPrimary.color
    static let rim = Spec.rim.color
    static let rimStrong = Spec.rimStrong.color
    static let rimHi = Spec.rimHi.color
    static let frost = Spec.frost.color
    static let inset = Spec.inset.color
    static let ok = Spec.ok.color
    static let warn = Spec.warn.color
    static let bad = Spec.bad.color
    static let live = Spec.live.color
    static let idle = Spec.idle.color
    static let shadow = Spec.shadow.color
    static let cardVeil = Spec.cardVeil.color
    static let chartFill = LinearGradient(colors: [Spec.chartFillTop.color, Spec.chartFillBottom.color], startPoint: .top, endPoint: .bottom)
    /// A gradient from the ground to nothing (for edge fades over scrolling content).
    static let groundFade = LinearGradient(colors: [ground, Spec.ground.at(alpha: 0).color], startPoint: .top, endPoint: .bottom)
    /// The opaque value of a mask. Never drawn.
    static let mask = Color.black
    /// A mask's soft edge, from nothing (leading) to opaque (trailing). Never drawn.
    static let maskRamp = LinearGradient(colors: [.clear, mask], startPoint: .leading, endPoint: .trailing)

    /// UIKit's copies, for bar appearances.
    static let primaryUI = Spec.primary.uiColor
    static let onPrimaryUI = Spec.onPrimary.uiColor
}

/// What a status dot means. One colour per meaning, never decoration.
enum Tone: Equatable {
    case ok, warn, changes, bad, live, idle, paused

    var spec: ColorSpec {
        switch self {
        case .ok: Ink.Spec.ok
        case .warn, .changes: Ink.Spec.warn
        case .bad: Ink.Spec.bad
        case .live: Ink.Spec.live
        case .idle, .paused: Ink.Spec.idle
        }
    }

    var color: Color { spec.color }
    /// The ring around a dot or a done mark.
    var ring: Color { spec.at(alpha: Ink.Spec.ringAlpha).color }
}

// MARK: - Type

/// A text style that follows the phone's text size (Dynamic Type).
struct TypeSpec: Equatable {
    var style: Font.TextStyle
    var weight: Font.Weight = .regular
    var design: Font.Design = .default

    var font: Font { Font.system(style, design: design, weight: weight) }
}

/// SF Pro and SF Mono, the system fonts (Mark, 2026-12-02). Sizes are at the default text size
/// (body 15, small 13, caption 12, eyebrow 11) and all follow Dynamic Type.
enum Typo {
    enum Spec {
        static let title = TypeSpec(style: .body, weight: .medium)
        static let body = TypeSpec(style: .subheadline)
        static let bodyMedium = TypeSpec(style: .subheadline, weight: .medium)
        static let small = TypeSpec(style: .footnote)
        static let smallMedium = TypeSpec(style: .footnote, weight: .medium)
        static let caption = TypeSpec(style: .caption)
        static let eyebrow = TypeSpec(style: .caption2, weight: .medium, design: .monospaced)
        static let mono = TypeSpec(style: .caption, design: .monospaced)
        /// Markdown's top heading (B12: a size used nowhere else; waiting on Mark).
        static let heading = TypeSpec(style: .title3, weight: .medium)

        static let all: [String: TypeSpec] = [
            "title": title, "body": body, "bodyMedium": bodyMedium, "small": small, "smallMedium": smallMedium,
            "caption": caption, "eyebrow": eyebrow, "mono": mono, "heading": heading,
        ]
    }

    static let title = Spec.title.font
    static let body = Spec.body.font
    static let bodyMedium = Spec.bodyMedium.font
    static let small = Spec.small.font
    static let smallMedium = Spec.smallMedium.font
    static let caption = Spec.caption.font
    static let eyebrow = Spec.eyebrow.font
    static let mono = Spec.mono.font
    static let heading = Spec.heading.font

    // Fixed-size text in the prototype (B11: they don't follow the text size; waiting on Mark).
    /// The count on a round button's badge.
    static let badge = Font.system(size: 10, weight: .semibold).monospacedDigit()
    /// A person's initials in their circle.
    static let initials = Font.system(size: 12, weight: .medium)
    /// The initials of whom an agent answers to.
    static let initialsSmall = Font.system(size: 10, weight: .medium)
}

/// Page titles, light and tight (web: tethr-display). Mark, 2026-12-02: 40 on Connect, 30 for every
/// page title (navigation bars included), 24 on sheets.
enum Display: CGFloat, CaseIterable {
    case hero = 40, page = 30, sheet = 24

    /// Letter-spacing (B7: the prototype's values, waiting on Mark).
    var tracking: CGFloat {
        switch self {
        case .hero: -1
        case .page: -0.6
        case .sheet: 0
        }
    }
}

/// Big numbers, ultra-light with even digits (web: tethr-figure). The prototype draws them at 30
/// (stat tiles) and 38 (a metric's value).
enum Figure: CGFloat, CaseIterable {
    case tile = 30, metric = 38
}

/// SF Symbol sizes. B11: the prototype's sizes, waiting on Mark to fold them onto a short scale.
enum Glyph {
    enum Size: CGFloat, CaseIterable {
        case p9 = 9, p10 = 10, p11 = 11, p12 = 12, p15 = 15, p16 = 16, p20 = 20
    }

    static func font(_ size: Size, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size.rawValue, weight: weight)
    }

    /// An agent's symbol inside its round avatar.
    static func inAvatar(_ avatar: CGFloat) -> Font {
        .system(size: avatar * 0.42, weight: .regular)
    }
}

/// UIKit's fonts, for the navigation bars.
enum UIType {
    static var navLargeTitle: UIFont {
        UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: .systemFont(ofSize: Display.page.rawValue, weight: .light))
    }

    static var navTitle: UIFont {
        UIFontMetrics(forTextStyle: .headline).scaledFont(for: .systemFont(ofSize: 17, weight: .medium))
    }
}

/// A light display size that still follows the text size.
private struct ScaledFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    private let weight: Font.Weight
    private let digits: Bool
    private let tracking: CGFloat

    init(_ size: CGFloat, weight: Font.Weight, digits: Bool, tracking: CGFloat = 0) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: .largeTitle)
        self.weight = weight
        self.digits = digits
        self.tracking = tracking
    }

    func body(content: Content) -> some View {
        let font = Font.system(size: size, weight: weight)
        return content.font(digits ? font.monospacedDigit() : font).tracking(tracking)
    }
}

extension View {
    /// A page, hero or sheet title.
    func displayFont(_ display: Display = .page) -> some View {
        modifier(ScaledFont(display.rawValue, weight: .light, digits: false, tracking: display.tracking))
    }

    /// A big number.
    func figureFont(_ figure: Figure) -> some View {
        modifier(ScaledFont(figure.rawValue, weight: .ultraLight, digits: true))
    }
}
