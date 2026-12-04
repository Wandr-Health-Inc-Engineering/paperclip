import SwiftUI
import UIKit

/// What a card asks, in words (web: lib/tethr-cards.ts cardHeading).
enum CardWords {
    /// Money, reaching outsiders, deleting or anything medical: approving asks once more.
    static func isRisky(_ o: Output) -> Bool {
        ["spend", "public", "destructive", "medical", "pr"].contains(o.sensitivity ?? "")
    }

    static func riskWords(_ o: Output) -> String {
        switch o.sensitivity ?? "" {
        case "spend": return "This spends money. It runs once, exactly as the card shows."
        case "public": return "This reaches people outside the company. It runs once, exactly as the card shows."
        case "destructive": return "This deletes or overwrites something. It runs once, exactly as the card shows."
        case "medical": return "This touches medical content, which is a licensed person's call."
        case "pr": return "This speaks for the company in public. It runs once, exactly as the card shows."
        default: return "It runs once, exactly as the card shows."
        }
    }

    /// The line a decided card folds into (web: DoneCard).
    static func decided(_ o: Output, approved: Bool) -> String {
        guard approved else { return "Rejected, nothing ran" }
        return o.kind == "external_action" ? "Approved, running now" : "Approved"
    }

    /// What an answer was, in words (never the raw choice key).
    static func answered(_ q: Question, choice: String?, comment: String?) -> String {
        switch choice {
        case "connected": return "You connected it"
        case "without": return "Carrying on without it"
        case "grant": return "Access given, it asks each time"
        case "grant_auto": return "Access given, on its own"
        case "approve": return "You approved"
        case "reject": return "You rejected"
        case let c?: return "You answered: \(c)"
        case nil: return comment.map { "You answered: \($0)" } ?? "Answered"
        }
    }

    static func heading(_ o: Output) -> String {
        switch o.kind ?? "" {
        case "team_agent": "New agent"
        case "team_change": "Change to an agent"
        case "drive_change": "Move files to the archive"
        case "skill_change": "A new skill"
        case "memory_change": "A memory change"
        default:
            switch o.sensitivity ?? "" {
            case "spend": "Spends money"
            case "public": "Reaches people outside the company"
            case "destructive": "Deletes or overwrites"
            case "medical": "Medical: needs a licensed person"
            default: "Needs your approval"
            }
        }
    }
}

/// A reason a card's action failed, shown inside the card (pattern B: the card stays, a notice
/// slides in, the buttons work again).
struct CardNotice: Identifiable, Equatable {
    var text: String
    var id: String { text }
}

/// The notice slot every decision card has: the last failure for that card, with a way to close it.
struct CardFailure: View {
    var id: String
    @Environment(DecisionStore.self) private var decisions

    var body: some View {
        BannerSlot(item: decisions.failure(id).map { CardNotice(text: $0) }) { notice in
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                StatusDot(tone: .bad).onFirstLine(Typo.small)
                Text(notice.text).font(Typo.small).foregroundStyle(Ink.text2)
                Spacer(minLength: 4)
                Button { decisions.clearFailure(id) } label: {
                    Image(systemName: "xmark").font(Glyph.font(.p11, .medium)).foregroundStyle(Ink.text3)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
                .padding(.vertical, -12)
            }
            .padding(10)
            .inset(radius: Radius.inner)
        }
    }
}

/// A gated action: approve, turn down, or comment (a comment closes the card and nothing runs, as on
/// the web). Approve narrows to a circle, works, draws a check, and the card folds into its one-line
/// record (signature moment 4). A risky one asks once more in the card's own footer.
struct ApprovalCard: View {
    var output: Output
    var onDecide: (Bool) async throws -> Void
    var onComment: (String) async throws -> Void
    /// The card has folded into its line (Needs you then takes the line out of the list).
    var onSettled: () -> Void = {}

    @Environment(DecisionStore.self) private var decisions
    @Environment(\.motionMode) private var mode
    @State private var commenting = false
    @State private var comment = ""
    @State private var confirming = false
    /// When the card asks something new in place, the keyboard (a comment) or VoiceOver (the second
    /// question) goes straight to it.
    @FocusState private var commentFocused: Bool
    @AccessibilityFocusState private var askFocused: Bool
    /// What this card sent: approve (true), reject (false), or a comment (nil).
    @State private var sent: Bool??
    @State private var folded = false

    private var decided: String? { decisions.decided(output.id) }
    private var sending: Bool { decisions.isSending(output.id) }
    /// The title as it will be read, with any hidden characters shown.
    private var title: String { VisibleText.reveal(output.title) }

    var body: some View {
        Group {
            if let decided, folded || sent == nil {
                DoneLine(text: "\(decided): \(title)", tone: sent == .some(false) ? .idle : .ok, live: sent == .some(.none))
                    .transition(.rise(.small))
            } else if decided == nil && !output.isPending {
                DoneLine(text: "\(statusWords): \(title)", tone: output.status == "rejected" ? .idle : .ok)
            } else {
                card.transition(.fold)
            }
        }
        .serverWins(output.id, status: output.status)
        .motion(Motion.morph, value: folded)
        .motion(Motion.morph, value: confirming)
        .motion(Motion.morph, value: commenting)
        .onChange(of: decided) { _, now in
            // Rejected or commented: fold at once. Approved: the button draws its check first.
            if now != nil, sent != .some(true) { fold() }
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 12) {
            KindLine(tone: .warn, text: CardWords.heading(output), trailing: output.from)
            Text(verbatim: title).font(Typo.title).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader)
            if let body = output.body, !body.isEmpty {
                // Exactly what runs, in full and as plain text (never Markdown), as on the web:
                // nothing hidden behind "show more" before you approve. A long one scrolls inside its
                // own box so the buttons stay in reach.
                ApprovalBody(text: body)
            }
            CardFailure(id: output.id)
            footer
        }
        .padding(Page.cardPadding)
        .card()
    }

    @ViewBuilder
    private var footer: some View {
        if commenting {
            VStack(alignment: .leading, spacing: 12) {
                TextField("What should change?", text: $comment, axis: .vertical)
                    .font(Typo.body)
                    .lineLimit(1...5)
                    .focused($commentFocused)
                    .padding(10)
                    .inset()
                    .alignmentBarrier()
                    .onAppear { commentFocused = true }
                ButtonRow {
                    MorphButton(title: "Send comment", phase: sent == .some(.none) && sending ? .working : .idle, haptic: .tap) {
                        send(nil, haptic: .tap, words: "Comment sent, nothing ran", agrees: ["rejected"]) { try await onComment(comment) }
                    }
                    .disabled(comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    Button("Cancel") { commenting = false }.buttonStyle(.pill(.ghost)).disabled(sending)
                }
                Text("A comment closes this card. Nothing runs; tethr reads your note and asks again if it should.")
                    .font(Typo.caption).foregroundStyle(Ink.text3)
            }
            .transition(.swap)
        } else if confirming {
            // The second question, in the same card.
            VStack(alignment: .leading, spacing: 12) {
                Text(CardWords.riskWords(output)).font(Typo.small).foregroundStyle(Ink.text)
                    .accessibilityFocused($askFocused)
                    .onAppear { askFocused = true }
                // Cancel sits where Approve was, so a second tap on that spot can't approve.
                ButtonRow {
                    Button("Cancel") { confirming = false }.buttonStyle(.pill(.ghost)).disabled(sending)
                    approveButton(title: "Yes, approve")
                }
            }
            .transition(.swap)
        } else {
            ButtonRow {
                if CardWords.isRisky(output) {
                    // The same size as every Approve; it asks the second question instead of sending.
                    MorphButton(title: "Approve", phase: .idle, haptic: .warn) {
                        Haptic.warn.play()
                        confirming = true
                    }
                } else {
                    approveButton(title: "Approve")
                }
                MorphButton(title: "Reject", phase: sent == .some(false) && sending ? .working : .idle, kind: .glass) {
                    send(false, haptic: .commit, words: CardWords.decided(output, approved: false), agrees: ["rejected"]) { try await onDecide(false) }
                }
                Button("Comment") { commenting = true }.buttonStyle(.pill(.ghost))
            }
            .disabled(sending)
            .transition(.swap)
        }
    }

    private func approveButton(title: String) -> some View {
        let phase: MorphButton.Phase = sent == .some(true) ? (decided != nil ? .done : sending ? .working : .idle) : .idle
        return MorphButton(title: title, phase: phase, onDone: fold) {
            send(true, haptic: .commit, words: CardWords.decided(output, approved: true), agrees: ["approved", "published"]) { try await onDecide(true) }
        }
        .accessibilityHint(confirming ? "Runs it once, exactly as the card shows" : "")
    }

    private func send(_ which: Bool?, haptic: Haptic, words: String, agrees: Set<String>, _ work: @escaping () async throws -> Void) {
        // A second tap while the first decision is on its way changes nothing, not even the button.
        guard !decisions.isSettling(output.id) else { return }
        sent = .some(which)
        Task {
            if !(await decisions.decide(output.id, from: output.status, agrees: agrees, haptic: haptic, words: words, work)) && !decisions.isSettling(output.id) {
                sent = nil
            }
        }
    }

    private func fold() {
        guard !folded else { return }
        withMotion(Motion.morph, mode, { folded = true }, completion: onSettled)
    }

    private var statusWords: String {
        if output.couldNotApply { return "Approved, but tethr couldn't apply it" }
        switch output.status {
        case "approved", "published": return "Approved"
        case "rejected": return "Rejected"
        default: return output.status.capitalized
        }
    }
}

/// A question from tethr or an agent: Approve/Reject, a few choices, or (for a missing connection)
/// "I've connected it" / "Carry on without it". It grants nothing. A choice is outlined as you tap
/// it, the others dim, and the card folds into "You answered: …".
struct QuestionCard: View {
    var question: Question
    var onAnswer: (String?, String?) async throws -> Void
    var onSettled: () -> Void = {}

    @Environment(DecisionStore.self) private var decisions
    @Environment(\.motionMode) private var mode
    @State private var commenting = false
    @State private var comment = ""
    @State private var chosen: String?
    @State private var folded = false
    /// "Answer in your own words" puts the keyboard in the answer box.
    @FocusState private var answerFocused: Bool

    private var decided: String? { decisions.decided(question.id) }
    private var sending: Bool { decisions.isSending(question.id) }
    /// The question as it will be read, with any hidden characters shown (an agent's words: a
    /// direction override could make a grant read as something else).
    private var asked: String { VisibleText.reveal(question.question) }

    var body: some View {
        Group {
            if let decided {
                DoneLine(text: "\(decided): \(asked)", live: chosen != nil || commenting) {
                    onSettled()
                }
                .transition(.rise(.small))
            } else if !question.isOpen {
                DoneLine(text: question.answer?.via == "chat" ? "Answered in the chat: \(asked)" : CardWords.answered(question, choice: question.answer?.choice, comment: question.answer?.comment))
            } else {
                card.transition(.fold)
            }
        }
        .serverWins(question.id, status: question.status)
        .motion(Motion.morph, value: decided)
        .motion(Motion.morph, value: commenting)
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 12) {
            KindLine(tone: .warn, text: question.connection != nil ? (question.access == true ? "Asks for access" : "Needs a connection") : "A question for you", trailing: question.agentTag)
            Text(verbatim: asked).font(Typo.title).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader)
            if let detail = question.detail { Text(verbatim: VisibleText.reveal(detail)).font(Typo.small).foregroundStyle(Ink.text2) }
            CardFailure(id: question.id)
            choices
            if question.connection == nil {
                if commenting {
                    TextField("Your answer", text: $comment, axis: .vertical).font(Typo.body).lineLimit(1...5)
                        .focused($answerFocused)
                        .padding(10).inset().alignmentBarrier()
                        .onAppear { answerFocused = true }
                        .transition(.rise(.small))
                    MorphButton(title: "Send", phase: sending && chosen == nil ? .working : .idle, haptic: .tap) { send(nil, comment) }
                        .disabled(comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } else {
                    // A text control like the others; its 44 pt target reaches into the card's
                    // padding instead of adding a band of space.
                    Button("Answer in your own words") { commenting = true }.font(Typo.smallMedium).foregroundStyle(Ink.text2).buttonStyle(.plain)
                        .frame(minHeight: 44).contentShape(Rectangle())
                        .padding(.vertical, -12)
                }
            }
        }
        .disabled(sending)
        .padding(Page.cardPadding)
        .card()
    }

    @ViewBuilder
    private var choices: some View {
        if question.connection != nil && question.access == true {
            // The tool is connected; the agent just isn't allowed to use it yet.
            ButtonRow {
                pill("Give access, on its own", key: "grant_auto", style: .primary)
                pill("Give access, ask each time", key: "grant", style: .glass)
                pill("Carry on without it", key: "without", style: .ghost)
            }
        } else if question.connection != nil {
            ButtonRow {
                pill("I've connected it", key: "connected", style: .primary)
                pill("Carry on without it", key: "without", style: .glass)
            }
            Text("Set up connections in tethr on your Mac.").font(Typo.caption).foregroundStyle(Ink.text3)
        } else if let options = question.options, !options.isEmpty {
            VStack(spacing: 8) {
                ForEach(Array(options.enumerated()), id: \.offset) { _, option in
                    optionRow(option)
                }
            }
            .motion(Motion.snap, value: chosen)
        } else {
            ButtonRow {
                pill("Approve", key: "approve", style: .primary)
                pill("Reject", key: "reject", style: .glass)
            }
        }
    }

    private func pill(_ title: String, key: String, style: PillStyle.Kind) -> some View {
        MorphButton(title: title, phase: chosen == key && sending ? .working : .idle, kind: style == .primary ? .primary : .glass, haptic: .select) {
            send(key, nil)
        }
        .opacity(chosen != nil && chosen != key ? 0.45 : 1)
    }

    private func optionRow(_ option: QuestionOption) -> some View {
        let picked = chosen == option.label
        return Button { send(option.label, nil) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: VisibleText.reveal(option.label)).font(Typo.bodyMedium).foregroundStyle(Ink.text)
                    if let d = option.description { Text(verbatim: VisibleText.reveal(d)).font(Typo.caption).foregroundStyle(Ink.text2) }
                }
                Spacer()
                if picked && sending {
                    Orbit(size: 14)
                } else {
                    Image(systemName: "arrow.right").font(Glyph.font(.p12)).foregroundStyle(Ink.text3)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .inset(radius: Radius.inner)
            .overlay {
                // The outline moves to the chosen option (reference 20).
                RoundedRectangle(cornerRadius: Radius.inner, style: .continuous)
                    .strokeBorder(Ink.text, lineWidth: picked ? 1.5 : 0)
            }
            .contentShape(RoundedRectangle(cornerRadius: Radius.inner, style: .continuous))
        }
        .buttonStyle(.pressable(.select))
        .opacity(chosen != nil && !picked ? 0.45 : 1)
        .accessibilityAddTraits(picked ? .isSelected : [])
    }

    private func send(_ choice: String?, _ comment: String?) {
        guard !decisions.isSettling(question.id) else { return }
        chosen = choice
        Task {
            let words = CardWords.answered(question, choice: choice, comment: comment)
            let ok = await decisions.decide(question.id, from: question.status, agrees: ["answered"], haptic: choice == nil ? .tap : .select, words: words) {
                try await onAnswer(choice, comment)
            }
            if !ok && !decisions.isSettling(question.id) { chosen = nil }
        }
    }
}

/// Steps only a person can do, with a tick for each and text to copy (reference 08): each tick draws
/// its check and strikes its line, the ring fills a step and the count rolls; the tick that finishes
/// the list closes the ring and the card folds into "Done".
struct ChecklistCard: View {
    var checklist: Checklist
    var onTick: (ChecklistStep, Bool) async throws -> Void
    var onDismiss: () async throws -> Void
    var onSettled: () -> Void = {}

    @Environment(DecisionStore.self) private var decisions
    @Environment(\.motionMode) private var mode
    @State private var confirmDismiss = false
    @State private var copied: String?
    /// Every step ticked here and the server took the last one: the card folds.
    @State private var finished = false

    private var title: String { VisibleText.reveal(checklist.title) }

    private func isDone(_ step: ChecklistStep) -> Bool {
        decisions.tick(for: DecisionStore.stepKey(checklist.id, step.id)) ?? step.done
    }
    private var doneCount: Int { checklist.steps.filter(isDone).count }
    private var progress: Double { Double(doneCount) / Double(max(checklist.steps.count, 1)) }

    var body: some View {
        Group {
            if finished {
                DoneLine(text: "Done: \(title)", live: true, onDrawn: onSettled)
                    .transition(.rise(.small))
            } else if let words = decisions.decided(checklist.id) {
                DoneLine(text: "\(words): \(title)", tone: .idle)
                    .transition(.rise(.small))
                    .onAppear(perform: onSettled)
            } else if checklist.status == "done" {
                DoneLine(text: "Done: \(title)")
            } else if checklist.status == "dismissed" {
                DoneLine(text: "Put away: \(title)", tone: .idle)
            } else {
                card.transition(.fold)
            }
        }
        .serverWins(checklist.id, status: checklist.status)
        .motion(Motion.morph, value: finished)
        .motion(Motion.morph, value: decisions.decided(checklist.id))
        .onChange(of: checklist.steps.map(\.done)) { old, server in
            for (i, (step, done)) in zip(checklist.steps, server).enumerated() {
                let changed = i < old.count && old[i] != done
                decisions.settleTick(DecisionStore.stepKey(checklist.id, step.id), server: done, changed: changed)
            }
        }
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                // The same header as every other card: what it is, with its dot.
                KindLine(tone: .warn, text: "For you to do")
                Spacer(minLength: 4)
                HStack(spacing: 6) {
                    HStack(spacing: 0) {
                        RollingNumber(doneCount)
                        Text(" of \(checklist.steps.count)")
                    }
                    .font(Typo.caption)
                    .foregroundStyle(Ink.text3)
                    ProgressRing(progress: progress, size: 16)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(doneCount) of \(checklist.steps.count) done")
            }
            Text(verbatim: title).font(Typo.title).foregroundStyle(Ink.text).accessibilityAddTraits(.isHeader)
            if let why = checklist.why { Text(verbatim: VisibleText.reveal(why)).font(Typo.small).foregroundStyle(Ink.text2) }
            CardFailure(id: checklist.id)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(checklist.steps) { step in
                    stepRow(step)
                }
            }
            HStack(spacing: 8) {
                Spacer()
                if confirmDismiss {
                    // Two plain answers to one question (it used to offer "Not now" a second time,
                    // meaning the opposite of the first).
                    Text("Put this list away?").font(Typo.caption).foregroundStyle(Ink.text2)
                    Button("Put away") { putAway() }.buttonStyle(.pill(.glass, compact: true))
                    Button("Keep") { confirmDismiss = false }.buttonStyle(.pill(.ghost, compact: true))
                } else {
                    Button("Not now") { confirmDismiss = true }.buttonStyle(.pill(.ghost, compact: true))
                }
            }
            // A ghost pill has no fill, so its word lines up with the card's edge, and its 44 pt target
            // reaches into the card's padding instead of adding a band of space.
            .padding(.trailing, -14)
            .padding(.vertical, -6)
            .motion(Motion.snap, value: confirmDismiss)
        }
        .padding(Page.cardPadding)
        .card()
    }

    private func stepRow(_ step: ChecklistStep) -> some View {
        let done = isDone(step)
        return HStack(alignment: .top, spacing: 6) {
            // The tick: the step's own words are its label, so VoiceOver reads what it is.
            Button { toggle(step, to: !done) } label: {
                ZStack {
                    Circle().strokeBorder(done ? Ink.text : Ink.rimStrong, lineWidth: 1.2)
                    CheckDraw(done: done, size: 20, showsRing: false)
                }
                .frame(width: 20, height: 20)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable(.tick))
            .accessibilityLabel(VisibleText.reveal(step.do))
            .accessibilityValue(done ? "Done" : "Not done")
            .accessibilityAddTraits(.isToggle)
            .padding(.leading, -10)
            .padding(.top, -10)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: VisibleText.reveal(step.do)).font(Typo.body).foregroundStyle(done ? Ink.text3 : Ink.text).strikethrough(done, color: Ink.text3)
                    .accessibilityHidden(true)
                if let detail = step.detail { Text(verbatim: VisibleText.reveal(detail)).font(Typo.caption).foregroundStyle(Ink.text2) }
                if let copy = step.copy { copyBox(copy, step: step) }
            }
            .padding(.bottom, 4)
            .motion(Motion.fade, value: done)
        }
    }

    private func toggle(_ step: ChecklistStep, to want: Bool) {
        // Only a tick the server has every other step for finishes the list (one still sending, or
        // one that may yet fail, doesn't count).
        let finishes = want && !decisions.ticksInFlight(checklist.id) && checklist.steps.allSatisfy { $0.id == step.id || isDone($0) }
        Task {
            let ok = await decisions.tick(checklist: checklist.id, step: step.id, done: want, finishes: finishes) {
                try await onTick(step, want)
            }
            if ok && finishes { withMotion(Motion.morph, mode) { finished = true } }
        }
    }

    private func putAway() {
        Task {
            await decisions.decide(checklist.id, from: checklist.status, agrees: ["dismissed"], haptic: .tap, words: "Put away") { try await onDismiss() }
        }
    }

    /// The exact text that will be copied, all of it (never a one-line preview of
    /// something longer).
    private func copyBox(_ copy: String, step: ChecklistStep) -> some View {
        let lines = copy.components(separatedBy: .newlines).count
        return VStack(alignment: .leading, spacing: 6) {
            ScrollView(.vertical) {
                Text(verbatim: VisibleText.reveal(copy))
                    .font(Typo.mono)
                    .foregroundStyle(Ink.text)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(10)
            }
            .frame(maxHeight: 160)
            .defaultScrollAnchor(.top)
            .fixedSize(horizontal: false, vertical: lines <= 6)
            .inset(radius: Radius.small)
            Button {
                Pasteboard.copy(copy)
                copied = step.id
                // A light tap (success is for finishing the checklist), and said for VoiceOver.
                Haptic.tap.play()
                UIAccessibility.post(notification: .announcement, argument: "Copied")
                Task {
                    try? await Task.sleep(for: .seconds(2)) // timer: "Copied" shows for 2 s
                    if copied == step.id { copied = nil }
                }
            } label: {
                Label(copied == step.id ? "Copied" : (lines > 1 ? "Copy all \(lines) lines" : "Copy"), systemImage: copied == step.id ? "checkmark" : "doc.on.doc")
                    .contentTransition(.symbolEffect(.replace))
            }
            .buttonStyle(.pill(.ghost, compact: true))
            // A ghost pill has no fill: its icon lines up with the box above, and its touch
            // target starts at the box's edge instead of leaving a gap under it.
            .padding(.leading, -14)
            .padding(.top, -6)
        }
    }
}

/// Characters a person can't see (direction overrides, zero-width marks) shown as visible
/// tags, so text that will run or be pasted can't hide part of itself.
enum VisibleText {
    static func reveal(_ text: String) -> String {
        var out = ""
        out.reserveCapacity(text.count)
        for scalar in text.unicodeScalars {
            if isHidden(scalar) {
                out += String(format: "⟨U+%04X⟩", scalar.value)
            } else {
                out.unicodeScalars.append(scalar)
            }
        }
        return out
    }

    /// Format and control characters (direction marks, zero-width, Unicode tags used to
    /// hide text), variation selectors and invisible operators; not line breaks or tabs.
    static func isHidden(_ scalar: Unicode.Scalar) -> Bool {
        if scalar == "\n" || scalar == "\t" || scalar == "\r" { return false }
        let v = scalar.value
        switch scalar.properties.generalCategory {
        case .format, .control, .lineSeparator, .paragraphSeparator: return true
        default: break
        }
        return (0xFE00...0xFE0F).contains(v) || (0xE0100...0xE01EF).contains(v) || (0x2061...0x2064).contains(v)
            || v == 0x115F || v == 0x1160 || v == 0x3164 || v == 0xFFA0 || v == 0x00AD
    }
}

/// A decided card's one-line record. Its check draws as it appears when the decision was made while
/// you watched (`live`); a card loaded already decided, or scrolled back into view, shows it still.
struct DoneLine: View {
    var text: String
    var tone: Tone = .ok
    var live = false
    /// Told once a live check has landed.
    var onDrawn: () -> Void = {}
    @State private var drawn: Bool

    init(text: String, tone: Tone = .ok, live: Bool = false, onDrawn: @escaping () -> Void = {}) {
        self.text = text
        self.tone = tone
        self.live = live
        self.onDrawn = onDrawn
        _drawn = State(initialValue: !live)
    }

    var body: some View {
        HStack(spacing: 8) {
            if tone == .idle {
                ZStack {
                    Circle().strokeBorder(tone.ring, lineWidth: 1)
                    Image(systemName: "minus").font(Glyph.font(.p9, .semibold)).foregroundStyle(tone.color).accessibilityHidden(true)
                }
                .frame(width: 18, height: 18)
            } else {
                CheckDraw(done: drawn, size: 18, ink: tone.spec, ring: tone.spec.at(alpha: Ink.Spec.ringAlpha), onDrawn: onDrawn)
            }
            Text(text).font(Typo.small).foregroundStyle(Ink.text2).lineLimit(2)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .onAppear { if !drawn { drawn = true } }
    }
}


/// What an approval will run, all of it. Long bodies scroll in a box of their own and say
/// how long they are, so nothing is cut off and the decision buttons stay close.
struct ApprovalBody: View {
    var text: String
    @Environment(\.dynamicTypeSize) private var typeSize
    private var lines: Int { text.split(separator: "\n", omittingEmptySubsequences: false).count }
    private var isLong: Bool { lines > 14 || text.count > 900 }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            // At accessibility text sizes the whole body shows on the page: a short box would hold only
            // a few of its lines.
            if isLong && !typeSize.isAccessibilitySize {
                ScrollView {
                    plain.padding(10)
                }
                .frame(maxHeight: 280)
                .defaultScrollAnchor(.top)
                .inset()
                Text("\(lines) lines. Scroll to read them all before you decide.")
                    .font(Typo.caption).foregroundStyle(Ink.text3)
            } else {
                plain.padding(10).inset()
            }
        }
    }

    private var plain: some View {
        Text(verbatim: VisibleText.reveal(text))
            .font(Typo.mono)
            .foregroundStyle(Ink.text)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}
