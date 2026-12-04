import PhotosUI
import SwiftUI
import UIKit

/// The Chat tab: one ongoing chat with tethr, plus side chats and each agent's chat,
/// reached from the drawer (top left).
struct ChatScreen: View {
    @Environment(AppModel.self) private var app
    @State private var store: ChatStore?
    @State private var directory: ChatDirectory?
    @State private var showDrawer = false
    @State private var showBell = false
    @State private var path = NavigationPath()
    @Environment(\.motionMode) private var mode
    @Environment(MarkFlight.self) private var flight: MarkFlight?

    var body: some View {
        EdgePanel(isOpen: $showDrawer, edgeSwipe: path.isEmpty && store != nil, closeLabel: "Close chats", onShown: drawerShown) {
            if let directory, let store {
                ChatsPanel(directory: directory, current: store.threadId ?? "") { place in
                    showDrawer = false
                    switchTo(place)
                }
            }
        } content: {
            NavigationStack(path: $path) {
                ZStack {
                    if let store, let directory {
                        // A new chat is a new view: its scroll position and "Latest" state start fresh.
                        // Switching, the old one fades back while the new one rises in.
                        ChatView(store: store, directory: directory, showDrawer: $showDrawer, showBell: $showBell)
                            .id(ObjectIdentifier(store))
                            .transition(.rise)
                    } else {
                        // While the launch mark waits for the chat, it is the only thing working.
                        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                            .opacity(flight?.isActive == true ? 0 : 1)
                    }
                }
                .dockRoom()
                .tethrGround()
                .navigationDestination(for: DriveRoute.self) { DriveDestination(route: $0).dockRoom() }
                .toolbar(.hidden, for: .navigationBar)
            }
        }
        .task { await setUp() }
        .onChange(of: app.chatRequest) { _, request in
            if let request { Task { await follow(request) } }
        }
        // Leaving the Chat tab (a notification, a card) puts the drawer away, and the dock back.
        .onChange(of: app.tab) { _, tab in
            if tab != .chat { showDrawer = false }
        }
        .sheet(isPresented: $showBell) {
            NotificationsSheet().linkConfirmation().presentationDetents([.medium, .large]).presentationBackground(.ultraThinMaterial)
        }
    }

    /// The drawer started to show (a finger or the button), or was put away.
    private func drawerShown(_ shown: Bool) {
        app.dockAside = shown
        if shown, let directory { Task { await directory.load() } }
    }

    private func setUp() async {
        guard let backend = app.backend, directory == nil else { return }
        let dir = ChatDirectory(backend: backend)
        directory = dir
        // The ongoing chat opens at once (its thread is the company id); the list of
        // other chats loads alongside.
        if let request = app.chatRequest {
            await follow(request)
        } else {
            switchTo(.main)
        }
        await dir.load()
    }

    private func switchTo(_ place: ChatStore.Place, focus: String? = nil) {
        guard let backend = app.backend else { return }
        store?.stop()
        let next = ChatStore(backend: backend, place: place, focus: focus)
        // UI tests (demo only): `-draft "text"` fills the composer, so a test needn't type.
        if backend.isDemo, place == .main, store == nil, let i = CommandLine.arguments.firstIndex(of: "-draft"), i + 1 < CommandLine.arguments.count {
            next.draft = CommandLine.arguments[i + 1]
        }
        withMotion(Motion.settle, mode) { store = next }
        next.start()
    }

    /// A notification, a card or another tab asked to open a chat (at a turn). Read and
    /// cleared once, so two requests can't race each other back to the main chat.
    private func follow(_ request: AppModel.ChatRequest) async {
        guard let backend = app.backend else { return }
        app.chatRequest = nil
        showDrawer = false
        path = NavigationPath()
        guard let thread = request.thread, thread != backend.mainThreadId else {
            if let store, store.place == .main {
                store.focusRunId = request.run
            } else {
                switchTo(.main, focus: request.run)
            }
            return
        }
        if store?.threadId == thread {
            store?.focusRunId = request.run
            return
        }
        guard let directory else { return }
        if directory.team.isEmpty || directory.list == nil { await directory.load() }
        if let agent = directory.team.first(where: { $0.threadId == thread }) {
            switchTo(.agent(agent), focus: request.run)
        } else {
            let title = directory.list?.sideChats.first { $0.threadId == thread }?.title ?? "Side chat"
            switchTo(.side(threadId: thread, title: title), focus: request.run)
        }
    }
}

/// The chats you can open: main, side chats, the team's chats.
@MainActor
@Observable
final class ChatDirectory {
    let backend: any Backend
    var list: ChatList?
    var team: [TeamAgent] = []

    init(backend: any Backend) { self.backend = backend }

    func load() async {
        async let chats = try? backend.chats()
        async let team = try? backend.team()
        let (c, t) = await (chats, team)
        if let c { list = c }
        if let t { self.team = t.agents }
    }

    func agent(id: String?) -> TeamAgent? { team.first { $0.agentId == id } }
}

struct ChatView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var store: ChatStore
    var directory: ChatDirectory
    @Binding var showDrawer: Bool
    @Binding var showBell: Bool
    @State private var confirmStartOver = false
    @State private var atBottom = true
    /// The chat follows new text until you scroll up yourself; reaching the end again pins it again.
    @State private var pinned = true
    /// The chat is the visible screen (not under a pushed file, not another tab).
    @State private var onScreen = false
    @State private var hasNewBelow = false
    @State private var lastFollowed = Date.distantPast
    /// The chat whose end has been found since it opened (see `follow`).
    @State private var settledOn: ObjectIdentifier?
    @FocusState private var composerFocused: Bool
    @Environment(\.motionMode) private var mode
    @Environment(MarkFlight.self) private var flight: MarkFlight?
    /// Your words on their way from the message box to their bubble (signature moment 2).
    @State private var lift = SendLift()

    var body: some View {
        VStack(spacing: 0) {
            header
            messages
            if let error = store.actionError {
                ActionErrorBar(message: error) { store.actionError = nil }
                    .padding(.horizontal, 12)
                    .padding(.top, 6)
            }
            Composer(store: store, focused: $composerFocused)
        }
        .alignmentBarrier()
        .overlay { if lift.isActive { SendLiftLayer(lift: lift) } }
        .environment(lift)
        // Poll only while the chat is on screen and the app is open; catch up at once on return.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && onScreen { store.start() } else if phase == .background { store.stop() }
        }
        .onAppear {
            onScreen = true
            store.start()
        }
        .onDisappear {
            onScreen = false
            store.stop()
            lift.release()
        }
        // Another chat in the same place: words still travelling belong to the last one.
        .onChange(of: store.threadId) { _, _ in lift.release() }
        .confirmationDialog("Start this chat over?", isPresented: $confirmStartOver, titleVisibility: .visible) {
            Button("Start over", role: .destructive) { Task { await store.startOver() } }
        } message: {
            Text("tethr keeps its memory; this conversation starts fresh.")
        }
    }

    private var header: some View {
        // The title sits in the true centre, whatever the buttons on each side.
        ZStack {
            HStack(spacing: 6) {
                RoundIcon(systemName: "sidebar.left", label: "Chats") { showDrawer = true }
                Spacer(minLength: 0)
                Menu {
                    Button("Start this chat over", systemImage: "arrow.counterclockwise") { confirmStartOver = true }
                        .disabled(store.threadId == nil)
                    if case .main = store.place {} else {
                        Button("Back to tethr", systemImage: "arrow.uturn.backward") { app.open(thread: nil) }
                    }
                } label: {
                    Image(systemName: "ellipsis").font(Glyph.font(.p15)).foregroundStyle(Ink.text).frame(width: 40, height: 40)
                        .floating(in: Circle())
                        .frame(width: 44, height: 44).contentShape(Circle())
                }
                .accessibilityLabel("Chat options")
                RoundIcon(systemName: "bell", label: "Notifications", badge: app.unreadCount, badgeWord: "unread") { showBell = true }
            }
            VStack(spacing: 2) {
                HStack(spacing: 8) {
                    switch store.place {
                    case let .agent(agent): AgentGlyph(icon: agent.icon, size: 26)
                    case .main: Nebula(size: 26, animating: store.isBusy).markLanding(flight, mode)
                    default: Nebula(size: 26, animating: store.isBusy)
                    }
                    Text(store.title).font(Typo.title).foregroundStyle(Ink.text).lineLimit(1)
                }
                Text(subtitle).font(Typo.caption).foregroundStyle(Ink.text3).lineLimit(1)
            }
            .padding(.horizontal, 100)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
        .padding(.bottom, 6)
        // Chrome stays chrome: the header grows with the text size, but not past where
        // the title and its buttons still fit on one line.
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }

    private func scrollToFocus(_ proxy: ScrollViewProxy) {
        guard let focus = store.focusRunId, store.model(focus) != nil else { return }
        withMotion(Motion.scroll, mode) { proxy.scrollTo(focus, anchor: .center) }
        store.focusRunId = nil
    }

    private func follow(_ proxy: ScrollViewProxy) {
        // A chat that just opened goes straight to its end: an animated scroll, started while its rows
        // are still arriving, stopped short of the end (a long draft in the box made it a whole card).
        // Once more after this layout pass, for anything that grew with it. Not when opening at a turn.
        if settledOn != ObjectIdentifier(store), store.focusRunId == nil {
            settledOn = ObjectIdentifier(store)
            pinned = true
            lastFollowed = store.sentAt
            proxy.scrollTo("bottom", anchor: .bottom)
            Task { @MainActor in
                await Task.yield()
                if pinned && store.focusRunId == nil { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            return
        }
        if pinned || store.sentAt > lastFollowed {
            pinned = true
            lastFollowed = store.sentAt
            withMotion(Motion.scroll, mode) { proxy.scrollTo("bottom", anchor: .bottom) }
        } else {
            hasNewBelow = true
        }
    }

    /// The turns the conversation shows (waiting messages are in the tray).
    private var transcript: [RunModel] {
        let waiting = Set(store.queued.map(\.id))
        return store.visibleModels.filter { !waiting.contains($0.run.id) }
    }

    /// Under the title, in words.
    private var subtitle: String {
        if app.agentsPaused { return "Agents paused" }
        switch store.place {
        case .main: return app.isDemo ? "Ongoing · demo" : "Ongoing"
        case .side: return "Side chat"
        case let .agent(a): return a.tag
        case .newSide: return "New"
        }
    }

    private var messages: some View {
        ScrollViewReader { proxy in
            ScrollView {
                // A plain stack, not a lazy one: a chat holds at most 60 turns, and on iOS 26 a lazy
                // stack anchored to the bottom re-estimated its rows every frame once accessibility was
                // on (VoiceOver, UI tests), which kept the whole app busy after a send.
                VStack(alignment: .leading, spacing: 18) {
                    if !store.loaded && store.loadError == nil {
                        Placeholder(bars: [0.9, 0.6, 0.8]).padding(Page.cardPadding).card().padding(.top, 24).transition(.swap)
                    }
                    if store.loaded && store.visibleModels.isEmpty {
                        EmptyChat(place: store.place) { suggestion in
                            store.draft = suggestion
                            composerFocused = true
                        }
                        .padding(.top, 40)
                    }
                    // Each row reads only its own turn (RunModel): a streaming answer redraws one row.
                    // Messages waiting their turn sit in the tray above the box, not here; when one
                    // starts, it rises into the conversation.
                    ForEach(transcript) { model in
                        RunRow(model: model, store: store, directory: directory)
                            .id(model.id)
                            .transition(.rise)
                    }
                    // While tethr works, the message box says it's reconnecting and the chat tries again
                    // within seconds; the error line only comes if that keeps failing, so one lost
                    // request on a phone network doesn't flash a line in and out of the chat.
                    if let error = store.loadError, !store.isBusy || store.failures >= 3 {
                        ErrorLine(message: error) { Task { await store.load() } }
                            .transition(.rise(.small))
                    }
                    Color.clear.frame(height: 4).id("bottom")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .motion(Motion.move, value: transcript.map(\.id))
            }
            // Reading the end = within a few lines of the bottom. Scroll up yourself at any time and
            // the chat stops following (it never fights your finger); a "Latest" button takes you back.
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.contentOffset.y + geometry.containerSize.height >= geometry.contentSize.height - 48
            } action: { _, now in
                atBottom = now
                if now { pinned = true }
            }
            .onScrollPhaseChange { _, phase in
                if phase == .interacting { pinned = false }
                if phase == .idle && atBottom { pinned = true }
            }
            .scrollDismissesKeyboard(.interactively)
            // A tap on the conversation puts the keyboard away (buttons still get their tap).
            .simultaneousGesture(TapGesture().onEnded { composerFocused = false })
            .defaultScrollAnchor(.bottom)
            // Follow the answer only if you're already reading the end; scrolled up to read something
            // earlier, you're left there with a "Latest" button.
            .background { EndFollower(store: store) { follow(proxy) } }
            .onChange(of: atBottom) { _, now in if now { hasNewBelow = false } }
            .onChange(of: store.isBusy) { was, now in
                // A turn just finished: it may have left a card for Needs you.
                if was && !now {
                    Task { await app.refreshBadges() }
                    if let answer = store.runs.last?.resultText, !answer.isEmpty {
                        Speak.say(store.place == .main ? "tethr answered" : "\(store.title) answered")
                    }
                }
            }
            .edgeFade(top: 18)
            .overlay(alignment: .bottom) {
                if hasNewBelow && !atBottom {
                    Button {
                        pinned = true
                        withMotion(Motion.scroll, mode) { proxy.scrollTo("bottom", anchor: .bottom) }
                    } label: {
                        Label("Latest", systemImage: "arrow.down")
                            .font(Typo.smallMedium)
                            .foregroundStyle(Ink.text)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .floating(in: Capsule())
                            .padding(.vertical, 4)
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.bottom, 10)
                    .transition(.rise(.small))
                }
            }
            .motion(Motion.snap, value: hasNewBelow && !atBottom)
            // A turn asked for (a notification, a card) is scrolled to once it has loaded.
            .onChange(of: store.models.count) { _, _ in scrollToFocus(proxy) }
            .onChange(of: store.focusRunId) { _, _ in scrollToFocus(proxy) }
            .refreshable { await store.load() }
        }
    }
}

/// One run in the conversation, drawn by what it is. A turn's cards come after its words: they rise
/// in, leader first, once the answer has been shown in full (pattern E).
struct RunRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.motionMode) private var mode
    var model: RunModel
    var store: ChatStore
    var directory: ChatDirectory
    /// The answer has been shown in full (a turn finished before it showed counts as shown).
    @State private var caughtUp: Bool
    /// The cards have arrived (cards already there when the row first shows don't arrive again).
    @State private var cardsIn: Bool
    @State private var sweeping = false
    private var run: ChatRun { model.run }

    init(model: RunModel, store: ChatStore, directory: ChatDirectory) {
        self.model = model
        self.store = store
        self.directory = directory
        let finished = !model.run.isActive
        _caughtUp = State(initialValue: finished)
        _cardsIn = State(initialValue: finished)
    }

    private var isTurn: Bool { run.kind == .person || run.kind == .system }
    private var cardsReady: Bool {
        guard isTurn else { return true }
        return !run.isActive && (caughtUp || (run.resultText ?? "").isEmpty)
    }
    private var hasCards: Bool {
        !(run.outputs ?? []).isEmpty || !(run.questions ?? []).isEmpty || !(run.checklists ?? []).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch run.kind {
            case .person:
                PersonBubble(run: run, rowId: model.id)
                TurnAnswer(run: run) { caughtUp = true }
            case .system:
                SystemLine(text: run.requestText ?? "")
                TurnAnswer(run: run) { caughtUp = true }
            case .agentReport, .joined:
                let agent = directory.agent(id: run.agentId)
                if run.dismissed == true {
                    UndoRow(text: "Dismissed: \(run.requestText ?? "Report")") {
                        Task { await store.undoDismiss(run.id) }
                    } expire: {
                        withMotion(Motion.move, mode) { store.forgetUndo(run.id) }
                    }
                    .transition(.rise(.small))
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        ReportCard(run: run, agent: agent, onOpenChat: agent.map { a in { app.open(thread: a.threadId) } }) {
                            Haptic.tap.play()
                            sweeping = true
                        }
                        .sweepAway(sweeping) {
                            Task {
                                await store.dismiss(run.id)
                                sweeping = false
                            }
                        }
                        if let waiting = run.needsYou {
                            WaitingOnYou(items: waiting, store: store)
                        }
                    }
                    .transition(.fold)
                }
            case .idea, .otherCard, .study:
                VStack(alignment: .leading, spacing: 10) {
                    KindLine(tone: nil, text: run.kind == .idea ? "An idea from tethr" : run.kind == .study ? "From Sage" : "From tethr")
                    if let head = run.requestText { Text(head).font(Typo.title).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader) }
                    if let body = run.resultText, !body.isEmpty { MarkdownView(text: body, compact: true) }
                }
                .padding(Page.cardPadding)
                .card()
            }
            if cardsReady && hasCards {
                VStack(alignment: .leading, spacing: 12) {
                    ChatCards(outputs: run.outputs ?? [], questions: run.questions ?? [], checklists: run.checklists ?? [], store: store, arrived: cardsIn)
                }
                .onAppear {
                    guard !cardsIn else { return }
                    cardsIn = true
                    store.cardsArrived()
                    // Once, if something in them waits on you.
                    if (run.outputs ?? []).contains(where: \.isPending) || (run.questions ?? []).contains(where: \.isOpen) || (run.checklists ?? []).contains(where: \.isOpen) {
                        Haptic.arrive.play()
                        Speak.say("Something here needs you")
                    }
                }
            }
        }
        .motion(Motion.move, value: run.dismissed)
    }
}

/// Cards wired to the open chat (approvals, questions, checklists). `arrived` turning true brings
/// them in leader first (35 ms apart).
struct ChatCards: View {
    @Environment(AppModel.self) private var app
    var outputs: [Output]
    var questions: [Question]
    var checklists: [Checklist]
    var store: ChatStore
    var arrived = true

    var body: some View {
        ForEach(Array(outputs.enumerated()), id: \.element.id) { i, output in
            // The card shows its check as soon as the server has the decision; the badges catch up
            // on their own.
            ApprovalCard(output: output) { approve in
                try await store.decide(output, approve: approve)
                refreshBadges()
            } onComment: { text in
                try await store.comment(output, text: text)
                refreshBadges()
            }
            .staggered(i, shown: arrived)
        }
        ForEach(Array(questions.enumerated()), id: \.element.id) { i, question in
            QuestionCard(question: question) { choice, comment in
                try await store.answer(question, choice: choice, comment: comment)
                refreshBadges()
            }
            .staggered(outputs.count + i, shown: arrived)
        }
        ForEach(Array(checklists.enumerated()), id: \.element.id) { i, checklist in
            ChecklistCard(checklist: checklist) { step, done in
                try await store.tick(checklist, step: step, done: done)
            } onDismiss: {
                try await store.dismissChecklist(checklist)
                refreshBadges()
            }
            .staggered(outputs.count + questions.count + i, shown: arrived)
        }
    }

    private func refreshBadges() { Task { await app.refreshBadges() } }
}

struct EmptyChat: View {
    var place: ChatStore.Place
    var pick: (String) -> Void

    private var emptyTitle: String {
        switch place {
        case .main: "Your ongoing chat with tethr"
        case let .agent(a): "Your chat with \(a.name)"
        default: "A fresh chat"
        }
    }

    private var suggestions: [String] {
        switch place {
        case .agent: ["What are you working on?", "What do you need from me?"]
        default: ["What should we focus on this week?", "How are we doing against our goals?", "Who's on the team and what are they doing?"]
        }
    }

    var body: some View {
        VStack(spacing: 18) {
            // Still: the mark turns only while tethr is working.
            if case let .agent(agent) = place {
                AgentGlyph(icon: agent.icon, size: 64)
            } else {
                Nebula(size: 64, animating: false)
            }
            VStack(spacing: 6) {
                Text(emptyTitle).font(Typo.title).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader)
                Text(place == .main ? "Everything goes here by default. Ask anything; work that needs your say comes back as a card." : "Ask about one thing; it stays out of the main chat.")
                    .font(Typo.small).foregroundStyle(Ink.text2).multilineTextAlignment(.center)
            }
            VStack(spacing: 8) {
                ForEach(suggestions, id: \.self) { s in
                    Button { pick(s) } label: {
                        HStack {
                            Text(s).font(Typo.body).foregroundStyle(Ink.text).multilineTextAlignment(.leading)
                            Spacer(minLength: 8)
                            Image(systemName: "arrow.up.right").font(Glyph.font(.p12)).foregroundStyle(Ink.text3).accessibilityHidden(true)
                        }
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        .padding(.horizontal, 16).padding(.vertical, 4).card(radius: Radius.inner)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 8)
    }
}

/// The chats drawer, inside the panel from the left: tethr pinned on top, the team, then side chats.
/// Flat rows on the panel; the chat you're in sits in a soft well. A long press closes a side chat.
struct ChatsPanel: View {
    var directory: ChatDirectory
    var current: String
    var choose: (ChatStore.Place) -> Void
    @State private var confirmClose: SideChat?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Text("Chats").displayFont(.sheet).foregroundStyle(Ink.text)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                RoundIcon(systemName: "square.and.pencil", label: "New side chat") { choose(.newSide) }
            }
            .padding(.leading, Page.margin)
            .padding(.trailing, 12)
            .padding(.top, 6)
            .padding(.bottom, 10)

            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    let mainOpen = current == directory.backend.mainThreadId
                    ChatRow(title: "tethr", detail: "Your ongoing chat", selected: mainOpen, strong: true) {
                        choose(.main)
                    } leading: {
                        AgentGlyph(size: 30, isTethr: true)
                    }

                    if !directory.team.isEmpty {
                        SectionHead(title: "Team", trailing: "\(directory.team.count)")
                            .padding(.horizontal, 8).padding(.top, 20).padding(.bottom, 4)
                        ForEach(ordered(directory.team)) { agent in
                            ChatRow(title: agent.name, detail: TeamWords.line(agent), selected: current == agent.threadId, indent: agent.leadTag != nil) {
                                choose(.agent(agent))
                            } leading: {
                                AgentGlyph(icon: agent.icon, size: agent.leadTag != nil ? 26 : 30)
                            } trailing: {
                                StatusDot(tone: TeamWords.tone(agent))
                            }
                        }
                    }

                    let sideChats = directory.list?.sideChats ?? []
                    SectionHead(title: "Side chats", trailing: sideChats.isEmpty ? nil : "\(sideChats.count)")
                        .padding(.horizontal, 8).padding(.top, 20).padding(.bottom, 4)
                    if sideChats.isEmpty {
                        Text("A side chat is for one focused task. Start one with the pencil above.")
                            .font(Typo.small).foregroundStyle(Ink.text3)
                            .padding(.horizontal, 12).padding(.vertical, 6)
                    }
                    ForEach(sideChats) { chat in
                        ChatRow(title: chat.title, detail: "\(messages(chat.runCount ?? 0)) · \(When.short(chat.lastAt ?? chat.createdAt))", selected: chat.threadId == current, spokenDetail: "\(messages(chat.runCount ?? 0)), \(When.spoken(chat.lastAt ?? chat.createdAt))") {
                            choose(.side(threadId: chat.threadId, title: chat.title))
                        } leading: {
                            Image(systemName: "bubble.left")
                                .font(Glyph.font(.p15)).foregroundStyle(Ink.text2)
                                .frame(width: 30, height: 30)
                                .accessibilityHidden(true)
                        }
                        .contextMenu {
                            Button("Close this side chat", systemImage: "xmark") { confirmClose = chat }
                        }
                        .accessibilityAction(named: "Close this side chat") { confirmClose = chat }
                    }
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 24)
            }
            .scrollIndicators(.hidden)
        }
        .confirmationDialog("Close this side chat?", isPresented: .init(get: { confirmClose != nil }, set: { if !$0 { confirmClose = nil } }), titleVisibility: .visible) {
            Button("Close it") {
                if let chat = confirmClose { Task { try? await directory.backend.closeSideChat(thread: chat.threadId); await directory.load() } }
            }
        } message: {
            Text("It leaves this list. Its messages stay in tethr's activity.")
        }
    }

    private func messages(_ n: Int) -> String { n == 1 ? "1 message" : "\(n) messages" }

    /// Leads first with their sub-team under them, Sage last.
    private func ordered(_ agents: [TeamAgent]) -> [TeamAgent] {
        let tags = Set(agents.map(\.tag))
        let top = agents.filter { $0.leadTag == nil || !tags.contains($0.leadTag!) }
        let sorted = top.filter { $0.sandbox != true } + top.filter { $0.sandbox == true }
        return sorted.flatMap { lead in [lead] + agents.filter { $0.leadTag == lead.tag } }
    }
}

/// One chat in the drawer: its mark, its name and one quiet line; the open one sits in a well.
struct ChatRow<Leading: View, Trailing: View>: View {
    var title: String
    var detail: String
    var selected: Bool
    var indent = false
    var strong = false
    /// The detail as VoiceOver should say it ("Tue" and "4m" are for reading).
    var spokenDetail: String? = nil
    var action: () -> Void
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the accessibility sizes a name may take a few lines rather than end in "…".
        let lines = typeSize.isAccessibilitySize ? 3 : 1
        Button(action: action) {
            HStack(spacing: 12) {
                leading
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(strong || selected ? Typo.bodyMedium : Typo.body).foregroundStyle(Ink.text).lineLimit(lines)
                    Text(detail).font(Typo.caption).foregroundStyle(Ink.text3).lineLimit(lines)
                        .accessibilityLabel(spokenDetail ?? detail)
                }
                Spacer(minLength: 4)
                trailing
            }
            .padding(.leading, indent ? 30 : 10)
            .padding(.trailing, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .background {
                if selected { RoundedRectangle(cornerRadius: Radius.inner, style: .continuous).fill(Ink.inset) }
            }
            .contentShape(RoundedRectangle(cornerRadius: Radius.inner, style: .continuous))
        }
        .buttonStyle(.pressable)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

extension ChatRow where Trailing == EmptyView {
    init(title: String, detail: String, selected: Bool, indent: Bool = false, strong: Bool = false, spokenDetail: String? = nil, action: @escaping () -> Void, @ViewBuilder leading: () -> Leading) {
        self.init(title: title, detail: detail, selected: selected, indent: indent, strong: strong, spokenDetail: spokenDetail, action: action, leading: leading, trailing: { EmptyView() })
    }
}

/// Follows the end of the chat as it grows. Its own small view, because what it watches changes with
/// every word of an answer: reading it here redraws nothing but this.
private struct EndFollower: View {
    var store: ChatStore
    var follow: () -> Void

    var body: some View {
        Color.clear
            .onChange(of: store.scrollKey) { _, _ in follow() }
            .onChange(of: store.cardArrivals) { _, _ in follow() }
    }
}

/// What an agent (and its sub-team) is waiting on you for, under its newest report, as
/// the same cards as everywhere else.
struct WaitingOnYou: View {
    @Environment(DecisionStore.self) private var decisions
    var items: RunNeedsYou
    var store: ChatStore

    var body: some View {
        // Skip anything whose own turn is already in this chat (its card shows there).
        let here = Set(store.visibleModels.map(\.id))
        let approvals = (items.approvals ?? []).filter { ($0.isPending || decisions.phase($0.id) != nil) && !here.contains($0.routeRunId ?? "") }
        let questions = (items.questions ?? []).filter { ($0.isOpen || decisions.phase($0.id) != nil) && !here.contains($0.runId ?? "") }
        let checklists = (items.checklists ?? []).filter { $0.isOpen && !here.contains($0.runId ?? "") }
        if !(approvals.isEmpty && questions.isEmpty && checklists.isEmpty) {
            VStack(alignment: .leading, spacing: 10) {
                SectionHead(title: "Waiting on you")
                ChatCards(outputs: approvals, questions: questions, checklists: checklists, store: store)
            }
            .padding(.leading, 12)
            .overlay(alignment: .leading) { Rectangle().fill(Ink.rimStrong).frame(width: 1) }
        }
    }
}
