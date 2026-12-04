import XCTest
import Observation
@testable import Tethr

final class DecodingTests: XCTestCase {
    func testDecodesAChatRunWithCardsAndUnknownFields() throws {
        let json = """
        [{"id":"r1","companyId":"c","requestText":"Hi","requestedByUserId":"local-board","invocationSource":"chat","sourceKey":null,
          "threadId":"t","agentId":null,"status":"done","hops":[{"layer":"tool","actorTag":"Gmail","decision":"Searching","at":"2026-11-11T10:00:00.000Z","status":"ok"}],
          "resultText":"**Hello**","error":null,"llmProvider":"claude-code:sonnet","durationMs":1200,"createdAt":"2026-11-11T10:00:00.000Z","updatedAt":"x",
          "attachments":[{"path":"files/uploads/a.png","name":"a.png","kind":"image","panelPath":"tethr/files/uploads/a.png"}],
          "outputs":[{"id":"o1","title":"Send","status":"gated","sensitivity":"external","kind":"external_action","body":"To: x","meta":{"threadId":"t"},"createdAt":"2026-11-11T10:00:00.000Z"}],
          "questions":[{"id":"q1","threadId":"t","runId":"r1","agentTag":null,"question":"Which?","detail":null,"options":[{"label":"A","description":null}],"status":"open","answer":null,"askedAt":"2026-11-11T10:00:00.000Z","access":true}],
          "checklists":[],"needsYou":null,"idea":null,"inbox":null,"urgency":null,"lesson":null,"study":null,"dismissed":false}]
        """
        let runs = try JSONDecoder().decode([ChatRun].self, from: Data(json.utf8))
        XCTAssertEqual(runs.first?.kind, .person)
        XCTAssertTrue(runs.first?.isFinished ?? false)
        XCTAssertEqual(runs.first?.outputs?.first?.isPending, true)
        XCTAssertEqual(runs.first?.questions?.first?.options?.first?.label, "A")
    }

    func testDecodesNeedsYouAndTeam() throws {
        let needs = """
        {"approvals":[],"questions":[],"connections":[{"id":"q","threadId":"t","runId":null,"agentTag":"@x","question":"Needs Meta","detail":null,"options":null,"connection":{"key":"meta"},"status":"open","answer":null,"askedAt":"2026-11-11T10:00:00Z","from":"@x's chat","access":false}],"checklists":[],"count":1}
        """
        XCTAssertEqual(try JSONDecoder().decode(NeedsYou.self, from: Data(needs.utf8)).connections.first?.connection?.key, "meta")
        let team = """
        {"settings":{"newAgents":"ask"},"agents":[{"agentId":"a","tag":"@x","name":"X","title":"T","mission":"M","icon":null,"threadId":"t","paused":false,"running":true,"lead":false,"leadTag":null,"subTeam":[],"goal":null,"connectors":[],"schedule":{"cron":"0 9 * * 1","brief":"b","words":"every Monday","short":"Mondays 9:00 am","nextRunAt":null},"ownerRole":"growth","ownerName":null,"owner":{"memberId":"m","name":"Avery","title":"Founder","chosen":false},"maxRunsPerDay":3,"runsToday":0,"openTasks":0,"waitingOnYou":0,"waitingFor":[],"lastReportAt":null,"lastReport":null,"budgetMonthlyCents":1000,"spentMonthlyCents":0,"settingsSummary":{"onItsOwn":[],"needsApproval":[],"lookOnly":[]},"skills":[]}]}
        """
        let agent = try XCTUnwrap(JSONDecoder().decode(Team.self, from: Data(team.utf8)).agents.first)
        XCTAssertEqual(TeamWords.line(agent), "Working now")
        XCTAssertEqual(TeamWords.when(agent), "Mondays 9:00 am")
    }
}

final class MarkdownTests: XCTestCase {
    func testParsesBlocks() {
        let blocks = MarkdownParser.blocks("# Plan\n\nFirst **line**.\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```\n> quoted\n\n1. first\n2. second")
        XCTAssertEqual(blocks, [
            .heading(level: 1, text: "Plan"),
            .paragraph("First **line**."),
            .bullets(["one", "two"]),
            .table(header: ["A", "B"], rows: [["1", "2"]]),
            .code("code"),
            .quote("quoted"),
            .numbered(["first", "second"]),
        ])
    }

    func testOnlyWebLinksStayTappable() {
        let a = MarkdownParser.inline("[ok](https://example.com) and [bad](file:///etc/passwd)")
        let links = a.runs.compactMap(\.link)
        XCTAssertEqual(links.map(\.scheme), ["https"])
    }

    func testAnUnclosedFenceStillRendersWhileStreaming() {
        XCTAssertEqual(MarkdownParser.blocks("Here:\n```\nlet x = 1"), [.paragraph("Here:"), .code("let x = 1")])
    }
}

final class ServerConfigTests: XCTestCase {
    func testNormalizesAddresses() {
        XCTAssertEqual(ServerConfig(url: "127.0.0.1:3100/").baseURL?.absoluteString, "http://127.0.0.1:3100")
        XCTAssertEqual(ServerConfig(url: "https://x.ngrok-free.dev/api").baseURL?.absoluteString, "https://x.ngrok-free.dev")
        XCTAssertEqual(ServerConfig(url: "tethr.example.com").baseURL?.absoluteString, "https://tethr.example.com")
        XCTAssertNil(ServerConfig(url: "ftp://x").baseURL)
        XCTAssertNil(ServerConfig(url: "  ").baseURL)
        // Pasted onto the old address, with stray spaces or a dash autocorrect made typographic.
        XCTAssertEqual(ServerConfig(url: "http://127.0.0.1:3100https://x-y.ngrok-free.dev").baseURL?.absoluteString, "https://x-y.ngrok-free.dev")
        XCTAssertEqual(ServerConfig(url: " https://x-y.ngrok-free.dev \n").baseURL?.absoluteString, "https://x-y.ngrok-free.dev")
        XCTAssertEqual(ServerConfig(url: "https://x\u{2014}y.ngrok-free.dev").baseURL?.absoluteString, "https://x-y.ngrok-free.dev")
        XCTAssertNil(ServerConfig(url: "http://127.0.0.1:3100https://mark:pw@x.ngrok-free.dev").baseURL)
    }

    func testFlagsPlainHttpOnTheInternet() {
        XCTAssertFalse(ServerConfig(url: "http://127.0.0.1:3100").isInsecureRemote)
        XCTAssertFalse(ServerConfig(url: "http://192.168.1.20:3200").isInsecureRemote)
        XCTAssertFalse(ServerConfig(url: "https://x.example").isInsecureRemote)
        XCTAssertTrue(ServerConfig(url: "http://x.example").isInsecureRemote)
    }

    func testAuthHeaders() {
        var c = ServerConfig(url: "x")
        XCTAssertNil(HTTPClient.authHeader(for: c, secret: "k"))
        c.auth = .boardKey
        XCTAssertEqual(HTTPClient.authHeader(for: c, secret: "pcp_board_1"), "Bearer pcp_board_1")
        c.auth = .password
        c.user = "mark"
        XCTAssertEqual(HTTPClient.authHeader(for: c, secret: "pw"), "Basic " + Data("mark:pw".utf8).base64EncodedString())
    }

    func testBuildsApiUrlsWithEncodedQuery() {
        let http = HTTPClient(base: URL(string: "http://127.0.0.1:3100")!, authHeader: nil)
        XCTAssertEqual(try http.url("/tethr/c/fsdrive/list", query: ["mount": "mirror", "path": "01 Briefs"]).absoluteString,
                       "http://127.0.0.1:3100/api/tethr/c/fsdrive/list?mount=mirror&path=01%20Briefs")
    }
}

final class PaceTests: XCTestCase {
    func testPace() {
        let start = iso(Date().addingTimeInterval(-50 * 86400))
        let end = iso(Date().addingTimeInterval(50 * 86400))
        var m = Metric(id: "m", name: "n", unit: "count", direction: "up", baseline: 100, baselineAt: start, target: 200, targetDate: end, current: 160)
        XCTAssertEqual(Pace.of(m), .onTrack)
        m.current = 120
        XCTAssertEqual(Pace.of(m), .behind)
        m.current = 210
        XCTAssertEqual(Pace.of(m), .atTarget)
        m = Metric(id: "m", name: "cost", unit: "usd", direction: "down", baseline: 40, baselineAt: start, target: 30, targetDate: end, current: 33)
        XCTAssertEqual(Pace.of(m), .onTrack)
    }
}

final class DemoTests: XCTestCase {
    func testAMessageStreamsToAnAnswerAndACardCanBeApproved() async throws {
        let demo = DemoBackend()
        let main = demo.mainThread
        let sent = try await demo.send(thread: main, text: "Send a note to Sam about the spring push", attachments: [])
        var run: ChatRun?
        for _ in 0..<120 {
            run = try await demo.runs(thread: main, limit: 60).first { $0.id == sent.routeRunId }
            if run?.isFinished == true { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        let done = try XCTUnwrap(run)
        XCTAssertEqual(done.status, "done")
        XCTAssertFalse((done.resultText ?? "").isEmpty)
        let card = try XCTUnwrap(done.outputs?.first)
        XCTAssertTrue(card.isPending)
        let before = try await demo.needsYou().count
        try await demo.decide(outputId: card.id, approve: true)
        let after = try await demo.needsYou().count
        XCTAssertEqual(after, before - 1)
        do {
            try await demo.decide(outputId: card.id, approve: true)
            XCTFail("a decided card can't be decided again")
        } catch let error as TethrError {
            XCTAssertEqual(error, .http(status: 409, message: "That was already decided."))
        }
    }

    func testStopEndsATurn() async throws {
        let demo = DemoBackend()
        let sent = try await demo.send(thread: demo.mainThread, text: "What should we focus on?", attachments: [])
        try await demo.stop(runId: sent.routeRunId)
        let run = try await demo.runs(thread: demo.mainThread, limit: 60).first { $0.id == sent.routeRunId }
        XCTAssertEqual(run?.status, "stopped")
    }
}

final class SecurityTests: XCTestCase {
    func testOnlyWebAndMailLinksOpen() {
        for ok in ["https://example.com/a", "http://example.com", "mailto:sam@example.com"] {
            XCTAssertTrue(LinkPolicy.isOpenable(URL(string: ok)!), ok)
        }
        for bad in ["tel:5551234", "sms:5551234", "javascript:alert(1)", "file:///etc/passwd", "shortcuts://run", "https://user:pw@example.com", "data:text/html,hi"] {
            XCTAssertFalse(LinkPolicy.isOpenable(URL(string: bad)!), bad)
        }
        XCTAssertEqual(LinkPolicy.destination(URL(string: "https://evil.example/p?x=1")!), "evil.example")
    }

    func testMarkdownLinksToOtherSchemesAreNotTappable() {
        let a = MarkdownParser.inline("[call](tel:5551234) [run](shortcuts://x) [site](https://ok.example)")
        XCTAssertEqual(a.runs.compactMap(\.link).map(\.absoluteString), ["https://ok.example"])
    }

    func testRedirectsStayOnTheChosenServer() {
        let policy = SameOriginRedirects(origin: URL(string: "https://x.ngrok-free.dev")!)
        XCTAssertTrue(policy.allows(URL(string: "https://x.ngrok-free.dev/api/health")!))
        XCTAssertTrue(policy.allows(URL(string: "https://X.NGROK-free.dev:443/api")!))
        XCTAssertFalse(policy.allows(URL(string: "https://evil.example/api")!))
        XCTAssertFalse(policy.allows(URL(string: "http://x.ngrok-free.dev/api")!))
        XCTAssertFalse(policy.allows(URL(string: "https://x.ngrok-free.dev:8443/api")!))
        let local = SameOriginRedirects(origin: URL(string: "http://127.0.0.1:3100")!)
        XCTAssertFalse(local.allows(URL(string: "http://127.0.0.1:3200/api")!))
    }
}

final class AuditTests: XCTestCase {
    func testAddressesThatHideCredentialsOrDisguiseTheHostAreHandled() {
        XCTAssertNil(ServerConfig(url: "https://mark:pw@x.ngrok.app").baseURL, "a password in the address is refused")
        XCTAssertNil(ServerConfig(url: "https://x.example/?a=1").baseURL)
        XCTAssertEqual(ServerConfig(url: "HTTP://Example.COM").baseURL?.absoluteString, "http://example.com")
        XCTAssertTrue(ServerConfig(url: "HTTP://example.com").isInsecureRemote, "uppercase scheme is still plain http")
        XCTAssertTrue(ServerConfig(url: "http://192.168.1.5.evil.com").isInsecureRemote, "not a private address")
        XCTAssertEqual(ServerConfig(url: "localhost.evil.com").baseURL?.scheme, "https", "only real local names get http")
        XCTAssertEqual(ServerConfig(url: "localhost:3100").baseURL?.absoluteString, "http://localhost:3100")
        XCTAssertFalse(ServerConfig(url: "http://192.168.1.20:3200").isInsecureRemote)
        XCTAssertTrue(ServerConfig(url: "http://192.168.1.20:3200").isPlainHTTPOnNetwork)
        XCTAssertFalse(ServerConfig(url: "http://127.0.0.1:3100").isPlainHTTPOnNetwork)
        XCTAssertNil(ServerConfig.ipv4("256.1.1.1"))
        XCTAssertNil(ServerConfig.ipv4("1.2.3"))
    }

    func testAPasswordGateIsHttpsOrThisDeviceOnly() {
        func refused(_ url: String, _ auth: ServerConfig.Auth) -> Bool { ServerConfig(url: url, auth: auth).secretRefusal != nil }
        XCTAssertTrue(refused("http://192.168.1.20:3210", .password), "a hostile Wi-Fi can pose as a private address")
        XCTAssertTrue(refused("http://tethr.local:3210", .password))
        XCTAssertTrue(refused("http://x.example", .password))
        XCTAssertFalse(refused("https://x.ngrok-free.dev", .password))
        XCTAssertFalse(refused("http://127.0.0.1:3210", .password))
        XCTAssertFalse(refused("http://192.168.1.20:3100", .boardKey), "a board key at home is warned about, not refused")
        XCTAssertTrue(refused("http://x.example", .boardKey))
        XCTAssertFalse(refused("http://192.168.1.20:3100", .none))
    }

    func testEachServerHasItsOwnPhoneKeyAndTheOldKeyStaysWithTheFirst() {
        let a = "https://a-\(UUID().uuidString.prefix(8)).example:443", b = "https://b-\(UUID().uuidString.prefix(8)).example:443"
        defer { Keychain.write("gate-device-key|\(a)", nil); Keychain.write("gate-device-key|\(b)", nil); Keychain.write(Keychain.legacyDeviceKey, nil) }
        Keychain.write(Keychain.legacyDeviceKey, "approved-key-made-before-the-update-xxxxxxxxxxxx")
        XCTAssertEqual(Keychain.deviceKey(for: a), "approved-key-made-before-the-update-xxxxxxxxxxxx", "the approved key stays with the server that asks first")
        XCTAssertEqual(Keychain.lookup(Keychain.legacyDeviceKey), .missing)
        let other = Keychain.deviceKey(for: b)
        XCTAssertNotNil(other)
        XCTAssertNotEqual(other, Keychain.deviceKey(for: a), "another address never gets that key")
        XCTAssertEqual(Keychain.deviceKey(for: b), other, "and keeps its own")
        XCTAssertEqual(ServerConfig(url: "https://X.example", auth: .password).origin, "https://x.example:443")
    }

    func testASavedSecretBelongsToOneServerAndOneSignIn() {
        var a = ServerConfig(url: "https://x.ngrok-free.dev")
        a.auth = .password
        a.user = "mark"
        var b = a
        b.url = "https://y.ngrok-free.dev"
        var c = a
        c.auth = .boardKey
        var d = a
        d.user = "alec"
        let accounts = [a, b, c, d].map(\.secretAccount)
        XCTAssertEqual(Set(accounts.compactMap { $0 }).count, 4)
        XCTAssertEqual(a.secretAccount, ServerConfig(url: "x.ngrok-free.dev/", auth: .password, user: "mark").secretAccount)
    }

    func testURLsAreEncodedOnceAndPlusSurvives() {
        let http = HTTPClient(base: URL(string: "http://127.0.0.1:3100")!, authHeader: nil)
        XCTAssertEqual(try http.url("/tethr/c/fsdrive/read", query: ["mount": "mirror", "path": "a+b & c.md"]).absoluteString,
                       "http://127.0.0.1:3100/api/tethr/c/fsdrive/read?mount=mirror&path=a%2Bb%20%26%20c.md")
        XCTAssertEqual(try http.url("/tethr/c/chats/x%2Fy/runs").absoluteString, "http://127.0.0.1:3100/api/tethr/c/chats/x%2Fy/runs")
    }

    func testHiddenCharactersAreShown() {
        XCTAssertEqual(VisibleText.reveal("x\u{E0041}y"), "x⟨U+E0041⟩y", "Unicode tag characters")
        XCTAssertEqual(VisibleText.reveal("a\u{FE0F}b\u{2062}c\u{061C}d"), "a⟨U+FE0F⟩b⟨U+2062⟩c⟨U+061C⟩d")
        XCTAssertEqual(VisibleText.reveal("pay\u{202E}moc.live"), "pay⟨U+202E⟩moc.live")
        XCTAssertEqual(VisibleText.reveal("a\u{200B}b"), "a⟨U+200B⟩b")
        XCTAssertEqual(VisibleText.reveal("line one\r\nline two\tok"), "line one\r\nline two\tok")
    }

    func testCSVHandlesQuotesAndLimits() {
        let rows = CSV.parse("name,note\n\"Smith, J\",\"said \"\"hi\"\"\nthen left\"\nx,y")
        XCTAssertEqual(rows, [["name", "note"], ["Smith, J", "said \"hi\"\nthen left"], ["x", "y"]])
        let wide = String(repeating: "c,", count: 100)
        XCTAssertEqual(CSV.parse(wide).first?.count, CSV.maxColumns)
        let tall = (0..<1000).map { "r\($0)" }.joined(separator: "\n")
        XCTAssertEqual(CSV.parse(tall).count, CSV.maxRows)
    }

    func testATableReadsARowAtATimeWithItsColumns() {
        let rows = [["Keyword", "Volume"], ["malaria pills", "1,900"], ["", "40"], ["extra", "1", "2"]]
        XCTAssertEqual(CSV.spoken(row: 0, rows: rows), "Columns: Keyword, Volume")
        XCTAssertEqual(CSV.spoken(row: 1, rows: rows), "Row 2. Keyword: malaria pills, Volume: 1,900")
        XCTAssertEqual(CSV.spoken(row: 2, rows: rows), "Row 3. Keyword: blank, Volume: 40")
        // A value past the named columns is read as it is.
        XCTAssertEqual(CSV.spoken(row: 3, rows: rows), "Row 4. Keyword: extra, Volume: 1, 2")
        XCTAssertEqual(CSV.spoken(row: 9, rows: rows), "")
    }

    /// A badge is stored before observers hear of it, so a view redrawn inside the announcement (iOS 26
    /// does this early in a launch) reads the new count, not the old one. A same value announces nothing.
    @MainActor
    func testABadgeIsStoredBeforeItIsAnnounced() {
        let app = AppModel()
        let seen = Heard()
        // The observer runs inside the announcement, on the main thread, as a redraw would.
        func watch(_ read: @escaping @MainActor () -> String) {
            withObservationTracking { _ = read() } onChange: { MainActor.assumeIsolated { seen.values.append(read()) } }
        }
        watch { "\(app.needsYouCount)" }
        app.needsYouCount = 3
        XCTAssertEqual(seen.values, ["3"])
        watch { "\(app.needsYouCount)" }
        app.needsYouCount = 3
        XCTAssertEqual(seen.values, ["3"], "the same count again is no change")
        watch { "\(app.unreadCount)" }
        app.unreadCount = 2
        watch { "\(app.agentsPaused)" }
        app.agentsPaused = true
        XCTAssertEqual(seen.values, ["3", "2", "true"])
    }

    private final class Heard: @unchecked Sendable { var values: [String] = [] }

    /// A table in tethr's answer reads the same way, counting from its first row under the header.
    func testAMarkdownTableReadsARowWithItsColumns() {
        let layout = MarkdownLayout(MarkdownParser.cachedBlocks("| Option | Gain a month |\n|---|---|\n| More search budget | ~25 customers |\n| **Blog** guides | ~8 |"))
        guard case let .table(header, rows) = layout.blocks.first else { return XCTFail("no table") }
        let names = header.map(\.plain)
        XCTAssertEqual(TableWords.header(names), "Columns: Option, Gain a month")
        XCTAssertEqual(TableWords.row(1, rows[0].map(\.plain), columns: names), "Row 1. Option: More search budget, Gain a month: ~25 customers")
        // Formatting marks are not read out: the words are.
        XCTAssertEqual(TableWords.row(2, rows[1].map(\.plain), columns: names), "Row 2. Option: Blog guides, Gain a month: ~8")
    }

    func testHugeNumbersDontCrash() {
        XCTAssertFalse(Num.metric(1e19, unit: "count").isEmpty)
        XCTAssertEqual(Num.metric(.infinity, unit: "count"), "–")
        XCTAssertEqual(Num.metric(1500, unit: "usd"), "$1,500")
    }

    func testMarkdownIsCappedAndTablesLimited() {
        let long = String(repeating: "word ", count: 20_000)
        let blocks = MarkdownParser.blocks(long)
        guard case let .paragraph(text) = blocks.first else { return XCTFail("expected a paragraph") }
        XCTAssertLessThan(text.count, MarkdownParser.maxCharacters + 200)
        let header = "|" + (0..<40).map { "h\($0)" }.joined(separator: "|") + "|"
        let table = header + "\n|---|---|\n" + (0..<500).map { "|r\($0)|x|" }.joined(separator: "\n")
        guard case let .table(h, rows) = MarkdownParser.blocks(table).first else { return XCTFail("expected a table") }
        XCTAssertEqual(h.count, MarkdownParser.maxTableColumns)
        XCTAssertEqual(rows.count, MarkdownParser.maxTableRows)
    }

    func testRiskyApprovalsAskOnceMore() {
        let spend = Output(id: "o", title: "Raise budget", status: "gated", sensitivity: "spend", kind: "team_change")
        let plain = Output(id: "p", title: "Draft", status: "gated", sensitivity: "external", kind: "external_action")
        XCTAssertTrue(CardWords.isRisky(spend))
        XCTAssertFalse(CardWords.isRisky(plain))
        XCTAssertTrue(CardWords.isRisky(Output(id: "q", title: "Press note", status: "gated", sensitivity: "pr", kind: "document")))
        XCTAssertEqual(CardWords.decided(plain, approved: true), "Approved, running now")
        XCTAssertEqual(CardWords.decided(spend, approved: true), "Approved")
        XCTAssertEqual(CardWords.decided(spend, approved: false), "Rejected, nothing ran")
    }
}
