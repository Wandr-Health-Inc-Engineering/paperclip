import Foundation
import Observation

/// One turn of a chat, as its own observable object. A row reads only its own turn, so while an
/// answer streams only that row redraws (the list redraws only when turns arrive or leave).
///
/// `id` is the row's identity and never changes. It is the turn's id, except for your own message
/// shown before the server had it: that row keeps its local id when the server's copy (with the
/// server's id, `run.id`) takes its place, so the bubble never redraws or jumps.
@MainActor
@Observable
final class RunModel: Identifiable {
    let id: String
    private(set) var run: ChatRun

    init(_ run: ChatRun) {
        id = run.id
        self.run = run
    }

    /// Takes the server's copy; nothing changes (and nothing redraws) when it's the same.
    @discardableResult
    func update(_ new: ChatRun) -> Bool {
        guard new.id == run.id, new != run else { return false }
        run = new
        return true
    }

    /// Your message, shown before the server had it, becomes the server's copy (its id included).
    func adopt(_ server: ChatRun) {
        if server != run { run = server }
    }

    /// Shown before the server had it, and not yet matched to the server's copy.
    var isLocal: Bool { run.id.hasPrefix(RunModel.localPrefix) }
    static let localPrefix = "local-"
}
