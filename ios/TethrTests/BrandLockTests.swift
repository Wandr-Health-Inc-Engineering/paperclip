import SwiftUI
import UIKit
import XCTest
@testable import Tethr

/// The brand is locked (docs/design/TETHR_VISION.md): every token in Tethr/Design/Tokens.swift and
/// every asset colour must equal docs/design/brand-lock.json, and the app bundles no typeface.
final class BrandLockTests: XCTestCase {
    private struct Lock: Decodable {
        struct ColorEntry: Decodable {
            let day: String
            let night: String
            let dayAlpha: Double?
            let nightAlpha: Double?
            let highDay: String?
            let highNight: String?
            let highDayAlpha: Double?
            let highNightAlpha: Double?
        }

        struct TypeEntry: Decodable {
            let style: String
            let weight: String
            let design: String?
        }

        struct Tracking: Decodable { let hero: Double; let page: Double; let sheet: Double }
        struct Glyphs: Decodable { let sizes: [Double] }

        struct Pending: Decodable {
            let colors: [String: ColorEntry]
            let type: [String: TypeEntry]
            let displayTracking: Tracking
            let glyphSizes: Glyphs
            let assets: [String: ColorEntry]
        }

        let colors: [String: ColorEntry]
        let type: [String: TypeEntry]
        let display: [String: Double]
        let figure: [String: Double]
        let assets: [String: ColorEntry]
        let pending: Pending
    }

    private static var lockURL: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("docs/design/brand-lock.json")
    }

    private func lock() throws -> Lock {
        try JSONDecoder().decode(Lock.self, from: Data(contentsOf: Self.lockURL))
    }

    private func hex(_ s: String) -> UInt32 { UInt32(s, radix: 16) ?? .max }

    private static let traits: [(name: String, dark: Bool, high: Bool)] = [
        ("Day", false, false), ("Night", true, false), ("Day, more contrast", false, true), ("Night, more contrast", true, true),
    ]

    private func rgba(_ color: UIColor, dark: Bool, high: Bool) -> [Int] {
        let t = UITraitCollection { $0.userInterfaceStyle = dark ? .dark : .light; $0.accessibilityContrast = high ? .high : .normal }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.resolvedColor(with: t).getRed(&r, green: &g, blue: &b, alpha: &a)
        return [r, g, b, a].map { Int(($0 * 1000).rounded()) }
    }

    private func expected(_ e: Lock.ColorEntry, dark: Bool, high: Bool) -> [Int] {
        let base: String = dark ? e.night : e.day
        let raised: String? = dark ? e.highNight : e.highDay
        let baseAlpha: Double = (dark ? e.nightAlpha : e.dayAlpha) ?? 1
        let raisedAlpha: Double? = dark ? e.highNightAlpha : e.highDayAlpha
        let h: String = high ? (raised ?? base) : base
        let a: Double = high ? (raisedAlpha ?? baseAlpha) : baseAlpha
        return rgba(UIColor(hex: hex(h), alpha: CGFloat(a)), dark: dark, high: high)
    }

    func testEveryColourTokenIsLocked() throws {
        let lock = try lock()
        let locked = lock.colors.merging(lock.pending.colors) { a, _ in a }
        XCTAssertEqual(Set(Ink.Spec.all.keys), Set(locked.keys), "a colour token was added or removed without brand-lock.json")
        for (name, entry) in locked {
            let spec = try XCTUnwrap(Ink.Spec.all[name], name)
            for t in Self.traits {
                XCTAssertEqual(rgba(spec.uiColor, dark: t.dark, high: t.high), expected(entry, dark: t.dark, high: t.high), "\(name), \(t.name)")
            }
        }
    }

    func testStatusColoursAreOnlyTheFiveDots() throws {
        let tones: [Tone] = [.ok, .warn, .changes, .bad, .live, .idle, .paused]
        let used = Set(tones.map { "\($0.spec.day)-\($0.spec.night)" })
        let dots = Set([Ink.Spec.ok, Ink.Spec.warn, Ink.Spec.bad, Ink.Spec.live, Ink.Spec.idle].map { "\($0.day)-\($0.night)" })
        XCTAssertEqual(used, dots)
    }

    func testTypeIsLocked() throws {
        let lock = try lock()
        let locked = lock.type.merging(lock.pending.type) { a, _ in a }
        XCTAssertEqual(Set(Typo.Spec.all.keys), Set(locked.keys), "a text style was added or removed without brand-lock.json")
        for (name, entry) in locked {
            let spec = try XCTUnwrap(Typo.Spec.all[name], name)
            XCTAssertEqual(styleName(spec.style), entry.style, name)
            XCTAssertEqual(weightName(spec.weight), entry.weight, name)
            XCTAssertEqual(spec.design == .monospaced ? "monospaced" : "default", entry.design ?? "default", name)
        }
        // The brand's weights stop at medium for text styles.
        for (name, spec) in Typo.Spec.all {
            XCTAssertTrue(["ultraLight", "thin", "light", "regular", "medium"].contains(weightName(spec.weight)), name)
        }
    }

    func testDisplayFigureAndGlyphSizesAreLocked() throws {
        let lock = try lock()
        XCTAssertEqual(lock.display, ["hero": 40, "page": 30, "sheet": 24])
        XCTAssertEqual(Display.hero.rawValue, CGFloat(lock.display["hero"] ?? 0))
        XCTAssertEqual(Display.page.rawValue, CGFloat(lock.display["page"] ?? 0))
        XCTAssertEqual(Display.sheet.rawValue, CGFloat(lock.display["sheet"] ?? 0))
        XCTAssertEqual(Display.hero.tracking, CGFloat(lock.pending.displayTracking.hero))
        XCTAssertEqual(Display.page.tracking, CGFloat(lock.pending.displayTracking.page))
        XCTAssertEqual(Display.sheet.tracking, CGFloat(lock.pending.displayTracking.sheet))
        XCTAssertEqual(Figure.tile.rawValue, CGFloat(lock.figure["tile"] ?? 0))
        XCTAssertEqual(Figure.metric.rawValue, CGFloat(lock.figure["metric"] ?? 0))
        XCTAssertEqual(Glyph.Size.allCases.map { Double($0.rawValue) }, lock.pending.glyphSizes.sizes)
        // Navigation bar titles are the page size (Mark, 2026-12-02).
        XCTAssertEqual(UIType.navLargeTitle.pointSize, UIFontMetrics(forTextStyle: .largeTitle).scaledValue(for: Display.page.rawValue), accuracy: 0.5)
    }

    func testAssetColoursAreLocked() throws {
        let lock = try lock()
        let assets = lock.assets.merging(lock.pending.assets) { a, _ in a }
        for (name, entry) in assets {
            let color = try XCTUnwrap(UIColor(named: name, in: .main, compatibleWith: nil), name)
            for t in Self.traits where !t.high {
                XCTAssertEqual(rgba(color, dark: t.dark, high: false), expected(entry, dark: t.dark, high: false), "\(name), \(t.name)")
            }
        }
        // The launch screen is the app's ground, so launch hands over with no step.
        let launch = try XCTUnwrap(UIColor(named: "LaunchGround", in: .main, compatibleWith: nil))
        for dark in [false, true] {
            XCTAssertEqual(rgba(launch, dark: dark, high: false), rgba(Ink.Spec.ground.uiColor, dark: dark, high: false))
        }
    }

    func testTheAppBundlesNoTypeface() throws {
        XCTAssertNil(Bundle.main.object(forInfoDictionaryKey: "UIAppFonts"))
        let files = FileManager.default.enumerator(at: Bundle.main.bundleURL, includingPropertiesForKeys: nil)
        let fonts = (files?.allObjects as? [URL] ?? []).filter { ["ttf", "otf", "ttc", "woff", "woff2"].contains($0.pathExtension.lowercased()) }
        XCTAssertEqual(fonts.map(\.lastPathComponent), [])
    }

    private func styleName(_ s: Font.TextStyle) -> String {
        switch s {
        case .largeTitle: "largeTitle"
        case .title: "title"
        case .title2: "title2"
        case .title3: "title3"
        case .headline: "headline"
        case .subheadline: "subheadline"
        case .body: "body"
        case .callout: "callout"
        case .footnote: "footnote"
        case .caption: "caption"
        case .caption2: "caption2"
        default: "other"
        }
    }

    private func weightName(_ w: Font.Weight) -> String {
        switch w {
        case .ultraLight: "ultraLight"
        case .thin: "thin"
        case .light: "light"
        case .regular: "regular"
        case .medium: "medium"
        case .semibold: "semibold"
        case .bold: "bold"
        case .heavy: "heavy"
        case .black: "black"
        default: "other"
        }
    }
}

/// Every text colour stays readable on every surface it sits on, in every appearance (WCAG 2.1 AA:
/// 4.5:1 for text, from the token values themselves).
final class ContrastTests: XCTestCase {
    private func components(_ spec: ColorSpec, dark: Bool, high: Bool) -> (rgb: [Double], alpha: Double) {
        let r = spec.resolved(dark: dark, high: high)
        let rgb = [Double((r.hex >> 16) & 0xFF), Double((r.hex >> 8) & 0xFF), Double(r.hex & 0xFF)].map { $0 / 255 }
        return (rgb, Double(r.alpha))
    }

    /// A translucent colour laid over an opaque one.
    private func over(_ top: (rgb: [Double], alpha: Double), _ bottom: [Double]) -> [Double] {
        zip(top.rgb, bottom).map { $0 * top.alpha + $1 * (1 - top.alpha) }
    }

    private func luminance(_ c: [Double]) -> Double {
        let l = c.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
        return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]
    }

    private func ratio(_ a: [Double], _ b: [Double]) -> Double {
        let (la, lb) = (luminance(a), luminance(b))
        return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
    }

    func testTextIsReadableOnEverySurface() {
        for dark in [false, true] {
            for high in [false, true] {
                let ground = components(Ink.Spec.ground, dark: dark, high: high).rgb
                let card = components(Ink.Spec.card, dark: dark, high: high).rgb
                let frost = over(components(Ink.Spec.frost, dark: dark, high: high), ground)
                let surfaces: [(String, [Double])] = [
                    ("ground", ground), ("card", card), ("frost", frost),
                    ("a well on frost", over(components(Ink.Spec.inset, dark: dark, high: high), frost)),
                    ("a well on a card", over(components(Ink.Spec.inset, dark: dark, high: high), card)),
                ]
                for (name, spec) in [("text", Ink.Spec.text), ("text2", Ink.Spec.text2), ("text3", Ink.Spec.text3)] {
                    let fg = components(spec, dark: dark, high: high).rgb
                    for (surface, bg) in surfaces {
                        XCTAssertGreaterThanOrEqual(ratio(fg, bg), 4.5, "\(name) on \(surface), \(dark ? "Night" : "Day")\(high ? ", more contrast" : "")")
                    }
                }
                let onPrimary = components(Ink.Spec.onPrimary, dark: dark, high: high).rgb
                let primary = components(Ink.Spec.primary, dark: dark, high: high).rgb
                XCTAssertGreaterThanOrEqual(ratio(onPrimary, primary), 4.5)
            }
        }
    }
}
