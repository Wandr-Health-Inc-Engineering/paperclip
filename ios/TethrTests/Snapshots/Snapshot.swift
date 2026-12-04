import SwiftUI
import UIKit
import XCTest
@testable import Tethr

/// tethr's own snapshot helper (no outside package). A view is laid out at a phone's width in a real
/// window, drawn at 2x, and compared with a baseline PNG in `__baselines__/<iOS major>/`.
///
/// - Record: run the tests with `TEST_RUNNER_SNAPSHOT_RECORD=1` (xcodebuild passes it on as
///   `SNAPSHOT_RECORD`). A missing baseline is recorded and the test fails once, so a new snapshot
///   is always looked at before it is trusted.
/// - Tolerance: at most 1% of pixels may differ (by more than 3 of 255 in any channel).
/// - Failures write the new image and a difference image to `__failures__/` (not in git).
/// - Loops are drawn still (calm motion), so a frame is the same every run.
@MainActor
enum Snapshot {
    struct Look: CustomStringConvertible {
        var dark: Bool
        var size: UIContentSizeCategory
        var surface: SurfaceMode = .glass
        var highContrast = false

        var description: String {
            var parts = [dark ? "night" : "day", size == .large ? "default" : size == .accessibilityExtraLarge ? "ax3" : size.rawValue]
            if surface == .solid { parts.append("solid") }
            if highContrast { parts.append("contrast") }
            return parts.joined(separator: "-")
        }

        static let day = Look(dark: false, size: .large)
        static let night = Look(dark: true, size: .large)
        static let dayAX3 = Look(dark: false, size: .accessibilityExtraLarge)
        static let nightAX3 = Look(dark: true, size: .accessibilityExtraLarge)
        /// Day and Night at the default size and at accessibility size 3.
        static let standard: [Look] = [day, night, dayAX3, nightAX3]
    }

    static let width: CGFloat = 390
    static let scale: CGFloat = 2
    static let pixelTolerance = 3
    static let fraction = 0.01

    private static var folder: URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent() }
    private static var osMajor: String { String(ProcessInfo.processInfo.operatingSystemVersion.majorVersion) }
    private static var recording: Bool { ProcessInfo.processInfo.environment["SNAPSHOT_RECORD"] == "1" }

    /// Compare `view` in each look with its baseline.
    static func assert<V: View>(_ view: V, named name: String, looks: [Look] = Look.standard, file: StaticString = #filePath, line: UInt = #line) {
        for look in looks {
            let label = "\(name)-\(look)"
            guard let image = render(view, look: look) else {
                XCTFail("\(label): could not draw the view", file: file, line: line)
                continue
            }
            let baseline = folder.appendingPathComponent("__baselines__/\(osMajor)/\(label).png")
            let fm = FileManager.default
            if recording || !fm.fileExists(atPath: baseline.path) {
                try? fm.createDirectory(at: baseline.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? image.pngData()?.write(to: baseline)
                if !recording { XCTFail("\(label): no baseline yet, recorded one. Look at it, then run again.", file: file, line: line) }
                continue
            }
            guard let old = UIImage(contentsOfFile: baseline.path), let difference = compare(image, old) else {
                XCTFail("\(label): the baseline could not be read", file: file, line: line)
                continue
            }
            if difference.sizeChanged || difference.fraction > fraction {
                let failures = folder.appendingPathComponent("__failures__/\(osMajor)")
                try? fm.createDirectory(at: failures, withIntermediateDirectories: true)
                try? image.pngData()?.write(to: failures.appendingPathComponent("\(label).png"))
                try? difference.image?.pngData()?.write(to: failures.appendingPathComponent("\(label)-diff.png"))
                let what = difference.sizeChanged ? "the size changed" : String(format: "%.2f%% of pixels differ", difference.fraction * 100)
                XCTFail("\(label): \(what); see TethrTests/Snapshots/__failures__/\(osMajor)", file: file, line: line)
            }
        }
    }

    static func render<V: View>(_ view: V, look: Look) -> UIImage? {
        let root = view
            .environment(\.motionMode, .calm)
            .environment(\.surfaceMode, look.surface)
            .frame(width: width)
            .fixedSize(horizontal: false, vertical: true)
            .tethrGround()
        let host = UIHostingController(rootView: root)
        // A component is drawn on its own, not under a status bar.
        host.safeAreaRegions = []
        host.overrideUserInterfaceStyle = look.dark ? .dark : .light
        host.traitOverrides.preferredContentSizeCategory = look.size
        host.traitOverrides.accessibilityContrast = look.highContrast ? .high : .normal
        host.view.backgroundColor = Ink.Spec.ground.uiColor

        // A window draws only inside a scene; the test host (the app) has one.
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: width, height: 2000)
        window.overrideUserInterfaceStyle = host.overrideUserInterfaceStyle
        window.rootViewController = host
        window.isHidden = false
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        let height = ceil(host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height)
        guard height > 0 else { return nil }
        window.frame = CGRect(x: 0, y: 0, width: width, height: height)
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        // Let SwiftUI commit its first frame.
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))

        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = true
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        return image
    }

    private struct Difference {
        var fraction: Double
        var sizeChanged: Bool
        var image: UIImage?
    }

    private static func pixels(_ image: UIImage) -> (data: [UInt8], width: Int, height: Int)? {
        guard let cg = image.cgImage else { return nil }
        let (w, h) = (cg.width, cg.height)
        var data = [UInt8](repeating: 0, count: w * h * 4)
        let drawn = data.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            else { return false }
            context.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        return drawn ? (data, w, h) : nil
    }

    private static func compare(_ new: UIImage, _ old: UIImage) -> Difference? {
        guard let a = pixels(new), let b = pixels(old) else { return nil }
        guard a.width == b.width, a.height == b.height else { return Difference(fraction: 1, sizeChanged: true, image: nil) }
        var changed = 0
        var marks = [UInt8](repeating: 255, count: a.data.count)
        for i in stride(from: 0, to: a.data.count, by: 4) {
            var differs = false
            for c in 0 ..< 3 where abs(Int(a.data[i + c]) - Int(b.data[i + c])) > pixelTolerance { differs = true }
            if differs {
                changed += 1
                marks[i] = 255; marks[i + 1] = 0; marks[i + 2] = 0
            } else {
                // The old image, faded, so the changed pixels stand out.
                for c in 0 ..< 3 { marks[i + c] = UInt8(155 + Int(b.data[i + c]) * 100 / 255) }
            }
        }
        let image: UIImage? = marks.withUnsafeMutableBytes { buffer in
            CGContext(data: buffer.baseAddress, width: a.width, height: a.height, bitsPerComponent: 8, bytesPerRow: a.width * 4,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?
                .makeImage().map { UIImage(cgImage: $0) }
        }
        return Difference(fraction: Double(changed) / Double(a.width * a.height), sizeChanged: false, image: image)
    }
}
