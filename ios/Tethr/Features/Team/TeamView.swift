import SwiftUI

/// Words and tone for an agent, as on the web's org chart (lib/tethr-org.ts).
enum TeamWords {
    static func status(_ a: TeamAgent) -> (Tone, String)? {
        if let waiting = a.waitingFor, !waiting.isEmpty { return (.warn, "Waiting for \(waiting.joined(separator: ", "))") }
        if a.waitingOnYou > 0 { return (.warn, a.waitingOnYou == 1 ? "Needs you" : "\(a.waitingOnYou) need you") }
        if a.running { return (.live, "Working now") }
        if a.paused { return (.paused, "Paused") }
        return nil
    }

    static func tone(_ a: TeamAgent) -> Tone { status(a)?.0 ?? .ok }

    static func when(_ a: TeamAgent) -> String {
        guard let s = a.schedule else { return "On request" }
        let w = s.short ?? s.words ?? "On a schedule"
        return w.prefix(1).uppercased() + w.dropFirst()
    }

    static func line(_ a: TeamAgent) -> String { status(a)?.1 ?? when(a) }
}

struct TeamView: View {
    @Environment(AppModel.self) private var app
    @State private var agents: [TeamAgent] = []
    @State private var people: [Person] = []
    @State private var loaded = false
    @State private var error: String?
    /// The open agent sheet, by tag: it always shows the agent as last loaded.
    @State private var selected: SelectedAgent?

    struct SelectedAgent: Identifiable { let id: String }
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The rows have arrived once (they don't arrive again on a refresh).
    @State private var arrived = false
    /// "Open chat" in an agent's sheet: the chat opens once the sheet has gone back to its row.
    @State private var openAfterSheet: String?
    @Namespace private var zoom

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Page.sectionGap) {
                    PageTitle(title: "Team", subtitle: summary)
                    if let error { ErrorLine(message: error) { Task { await load() } } }
                    leadership
                    tethrCard
                    agentsSection
                    if !agents.isEmpty {
                        let spent = agents.compactMap(\.spentMonthlyCents).reduce(0, +)
                        let budget = agents.compactMap(\.budgetMonthlyCents).reduce(0, +)
                        // Side by side while it fits; at large text sizes the figure goes under its label.
                        ViewThatFits(in: .horizontal) {
                            HStack(alignment: .firstTextBaseline) {
                                Text("Spent this month").font(Typo.small).foregroundStyle(Ink.text3).fixedSize()
                                Spacer(minLength: 12)
                                Text("\(Num.cents(spent)) of \(Num.cents(budget))").font(Typo.small.monospacedDigit()).foregroundStyle(Ink.text2).fixedSize()
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Spent this month").font(Typo.small).foregroundStyle(Ink.text3)
                                Text("\(Num.cents(spent)) of \(Num.cents(budget))").font(Typo.small.monospacedDigit()).foregroundStyle(Ink.text2)
                            }
                        }
                        .padding(.horizontal, 4)
                        .accessibilityElement(children: .combine)
                    }
                }
                .pageMargins()
            }
            .refreshable { await load() }
            .dockRoom()
            .tethrGround()
            .toolbar(.hidden, for: .navigationBar)
            .statusBarScrim()
            .sheet(item: $selected, onDismiss: {
                if let thread = openAfterSheet {
                    openAfterSheet = nil
                    app.open(thread: thread)
                }
            }) { picked in
                Group {
                    if let agent = agents.first(where: { $0.tag == picked.id }) {
                        AgentSheet(agent: agent) { await load() } openChat: { openAfterSheet = $0 }
                    } else {
                        EmptyNote(title: "That agent isn't on the team any more").padding(24)
                    }
                }
                .linkConfirmation()
                .presentationDetents([.large])
                .presentationBackground(Ink.ground)
                // It grows out of the agent's icon, and goes back into it.
                .opensFromSource(picked.id, in: zoom)
            }
        }
        .task {
            var failures = 0
            while !Task.isCancelled {
                failures = await load() ? 0 : failures + 1
                let base: Duration = .seconds(agents.contains(where: \.running) ? 4 : 20)
                try? await Task.sleep(for: PollPace.after(base, failures: failures)) // timer: refresh, slower while the server is away
            }
        }
    }

    /// The people tethr answers to, as faces.
    private var leadership: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHead(title: "Leadership")
            if people.isEmpty {
                Text(error != nil && !loaded ? "Couldn't load the leadership." : loaded ? "Add people in tethr's setup on your Mac." : "Loading…")
                    .font(Typo.small).foregroundStyle(Ink.text3).padding(.horizontal, 4)
            } else if typeSize.isAccessibilitySize {
                // Large text: one person per row, nothing cut short.
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(people) { PersonNode(person: $0, wide: true) }
                }
                .padding(.horizontal, 4)
            } else {
                SidewaysScroll(indicators: false) {
                    HStack(alignment: .top, spacing: 18) {
                        ForEach(people) { PersonNode(person: $0) }
                    }
                    .padding(.horizontal, 4)
                }
                .scrollClipDisabled()
            }
        }
    }

    private var tethrCard: some View {
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 14))
        return layout {
            AgentGlyph(size: 44, isTethr: true)
            VStack(alignment: .leading, spacing: 3) {
                Text("tethr").font(Typo.title).foregroundStyle(Ink.text)
                Text("Runs the team and answers to the leadership.").font(Typo.small).foregroundStyle(Ink.text2)
            }
            if !stacked { Spacer(minLength: 8) }
            // "Chat", not "Open chat": beside tethr's line the longer label squeezed it to three lines.
            Button("Chat") { app.open(thread: nil) }.buttonStyle(.pill(.primary, compact: true))
                .accessibilityLabel("Open chat with tethr")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Page.cardPadding)
        .card()
    }

    private var agentsSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHead(title: "Agents", trailing: agents.isEmpty ? nil : "\(agents.count)")
            if loaded && agents.isEmpty {
                EmptyNote(title: "No agents yet", detail: "Ask tethr in the chat to suggest a starting team.").card()
            } else if !agents.isEmpty {
                let chart = chart
                VStack(spacing: 0) {
                    ForEach(Array(chart.top.enumerated()), id: \.element.id) { index, agent in
                        let subs = chart.subs[agent.tag] ?? []
                        if index > 0 { Hairline(inset: 66) }
                        AgentNode(agent: agent, sub: false, teamSize: subs.count, zoom: zoom) { open(agent) }
                            .staggered(index, shown: arrived)
                        if !subs.isEmpty {
                            VStack(spacing: 0) {
                                ForEach(subs) { sub in
                                    AgentNode(agent: sub, sub: true, zoom: zoom) { open(sub) }
                                }
                            }
                            .staggered(index, shown: arrived)
                            // The line from the lead down to its sub-agents.
                            .overlay(alignment: .topLeading) {
                                Rectangle().fill(Ink.rimStrong).frame(width: 1)
                                    .padding(.leading, 34).padding(.bottom, 26).padding(.top, -6)
                                    .accessibilityHidden(true)
                            }
                            .padding(.bottom, 6)
                        }
                    }
                }
                .padding(.vertical, 4)
                .card()
                // The rows arrive leader first, once (a refresh doesn't replay them).
                .onAppear { if !arrived { arrived = true } }
            }
        }
    }

    private func open(_ agent: TeamAgent) {
        Haptic.select.play()
        selected = SelectedAgent(id: agent.tag)
    }

    private var summary: String {
        guard loaded else { return "Loading…" }
        let working = agents.filter(\.running).count
        let paused = agents.filter(\.paused).count
        var parts = ["\(agents.count) agent\(agents.count == 1 ? "" : "s")"]
        if working > 0 { parts.append("\(working) working") }
        if paused > 0 { parts.append("\(paused) paused") }
        return parts.joined(separator: " · ")
    }

    private var chart: (top: [TeamAgent], subs: [String: [TeamAgent]]) {
        let tags = Set(agents.map(\.tag))
        let isTop: (TeamAgent) -> Bool = { $0.leadTag == nil || !tags.contains($0.leadTag!) }
        let top = agents.filter { isTop($0) && $0.sandbox != true } + agents.filter { isTop($0) && $0.sandbox == true }
        var subs: [String: [TeamAgent]] = [:]
        for a in agents where !isTop(a) { subs[a.leadTag!, default: []].append(a) }
        return (top, subs)
    }

    /// Returns whether the server answered.
    @discardableResult
    private func load() async -> Bool {
        guard let backend = app.backend else { return false }
        do {
            async let team = backend.team()
            async let ppl = try? backend.people()
            agents = try await team.agents
            people = (await ppl)?.people.filter { $0.status != "invited" } ?? people
            error = nil
            loaded = true
            return true
        } catch is CancellationError {
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }
}

struct PersonNode: View {
    var person: Person
    /// A row (large text) instead of a face with a name under it.
    var wide = false
    var body: some View {
        let layout = wide ? AnyLayout(HStackLayout(spacing: 12)) : AnyLayout(VStackLayout(spacing: 8))
        layout {
            Text(initials(person.name))
                .font(Typo.bodyMedium)
                .dynamicTypeSize(...DynamicTypeSize.xLarge)
                .foregroundStyle(Ink.text)
                .frame(width: 52, height: 52)
                .background(Ink.card, in: Circle())
                .overlay(Circle().strokeBorder(Ink.rim))
            VStack(alignment: wide ? .leading : .center, spacing: 1) {
                Text(wide ? person.name : person.name.split(separator: " ").first.map(String.init) ?? person.name)
                    .font(Typo.smallMedium).foregroundStyle(Ink.text).lineLimit(wide ? nil : 1)
                if let title = person.title {
                    // Two centred lines, not "Head of gr…".
                    Text(title).font(Typo.caption).foregroundStyle(Ink.text3).lineLimit(wide ? nil : 2).multilineTextAlignment(wide ? .leading : .center)
                }
            }
        }
        // Each face centred in its column, so the faces sit evenly apart.
        .frame(width: wide ? nil : 76, alignment: wide ? .leading : .top)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([person.name, person.title, person.role == "admin" ? "admin" : nil].compactMap { $0 }.joined(separator: ", "))
    }
}

/// "Avery Chen" → "AC"; one name → its first two letters (as on the web, lib/tethr-org.ts).
func initials(_ name: String) -> String {
    let words = name.split(separator: " ")
    guard let first = words.first else { return "?" }
    if words.count == 1 { return String(first.prefix(2)).uppercased() }
    return "\(first.prefix(1))\((words.last ?? first).prefix(1))".uppercased()
}

/// One agent in the Team card: its icon, name and one line (what it's doing, or when it runs).
struct AgentNode: View {
    var agent: TeamAgent
    var sub: Bool
    /// How many sub-agents a lead has.
    var teamSize = 0
    /// Where the agent's sheet zooms from (its icon).
    var zoom: Namespace.ID
    var tap: () -> Void

    var body: some View {
        Button(action: tap) {
            // 14 apart, so the text starts where the divider does (as on More and Drive).
            HStack(spacing: 14) {
                AgentGlyph(icon: agent.icon, size: sub ? 28 : 36)
                    .motionSource(agent.tag, in: zoom)
                    .padding(.leading, sub ? 22 : 0)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(agent.name).font(sub ? Typo.body : Typo.bodyMedium).foregroundStyle(Ink.text).lineLimit(2)
                        if agent.lead == true {
                            Text(teamSize > 0 ? "Lead · \(teamSize)" : "Lead").font(Typo.caption).foregroundStyle(Ink.text3).lineLimit(1)
                        }
                    }
                    // A working agent shows what kind of work (its own small loop); the others a dot.
                    // When its state changes, the mark and the words change in place.
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if agent.running {
                            ActivityGlyph(activity: .thinking, size: 12).onFirstLine(Typo.caption).transition(.swap)
                        } else if let (tone, _) = TeamWords.status(agent) {
                            StatusDot(tone: tone).onFirstLine(Typo.caption).transition(.swap)
                        }
                        Text(TeamWords.line(agent)).font(Typo.caption).foregroundStyle(Ink.text3).lineLimit(2)
                            .contentTransition(.opacity)
                    }
                    .motion(Motion.fade, value: TeamWords.line(agent))
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(Glyph.font(.p12)).foregroundStyle(Ink.text3)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, sub ? 9 : 12)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // One sentence, not fragments: "Paid Search, leads 2 agents", then what it's doing.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(agent.lead == true && teamSize > 0 ? "\(agent.name), leads \(teamSize) agent\(teamSize == 1 ? "" : "s")" : agent.name)
        .accessibilityValue(TeamWords.line(agent))
        .accessibilityHint("Opens details")
        .accessibilityAddTraits(.isButton)
    }
}

/// A one-pixel line between rows, starting where the row's text starts.
struct Hairline: View {
    var inset: CGFloat = 0
    @Environment(\.displayScale) private var scale
    var body: some View {
        Rectangle().fill(Ink.rim).frame(height: 1 / scale).padding(.leading, inset).accessibilityHidden(true)
    }
}

/// One agent: what it does, when it runs, whom it answers to, its last report, and
/// Pause/Resume (applies at once, as on the web).
struct AgentSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    /// The agent as the Team tab last loaded it (refreshed while the sheet is open).
    var agent: TeamAgent
    var changed: () async -> Void
    /// "Open chat": the Team tab opens it once this sheet is gone.
    var openChat: (String) -> Void = { _ in }
    /// Pause/Resume shows at once; cleared when the next load agrees (or the call fails).
    @State private var pausedOverride: Bool?
    @State private var busy = false
    @State private var error: String?
    @ScaledMetric(relativeTo: .footnote) private var factLabelWidth: CGFloat = 96

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    HStack(spacing: 14) {
                        AgentGlyph(icon: agent.icon, size: 52)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(agent.name).displayFont(.sheet).foregroundStyle(Ink.text)
                            Text(agent.tag + (agent.title.map { " · \($0)" } ?? "")).font(Typo.small).foregroundStyle(Ink.text2)
                        }
                    }
                    if let (tone, words) = TeamWords.status(shown) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            StatusDot(tone: tone).id(words).transition(.swap).onFirstLine(Typo.smallMedium)
                            Text(words).font(Typo.smallMedium).foregroundStyle(Ink.text).contentTransition(.opacity)
                        }
                        .motion(Motion.snap, value: words)
                    }
                    if let mission = agent.mission { Text(mission).font(Typo.body).foregroundStyle(Ink.text) }

                    VStack(spacing: 0) {
                        let rows = facts
                        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                            fact(row.label, row.value, last: index == rows.count - 1)
                        }
                    }
                    .padding(.vertical, 4)
                    .card()

                    if let budget = agent.budgetMonthlyCents, budget > 0 {
                        let spent = agent.spentMonthlyCents ?? 0
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .firstTextBaseline) {
                                Text("Spent this month").font(Typo.smallMedium).foregroundStyle(Ink.text2)
                                Spacer()
                                Text("\(Num.cents(spent)) of \(Num.cents(budget))").font(Typo.small.monospacedDigit()).foregroundStyle(Ink.text)
                            }
                            // In doubles: a huge value from the server can't overflow and crash.
                            Meter(progress: min(max(Double(spent) / Double(budget), 0), 1)).accessibilityHidden(true)
                            if Double(spent) >= Double(budget) * 0.8 {
                                HStack(alignment: .firstTextBaseline, spacing: 6) {
                                    StatusDot(tone: .warn).onFirstLine(Typo.caption)
                                    Text(spent >= budget ? "At its cap: it stops until next month" : "Near its cap").font(Typo.caption).foregroundStyle(Ink.text2)
                                }
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .padding(Page.cardPadding)
                        .card()
                    }

                    if let report = agent.lastReport {
                        VStack(alignment: .leading, spacing: 8) {
                            KindLine(tone: nil, text: "Last report", trailing: When.short(report.at))
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel("Last report, \(When.spoken(report.at))")
                                .accessibilityAddTraits(.isHeader)
                            MarkdownView(text: report.body, compact: true)
                        }
                        .padding(Page.cardPadding)
                        .card()
                    }

                    if let error { ErrorLine(message: error) }

                    ButtonRow(spacing: 10) {
                        Button("Open chat") {
                            openChat(agent.threadId)
                            dismiss()
                        }
                        .buttonStyle(.pill(.primary))
                        Button(isPaused ? "Resume" : "Pause") { Task { await togglePause() } }
                            .buttonStyle(.pill(.glass))
                            .disabled(busy)
                    }
                    Text("Change what it can do, its budget and schedule in tethr on your Mac.").font(Typo.caption).foregroundStyle(Ink.text3)
                }
                .padding(.horizontal, Page.margin)
                .padding(.top, 8)
                .padding(.bottom, 28)
            }
            .tethrGround()
            .toolbar { Button("Done") { dismiss() } }
        }
    }

    private var facts: [(label: String, value: String)] {
        var rows: [(label: String, value: String)] = [("Runs", TeamWords.when(agent))]
        if let next = When.upcoming(agent.schedule?.nextRunAt) { rows.append(("Next run", next)) }
        rows.append(("Answers to", agent.owner?.name ?? agent.ownerName ?? "The admin"))
        rows.append(("Reports to", agent.leadTag ?? "tethr"))
        if let goal = agent.goal { rows.append(("Goal", goal.title)) }
        if let runs = agent.runsToday { rows.append(("Today", "\(runs) of \(agent.maxRunsPerDay ?? 0) runs")) }
        if let tools = agent.connectors, !tools.isEmpty { rows.append(("Tools", tools.joined(separator: ", "))) }
        if let skills = agent.skills, !skills.isEmpty { rows.append(("Skills", skills.joined(separator: ", "))) }
        return rows
    }

    private func fact(_ label: String, _ value: String, last: Bool) -> some View {
        // Label beside the value, or above it when the text is large.
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                Text(label).font(Typo.small).foregroundStyle(Ink.text3).frame(width: factLabelWidth, alignment: .leading)
                Text(value).font(Typo.small).foregroundStyle(Ink.text).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .frame(minWidth: factLabelWidth * 2.6)
            VStack(alignment: .leading, spacing: 2) {
                Text(label).font(Typo.small).foregroundStyle(Ink.text3)
                Text(value).font(Typo.small).foregroundStyle(Ink.text)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
        .padding(.horizontal, Page.cardPadding)
        .padding(.vertical, 11)
        .overlay(alignment: .bottom) { if !last { Hairline(inset: Page.cardPadding) } }
    }

    private var isPaused: Bool { pausedOverride ?? agent.paused }

    /// The agent with a Pause/Resume tap already applied.
    private var shown: TeamAgent {
        var a = agent
        a.paused = isPaused
        return a
    }

    private func togglePause() async {
        guard let backend = app.backend else { return }
        let want = !isPaused
        busy = true
        pausedOverride = want
        // One haptic, as it changes; a second only if the server refuses.
        Haptic.select.play()
        defer { busy = false }
        do {
            try await backend.setPaused(tag: agent.tag, paused: want)
            error = nil
            await changed()
        } catch {
            self.error = error.localizedDescription
            Haptic.failure.play()
        }
        pausedOverride = nil
    }
}
