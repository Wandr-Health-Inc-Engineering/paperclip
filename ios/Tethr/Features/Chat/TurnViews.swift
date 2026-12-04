import SwiftUI

/// Your message, on the right.
struct PersonBubble: View {
    var run: ChatRun
    /// The row's id (it stays the same when the server's copy takes over a bubble shown at once).
    var rowId: String
    /// It waits behind another turn that's still running.
    var waiting = false
    @Environment(SendLift.self) private var lift: SendLift?
    @Environment(\.motionMode) private var mode

    /// Where the text sits inside the card (the lift lines the box's text up with it).
    static let inset = CGSize(width: 16, height: 11)

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if let text = run.requestText, !text.isEmpty {
                Card(text: text)
                    .textSelection(.enabled)
                    // Hidden while your words travel here from the message box (SendLift).
                    .opacity(lift?.hides(rowId) == true ? 0 : 1)
                    // Its laid-out size, not its frame on screen: the bubble arrives slightly scaled
                    // (.rise), and the travelling copy must wrap the text exactly as it will.
                    .onGeometryChange(for: CGRect.self) { CGRect(origin: $0.frame(in: .global).origin, size: $0.size) } action: { lift?.bubble(rowId, at: $0, mode) }
            }
            if let files = run.attachments, !files.isEmpty {
                HStack(spacing: 6) {
                    ForEach(files, id: \.path) { FileChip(name: $0.name) }
                }
            }
            if waiting {
                Text("Waiting for tethr to finish the last one").font(Typo.caption).foregroundStyle(Ink.text3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(spoken)
    }

    /// The whole bubble in one sentence: the words, the files sent with them, and whether it waits.
    private var spoken: String {
        let text = run.requestText ?? ""
        let names = (run.attachments ?? []).map(\.name)
        let files = names.isEmpty ? nil : (names.count == 1 ? "a file, \(names[0])" : "\(names.count) files, " + names.joined(separator: ", "))
        var parts = [text.isEmpty ? "You sent \(files ?? "a message")" : "You: \(text)"]
        if !text.isEmpty, let files { parts.append("With \(files)") }
        if waiting { parts.append("Waiting for tethr to finish the last one") }
        return parts.joined(separator: ". ")
    }

    /// The bubble itself. `surface` fades its card in (the lift draws it from 0 as the words leave the box).
    struct Card: View {
        var text: String
        var surface: CGFloat = 1

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
            Text(text)
                .font(Typo.body)
                .foregroundStyle(Ink.text)
                .padding(.horizontal, PersonBubble.inset.width)
                .padding(.vertical, PersonBubble.inset.height)
                .background { shape.fill(Ink.card).opacity(surface) }
                .overlay { shape.strokeBorder(Ink.rim, lineWidth: 1).opacity(surface) }
        }
    }
}

/// A turn tethr started itself (a schedule, an approval): just its first line.
struct SystemLine: View {
    var text: String
    var body: some View {
        HStack(spacing: 8) {
            Rectangle().fill(Ink.rim).frame(height: 1)
            Text(text.components(separatedBy: "\n").first ?? text)
                .font(Typo.caption)
                .foregroundStyle(Ink.text3)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .layoutPriority(1)
            Rectangle().fill(Ink.rim).frame(height: 1)
        }
        .padding(.vertical, 2)
    }
}

struct FileChip: View {
    var name: String
    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "doc.text").font(Glyph.font(.p11)).accessibilityHidden(true)
            Text(name).font(Typo.caption).lineLimit(1)
        }
        .foregroundStyle(Ink.text2)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .card(radius: Radius.inner)
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .accessibilityLabel("File: \(name)")
    }
}

/// tethr's answer to one turn: the text (Markdown, revealed like speech while it streams), a
/// one-line summary of its steps after, and errors in plain words. While it runs, what it's doing
/// shows in the message box (the composer), not here.
struct TurnAnswer: View {
    @Environment(\.motionMode) private var mode
    var run: ChatRun
    /// Everything there is has been shown and the turn is over: its cards may come.
    var onCaughtUp: () -> Void = {}
    @State private var showSteps = false

    private var steps: [Hop] { (run.hops ?? []).filter { $0.layer == "tool" || $0.layer == nil } }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let text = run.resultText, !text.isEmpty {
                // VoiceOver hears who's speaking, then the answer block by block (formatted,
                // links usable), never the raw Markdown.
                StreamingAnswer(text: text, live: run.isActive, onCaughtUp: onCaughtUp)
                    .textSelection(.enabled)
                    .overlay(alignment: .topLeading) {
                        Color.clear.frame(width: 1, height: 1)
                            .accessibilityElement()
                            .accessibilityLabel("tethr said")
                            .accessibilitySortPriority(1)
                    }
                    .accessibilityElement(children: .contain)
            }
            if run.status == "stopped" {
                Text("Stopped").font(Typo.caption).foregroundStyle(Ink.text3)
            }
            if run.status == "failed" {
                ErrorText(message: run.error ?? "That didn't finish. Try again.")
            }
            if run.isFinished && !steps.isEmpty {
                Button {
                    Haptic.select.play()
                    withMotion(Motion.move, mode) { showSteps.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Text(stepsSummary)
                        Image(systemName: "chevron.down").rotationEffect(.degrees(showSteps ? 180 : 0))
                    }
                    .font(Typo.caption)
                    .foregroundStyle(Ink.text3)
                }
                .buttonStyle(.plain)
                .frame(minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
                .accessibilityLabel(stepsSummary)
                .accessibilityValue(showSteps ? "Shown" : "Hidden")
                .accessibilityHint("Shows the steps tethr took")
                .transition(.rise(.small))
                if showSteps { StepList(steps: steps).transition(.fold) }
            }
            let files = steps.compactMap(\.file)
            if !files.isEmpty {
                SidewaysScroll(indicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(Set(files)).sorted(), id: \.self) { path in
                            NavigationLink(value: DriveRoute.file(path: path)) { FileChip(name: (path as NSString).lastPathComponent) }
                                .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.fade, value: run.isFinished)
    }

    private var stepsSummary: String {
        let names = Array(NSOrderedSet(array: steps.compactMap(\.actorTag)).array as? [String] ?? []).prefix(3)
        let count = steps.count == 1 ? "1 step" : "\(steps.count) steps"
        return names.isEmpty ? count : "\(count) · \(names.joined(separator: ", "))"
    }
}

/// A turn's steps. Live (while it runs, reference 26): done steps are struck through and quiet, the
/// current one is marked with its moving dot and medium weight; new steps rise in at the foot.
struct StepList: View {
    var steps: [Hop]
    var live = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(steps.enumerated()), id: \.offset) { _, hop in
                let running = hop.status == "running"
                let struck = live && !running && StepList.tone(hop.status) == .ok
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    StatusDot(tone: StepList.tone(hop.status)).onFirstLine(live && running ? Typo.smallMedium : Typo.small)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(hop.decision ?? hop.tool ?? "Step")
                            .font(live && running ? Typo.smallMedium : Typo.small)
                            .foregroundStyle(struck ? Ink.text3 : Ink.text)
                            .strikethrough(struck, color: Ink.text3)
                        if let reason = hop.reason, !reason.isEmpty, !struck { Text(reason).font(Typo.caption).foregroundStyle(Ink.text3) }
                    }
                    Spacer()
                    if let tag = hop.actorTag { Text(tag).font(Typo.caption).foregroundStyle(Ink.text3) }
                }
                .transition(.rise(.small))
                .accessibilityElement(children: .combine)
                .accessibilityValue(StepList.words(hop.status))
            }
        }
        .padding(14)
        .inset(radius: Radius.inner)
        .motion(Motion.move, value: steps.count)
        .motion(Motion.fade, value: steps.map(\.status))
    }

    static func tone(_ status: String?) -> Tone {
        switch status {
        case "failed", "blocked": .bad
        case "running": .live
        default: .ok
        }
    }

    static func words(_ status: String?) -> String {
        switch status {
        case "failed": "Failed"
        case "blocked": "Blocked"
        case "running": "Running"
        default: "Done"
        }
    }
}

/// An agent's report in the main chat: who, the headline, the lead sentence, and
/// the rest a tap away. Calm, as on the web (team-updates.tsx).
struct ReportCard: View {
    @Environment(\.motionMode) private var mode
    var run: ChatRun
    var agent: TeamAgent?
    var onOpenChat: (() -> Void)?
    var onDismiss: () -> Void
    @State private var expanded = false

    private var body_: String { run.resultText ?? "" }
    private var lead: String {
        let first = body_.components(separatedBy: "\n").first { !$0.trimmingCharacters(in: .whitespaces).isEmpty } ?? ""
        return first.replacingOccurrences(of: "Report:", with: "").trimmingCharacters(in: .whitespaces)
    }

    private var hasMore: Bool { body_.count > lead.count + 4 }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                // One stop for VoiceOver: "Report from Paid Search, 4 minutes ago".
                HStack(spacing: 8) {
                    AgentGlyph(icon: agent?.icon, size: 26)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(agent?.name ?? "Your team").font(Typo.smallMedium).foregroundStyle(Ink.text)
                        Text([agent?.tag, agent?.schedule?.short].compactMap { $0 }.joined(separator: " · ")).font(Typo.caption).foregroundStyle(Ink.text3)
                    }
                    Spacer()
                    Text(When.short(run.createdAt)).font(Typo.caption).foregroundStyle(Ink.text3)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Report from \(agent?.name ?? "your team"), \(When.spoken(run.createdAt))")
                .accessibilityAddTraits(.isHeader)
                Button(action: onDismiss) {
                    Image(systemName: "xmark").font(Glyph.font(.p11, .medium)).foregroundStyle(Ink.text3).frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                // The mark lines up with the card's right edge and the header keeps its height; the
                // place you can tap stays 44 pt.
                .padding(.vertical, -9)
                .padding(.trailing, -15)
                .accessibilityLabel("Dismiss report from \(agent?.name ?? "your team")")
            }
            if let headline = run.requestText { Text(headline).font(Typo.title).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader) }
            if expanded {
                MarkdownView(text: body_, compact: true)
            } else if !lead.isEmpty {
                // Clamped only when "Read the report" can show the rest.
                Text(MarkdownParser.inline(lead)).font(Typo.small).foregroundStyle(Ink.text2).lineLimit(hasMore ? 3 : nil)
            }
            ButtonRow {
                if hasMore {
                    Button(expanded ? "Show less" : "Read the report") { withMotion(Motion.move, mode) { expanded.toggle() } }
                        .buttonStyle(.pill(.glass, compact: true))
                }
                // Alone, it's a quiet pill (a lone ghost label floats); beside "Read the report", a ghost.
                if let onOpenChat { Button("Open chat", action: onOpenChat).buttonStyle(.pill(hasMore ? .ghost : .glass, compact: true)) }
            }
        }
        .padding(Page.cardPadding)
        .card()
    }
}

/// An agent's icon in a soft disc (tethr itself gets the nebula).
struct AgentGlyph: View {
    var icon: String?
    var size: CGFloat = 32
    var isTethr = false

    var body: some View {
        ZStack {
            Circle().fill(Ink.inset)
            Circle().strokeBorder(Ink.rim)
            if isTethr {
                Nebula(size: size * 0.8, animating: false)
            } else {
                Image(systemName: AgentGlyph.symbol(for: icon)).font(Glyph.inAvatar(size)).foregroundStyle(Ink.text)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    /// tethr's agent icons (AGENT_ICON_NAMES in paperclip's shared constants, lucide
    /// names) as their SF Symbol cousins; anything unknown gets a neutral mark.
    static func symbol(for icon: String?) -> String {
        let name: String = switch icon ?? "" {
        case "bot", "cpu": "cpu"
        case "brain": "brain"
        case "zap": "bolt"
        case "rocket": "paperplane"
        case "code": "chevron.left.forwardslash.chevron.right"
        case "terminal": "terminal"
        case "shield": "shield"
        case "eye": "eye"
        case "search": "magnifyingglass"
        case "wrench": "wrench.adjustable"
        case "hammer": "hammer"
        case "lightbulb": "lightbulb"
        case "sparkles": "sparkles"
        case "star": "star"
        case "heart": "heart"
        case "flame": "flame"
        case "bug": "ladybug"
        case "cog": "gearshape"
        case "database": "cylinder.split.1x2"
        case "globe": "globe"
        case "lock": "lock"
        case "mail": "envelope"
        case "message-square": "bubble.left"
        case "file-code": "curlybraces"
        case "git-branch": "arrow.triangle.branch"
        case "package": "shippingbox"
        case "puzzle": "puzzlepiece"
        case "target": "scope"
        case "wand": "wand.and.stars"
        case "atom": "atom"
        case "circuit-board": "memorychip"
        case "radar": "dot.radiowaves.left.and.right"
        case "swords": "bolt.shield"
        case "telescope": "binoculars"
        case "microscope": "magnifyingglass.circle"
        case "crown": "crown"
        case "gem": "diamond"
        case "hexagon": "hexagon"
        case "pentagon": "pentagon"
        case "fingerprint": "touchid"
        default: "circle.hexagongrid"
        }
        return UIImage(systemName: name) != nil ? name : "circle.hexagongrid"
    }
}
