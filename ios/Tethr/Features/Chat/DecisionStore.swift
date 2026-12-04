import Foundation
import Observation
import SwiftUI

/// Every decision a person makes on a card (approve, reject, comment, answer, put away, a checklist
/// tick), for the whole app: one state per card, so a card decided in the chat shows decided in Needs
/// you too, a second tap never sends a second decision, and each action plays exactly one haptic, at
/// the moment it commits (principle 7). A failure plays the failure haptic, puts the card back and
/// leaves the reason on the card. Nothing here is sequenced by sleeping.
///
/// What was decided here is shown only until the server says otherwise: a 200 can still mean the
/// action couldn't be applied (the card comes back rejected), and an approved card can be reopened
/// for an admin. Cards apply `serverWins(_:status:)` so the server's word replaces the local one.
@MainActor
@Observable
final class DecisionStore {
    /// A decision this phone made, and what the server said before it.
    struct Decided: Equatable {
        /// The words its line shows ("Approved", "You answered: Yes").
        var words: String
        /// The card's server status when it was decided: until the server moves off it, the server
        /// hasn't caught up yet and the local words stand.
        var from: String?
        /// Server statuses that agree with this decision.
        var agrees: Set<String>
        /// The server has moved since (so its status is news, not lag).
        var seen = false
    }

    enum Phase: Equatable {
        case sending
        case done(Decided)
        /// The server refused or failed: the card is back, with this reason on it.
        case failed(String)
    }

    private(set) var phases: [String: Phase] = [:]
    /// Checklist ticks shown before the server answers, by step.
    private(set) var ticks: [String: Bool] = [:]
    /// Steps whose tick is on its way (a second tap on the same step waits for it).
    @ObservationIgnored private var ticking: Set<String> = []

    func phase(_ id: String) -> Phase? { phases[id] }

    func isSending(_ id: String) -> Bool { phases[id] == .sending }

    /// The words of a card decided here, if it was (and the server hasn't said otherwise).
    func decided(_ id: String) -> String? {
        if case let .done(d)? = phases[id] { return d.words }
        return nil
    }

    func failure(_ id: String) -> String? {
        if case let .failed(reason)? = phases[id] { return reason }
        return nil
    }

    /// A card is decided here or on its way: it no longer waits on you.
    func isSettling(_ id: String) -> Bool {
        switch phases[id] {
        case .sending?, .done?: true
        default: false
        }
    }

    /// Sends one decision for card `id`. A card already sending or decided ignores it (a double tap
    /// makes one decision). Returns whether the server took it.
    @discardableResult
    func decide(_ id: String, from status: String? = nil, agrees: Set<String> = [], haptic: Haptic, words: String, _ work: () async throws -> Void) async -> Bool {
        guard !isSettling(id) else { return false }
        haptic.play()
        phases[id] = .sending
        do {
            try await work()
            phases[id] = .done(Decided(words: words, from: status, agrees: agrees))
            // The button that was tapped folds away with the card: say what happened.
            Speak.say(words)
            return true
        } catch is CancellationError {
            phases[id] = nil
            return false
        } catch {
            phases[id] = .failed(error.localizedDescription)
            Haptic.failure.play()
            Speak.say("That didn't go through. \(error.localizedDescription)")
            return false
        }
    }

    /// The server's status for card `id`. Once it has moved off where it was when decided here, a
    /// status that agrees keeps the local words (no flicker), and one that doesn't clears them: the
    /// card then shows what the server says (couldn't be applied, back with an admin).
    /// Returns whether the local decision was dropped for the server's (the card waits again, or
    /// shows what the server says).
    @discardableResult
    func serverSpoke(_ id: String, status: String) -> Bool {
        guard case var .done(d)? = phases[id], let from = d.from else { return false }
        let moved = d.seen || status != from
        guard moved else { return false }
        if d.agrees.contains(status) {
            if !d.seen { d.seen = true; phases[id] = .done(d) }
            return false
        }
        phases[id] = nil
        return true
    }

    func clearFailure(_ id: String) {
        if case .failed? = phases[id] { phases[id] = nil }
    }

    /// Another server (or the demo again): nothing decided on the last one applies here.
    func reset() {
        phases = [:]
        ticks = [:]
        ticking = []
    }

    // MARK: Checklist ticks

    func tick(for stepKey: String) -> Bool? { ticks[stepKey] }

    /// A tick for this checklist is still on its way to the server.
    func ticksInFlight(_ checklist: String) -> Bool { ticking.contains { $0.hasPrefix(checklist + "/") } }

    /// Ticks or unticks a step at once and sends it. The tick that finishes the list plays success,
    /// any other the soft tick. A failed one goes back to what it was, with the failure haptic and the
    /// reason on the checklist's card. A tap while that step's last tick is still sending is ignored.
    @discardableResult
    func tick(checklist: String, step: String, done: Bool, finishes: Bool, _ work: () async throws -> Void) async -> Bool {
        let key = Self.stepKey(checklist, step)
        guard !ticking.contains(key) else { return false }
        ticking.insert(key)
        defer { ticking.remove(key) }
        (done && finishes ? Haptic.success : Haptic.tick).play()
        ticks[key] = done
        clearFailure(checklist)
        do {
            try await work()
            return true
        } catch {
            if ticks[key] == done { ticks[key] = nil }
            if !(error is CancellationError) {
                phases[checklist] = .failed(error.localizedDescription)
                Haptic.failure.play()
            }
            return false
        }
    }

    /// The server's value for a step. When it changed, or it now matches, the local tick is no longer
    /// needed (a tick on another device wins too); while that step is sending, the local one stays.
    func settleTick(_ stepKey: String, server: Bool, changed: Bool) {
        guard !ticking.contains(stepKey), let local = ticks[stepKey] else { return }
        if changed || local == server { ticks[stepKey] = nil }
    }

    static func stepKey(_ checklist: String, _ step: String) -> String { "\(checklist)/\(step)" }
}

extension View {
    /// The server's word on card `id` replaces what this phone decided once the server has moved
    /// (see `DecisionStore.serverSpoke`).
    func serverWins(_ id: String, status: String) -> some View { modifier(ServerWins(id: id, status: status)) }
}

private struct ServerWins: ViewModifier {
    var id: String
    var status: String
    @Environment(DecisionStore.self) private var decisions

    func body(content: Content) -> some View {
        content
            .onChange(of: status, initial: true) { _, now in decisions.serverSpoke(id, status: now) }
            .onChange(of: decisions.phase(id)) { _, _ in decisions.serverSpoke(id, status: status) }
    }
}
