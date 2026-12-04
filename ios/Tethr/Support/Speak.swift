import UIKit

/// Says something to VoiceOver when it can't be seen happening: a decision that went through, a
/// failure that appeared, a card that arrived. Queued behind what VoiceOver is already saying, so
/// nothing cuts it off; nothing at all when VoiceOver is off.
enum Speak {
    static func say(_ text: String) {
        guard UIAccessibility.isVoiceOverRunning, !text.isEmpty else { return }
        let words = NSAttributedString(string: text, attributes: [.accessibilitySpeechQueueAnnouncement: true])
        UIAccessibility.post(notification: .announcement, argument: words)
    }
}
