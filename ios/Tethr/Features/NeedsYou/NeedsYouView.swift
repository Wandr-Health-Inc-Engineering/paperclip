import SwiftUI

/// Everything waiting on you, in one place: approvals, questions, connections an agent needs, and
/// checklists. The same cards as the chat; deciding here or there is the same decision (tethr's own
/// gate, `outputs/:id/decide`). The list resolves itself (reference 12): a decided card draws its
/// check, holds a moment, and leaves; the counts and the tab's badge roll down; the last one leaves
/// to "Nothing needs you" with a drawn check (signature moment 5).
struct NeedsYouView: View {
    @Environment(AppModel.self) private var app
    @Environment(DecisionStore.self) private var decisions
    @Environment(\.motionMode) private var mode
    @State private var data: NeedsYou?
    @State private var error: String?
    /// Cards decided on this page: they stay until their check has drawn, even if the server has
    /// already dropped them.
    @State private var resolving: Set<String> = []
    /// Decided cards that have left the list.
    @State private var gone: Set<String> = []
    /// The list was cleared while you watched: the all-clear draws its check.
    @State private var clearedHere = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Page.sectionGap) {
                    header
                    if let error { ErrorLine(message: error) { Task { await load() } } }
                    if let data {
                        if isClear(data) {
                            AllClear(live: clearedHere).transition(.rise)
                        }
                        group("Approvals", data.approvals) { output in
                            ApprovalCard(output: output) { approve in
                                try await decide(output.id) { try await $0.decide(outputId: output.id, approve: approve) }
                            } onComment: { text in
                                try await decide(output.id) { try await $0.comment(outputId: output.id, text: text) }
                            } onSettled: { leave(output.id) }
                        }
                        group("Questions", data.questions) { q in question(q) }
                        group("Connections", data.connections) { q in question(q) }
                        group("Checklists", data.checklists) { c in
                            ChecklistCard(checklist: c) { step, done in
                                guard let backend = app.backend else { throw TethrError.notConnected }
                                try await backend.tick(checklistId: c.id, stepId: step.id, done: done)
                                // The tick that finishes it: the card stays until it has folded and left.
                                if done && c.steps.allSatisfy({ $0.id == step.id || $0.done }) { resolving.insert(c.id) }
                            } onDismiss: {
                                try await decide(c.id) { try await $0.dismissChecklist(id: c.id) }
                            } onSettled: { leave(c.id) }
                        }
                    } else if error == nil {
                        // Rows that breathe until the real ones take their place (as everywhere a list loads).
                        Placeholder(bars: [0.6, 0.9, 0.7, 0.5]).padding(Page.cardPadding).card().transition(.swap)
                    }
                }
                .pageMargins()
                .motion(Motion.move, value: gone)
            }
            .refreshable { await load() }
            .dockRoom()
            .tethrGround()
            .toolbar(.hidden, for: .navigationBar)
            .statusBarScrim()
        }
        .task {
            var failures = 0
            while !Task.isCancelled {
                failures = await load() ? 0 : failures + 1
                try? await Task.sleep(for: PollPace.after(.seconds(15), failures: failures)) // timer: refresh every 15 s, slower while the server is away
            }
        }
        .onDisappear {
            // Next visit starts from the server's list.
            resolving = []
            gone = []
            clearedHere = false
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Needs you").displayFont(.page).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader)
            Group {
                if let data {
                    let n = waiting(data)
                    if n == 0 {
                        Text("All clear")
                    } else {
                        HStack(spacing: 0) {
                            RollingNumber(n)
                            Text(n == 1 ? " thing waiting" : " things waiting")
                        }
                    }
                } else {
                    Text("Loading…")
                }
            }
            .font(Typo.small)
            .foregroundStyle(Ink.text2)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(data.map { waitingWords(waiting($0)) } ?? "Loading")
            .accessibilityAddTraits(.isStaticText)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func waitingWords(_ n: Int) -> String {
        n == 0 ? "All clear" : n == 1 ? "1 thing waiting" : "\(n) things waiting"
    }

    private func question(_ q: Question) -> some View {
        QuestionCard(question: q) { choice, comment in
            try await decide(q.id) { try await $0.answer(questionId: q.id, choice: choice, comment: comment) }
        } onSettled: { leave(q.id) }
    }

    @ViewBuilder
    private func group<Item: Identifiable, Card: View>(_ title: String, _ items: [Item], @ViewBuilder card: @escaping (Item) -> Card) -> some View where Item.ID == String {
        let shown = items.filter { !gone.contains($0.id) }
        if !shown.isEmpty {
            let waiting = shown.filter { !decisions.isSettling($0.id) }.count
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title).font(Typo.smallMedium).foregroundStyle(Ink.text2)
                    RollingNumber(waiting).font(Typo.small).foregroundStyle(Ink.text3)
                }
                // In line with the section heads on Team and Analytics.
                .padding(.horizontal, 4)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(title), \(waiting) waiting")
                .accessibilityAddTraits(.isHeader)
                ForEach(Array(shown.enumerated()), id: \.element.id) { _, item in
                    card(item).transition(.fold)
                }
            }
            .transition(.fold)
        }
    }

    private func ids(_ data: NeedsYou) -> [String] {
        data.approvals.map(\.id) + data.questions.map(\.id) + data.connections.map(\.id) + data.checklists.map(\.id)
    }

    private func waiting(_ data: NeedsYou) -> Int {
        ids(data).filter { !gone.contains($0) && !decisions.isSettling($0) }.count
    }

    private func isClear(_ data: NeedsYou) -> Bool { ids(data).allSatisfy { gone.contains($0) } }

    /// A decision made here: the card stays on the page until its check has drawn.
    private func decide(_ id: String, _ work: (any Backend) async throws -> Void) async throws {
        guard let backend = app.backend else { throw TethrError.notConnected }
        try await work(backend)
        resolving.insert(id)
    }

    /// A decided card has drawn its check: it holds a moment, then leaves; the list catches up.
    private func leave(_ id: String) {
        guard data != nil, !gone.contains(id) else { return }
        withMotion(Motion.move.delayed(Motion.resolveHold), mode) {
            gone.insert(id)
            if let data, isClear(data) { clearedHere = true }
        }
        Task {
            await load()
            await app.refreshBadges()
        }
    }

    /// Returns whether the server answered.
    @discardableResult
    private func load() async -> Bool {
        guard let backend = app.backend else { return false }
        do {
            let fresh = try await backend.needsYou()
            // A card decided here that the server has since reopened (sent back to an admin, or it
            // couldn't be applied) waits again: it comes back to the page.
            var reopened: Set<String> = []
            for o in fresh.approvals where decisions.serverSpoke(o.id, status: o.status) { reopened.insert(o.id) }
            for q in fresh.questions + fresh.connections where decisions.serverSpoke(q.id, status: q.status) { reopened.insert(q.id) }
            for c in fresh.checklists where decisions.serverSpoke(c.id, status: c.status) { reopened.insert(c.id) }
            if !reopened.isEmpty {
                gone.subtract(reopened)
                resolving.subtract(reopened)
            }
            // Cards decided here that the server has dropped stay where they were until they've left.
            let keep = resolving.subtracting(gone)
            if let old = data {
                data = NeedsYou(
                    approvals: Resolving.merge(old: old.approvals, new: fresh.approvals, keep: keep),
                    questions: Resolving.merge(old: old.questions, new: fresh.questions, keep: keep),
                    connections: Resolving.merge(old: old.connections, new: fresh.connections, keep: keep),
                    checklists: Resolving.merge(old: old.checklists, new: fresh.checklists, keep: keep),
                    count: fresh.count)
            } else {
                data = fresh
            }
            error = nil
            app.needsYouCount = fresh.count
            return true
        } catch is CancellationError {
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }
}

/// Keeping a list steady while some of its items finish leaving.
enum Resolving {
    /// The server's list, plus any item in `keep` that the server has dropped, back at its old place.
    static func merge<T: Identifiable>(old: [T], new: [T], keep: Set<String>) -> [T] where T.ID == String {
        var result = new
        let present = Set(new.map(\.id))
        for (index, item) in old.enumerated() where keep.contains(item.id) && !present.contains(item.id) {
            result.insert(item, at: min(index, result.count))
        }
        return result
    }
}

/// Nothing waits on you. Cleared while you watched, its check draws; otherwise it shows still.
struct AllClear: View {
    var live: Bool
    @State private var drawn: Bool

    init(live: Bool) {
        self.live = live
        _drawn = State(initialValue: !live)
    }

    var body: some View {
        VStack(spacing: 12) {
            CheckDraw(done: drawn, size: 40)
            VStack(spacing: 6) {
                Text("Nothing needs you").font(Typo.title).foregroundStyle(Ink.text)
                Text("Approvals, questions and checklists from tethr and the team land here.")
                    .font(Typo.small).foregroundStyle(Ink.text2).multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28)
        .padding(.horizontal, 20)
        .card()
        .accessibilityElement(children: .combine)
        .onAppear { if !drawn { drawn = true } }
    }
}

/// The bell: what happened, newest first. Tapping one opens what it's about.
struct NotificationsSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var items: [TethrNotification] = []
    @State private var loaded = false
    /// The rows have arrived once, leader first.
    @State private var arrived = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                if let error { ErrorLine(message: error) { Task { await load() } } }
                if loaded && items.isEmpty {
                    EmptyNote(title: "No notifications yet").card()
                }
                if !items.isEmpty {
                LazyVStack(spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, n in
                    Button {
                        Task {
                            try? await app.backend?.markRead(id: n.id)
                            await app.refreshBadges()
                        }
                        dismiss()
                        app.follow(href: n.href)
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            UnreadMark(unread: n.isUnread, needsYou: needsYou(n)).padding(.top, 6)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(n.title).font(n.isUnread ? Typo.bodyMedium : Typo.body).foregroundStyle(Ink.text).lineLimit(3)
                                if let body = n.body { Text(body).font(Typo.caption).foregroundStyle(Ink.text2).lineLimit(2) }
                                Text("\(kindWords(n.kind).prefix(1).uppercased() + kindWords(n.kind).dropFirst()) · \(When.short(n.createdAt))").font(Typo.caption).foregroundStyle(Ink.text3)
                                    .accessibilityLabel("\(kindWords(n.kind)), \(When.spoken(n.createdAt))")
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 13)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .overlay(alignment: .bottom) { if index < items.count - 1 { Hairline(inset: 34) } }
                    .accessibilityElement(children: .combine)
                    .accessibilityValue(n.isUnread ? (needsYou(n) ? "Unread, needs you" : "Unread") : "")
                    .staggered(index, shown: arrived)
                }
                }
                .card()
                .onAppear { if !arrived { arrived = true } }
                }
                }
                .padding(.horizontal, Page.margin)
                .padding(.vertical, 12)
            }
            .tethrGround()
            .overlay(alignment: .top) {
                if !loaded { Placeholder(bars: [0.8, 0.6, 0.9]).padding(Page.cardPadding).card().padding(Page.margin).transition(.swap) }
            }
            .navigationTitle("Notifications")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if items.contains(where: \.isUnread) {
                    Button("Mark all read") {
                        Task {
                            try? await app.backend?.markAllRead()
                            await load()
                            await app.refreshBadges()
                        }
                    }
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            items = try await app.backend?.notifications() ?? []
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        loaded = true
    }

    /// Still waiting on a person (the bell's "needs you", web: TethrBell.tsx).
    private func needsYou(_ n: TethrNotification) -> Bool {
        if let s = n.outputStatus { return s == "gated" || s == "changes_requested" }
        return n.kind == "approval"
    }

    private func kindWords(_ kind: String) -> String {
        switch kind {
        case "run": "report"
        case "approval": "needs you"
        case "lead": "team"
        case "level": "level up"
        default: kind
        }
    }
}

/// Unread is a plain ink dot; something still waiting on you is the amber status dot.
/// (Colour means status in tethr, so "new" isn't given one.)
struct UnreadMark: View {
    var unread: Bool
    var needsYou: Bool

    var body: some View {
        Group {
            if needsYou && unread {
                StatusDot(tone: .warn)
            } else if unread {
                Circle().fill(Ink.text).frame(width: 6, height: 6)
            } else {
                Circle().strokeBorder(Ink.rimStrong, lineWidth: 1).frame(width: 6, height: 6)
            }
        }
        .accessibilityHidden(true)
    }
}
