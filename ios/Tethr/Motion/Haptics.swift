import UIKit

/// tethr's haptics (docs/design/TETHR_VISION.md, "Haptics"). One per action, at the moment the
/// interface commits; a second only when the outcome differs from what was shown (a failure).
/// Never for streaming text or scrolling. Outside Tethr/Motion no file makes a feedback generator.
enum Haptic: String, CaseIterable {
    /// Send, a primary button.
    case tap
    /// A tab, a choice, a switch, a segmented control.
    case select
    /// Approve, confirm.
    case commit
    /// A checklist tick (the last one is `success`).
    case tick
    case success
    /// A risky approval's second question appears.
    case warn
    /// The server refused or failed.
    case failure
    /// A card that needs you arrives while you watch.
    case arrive

    @MainActor func play() { HapticPlayer.shared.play(self) }
    /// Warm the generator on touch-down so the haptic lands with the animation.
    @MainActor func prepare() { HapticPlayer.shared.prepare(self) }
}

@MainActor
final class HapticPlayer {
    static let shared = HapticPlayer()

    /// Tests set this to count what played (and nothing reaches the hardware).
    var recorder: ((Haptic) -> Void)?

    private lazy var light = UIImpactFeedbackGenerator(style: .light)
    private lazy var rigid = UIImpactFeedbackGenerator(style: .rigid)
    private lazy var soft = UIImpactFeedbackGenerator(style: .soft)
    private lazy var selection = UISelectionFeedbackGenerator()
    private lazy var notice = UINotificationFeedbackGenerator()

    func play(_ haptic: Haptic) {
        if let recorder { recorder(haptic); return }
        switch haptic {
        case .tap: light.impactOccurred()
        case .select: selection.selectionChanged()
        case .commit: rigid.impactOccurred()
        case .tick, .arrive: soft.impactOccurred()
        case .success: notice.notificationOccurred(.success)
        case .warn: notice.notificationOccurred(.warning)
        case .failure: notice.notificationOccurred(.error)
        }
    }

    func prepare(_ haptic: Haptic) {
        guard recorder == nil else { return }
        switch haptic {
        case .tap: light.prepare()
        case .select: selection.prepare()
        case .commit: rigid.prepare()
        case .tick, .arrive: soft.prepare()
        case .success, .warn, .failure: notice.prepare()
        }
    }
}
