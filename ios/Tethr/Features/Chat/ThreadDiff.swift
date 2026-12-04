import Foundation

/// What changed between two copies of a thread's turns (pure; the store applies it).
/// The point is identity: a turn keeps its object across polls, so only a turn that changed
/// redraws, and only an insert, removal or reorder touches the list itself.
struct ThreadDiff: Equatable {
    /// New turns, in their order.
    var inserted: [String] = []
    /// Turns that are gone.
    var removed: [String] = []
    /// Turns in both whose content changed.
    var changed: [String] = []
    /// The turns in both are in a different order.
    var reordered = false

    var isEmpty: Bool { inserted.isEmpty && removed.isEmpty && changed.isEmpty && !reordered }
    /// The list itself changes (not only what's inside its turns).
    var changesList: Bool { !inserted.isEmpty || !removed.isEmpty || reordered }

    static func between(_ old: [ChatRun], _ new: [ChatRun]) -> ThreadDiff {
        let new = unique(new)
        let oldById = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let newIds = Set(new.map(\.id))
        var diff = ThreadDiff()
        for run in new {
            if let before = oldById[run.id] {
                if before != run { diff.changed.append(run.id) }
            } else {
                diff.inserted.append(run.id)
            }
        }
        diff.removed = unique(old).map(\.id).filter { !newIds.contains($0) }
        let keptOld = unique(old).map(\.id).filter { newIds.contains($0) }
        let keptNew = new.map(\.id).filter { oldById[$0] != nil }
        diff.reordered = keptOld != keptNew
        return diff
    }

    /// The thread with its newest turns replaced by `tail`: the server's newest `limit` turns, oldest
    /// first. Nil when the tail doesn't reach back to a turn already here (more arrived than it holds):
    /// then the whole thread has to be loaded. A tail shorter than `limit` is the whole thread.
    static func splice(_ current: [ChatRun], tail: [ChatRun], limit: Int) -> [ChatRun]? {
        let tail = unique(tail)
        if tail.count < limit { return tail }
        guard let first = tail.first, let at = current.firstIndex(where: { $0.id == first.id }) else { return nil }
        return Array(current[..<at]) + tail
    }

    /// The first copy of each turn (a server answer should never repeat one, but a repeat must
    /// not crash the list or draw a turn twice).
    static func unique(_ runs: [ChatRun]) -> [ChatRun] {
        var seen = Set<String>()
        return runs.filter { seen.insert($0.id).inserted }
    }
}

/// Keeps the newest answer: requests are numbered as they start, and an answer older than the
/// one on screen is dropped. (Polls and the refresh after an action overlap; a slow older poll
/// used to overwrite a newer one, so a card could vanish and come back.)
struct Freshness {
    private(set) var started = 0
    private(set) var shown = 0

    /// Number a new request.
    mutating func begin() -> Int {
        started += 1
        return started
    }

    /// Whether the answer to request `n` may be shown (and marks it shown).
    mutating func accept(_ n: Int) -> Bool {
        guard n > shown else { return false }
        shown = n
        return true
    }

    /// Whether request `n` is still the newest that could be shown (for errors: a failure of an
    /// older request says nothing about what's on screen now).
    func isCurrent(_ n: Int) -> Bool { n > shown }
}
