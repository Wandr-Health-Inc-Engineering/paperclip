import Foundation

/// A self-contained tethr for trying the app with no server: a small made-up company
/// with a team, goals, files and a chat that answers (streamed word by word, as the
/// real one is). Everything you do here stays in memory and is gone on relaunch.
/// All names and numbers are invented; nothing here is real company or customer data.
actor DemoBackend: Backend {
    nonisolated let companyName = "Juniper & Co."
    nonisolated let isDemo = true

    nonisolated let mainThread = "00000000-0000-4000-8000-000000000001"
    nonisolated var mainThreadId: String { mainThread }
    private var runs: [ChatRun] = []
    private var sideChats: [SideChat] = []
    private var agents: [TeamAgent] = []
    private var notes: [TethrNotification] = []
    private var memoryNotes: [MemoryNote] = []
    private var paused = false
    private var streams: [String: Task<Void, Never>] = [:]
    private var counter = 0

    init() {
        let seed = DemoSeed.make(mainThread: mainThread)
        runs = seed.runs
        sideChats = seed.sideChats
        agents = seed.agents
        notes = seed.notifications
        memoryNotes = seed.memory
    }

    // MARK: Chat

    func chats() async throws -> ChatList {
        let main = runs.filter { $0.threadId == mainThread }
        return ChatList(
            mainThreadId: mainThread,
            main: .init(runCount: main.count, lastAt: main.last?.createdAt),
            sideChats: sideChats.map { chat in
                var c = chat
                let mine = runs.filter { $0.threadId == chat.threadId }
                c.runCount = mine.count
                c.lastAt = mine.last?.createdAt ?? chat.createdAt
                return c
            }
        )
    }

    func runs(thread: String, limit: Int) async throws -> [ChatRun] {
        Array(runs.filter { $0.threadId == thread }.suffix(limit))
    }

    /// Sends fail as if the network dropped (tests check that nothing typed is lost).
    private var sendsFail = false
    func failSends(_ fail: Bool) { sendsFail = fail }

    func send(thread: String, text: String, attachments: [String]) async throws -> SendResult {
        if sendsFail { throw TethrError.network("The network dropped.") }
        let id = newId()
        let files = attachments.map { Attachment(path: $0, name: ($0 as NSString).lastPathComponent, kind: "image", panelPath: nil) }
        runs.append(ChatRun(id: id, requestText: text, requestedByUserId: "you", invocationSource: "chat", sourceKey: nil, threadId: thread, status: "queued", hops: [], resultText: nil, createdAt: iso(Date()), attachments: files.isEmpty ? nil : files))
        // Answering a question by typing closes it, as on the server.
        for i in runs.indices where runs[i].threadId == thread {
            for q in runs[i].questions?.indices ?? (0..<0) where runs[i].questions![q].isOpen && runs[i].questions![q].connection == nil {
                runs[i].questions![q].status = "answered"
                runs[i].questions![q].answer = QuestionAnswer(choice: nil, comment: text, by: "you", at: iso(Date()), via: "chat")
            }
        }
        stream(runId: id, reply: DemoReplies.reply(to: text, agent: agents.first { $0.threadId == thread }))
        return SendResult(routeRunId: id, threadId: thread)
    }

    func openSideChat(text: String) async throws -> SendResult {
        let thread = UUID().uuidString.lowercased()
        let title = String(text.prefix(48))
        sideChats.insert(SideChat(threadId: thread, title: title, createdAt: iso(Date()), runCount: 0, lastAt: nil), at: 0)
        return try await send(thread: thread, text: text, attachments: [])
    }

    func closeSideChat(thread: String) async throws { sideChats.removeAll { $0.threadId == thread } }

    func editQueued(runId: String, text: String) async throws {
        guard let run = runs.first(where: { $0.id == runId }) else { throw TethrError.http(status: 404, message: "That message isn't there any more.") }
        guard run.status == "queued" else { throw TethrError.http(status: 409, message: "That message already started.") }
        update(runId) { $0.requestText = text }
    }

    func stop(runId: String) async throws {
        streams[runId]?.cancel()
        streams[runId] = nil
        update(runId) { run in
            run.status = "stopped"
            if (run.resultText ?? "").isEmpty { run.resultText = "Stopped before it started." }
            run.hops = run.hops?.map { var h = $0; if h.status == "running" { h.status = "failed" }; return h }
        }
    }

    func startOver(thread: String) async throws {
        runs.append(ChatRun(id: newId(), requestText: "Started over. tethr keeps its memory, but this conversation starts fresh.", sourceKey: "chat-system", threadId: thread, status: "done", createdAt: iso(Date())))
    }

    func dismissCard(runId: String, dismissed: Bool) async throws { update(runId) { $0.dismissed = dismissed } }

    func upload(data: Data, filename: String, mimeType: String) async throws -> UploadResult {
        UploadResult(path: "files/uploads/\(filename)", name: filename, size: data.count, kind: mimeType.hasPrefix("image") ? "image" : "text")
    }

    // MARK: Deciding

    func decide(outputId: String, approve: Bool) async throws {
        guard let (ri, oi) = locateOutput(outputId) else { throw TethrError.http(status: 404, message: "That card isn't there any more.") }
        guard runs[ri].outputs![oi].isPending else { throw TethrError.http(status: 409, message: "That was already decided.") }
        runs[ri].outputs![oi].status = approve ? "approved" : "rejected"
        let title = runs[ri].outputs![oi].title
        let thread = runs[ri].threadId ?? mainThread
        if approve {
            let id = newId()
            runs.append(ChatRun(id: id, requestText: "Approved: \(title)", sourceKey: "chat-system", threadId: thread, status: "queued", hops: [], createdAt: iso(Date())))
            stream(runId: id, reply: DemoReply(text: "Done: it went out just now (\(title)). I'll tell you if anyone replies.", hops: [("Gmail", "Sending the email")]))
        }
        notes.removeAll { $0.href == "/queue/\(outputId)" }
    }

    func comment(outputId: String, text: String) async throws {
        guard let (ri, oi) = locateOutput(outputId) else { throw TethrError.http(status: 404, message: "That card isn't there any more.") }
        guard runs[ri].outputs![oi].isPending else { throw TethrError.http(status: 409, message: "That was already decided.") }
        runs[ri].outputs![oi].status = "rejected"
        let title = runs[ri].outputs![oi].title
        _ = try await send(thread: runs[ri].threadId ?? mainThread, text: "About your request \"\(title)\": \(text)", attachments: [])
    }

    func answer(questionId: String, choice: String?, comment: String?) async throws {
        for i in runs.indices {
            guard let qi = runs[i].questions?.firstIndex(where: { $0.id == questionId }) else { continue }
            guard runs[i].questions![qi].isOpen else { throw TethrError.http(status: 409, message: "That was already answered.") }
            runs[i].questions![qi].status = "answered"
            runs[i].questions![qi].answer = QuestionAnswer(choice: choice, comment: comment, by: "you", at: iso(Date()), via: "card")
            let words = [choice, comment].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ". ")
            let thread = runs[i].threadId ?? mainThread
            let id = newId()
            runs.append(ChatRun(id: id, requestText: words, requestedByUserId: "you", sourceKey: nil, threadId: thread, status: "queued", hops: [], createdAt: iso(Date())))
            stream(runId: id, reply: DemoReply(text: "Got it: \(words). I've set the spring campaign up that way and handed the first week to @paid-search. You'll see its report here on Monday.", hops: [("tethr", "Updating the plan")]))
            return
        }
        throw TethrError.http(status: 404, message: "That question isn't there any more.")
    }

    func tick(checklistId: String, stepId: String, done: Bool) async throws {
        for i in runs.indices {
            guard let ci = runs[i].checklists?.firstIndex(where: { $0.id == checklistId }) else { continue }
            guard let si = runs[i].checklists![ci].steps.firstIndex(where: { $0.id == stepId }) else { throw TethrError.http(status: 409, message: "That step isn't on the list.") }
            runs[i].checklists![ci].steps[si].done = done
            if runs[i].checklists![ci].steps.allSatisfy(\.done) {
                runs[i].checklists![ci].status = "done"
                let id = newId()
                runs.append(ChatRun(id: id, requestText: "I finished the checklist \"\(runs[i].checklists![ci].title)\".", requestedByUserId: "you", sourceKey: nil, threadId: runs[i].threadId, status: "queued", hops: [], createdAt: iso(Date())))
                stream(runId: id, reply: DemoReply(text: "Thanks. Search Console is connected, so I can read which searches bring people to the site. I'll fold that into Friday's scorecard.", hops: [("tethr", "Checking the connection")]))
            }
            return
        }
        throw TethrError.http(status: 404, message: "That checklist isn't there any more.")
    }

    func dismissChecklist(id: String) async throws {
        for i in runs.indices {
            if let ci = runs[i].checklists?.firstIndex(where: { $0.id == id }) { runs[i].checklists![ci].status = "dismissed" }
        }
    }

    // MARK: Needs you + bell

    func needsYou() async throws -> NeedsYou {
        var approvals: [Output] = []
        var questions: [Question] = []
        var connections: [Question] = []
        var checklists: [Checklist] = []
        for run in runs where run.dismissed != true || true {
            let from = run.threadId == mainThread ? "your chat with tethr" : (agents.first { $0.threadId == run.threadId }.map { "\($0.tag)'s chat" } ?? "a side chat")
            for o in run.outputs ?? [] where o.isPending { var x = o; x.from = from; x.threadId = run.threadId; approvals.append(x) }
            for q in run.questions ?? [] where q.isOpen { var x = q; x.from = from; if q.connection == nil { questions.append(x) } else { connections.append(x) } }
            for c in run.checklists ?? [] where c.isOpen { var x = c; x.from = from; checklists.append(x) }
        }
        return NeedsYou(approvals: approvals.reversed(), questions: questions, connections: connections, checklists: checklists, count: approvals.count + questions.count + connections.count + checklists.count)
    }

    func notifications() async throws -> [TethrNotification] { notes }
    func markRead(id: String) async throws {
        if let i = notes.firstIndex(where: { $0.id == id }) { notes[i].readAt = iso(Date()) }
    }
    func markAllRead() async throws { for i in notes.indices where notes[i].readAt == nil { notes[i].readAt = iso(Date()) } }

    // MARK: Team

    func team() async throws -> Team {
        let running = Set(runs.filter { !$0.isFinished }.compactMap(\.threadId))
        return Team(agents: agents.map { a in var x = a; x.running = running.contains(a.threadId); return x })
    }

    func setPaused(tag: String, paused: Bool) async throws {
        guard let i = agents.firstIndex(where: { $0.tag == tag }) else { throw TethrError.http(status: 404, message: "No agent \(tag).") }
        agents[i].paused = paused
    }

    func people() async throws -> People { People(people: DemoSeed.people) }

    // MARK: Analytics

    func goals() async throws -> Goals { DemoSeed.goals }
    func growth() async throws -> Growth {
        let waiting = try await needsYou().count
        return Growth(counts: GrowthCounts(open: 7, waitingOnYou: waiting, pendingDecisions: waiting, doneThisWeek: 12, workflowsOn: 3, workflowsTotal: 4))
    }

    // MARK: Drive

    func driveList(path: String) async throws -> DriveList { DriveList(entries: DemoSeed.drive[path] ?? []) }
    func driveRead(path: String) async throws -> DriveFile {
        guard let content = DemoSeed.files[path] else { return DriveFile(kind: "missing") }
        return DriveFile(kind: "text", content: content, ext: (path as NSString).pathExtension, size: content.utf8.count)
    }
    func driveRaw(path: String) async throws -> Data { throw TethrError.http(status: 404, message: "The demo has no images.") }

    // MARK: Memory + throttle

    func memory(query: String) async throws -> MemoryNotes {
        let q = query.lowercased()
        let list = q.isEmpty ? memoryNotes : memoryNotes.filter { $0.text.lowercased().contains(q) }
        return MemoryNotes(notes: list, counts: .init(core: memoryNotes.filter { $0.inCore == true }.count, kept: memoryNotes.filter { $0.inCore != true }.count, retired: 0))
    }
    func throttle() async throws -> Throttle { Throttle(paused: paused) }
    func setThrottle(paused: Bool) async throws -> Throttle { self.paused = paused; return Throttle(paused: paused) }

    // MARK: Streaming

    private func stream(runId: String, reply: DemoReply) {
        let task = Task { [weak self] in
            guard let self else { return }
            try? await Task.sleep(for: .milliseconds(450))
            // One turn at a time per chat, as on the server: a message sent while another runs waits.
            while await self.waitsBehindAnother(runId) {
                try? await Task.sleep(for: .milliseconds(300))
                if Task.isCancelled { return }
            }
            if Task.isCancelled { return }
            guard await self.exists(runId) else { return }
            if await self.isPausedNow() {
                await self.update(runId) { $0.status = "done"; $0.resultText = "Agents are paused. Resume them in Settings and ask again."; $0.llmProvider = "throttle" }
                return
            }
            await self.update(runId) { run in
                run.status = "running"
                run.hops = reply.hops.enumerated().map { i, h in Hop(layer: "tool", actorTag: h.0, decision: h.1, at: iso(Date()), toolUseId: "t\(i)", status: i == 0 ? "running" : nil) }
                    .filter { $0.status != nil }
            }
            for (i, hop) in reply.hops.enumerated() {
                try? await Task.sleep(for: .milliseconds(900))
                if Task.isCancelled { return }
                await self.update(runId) { run in
                    run.hops = (run.hops ?? []).map { var h = $0; h.status = "ok"; return h }
                    if i + 1 < reply.hops.count {
                        let next = reply.hops[i + 1]
                        run.hops?.append(Hop(layer: "tool", actorTag: next.0, decision: next.1, at: iso(Date()), toolUseId: "t\(i + 1)", status: "running"))
                    }
                }
                _ = hop
            }
            let words = reply.text.split(separator: " ", omittingEmptySubsequences: false)
            var shown = ""
            for (i, word) in words.enumerated() {
                if Task.isCancelled { return }
                shown += (i == 0 ? "" : " ") + word
                if i % 4 == 3 || i == words.count - 1 {
                    let text = shown
                    await self.update(runId) { $0.resultText = text }
                    try? await Task.sleep(for: .milliseconds(110))
                }
            }
            await self.finish(runId, reply: reply)
        }
        streams[runId] = task
    }

    private func isPausedNow() -> Bool { paused }

    private func exists(_ runId: String) -> Bool { runs.contains { $0.id == runId } }

    /// An earlier turn in the same chat is still going.
    private func waitsBehindAnother(_ runId: String) -> Bool {
        guard let index = runs.firstIndex(where: { $0.id == runId }), let thread = runs[index].threadId else { return false }
        return runs[..<index].contains { $0.threadId == thread && $0.status == "running" }
    }

    private func finish(_ runId: String, reply: DemoReply) {
        streams[runId] = nil
        update(runId) { run in
            run.status = "done"
            run.durationMs = 4200
            run.llmProvider = "demo"
            if let card = reply.approval {
                run.outputs = [Output(id: "out-\(newId())", title: card.title, status: "gated", sensitivity: "external", kind: "external_action", body: card.body, createdAt: iso(Date()))]
            }
        }
        if let card = reply.approval {
            notes.insert(TethrNotification(id: newId(), kind: "approval", title: "Waiting for your approval: \(card.title)", body: nil, href: "/queue/\(runs.first { $0.id == runId }?.outputs?.first?.id ?? "")", agentTag: nil, readAt: nil, createdAt: iso(Date()), outputStatus: "gated"), at: 0)
        }
    }

    private func update(_ id: String, _ change: (inout ChatRun) -> Void) {
        guard let i = runs.firstIndex(where: { $0.id == id }) else { return }
        change(&runs[i])
    }

    private func locateOutput(_ id: String) -> (Int, Int)? {
        for i in runs.indices { if let o = runs[i].outputs?.firstIndex(where: { $0.id == id }) { return (i, o) } }
        return nil
    }

    private func newId() -> String {
        counter += 1
        return UUID().uuidString.lowercased()
    }
}

func iso(_ date: Date) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: date)
}

struct DemoReply {
    var text: String
    var hops: [(String, String)] = []
    var approval: (title: String, body: String)? = nil
}

enum DemoReplies {
    static func reply(to text: String, agent: TeamAgent?) -> DemoReply {
        let t = text.lowercased()
        if let agent {
            return DemoReply(
                text: "On it. As \(agent.name.lowercased()) I'll look at this in my next run and report back in tethr's chat with what I found and anything I need from you.",
                hops: [("tethr", "Reading my notes")]
            )
        }
        if t.contains("email") || t.contains("send") || t.contains("note to") {
            return DemoReply(
                text: "Here's the note. I've staged it below as a card, so nothing goes out until you approve it.\n\n> Spring push starts Monday. @paid-search runs search ads on the travel-prep terms; I'll post the first numbers Friday.",
                hops: [("Gmail", "Looking up Sam's address"), ("tethr", "Writing the draft")],
                approval: ("Email Sam: spring push starts Monday", "To: sam@juniper.example\nSubject: Spring push starts Monday\n\nSpring push starts Monday. @paid-search runs search ads on the travel-prep terms; I'll post the first numbers Friday.\n\n(sent by tethr)")
            )
        }
        if t.contains("goal") || t.contains("number") || t.contains("metric") || t.contains("how are we") {
            return DemoReply(
                text: "**New customers are at 158 a month, on pace for 200 by March.** Revenue is $51.8k against $60k, a little behind; partnerships are the soft spot at 3 of 6.\n\n- New customers: 158 (target 200, on track)\n- Revenue: $51.8k a month (target $60k, behind by about 4%)\n- Active partners: 3 (target 6, behind)\n\nThe cheapest move is more of what works: search. I'd raise the search budget 20% before chasing partners.",
                hops: [("tethr", "Reading the goals"), ("Stripe", "Checking this month's revenue")]
            )
        }
        if t.contains("team") || t.contains("agent") {
            return DemoReply(
                text: "Five on the team. **@paid-search** leads search ads with two sub-agents (keywords, ad copy); **@content** writes the blog twice a week; **@sage** studies and turns what it learns into skills. @ad-copy is waiting on you: it needs Meta Ads connected.",
                hops: [("tethr", "Looking at the team")]
            )
        }
        if t.contains("plan") || t.contains("focus") || t.contains("next") || t.contains("week") {
            return DemoReply(
                text: "**Put this week into search: it brings 4 in 10 new customers at the lowest cost.** About 25 more customers a month if the spring terms hold.\n\n| Option | Gain a month | Cost | Confidence |\n|---|---|---|---|\n| More search budget | ~25 customers | $600 | High |\n| Two new blog guides | ~8 customers | 4 hours | Medium |\n| Partner outreach | ~3 customers | 6 hours | Low |\n\nI've asked @paid-search to draft the budget change; it'll come to you as a card.",
                hops: [("tethr", "Reading the goals"), ("Google Ads", "Pulling last month's search terms")]
            )
        }
        return DemoReply(
            text: "Here's how I'd handle it: I'll look at what we already know, check the numbers, and come back with one clear next step. If it needs something sent or spent, it'll come to you as a card first.",
            hops: [("tethr", "Thinking it through")]
        )
    }
}
