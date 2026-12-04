import SwiftUI
import UIKit

/// Full motion, or the calm version for Reduce Motion (principle 8).
enum MotionMode: Equatable {
    case full, calm

    /// The mode right now, for code outside a view. `-calm` forces it (tests, review captures).
    @MainActor static var current: MotionMode {
        if LaunchFlags.calm { return .calm }
        return UIAccessibility.isReduceMotionEnabled ? .calm : .full
    }
}

/// Glass (blurred, see-through), or solid for Reduce Transparency.
enum SurfaceMode: Equatable {
    case glass, solid
}

enum LaunchFlags {
    static let calm = CommandLine.arguments.contains("-calm")
    static let solid = CommandLine.arguments.contains("-solid")
    static let gallery = CommandLine.arguments.contains("-gallery")
}

private struct MotionModeKey: EnvironmentKey {
    static let defaultValue: MotionMode = .full
}

private struct SurfaceModeKey: EnvironmentKey {
    static let defaultValue: SurfaceMode = .glass
}

extension EnvironmentValues {
    var motionMode: MotionMode {
        get { self[MotionModeKey.self] }
        set { self[MotionModeKey.self] = newValue }
    }

    var surfaceMode: SurfaceMode {
        get { self[SurfaceModeKey.self] }
        set { self[SurfaceModeKey.self] = newValue }
    }
}

extension View {
    /// Set once at the root (and on each sheet, which gets a fresh environment from its presenter
    /// in some cases): the motion and surface modes from the system settings or the launch flags.
    func motionRoot() -> some View { modifier(MotionRoot()) }
}

private struct MotionRoot: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        content
            .environment(\.motionMode, LaunchFlags.calm || reduceMotion ? .calm : .full)
            .environment(\.surfaceMode, LaunchFlags.solid || reduceTransparency ? .solid : .glass)
    }
}
