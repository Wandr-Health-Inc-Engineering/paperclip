import Foundation
import Observation
import SwiftUI

/// The app's state: which tethr it talks to (a live server or the demo), the badges
/// that show on the tabs, and where to go when something asks to open a chat.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable { case starting, connect, ready }

    var phase: Phase = .starting
    private(set) var backend: (any Backend)?
    var config: ServerConfig
    var appearance: Appearance {
        didSet { UserDefaults.standard.set(appearance.rawValue, forKey: Keys.appearance) }
    }

    // Badges, refreshed every 15 seconds while the app is open.
    /// Why the saved server couldn't be reached at launch (shown on the connect screen).
    var launchError: String?

    // Each badge is stored first and announced after. The macro's own setter announces a change before
    // storing it, and on iOS 26 a view can be redrawn inside that announcement early in a launch: it
    // read the old count, and nothing announced the new one again (the dock showed no Needs you count
    // on half of fresh launches). Keep any value a long-lived view reads early in a launch this way.
    @ObservationIgnored private var storedNeedsYou = 0
    @ObservationIgnored private var storedUnread = 0
    @ObservationIgnored private var storedPaused = false

    var needsYouCount: Int {
        get { access(keyPath: \.needsYouCount); return storedNeedsYou }
        set {
            guard newValue != storedNeedsYou else { return }
            storedNeedsYou = newValue
            withMutation(keyPath: \.needsYouCount) {}
        }
    }
    var unreadCount: Int {
        get { access(keyPath: \.unreadCount); return storedUnread }
        set {
            guard newValue != storedUnread else { return }
            storedUnread = newValue
            withMutation(keyPath: \.unreadCount) {}
        }
    }
    var agentsPaused: Bool {
        get { access(keyPath: \.agentsPaused); return storedPaused }
        set {
            guard newValue != storedPaused else { return }
            storedPaused = newValue
            withMutation(keyPath: \.agentsPaused) {}
        }
    }

    /// Every decision made on a card, app-wide (the chat and Needs you share it).
    let decisions = DecisionStore()

    // Navigation requests from cards and notifications.
    var tab: Tab = .chat
    /// A panel covers the screen (the chats drawer), so the dock steps aside.
    var dockAside = false
    /// "Open this chat (at this turn)": one value, read and cleared once by the Chat tab.
    var chatRequest: ChatRequest?

    struct ChatRequest: Equatable {
        let id = UUID()
        /// nil = the ongoing chat with tethr.
        var thread: String?
        var run: String?
    }

    enum Tab: Hashable {
        case chat, needsYou, team, analytics, more

        static func named(_ name: String) -> Tab? {
            ["chat": .chat, "needs": .needsYou, "team": .team, "analytics": .analytics, "more": .more][name]
        }
    }

    private var poller: Task<Void, Never>?
    /// The scene is active (set from the root view's scene phase, its first value included).
    @ObservationIgnored private var inFront = false
    /// The connection attempt whose result may still be applied (see start()).
    private var connectAttempt = UUID()
    /// Bumped whenever the backend changes, so the tabs rebuild for a new server even when
    /// two companies share a name.
    private(set) var generation = 0

    private enum Keys {
        static let config = "tethr.server"
        static let appearance = "tethr.appearance"
        static let demo = "tethr.demo"
        static let secret = "server-secret"
    }

    init() {
        if let data = UserDefaults.standard.data(forKey: Keys.config), let saved = try? JSONDecoder().decode(ServerConfig.self, from: data) {
            config = saved
        } else {
            config = .starting
        }
        appearance = Appearance(rawValue: UserDefaults.standard.string(forKey: Keys.appearance) ?? "") ?? .system
        Keychain.write(Keys.secret, nil)  // the first version kept one secret for any server
    }

    var isDemo: Bool { backend?.isDemo ?? false }
    /// The demo is what opens next (it was last on, or `-demo`): the starting screen names no server then.
    var opensInDemo: Bool { CommandLine.arguments.contains("-demo") || UserDefaults.standard.bool(forKey: Keys.demo) }
    var companyName: String { backend?.companyName ?? "tethr" }

    /// The key or password saved for exactly this server and sign-in (never another's).
    func secret(for config: ServerConfig) -> String? {
        config.secretAccount.flatMap(Keychain.read)
    }

    /// The live server answers anyone who reaches it as its admin (local_trusted, no
    /// sign-in), and it isn't on this device: say so in Settings.
    var serverIsOpen: Bool {
        guard let live = backend as? LiveBackend, live.deploymentMode == "local_trusted", config.auth == .none,
              let host = config.baseURL?.host else { return false }
        return !ServerConfig.isLoopback(host)
    }

    /// On launch: the demo if that's what was last used, else the saved server, else the connect screen.
    func start() async {
        if CommandLine.arguments.contains("-demo") || UserDefaults.standard.bool(forKey: Keys.demo) {
            startDemo()
            // Screenshots and UI tests: `-tab team` opens a tab straight away.
            if let i = CommandLine.arguments.firstIndex(of: "-tab"), i + 1 < CommandLine.arguments.count {
                tab = Tab.named(CommandLine.arguments[i + 1]) ?? .chat
            }
            return
        }
        guard UserDefaults.standard.data(forKey: Keys.config) != nil else {
            phase = .connect
            return
        }
        // If the person picks something else while this is still trying (the demo, another
        // server), this attempt's late result is dropped, never applied over their choice.
        let attempt = UUID()
        connectAttempt = attempt
        let launchConfig = config
        do {
            let live = try await LiveBackend.connect(config: launchConfig, secret: secret(for: launchConfig))
            guard connectAttempt == attempt, phase == .starting else { return }
            adopt(live, config: launchConfig, secret: nil)
        } catch {
            guard connectAttempt == attempt, phase == .starting else { return }
            launchError = "Couldn't reach \(launchConfig.baseURL?.host ?? "your tethr"): \(error.localizedDescription)"
            phase = .connect
        }
    }

    /// The person's own Connect: it wins over anything still in flight.
    func connect(config: ServerConfig, secret: String?) async throws {
        let attempt = UUID()
        connectAttempt = attempt
        if let refusal = config.secretRefusal { throw TethrError.network(refusal) }
        let live = try await LiveBackend.connect(config: config, secret: config.auth == .none ? nil : secret)
        guard connectAttempt == attempt else { throw CancellationError() }
        adopt(live, config: config, secret: config.auth == .none ? nil : secret)
    }

    /// Uses a server that answered: saves its address (and the key, when one was typed).
    private func adopt(_ live: LiveBackend, config: ServerConfig, secret: String?) {
        var saved = config
        saved.companyId = live.companyId
        self.config = saved
        UserDefaults.standard.set(try? JSONEncoder().encode(saved), forKey: Keys.config)
        UserDefaults.standard.set(false, forKey: Keys.demo)
        if let secret, config.auth != .none, let account = config.secretAccount { Keychain.write(account, secret) }
        launchError = nil
        use(live)
    }

    /// Removes the key or password saved for this server.
    func forgetSecret() {
        if let account = config.secretAccount { Keychain.write(account, nil) }
    }

    func startDemo() {
        connectAttempt = UUID()
        UserDefaults.standard.set(true, forKey: Keys.demo)
        use(DemoBackend())
    }

    /// The fields changed under an attempt still in flight: its late result is for the old values and
    /// is dropped.
    func abandonConnect() { connectAttempt = UUID() }

    func disconnect() {
        connectAttempt = UUID()
        poller?.cancel()
        backend = nil
        decisions.reset()
        UserDefaults.standard.set(false, forKey: Keys.demo)
        needsYouCount = 0
        unreadCount = 0
        tab = .chat
        phase = .connect
    }

    private func use(_ backend: any Backend) {
        self.backend = backend
        // Nothing decided on another server (or an earlier demo, whose ids repeat) applies here.
        decisions.reset()
        generation += 1
        tab = .chat
        chatRequest = nil
        phase = .ready
        // Badges start once the app is in front; at launch the scene's activation starts them. A count
        // written while the app was still becoming active was drawn with the old value inside the write
        // and never redrawn: the dock kept a stale 0 on half of fresh launches.
        if inFront { startPolling() }
    }

    /// The badges stop refreshing while the app is in the background.
    private func pausePolling() { poller?.cancel() }
    private func resumePolling() { if backend != nil { startPolling() } }

    /// The scene's phase, from the root view (its first value too: a launch can already be active).
    func scenePhaseChanged(active: Bool, background: Bool) {
        inFront = active
        if active { resumePolling() } else if background { pausePolling() }
    }

    private func startPolling() {
        poller?.cancel()
        poller = Task { [weak self] in
            var failures = 0
            while !Task.isCancelled {
                failures = await self?.refreshBadges() == true ? 0 : failures + 1
                try? await Task.sleep(for: PollPace.after(.seconds(15), failures: failures)) // timer: badges refresh every 15 s, slower while the server is away
            }
        }
    }

    /// Returns whether the server answered any of it.
    @discardableResult
    func refreshBadges() async -> Bool {
        guard let backend else { return false }
        async let needs = try? backend.needsYou()
        async let bell = try? backend.notifications()
        async let throttle = try? backend.throttle()
        let (n, b, t) = await (needs, bell, throttle)
        // A refresh that a newer one replaced (the app came back to the front) leaves the counts to it.
        guard !Task.isCancelled else { return false }
        if let n { needsYouCount = n.count }
        if let b { unreadCount = b.filter(\.isUnread).count }
        if let t { agentsPaused = t.paused }
        return n != nil || b != nil || t != nil
    }

    /// Opens a chat (the main one when `thread` is nil), optionally at a run.
    func open(thread: String?, run: String? = nil) {
        chatRequest = ChatRequest(thread: thread, run: run)
        tab = .chat
    }

    /// Where a notification's link points, in app terms.
    func follow(href: String?) {
        guard let href, let comps = URLComponents(string: href) else { return }
        let items = comps.queryItems ?? []
        if comps.path.hasSuffix("/chat") || comps.path == "/chat" {
            open(thread: items.first { $0.name == "chat" }?.value, run: items.first { $0.name == "focus" }?.value)
        } else if comps.path.hasPrefix("/queue") {
            tab = .needsYou
        } else if comps.path.hasPrefix("/team") || comps.path.hasPrefix("/company-view") {
            tab = .team
        } else if comps.path.hasPrefix("/growth") || comps.path.hasPrefix("/goals") {
            tab = .analytics
        }
    }
}
