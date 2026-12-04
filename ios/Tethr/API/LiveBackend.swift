import Foundation

/// Talks to a real tethr server over its REST API (the same calls tethr's web app
/// makes). Sends no Origin header, so tethr's cross-site guard treats it like the CLI.
final class HTTPClient: @unchecked Sendable {
    let base: URL
    private let authHeader: String?
    /// This phone's own key, sent only to a password gate: the gate lets in only phones it approved,
    /// so a password alone isn't enough (see gate/phone-gate.mjs).
    private let deviceKey: String?
    private let session: URLSession

    init(base: URL, authHeader: String?, deviceKey: String? = nil) {
        self.base = base
        self.authHeader = authHeader
        self.deviceKey = deviceKey
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 25
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: config, delegate: SameOriginRedirects(origin: base), delegateQueue: nil)
    }

    static func authHeader(for config: ServerConfig, secret: String?) -> String? {
        guard let secret, !secret.isEmpty else { return nil }
        switch config.auth {
        case .none: return nil
        case .boardKey: return "Bearer \(secret)"
        case .password:
            let raw = "\(config.user):\(secret)"
            return "Basic \(Data(raw.utf8).base64EncodedString())"
        }
    }

    /// `path` is already percent-encoded segment by segment (LiveBackend.enc); it's joined
    /// as is, so nothing is encoded twice. Query values are fully encoded, "+" included
    /// (a server reads a bare "+" as a space).
    func url(_ path: String, query: [String: String] = [:]) throws -> URL {
        guard var comps = URLComponents(url: base, resolvingAgainstBaseURL: false) else { throw TethrError.network("That address doesn't look right.") }
        let basePath = comps.percentEncodedPath.hasSuffix("/") ? String(comps.percentEncodedPath.dropLast()) : comps.percentEncodedPath
        comps.percentEncodedPath = basePath + "/api" + path
        if !query.isEmpty {
            comps.percentEncodedQuery = query.sorted { $0.key < $1.key }
                .map { "\(HTTPClient.encodeQuery($0.key))=\(HTTPClient.encodeQuery($0.value))" }
                .joined(separator: "&")
        }
        guard let url = comps.url else { throw TethrError.network("That address doesn't look right.") }
        return url
    }

    /// What a failed connection means, in plain words (the system's are "The request timed out." and
    /// the like).
    static func words(for error: URLError) -> String {
        switch error.code {
        case .notConnectedToInternet, .dataNotAllowed: "This iPhone is offline."
        case .timedOut: "tethr is taking too long to answer."
        case .networkConnectionLost: "The connection dropped."
        case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed: "Can't reach tethr. Is it running on the Mac?"
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot, .clientCertificateRejected:
            "The secure connection to tethr failed."
        default: error.localizedDescription
        }
    }

    static func encodeQuery(_ s: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+&=?#/")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    func data(_ method: String, _ path: String, query: [String: String] = [:], body: Encodable? = nil, raw: (Data, String)? = nil) async throws -> Data {
        var req = URLRequest(url: try url(path, query: query))
        req.httpMethod = method
        // A read that stalls gives up sooner (the next refresh asks again); a write waits longer, so
        // a slow server never makes a message look unsent.
        if method == "GET" { req.timeoutInterval = 12 }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let authHeader { req.setValue(authHeader, forHTTPHeaderField: "Authorization") }
        if let deviceKey { req.setValue(deviceKey, forHTTPHeaderField: "X-Tethr-Device") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(AnyEncodable(body))
        } else if let raw {
            req.setValue(raw.1, forHTTPHeaderField: "Content-Type")
            req.httpBody = raw.0
        }
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch let error as URLError {
            throw TethrError.network(HTTPClient.words(for: error))
        } catch {
            throw TethrError.network(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw TethrError.network("No answer.") }
        guard (200..<300).contains(http.statusCode) else {
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? ""
            throw TethrError.http(status: http.statusCode, message: message)
        }
        return data
    }

    func get<T: Decodable>(_ path: String, query: [String: String] = [:]) async throws -> T {
        try decode(try await data("GET", path, query: query))
    }

    @discardableResult
    func send<T: Decodable>(_ method: String, _ path: String, body: Encodable? = nil) async throws -> T {
        try decode(try await data(method, path, body: body ?? EmptyBody()))
    }

    func call(_ method: String, _ path: String, body: Encodable? = nil) async throws {
        _ = try await data(method, path, body: body ?? EmptyBody())
    }

    func decode<T: Decodable>(_ data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch let DecodingError.keyNotFound(key, ctx) {
            throw TethrError.decoding("missing \(key.stringValue) at \(ctx.codingPath.map(\.stringValue).joined(separator: "."))")
        } catch let DecodingError.typeMismatch(_, ctx) {
            throw TethrError.decoding("unexpected type at \(ctx.codingPath.map(\.stringValue).joined(separator: "."))")
        } catch {
            throw TethrError.decoding(String(describing: error).prefix(120).description)
        }
    }

    private struct ErrorBody: Decodable { var error: String? }
    private struct EmptyBody: Encodable {}
}

/// Redirects are followed only within the server the person chose. URLSession copies a
/// request's headers onto a redirect, so a redirect elsewhere would hand that host the
/// board key or gate password; it's refused and shows as an error instead.
final class SameOriginRedirects: NSObject, URLSessionTaskDelegate {
    private let scheme: String?
    private let host: String?
    private let port: Int?

    init(origin: URL) {
        scheme = origin.scheme?.lowercased()
        host = origin.host?.lowercased()
        port = origin.port ?? SameOriginRedirects.defaultPort(origin.scheme)
    }

    /// Whether a redirect to `url` stays on the chosen server (same scheme, host and port).
    func allows(_ url: URL) -> Bool {
        url.scheme?.lowercased() == scheme
            && url.host?.lowercased() == host
            && (url.port ?? SameOriginRedirects.defaultPort(url.scheme)) == port
    }

    static func defaultPort(_ scheme: String?) -> Int? {
        switch scheme?.lowercased() {
        case "https": 443
        case "http": 80
        default: nil
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url, allows(url) else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
}

private struct AnyEncodable: Encodable {
    let value: Encodable
    init(_ value: Encodable) { self.value = value }
    func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }
}

final class LiveBackend: Backend, @unchecked Sendable {
    let http: HTTPClient
    let companyId: String
    let companyName: String
    let isDemo = false
    /// local_trusted (anyone who reaches it is the admin) or authenticated.
    let deploymentMode: String?

    init(http: HTTPClient, company: Company, deploymentMode: String? = nil) {
        self.http = http
        companyId = company.id
        companyName = company.name
        self.deploymentMode = deploymentMode
    }

    var mainThreadId: String { companyId }
    private var t: String { "/tethr/\(companyId)" }
    /// One path segment, encoded so it can't become another route ("/", "?", "#", and the
    /// dots of "..").
    private func enc(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/.;"))) ?? s
    }

    /// Checks the server answers and picks the company (the stored one, else the first active).
    static func connect(config: ServerConfig, secret: String?) async throws -> LiveBackend {
        guard let base = config.baseURL else { throw TethrError.network("That address doesn't look right.") }
        let http = HTTPClient(base: base, authHeader: HTTPClient.authHeader(for: config, secret: secret),
                              deviceKey: config.auth == .password ? config.origin.flatMap(Keychain.deviceKey(for:)) : nil)
        let health: Health = try await http.get("/health")
        guard health.status == "ok" else { throw TethrError.network("tethr says it isn't healthy right now.") }
        let companies: [Company] = try await http.get("/companies")
        let active = companies.filter { $0.status != "archived" }
        guard let company = active.first(where: { $0.id == config.companyId }) ?? active.first else {
            throw TethrError.http(status: 404, message: "tethr has no company yet. Finish setup in the web app first.")
        }
        return LiveBackend(http: http, company: company, deploymentMode: health.deploymentMode)
    }

    // Chat
    func chats() async throws -> ChatList { try await http.get("\(t)/chats") }
    func runs(thread: String, limit: Int) async throws -> [ChatRun] { try await http.get("\(t)/chats/\(enc(thread))/runs", query: ["limit": "\(limit)"]) }
    func send(thread: String, text: String, attachments: [String]) async throws -> SendResult {
        try await http.send("POST", "\(t)/chats/\(enc(thread))/messages", body: Message(text: text, attachments: attachments))
    }
    func openSideChat(text: String) async throws -> SendResult {
        try await http.send("POST", "\(t)/chats", body: ["request": text])
    }
    func closeSideChat(thread: String) async throws { try await http.call("DELETE", "\(t)/chats/\(enc(thread))") }
    func stop(runId: String) async throws { try await http.call("POST", "\(t)/chat-turns/\(enc(runId))/stop") }
    func editQueued(runId: String, text: String) async throws { try await http.call("PATCH", "\(t)/chat-turns/\(enc(runId))", body: ["text": text]) }
    func startOver(thread: String) async throws { try await http.call("POST", "\(t)/chats/\(enc(thread))/reset") }
    func dismissCard(runId: String, dismissed: Bool) async throws { try await http.call("POST", "\(t)/chats/cards/\(enc(runId))/dismiss", body: ["dismissed": dismissed]) }
    func upload(data: Data, filename: String, mimeType: String) async throws -> UploadResult {
        let boundary = "tethr-\(UUID().uuidString)"
        var body = Data()
        let safeName = filename.replacingOccurrences(of: "\"", with: "")
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\nContent-Type: \(mimeType)\r\n\r\n".utf8))
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        return try http.decode(try await http.data("POST", "\(t)/chats/attachments", raw: (body, "multipart/form-data; boundary=\(boundary)")))
    }

    // Deciding
    func decide(outputId: String, approve: Bool) async throws {
        try await http.call("POST", "\(t)/outputs/\(enc(outputId))/decide", body: ["decision": approve ? "approve" : "reject"])
    }
    func comment(outputId: String, text: String) async throws { try await http.call("POST", "\(t)/outputs/\(enc(outputId))/comment", body: ["comment": text]) }
    func answer(questionId: String, choice: String?, comment: String?) async throws {
        try await http.call("POST", "\(t)/questions/\(enc(questionId))/answer", body: Answer(choice: choice, comment: comment))
    }
    func tick(checklistId: String, stepId: String, done: Bool) async throws {
        try await http.call("POST", "\(t)/checklists/\(enc(checklistId))/steps/\(enc(stepId))", body: ["done": done])
    }
    func dismissChecklist(id: String) async throws { try await http.call("POST", "\(t)/checklists/\(enc(id))/dismiss") }

    // Needs you + bell
    func needsYou() async throws -> NeedsYou { try await http.get("\(t)/needs-you") }
    func notifications() async throws -> [TethrNotification] { try await http.get("\(t)/notifications") }
    func markRead(id: String) async throws { try await http.call("POST", "\(t)/notifications/\(enc(id))/read") }
    func markAllRead() async throws { try await http.call("POST", "\(t)/notifications/read-all") }

    // Team
    func team() async throws -> Team { try await http.get("\(t)/team") }
    func setPaused(tag: String, paused: Bool) async throws { try await http.call("POST", "\(t)/team/\(enc(tag))/pause", body: ["paused": paused]) }
    func people() async throws -> People { try await http.get("\(t)/people") }

    // Analytics
    func goals() async throws -> Goals { try await http.get("\(t)/goals") }
    func growth() async throws -> Growth { try await http.get("\(t)/growth") }

    // Drive (00 Tethr, read only from the phone)
    func driveList(path: String) async throws -> DriveList { try await http.get("\(t)/fsdrive/list", query: ["mount": "mirror", "path": path]) }
    func driveRead(path: String) async throws -> DriveFile { try await http.get("\(t)/fsdrive/read", query: ["mount": "mirror", "path": path]) }
    func driveRaw(path: String) async throws -> Data { try await http.data("GET", "\(t)/fsdrive/raw", query: ["mount": "mirror", "path": path]) }

    // Memory + throttle
    func memory(query: String) async throws -> MemoryNotes {
        try await http.get("\(t)/memory/notes", query: query.isEmpty ? ["where": "all", "limit": "60"] : ["where": "all", "limit": "60", "q": query])
    }
    func throttle() async throws -> Throttle { try await http.get("\(t)/throttle") }
    func setThrottle(paused: Bool) async throws -> Throttle { try await http.send("POST", "\(t)/throttle", body: ["paused": paused]) }

    private struct Message: Encodable { var text: String; var attachments: [String] }
    private struct Answer: Encodable { var choice: String?; var comment: String? }
}
