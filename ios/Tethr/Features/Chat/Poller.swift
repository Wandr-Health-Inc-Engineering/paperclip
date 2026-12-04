import Foundation

/// How often a chat refreshes: every half second while tethr works (as the web app does), every
/// eight seconds when quiet, backing off to a minute while the server can't be reached.
///
/// While tethr works, a refresh that failed is tried again within a second or two: a phone on the
/// move drops one now and then, and an answer shouldn't stop for eight seconds over one lost request
/// (Mark, 2026-12-03: "animations get stuck"). Only a server that stays away backs off further.
enum PollPace {
    static let busy: Duration = .milliseconds(500)
    static let quiet: Duration = .seconds(8)
    static let backoff: [Duration] = [.seconds(8), .seconds(15), .seconds(30), .seconds(60)]
    static let busyBackoff: [Duration] = [.seconds(1), .seconds(2), .seconds(4), .seconds(8)]

    static func wait(busy isBusy: Bool, failures: Int) -> Duration {
        guard isBusy else { return after(quiet, failures: failures) }
        guard failures > 0 else { return busy }
        return busyBackoff[min(failures, busyBackoff.count) - 1]
    }

    /// `base` while the server answers; after failures, the backoff steps (never faster than `base`).
    static func after(_ base: Duration, failures: Int) -> Duration {
        guard failures > 0 else { return base }
        return max(base, backoff[min(failures, backoff.count) - 1])
    }
}

/// One refresh loop: `tick` refreshes and says how long to wait. Starting again replaces the
/// loop; stopping cancels it (a refresh in flight is cancelled with it).
@MainActor
final class Poller {
    private var task: Task<Void, Never>?

    var isRunning: Bool { task != nil }

    func start(_ tick: @escaping @MainActor () async -> Duration) {
        task?.cancel()
        task = Task {
            while !Task.isCancelled {
                let wait = await tick()
                do { try await Task.sleep(for: wait) } catch { return } // timer: polling
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }
}
