import Foundation
import Observation

/// One open chat: its turns, kept fresh by polling (every half second while tethr is
/// working, like the web app; every eight seconds when it's quiet).
@MainActor
@Observable
final class ChatStore {
    enum Place: Equatable {
        case main
        case side(threadId: String, title: String)
        case agent(TeamAgent)
        case newSide
    }

    let backend: any Backend
    private(set) var place: Place
    private(set) var threadId: String?
    /// The turns, oldest first, each its own object (see RunModel).
    private(set) var models: [RunModel] = []
    /// The turns as values, for lookups in actions. Views never read this (it reads every turn, so a
    /// view that did would redraw with every word of an answer): they read the stored values below.
    var runs: [ChatRun] { models.map(\.run) }
    var loaded = false
    /// The last refresh failed (cleared by the next good one).
    var loadError: String?
    /// Something you did failed (kept until you dismiss it or the next action succeeds).
    var actionError: String?
    /// Scroll to this turn once it's loaded (from a notification or a card).
    var focusRunId: String?
    var sending = false
    /// When you last sent something: the chat jumps to the end for your own message.
    var sentAt = Date.distantPast
    var draft = ""
    var pendingAttachments: [UploadResult] = []
    var uploading = false

    private let poller = Poller()
    private var freshness = Freshness()
    /// Refreshes failed in a row (0 once one gets through).
    private(set) var failures = 0

    init(backend: any Backend, place: Place, focus: String? = nil) {
        self.backend = backend
        self.place = place
        focusRunId = focus
        switch place {
        case .main: threadId = backend.mainThreadId
        case let .side(id, _): threadId = id
        case let .agent(a): threadId = a.threadId
        case .newSide: threadId = nil
        }
    }

    var title: String {
        switch place {
        case .main: "tethr"
        case let .side(_, title): title
        case let .agent(a): a.name
        case .newSide: "New side chat"
        }
    }

    // What the chat and the message box read, worked out once per refresh (`derive`) and set only
    // when it changes: an answer growing in one turn redraws that row and nothing else.

    /// A turn is still going (study cards run long and don't count).
    private(set) var isBusy = false
    /// The turn the message box is watching: the one running, else the newest one still waiting.
    private(set) var workingId: String?
    /// Messages waiting behind a turn that's still running (a just-sent one is queued
    /// for a moment too, but it isn't waiting on anything).
    private(set) var queued: [ChatRun] = []
    /// What the chat shows: dismissed cards are hidden (what they asked still waits in Needs you),
    /// except the ones you can still undo.
    private(set) var visibleModels: [RunModel] = []
    /// Changes whenever something new lands at the bottom: a message, more answer text, a card, a
    /// status. Read only by the small view that follows the end (it changes with every word).
    private(set) var scrollKey = ""

    var workingModel: RunModel? { workingId.flatMap(model) }

    /// Counts the times a turn's cards rose in after its answer (no new data, but the transcript grew):
    /// the chat follows them down if you're reading the end.
    private(set) var cardArrivals = 0
    func cardsArrived() { cardArrivals += 1 }


    /// How many of the newest turns a refresh fetches while tethr works. A whole chat can be hundreds
    /// of kilobytes (every report and card); on a phone network a whole-chat refresh twice a second
    /// made every refresh slow, and the answer stopped and jumped while it streamed.
    static let tailLimit = 8
    static let wholeLimit = 60
    /// Refreshes of the newest turns since the last whole one (every tenth is whole, so nothing
    /// further back drifts while a long turn runs).
    private var tailLoads = 0

    /// Polls while the chat is on screen (PollPace).
    func start() {
        poller.start { [weak self] in
            guard let self else { return PollPace.quiet }
            let tail = (self.isBusy || self.sending) && self.loaded && self.tailLoads < 9
            self.tailLoads = tail ? self.tailLoads + 1 : 0
            await self.load(tail: tail)
            self.failures = self.loadError == nil ? 0 : min(self.failures + 1, PollPace.backoff.count)
            return PollPace.wait(busy: self.isBusy || self.sending, failures: self.failures)
        }
    }

    func stop() { poller.stop() }

    /// Something just started a turn (a message, an answer, an approval): refresh now and keep the
    /// busy pace, instead of waiting out a quiet poll.
    private func catchUp() async {
        if poller.isRunning { start() } else { await load() }
    }

    func load() async { await load(tail: false) }

    /// Refreshes the chat: the whole of it, or (`tail`) only its newest turns, spliced onto the rest.
    func load(tail: Bool) async {
        guard let threadId else {
            loaded = true
            return
        }
        let request = freshness.begin()
        do {
            let limit = tail ? Self.tailLimit : Self.wholeLimit
            let fresh = try await backend.runs(thread: threadId, limit: limit)
            // An older answer that arrives after a newer one is dropped.
            guard freshness.accept(request) else { return }
            if tail {
                // More arrived than the tail holds: load the whole chat instead.
                guard let whole = ThreadDiff.splice(runs, tail: fresh, limit: limit) else { return await load(tail: false) }
                apply(whole)
            } else {
                apply(fresh)
            }
            loadError = nil
            loaded = true
        } catch is CancellationError {
        } catch {
            if freshness.isCurrent(request) { loadError = error.localizedDescription }
        }
    }

    /// Applies the server's copy of the thread: a turn keeps its object, a changed turn updates
    /// in place, and the list is replaced only when turns arrive, leave or move.
    func apply(_ fresh: [ChatRun]) {
        let fresh = ThreadDiff.unique(fresh)
        // Your messages shown before the server listed them: one the server now lists takes over its
        // row (by id once the server answered the send, else by its words), the rest stay at the end.
        var listed = Set(fresh.map(\.id))
        for model in models where unconfirmed.contains(model.id) {
            if listed.contains(model.run.id) {
                unconfirmed.remove(model.id)
            } else if model.isLocal, let server = Self.match(model.run, in: fresh, taken: Set(models.map(\.run.id))) {
                model.adopt(server)
                listed.insert(server.id)
                unconfirmed.remove(model.id)
            }
        }
        let pending = models.filter { unconfirmed.contains($0.id) }.map(\.run)
        let target = fresh.filter { !pending.map(\.id).contains($0.id) } + pending
        let diff = ThreadDiff.between(runs, target)
        guard !diff.isEmpty else { return }
        let byId = Dictionary(models.map { ($0.run.id, $0) }, uniquingKeysWith: { first, _ in first })
        var next: [RunModel] = []
        for run in target {
            if let model = byId[run.id] {
                model.update(run)
                next.append(model)
            } else {
                next.append(RunModel(run))
            }
        }
        if diff.changesList { models = next }
        derive()
    }

    /// Works out what the views read from the turns, assigning only what changed.
    private func derive() {
        let runs = self.runs
        let busy = runs.contains { $0.isActive && $0.kind != .study }
        if busy != isBusy { isBusy = busy }
        let running = runs.last { $0.status == "running" }
        let working = (running ?? runs.last { $0.isActive && $0.kind != .study })?.id
        if working != workingId { workingId = working }
        let waiting = running.map { active in runs.filter { $0.isWaiting && $0.kind == .person && $0.id != active.id } } ?? []
        if waiting != queued { queued = waiting }
        let shown = models.filter { $0.run.dismissed != true || undoable.contains($0.id) }
        if shown.map(\.id) != visibleModels.map(\.id) { visibleModels = shown }
        // The end of the transcript: messages waiting in the queue sit in the tray, not at the end.
        let waitingIds = Set(waiting.map(\.id))
        var key = ""
        if let last = runs.last(where: { !waitingIds.contains($0.id) }) {
            let cards = (last.outputs?.count ?? 0) + (last.questions?.count ?? 0) + (last.checklists?.count ?? 0)
            key = "\(runs.count)|\(last.id)|\(last.status)|\(last.resultText?.count ?? 0)|\(cards)|\(last.hops?.count ?? 0)"
        }
        if key != scrollKey { scrollKey = key }
    }

    /// A row by its turn's id (or, for your own message, its row id).
    func model(_ id: String) -> RunModel? { models.first { $0.run.id == id || $0.id == id } }

    /// Rows of your messages the server hasn't listed yet.
    private var unconfirmed: Set<String> = []

    /// The server's copy of a message shown before the server had it: a message of yours with the
    /// same words that no row shows yet.
    static func match(_ local: ChatRun, in fresh: [ChatRun], taken: Set<String>) -> ChatRun? {
        fresh.first { $0.kind == .person && !taken.contains($0.id) && $0.requestText == local.requestText && $0.isActive }
    }

    /// Sends the draft. In a chat that exists, your message shows at once as your bubble (principle 7:
    /// answered in under 100 ms) and the box is free for the next one; the server's copy takes over
    /// the same row when it arrives. A failed send takes the bubble away and puts the words and files
    /// back in the box, so nothing is lost. (A new side chat waits for the server: it has no chat yet.)
    /// `shown` hears the row id of the bubble the moment it is on screen (the lift lands on it).
    func send(shown: ((String) -> Void)? = nil) async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !pendingAttachments.isEmpty, !sending else { return }
        // One haptic, as the message leaves (a second only if it fails).
        Haptic.tap.play()
        sending = true
        sentAt = Date()
        defer { sending = false }
        let files = pendingAttachments
        let body = text.isEmpty ? "(attached \(files.count == 1 ? "a file" : "\(files.count) files"))" : text
        var local: RunModel?
        if case .newSide = place {} else if threadId != nil {
            let model = RunModel(ChatRun(
                id: RunModel.localPrefix + UUID().uuidString, requestText: body, invocationSource: "chat", threadId: threadId,
                status: "queued", createdAt: ISO8601DateFormatter().string(from: Date()),
                attachments: files.isEmpty ? nil : files.map { Attachment(path: $0.path, name: $0.name, kind: $0.kind) }
            ))
            local = model
            unconfirmed.insert(model.id)
            models.append(model)
            derive()
            draft = ""
            pendingAttachments.removeAll { file in files.contains { $0.path == file.path } }
            shown?(model.id)
        }
        do {
            if case .newSide = place {
                let result = try await backend.openSideChat(text: body)
                threadId = result.threadId
                place = .side(threadId: result.threadId, title: String(body.prefix(48)))
                if draft.trimmingCharacters(in: .whitespacesAndNewlines) == text { draft = "" }
                pendingAttachments.removeAll { file in files.contains { $0.path == file.path } }
            } else if let threadId, let local {
                let result = try await backend.send(thread: threadId, text: body, attachments: files.map(\.path))
                confirm(local, as: result.routeRunId)
            } else {
                throw TethrError.notConnected
            }
            actionError = nil
            await catchUp()
        } catch {
            if let local {
                // The bubble goes; the words and files go back in the box (unless something new is there).
                unconfirmed.remove(local.id)
                models.removeAll { $0 === local }
                derive()
                if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { draft = text }
                for file in files where !pendingAttachments.contains(where: { $0.path == file.path }) { pendingAttachments.append(file) }
            }
            actionError = error.localizedDescription
            Haptic.failure.play()
        }
    }

    /// The server has your message: the bubble now stands for its turn.
    private func confirm(_ local: RunModel, as runId: String) {
        guard local.isLocal else { return }
        if let shownAlready = models.first(where: { $0 !== local && $0.run.id == runId }) {
            // A refresh brought the server's copy first: keep that row, drop this one.
            _ = shownAlready
            unconfirmed.remove(local.id)
            models.removeAll { $0 === local }
        } else {
            var run = local.run
            run.id = runId
            local.adopt(run)
        }
        derive()
    }

    func attach(data: Data, filename: String, mimeType: String) async {
        uploading = true
        defer { uploading = false }
        do {
            pendingAttachments.append(try await backend.upload(data: data, filename: filename, mimeType: mimeType))
        } catch {
            actionError = error.localizedDescription
            Haptic.failure.play()
        }
    }

    func stopTurn(_ runId: String) async {
        // A message the server doesn't have yet has nothing to stop.
        guard !runId.hasPrefix(RunModel.localPrefix) else { return }
        await act { try await self.backend.stop(runId: runId) }
    }

    /// Changes a message still waiting its turn, in place. Returns whether the server took it.
    @discardableResult
    func editQueued(_ runId: String, text: String) async -> Bool {
        guard !runId.hasPrefix(RunModel.localPrefix) else { return false }
        return await act { try await self.backend.editQueued(runId: runId, text: text) }
    }
    func startOver() async {
        guard let threadId else { return }
        await act { try await self.backend.startOver(thread: threadId) }
    }
    /// Cards dismissed here this session: they show "Dismissed · Undo" instead of vanishing.
    var undoable: Set<String> = [] { didSet { derive() } }

    func dismiss(_ runId: String) async {
        if await act({ try await self.backend.dismissCard(runId: runId, dismissed: true) }) { undoable.insert(runId) }
    }

    func undoDismiss(_ runId: String) async {
        if await act({ try await self.backend.dismissCard(runId: runId, dismissed: false) }) { undoable.remove(runId) }
    }

    /// The undo window closed: the dismissed card leaves the chat.
    func forgetUndo(_ runId: String) { undoable.remove(runId) }


    // Decisions throw: the card shows a failure where it happened (DecisionStore), and the chat
    // catches up once the server has it.

    func decide(_ output: Output, approve: Bool) async throws {
        try await backend.decide(outputId: output.id, approve: approve)
        await catchUp()
    }

    func comment(_ output: Output, text: String) async throws {
        try await backend.comment(outputId: output.id, text: text)
        await catchUp()
    }

    func answer(_ question: Question, choice: String?, comment: String?) async throws {
        try await backend.answer(questionId: question.id, choice: choice, comment: comment)
        await catchUp()
    }

    func tick(_ checklist: Checklist, step: ChecklistStep, done: Bool) async throws {
        try await backend.tick(checklistId: checklist.id, stepId: step.id, done: done)
    }

    func dismissChecklist(_ checklist: Checklist) async throws {
        try await backend.dismissChecklist(id: checklist.id)
        await load()
    }

    /// Runs an action; a failure stays on screen (a refresh doesn't clear it) and plays the failure
    /// haptic. The view that started it played the one haptic for the action itself.
    @discardableResult
    private func act(_ work: @escaping () async throws -> Void) async -> Bool {
        var ok = true
        do {
            try await work()
            actionError = nil
        } catch {
            ok = false
            actionError = error.localizedDescription
            Haptic.failure.play()
        }
        await load()
        return ok
    }
}
