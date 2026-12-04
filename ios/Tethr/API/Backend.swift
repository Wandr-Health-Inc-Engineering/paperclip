import Foundation

/// Everything the app asks of tethr, for one company. Two implementations: the live
/// server (LiveBackend) and a self-contained demo (DemoBackend), so every screen works
/// with no server at all.
///
/// Deliberately absent (as in tethr's own UI): core approval routes (they flip the
/// approval row without tethr's gate; decisions go through `outputs/:id/decide`), the
/// seed endpoint, and anything that deletes files.
protocol Backend: Sendable {
    var companyName: String { get }
    var isDemo: Bool { get }
    /// The ongoing chat's thread: tethr uses the company id, so it's known without
    /// loading the chat list.
    var mainThreadId: String { get }

    func chats() async throws -> ChatList
    func runs(thread: String, limit: Int) async throws -> [ChatRun]
    func send(thread: String, text: String, attachments: [String]) async throws -> SendResult
    func openSideChat(text: String) async throws -> SendResult
    func closeSideChat(thread: String) async throws
    /// Changes a message still waiting for its turn, in place (its attachments stay; 409 once it has
    /// started). There is no taking one back from the phone: that route deletes.
    func editQueued(runId: String, text: String) async throws
    func stop(runId: String) async throws
    func startOver(thread: String) async throws
    func dismissCard(runId: String, dismissed: Bool) async throws
    func upload(data: Data, filename: String, mimeType: String) async throws -> UploadResult

    func decide(outputId: String, approve: Bool) async throws
    func comment(outputId: String, text: String) async throws
    func answer(questionId: String, choice: String?, comment: String?) async throws
    func tick(checklistId: String, stepId: String, done: Bool) async throws
    func dismissChecklist(id: String) async throws

    func needsYou() async throws -> NeedsYou
    func notifications() async throws -> [TethrNotification]
    func markRead(id: String) async throws
    func markAllRead() async throws

    func team() async throws -> Team
    func setPaused(tag: String, paused: Bool) async throws
    func people() async throws -> People

    func goals() async throws -> Goals
    func growth() async throws -> Growth

    func driveList(path: String) async throws -> DriveList
    func driveRead(path: String) async throws -> DriveFile
    func driveRaw(path: String) async throws -> Data

    func memory(query: String) async throws -> MemoryNotes
    func throttle() async throws -> Throttle
    func setThrottle(paused: Bool) async throws -> Throttle
}

enum TethrError: LocalizedError, Equatable {
    case http(status: Int, message: String)
    case network(String)
    case decoding(String)
    case notConnected

    var errorDescription: String? {
        switch self {
        case let .http(status, message):
            switch status {
            case 401: return message.isEmpty ? "tethr wants a sign-in. Add a board key in Settings." : message
            case 429: return message.isEmpty ? "Too many tries. Wait a few minutes and try again." : message
            case 403: return message.isEmpty ? "tethr refused that." : message
            case 404: return message.isEmpty ? "That isn't there any more." : message
            case 409: return message.isEmpty ? "That was already decided." : message
            default: return message.isEmpty ? "tethr answered with an error (\(status))." : message
            }
        case let .network(message): return "Can't reach tethr. \(message)"
        case let .decoding(message): return "tethr sent something this app doesn't understand yet (\(message))."
        case .notConnected: return "Not connected to tethr."
        }
    }
}

/// How the app reaches a live server.
struct ServerConfig: Codable, Equatable {
    enum Auth: String, Codable, CaseIterable, Identifiable {
        case none, boardKey, password
        var id: String { rawValue }
        var label: String {
            switch self {
            case .none: "None"
            case .boardKey: "Board key"
            case .password: "Password gate"
            }
        }
    }

    var url: String
    var auth: Auth = .none
    var user: String = ""
    var companyId: String?

    /// Where the Connect screen starts: on the Simulator, this Mac's tethr; on a phone, an empty
    /// address and the password gate (the only way a phone reaches tethr).
    static var starting: ServerConfig {
        #if targetEnvironment(simulator)
        ServerConfig(url: "http://127.0.0.1:3100")
        #else
        ServerConfig(url: "", auth: .password)
        #endif
    }

    /// What was typed or pasted, made into one address: spaces dropped, typographic dashes made
    /// plain, and when an address was pasted onto old text ("http://127.0.0.1:3100https://…"),
    /// only the last one kept.
    static func cleaned(_ raw: String) -> String {
        var s = raw.replacingOccurrences(of: "\u{2013}", with: "-").replacingOccurrences(of: "\u{2014}", with: "-")
        s.removeAll { $0.isWhitespace }
        let starts = ["https://", "http://"].compactMap { s.range(of: $0, options: [.caseInsensitive, .backwards])?.lowerBound }
        if let last = starts.max(), last != s.startIndex { s = String(s[last...]) }
        return s
    }

    /// The server's base URL, normalized: scheme added (http only for this device or a
    /// private network), trailing slash and /api dropped. An address carrying a user or
    /// password is refused: it would be saved and shown in plain text.
    var baseURL: URL? {
        var s = ServerConfig.cleaned(url)
        guard !s.isEmpty else { return nil }
        if !s.contains("://") {
            let authority = s.split(separator: "/", maxSplits: 1).first.map(String.init) ?? s
            let host = ServerConfig.hostPart(of: authority)
            s = (ServerConfig.isLocalHost(host) ? "http://" : "https://") + s
        }
        while s.hasSuffix("/") { s.removeLast() }
        if s.lowercased().hasSuffix("/api") { s.removeLast(4) }
        guard var comps = URLComponents(string: s),
              let scheme = comps.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = comps.host, !host.isEmpty,
              comps.user == nil, comps.password == nil,
              comps.query == nil, comps.fragment == nil
        else { return nil }
        comps.scheme = scheme
        comps.host = host.lowercased()
        return comps.url
    }

    /// Plain http to anything but this device or a private network: the key would cross
    /// the internet unprotected. Connecting with a key or password is refused then.
    var isInsecureRemote: Bool {
        guard let u = baseURL, u.scheme == "http", let host = u.host else { return false }
        return !ServerConfig.isLocalHost(host)
    }

    /// Plain http to another machine on the network (not this device): fine at home, but
    /// on shared Wi-Fi anyone nearby could read a key sent this way.
    var isPlainHTTPOnNetwork: Bool {
        guard let u = baseURL, u.scheme == "http", let host = u.host else { return false }
        return !ServerConfig.isLoopback(host)
    }

    /// Why a key or password can't be sent to this address, or nil. A password gate is for reaching
    /// tethr from anywhere, so it is https or this device only: plain http on a network (which a
    /// hostile Wi-Fi can pretend to be) would carry the password and this phone's key in the open.
    var secretRefusal: String? {
        switch auth {
        case .none: return nil
        case .password where isPlainHTTPOnNetwork:
            return "A password gate needs its https address (the one ngrok or Tailscale gives it), so the password and this phone's key never travel unprotected."
        default:
            return isInsecureRemote ? "This address is plain http on the internet, so the key would travel unprotected. Use its https address." : nil
        }
    }

    /// This exact server: scheme, host and port.
    var origin: String? {
        guard let u = baseURL, let scheme = u.scheme, let host = u.host else { return nil }
        let port = u.port ?? (scheme == "https" ? 443 : 80)
        return "\(scheme)://\(host):\(port)"
    }

    /// Where the saved key or password belongs: this exact server and sign-in.
    var secretAccount: String? {
        guard let origin else { return nil }
        return "\(origin)|\(auth.rawValue)|\(auth == .password ? user : "")"
    }

    static func hostPart(of authority: String) -> String {
        let a = authority.lowercased()
        if a.hasPrefix("["), let close = a.firstIndex(of: "]") { return String(a[a.index(after: a.startIndex)..<close]) }
        return String(a.split(separator: ":").first ?? "")
    }

    static func isLoopback(_ host: String) -> Bool {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if h == "localhost" || h == "::1" { return true }
        if let ip = ipv4(h) { return ip[0] == 127 }
        return false
    }

    /// This device, a .local name, or a private / carrier-grade IPv4 address.
    static func isLocalHost(_ host: String) -> Bool {
        let h = host.lowercased()
        if isLoopback(h) || (h.hasSuffix(".local") && !h.hasPrefix(".")) { return true }
        guard let ip = ipv4(h) else { return false }
        return ip[0] == 10 || (ip[0] == 192 && ip[1] == 168) || (ip[0] == 172 && (16...31).contains(ip[1])) || (ip[0] == 100 && (64...127).contains(ip[1]))
    }

    /// An IPv4 address written as exactly four numbers 0-255 ("192.168.1.5.evil.com" isn't one).
    static func ipv4(_ host: String) -> [Int]? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var out: [Int] = []
        for p in parts {
            guard !p.isEmpty, p.count <= 3, p.allSatisfy(\.isASCII), p.allSatisfy(\.isNumber), let n = Int(p), (0...255).contains(n) else { return nil }
            out.append(n)
        }
        return out
    }
}
