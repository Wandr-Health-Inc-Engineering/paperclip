import SwiftUI

/// Drive, Memory and Settings.
struct MoreView: View {
    @Environment(AppModel.self) private var app
    @Namespace private var driveZoom

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Page.sectionGap) {
                    PageTitle(title: "More")
                    VStack(spacing: 0) {
                        NavigationLink(value: DriveRoute.folder(path: "", name: "00 Tethr")) {
                            MoreRow(icon: "folder", title: "Drive", detail: "The shared 00 Tethr folder")
                        }
                        Hairline(inset: 66)
                        NavigationLink { MemoryView().dockRoom() } label: {
                            MoreRow(icon: "brain", title: "Memory", detail: "What tethr remembers")
                        }
                    }
                    .buttonStyle(.plain)
                    .card()
                    NavigationLink { SettingsView().dockRoom() } label: {
                        MoreRow(icon: "gearshape", title: "Settings", detail: app.isDemo ? "Demo" : (app.config.baseURL?.host ?? "Server"))
                    }
                    .buttonStyle(.plain)
                    .card()
                    VStack(spacing: 6) {
                        Nebula(size: 28, animating: false)
                        Text("tethr v\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
                            .font(Typo.mono).foregroundStyle(Ink.text3)
                        Text(app.companyName).font(Typo.caption).foregroundStyle(Ink.text3)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 12)
                    .accessibilityElement(children: .combine)
                }
                .pageMargins()
            }
            .dockRoom()
            .tethrGround()
            .toolbar(.hidden, for: .navigationBar)
            .statusBarScrim()
            .navigationDestination(for: DriveRoute.self) { DriveDestination(route: $0).dockRoom() }
        }
        .environment(\.driveZoom, driveZoom)
    }
}

/// A row that opens a page: its icon in a soft square, a title, a line under it, a chevron.
struct MoreRow: View {
    var icon: String
    var title: String
    var detail: String?
    /// The detail as VoiceOver should say it, when it holds a short time ("4m", "Tue").
    var spokenDetail: String? = nil
    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: icon)
                .font(Glyph.font(.p16))
                .foregroundStyle(Ink.text)
                .frame(width: 36, height: 36)
                .background(Ink.inset, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Typo.bodyMedium).foregroundStyle(Ink.text).lineLimit(2)
                if let detail, !detail.isEmpty {
                    Text(detail).font(Typo.caption).foregroundStyle(Ink.text3).lineLimit(2)
                        .accessibilityLabel(spokenDetail ?? detail)
                }
            }
            Spacer(minLength: 8)
            Image(systemName: "chevron.right").font(Glyph.font(.p12)).foregroundStyle(Ink.text3).accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 60)
        .contentShape(Rectangle())
    }
}

/// A titled group of rows in one card (Settings).
struct CardGroup<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHead(title: title)
            VStack(alignment: .leading, spacing: 0) { content }
                .frame(maxWidth: .infinity, alignment: .leading)
                .card()
        }
    }
}

/// One row inside a CardGroup.
struct CardRow<Content: View>: View {
    var last = false
    @ViewBuilder var content: Content
    var body: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 13)
            .frame(minHeight: 48)
            .overlay(alignment: .bottom) { if !last { Hairline(inset: 16) } }
    }
}

/// tethr's long-term memory: searchable, read-only on the phone.
struct MemoryView: View {
    @Environment(AppModel.self) private var app
    @State private var query = ""
    @State private var result: MemoryNotes?
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let counts = result?.counts {
                    Text("\(counts.core) in every turn · \(counts.kept) more kept").font(Typo.small).foregroundStyle(Ink.text2).padding(.horizontal, 4)
                }
                if let error { ErrorLine(message: error) { Task { await load() } } }
                if let notes = result?.notes, !notes.isEmpty {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(notes.enumerated()), id: \.element.id) { index, note in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(note.text).font(Typo.body).foregroundStyle(Ink.text).fixedSize(horizontal: false, vertical: true)
                                HStack(spacing: 6) {
                                    if note.pinned == true { Image(systemName: "pin").font(Glyph.font(.p10)) }
                                    Text([note.inCore == true ? "In every turn" : "Kept", note.savedBy.map { "saved by \($0)" }, note.createdAt.map { When.short($0) }].compactMap { $0 }.joined(separator: " · "))
                                }
                                .font(Typo.caption)
                                .foregroundStyle(Ink.text3)
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel([note.pinned == true ? "Pinned" : nil, note.inCore == true ? "In every turn" : "Kept", note.savedBy.map { "saved by \($0)" }, note.createdAt.map { When.spoken($0) }].compactMap { $0 }.joined(separator: ", "))
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, Page.cardPadding)
                            .padding(.vertical, 14)
                            .overlay(alignment: .bottom) { if index < notes.count - 1 { Hairline(inset: Page.cardPadding) } }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    .card()
                } else if result != nil {
                    EmptyNote(title: query.isEmpty ? "tethr hasn't saved anything yet" : "Nothing matches").card()
                }
            }
            .pageMargins()
        }
        .tethrGround()
        .navigationTitle("Memory")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search memory")
        .overlay(alignment: .top) {
            if result == nil && error == nil { Placeholder(bars: [0.8, 0.6, 0.9, 0.5]).padding(Page.cardPadding).card().padding(Page.margin).transition(.swap) }
        }
        .task(id: query) {
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return } // timer: search waits for typing to pause
            await load()
        }
        .refreshable { await load() }
    }

    private func load() async {
        guard let backend = app.backend else { return }
        do {
            result = try await backend.memory(query: query)
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @State private var pausing = false
    @State private var error: String?
    @State private var confirmDisconnect = false
    @State private var confirmForget = false

    var body: some View {
        @Bindable var app = app
        ScrollView {
            VStack(alignment: .leading, spacing: Page.sectionGap) {
                CardGroup(title: "Connected to") {
                    if app.isDemo {
                        CardRow {
                            Text("The demo company. Nothing you do here reaches a real tethr.").font(Typo.small).foregroundStyle(Ink.text2)
                        }
                    } else {
                        CardRow { fact("Server", app.config.baseURL?.absoluteString ?? "–") }
                        CardRow { fact("Company", app.companyName) }
                        CardRow { fact("Sign-in", app.config.auth.label) }
                        if app.serverIsOpen {
                            CardRow {
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    StatusDot(tone: .warn).onFirstLine(Typo.caption)
                                    Text("This tethr answers anyone who can reach it as you (no sign-in, and it isn't on this phone). Put it behind the password gate or switch it to sign-in.")
                                        .font(Typo.caption).foregroundStyle(Ink.text2)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                        if app.config.auth != .none {
                            CardRow {
                                Button("Forget the saved \(app.config.auth == .boardKey ? "key" : "password")") { confirmForget = true }
                                    .font(Typo.body).foregroundStyle(Ink.text)
                            }
                        }
                    }
                    CardRow(last: true) {
                        Button(app.isDemo ? "Connect to a real tethr" : "Switch server or try the demo") { confirmDisconnect = true }
                            .font(Typo.body).foregroundStyle(Ink.text)
                    }
                }
                CardGroup(title: "Usage") {
                    CardRow(last: error == nil) {
                        Toggle(isOn: Binding(get: { app.agentsPaused }, set: { paused in Task { await setPaused(paused) } })) {
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text("Pause all agents").font(Typo.body).foregroundStyle(Ink.text)
                                    if pausing { ProgressView().controlSize(.mini) }
                                }
                                Text(app.agentsPaused ? "Paused: no turns or schedules run until you resume. Approvals still work." : "Stops every turn and schedule until you resume. Approvals still work.")
                                    .font(Typo.caption).foregroundStyle(Ink.text3)
                            }
                        }
                        .disabled(pausing)
                        .tint(Ink.text)
                    }
                    if let error { CardRow(last: true) { ErrorText(message: error) } }
                }
                VStack(alignment: .leading, spacing: 10) {
                    SectionHead(title: "Appearance")
                    ChoiceBar(options: Appearance.allCases.map { (value: $0, label: $0.label) }, selection: $app.appearance)
                }
                VStack(alignment: .leading, spacing: 6) {
                    SectionHead(title: "About")
                    Text("Changes to agents, connections, budgets and setup happen in tethr on your Mac. This app talks, decides and reads.")
                        .font(Typo.small).foregroundStyle(Ink.text3).padding(.horizontal, 4)
                }
            }
            .pageMargins()
        }
        .tethrGround()
        .navigationTitle("Settings")
        .confirmationDialog("Forget it on this phone?", isPresented: $confirmForget, titleVisibility: .visible) {
            Button("Forget and leave", role: .destructive) {
                app.forgetSecret()
                app.disconnect()
            }
        } message: {
            Text("You'll type it again next time you connect. Nothing on the server changes.")
        }
        .confirmationDialog("Leave this tethr?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button("Leave") { app.disconnect() }
        } message: {
            Text("You'll pick a server or the demo again. Nothing on the server changes.")
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(label).font(Typo.body).foregroundStyle(Ink.text2)
                Spacer(minLength: 8)
                Text(value).font(Typo.body).foregroundStyle(Ink.text).lineLimit(1).truncationMode(.middle)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(Typo.small).foregroundStyle(Ink.text2)
                Text(value).font(Typo.body).foregroundStyle(Ink.text)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func setPaused(_ paused: Bool) async {
        guard let backend = app.backend else { return }
        let before = app.agentsPaused
        app.agentsPaused = paused
        pausing = true
        // One selection haptic, as for every switch; a second only if it fails.
        Haptic.select.play()
        defer { pausing = false }
        do {
            app.agentsPaused = try await backend.setThrottle(paused: paused).paused
            error = nil
        } catch {
            app.agentsPaused = before
            self.error = error.localizedDescription
            Haptic.failure.play()
        }
    }
}
