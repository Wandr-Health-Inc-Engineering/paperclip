import PhotosUI
import SwiftUI

/// The message box, which is also where you watch tethr work (pattern E; signature moment 2): while a
/// turn runs, a line inside the box says what it's doing (its own small loop and words), how long it has
/// taken and how many steps, and the send button becomes Stop. Tap the line and it opens into the steps.
/// Return makes a new line on a phone; the arrow sends. You can write the next message while tethr
/// works: it waits in the tray above the box until its turn.
struct Composer: View {
    @Bindable var store: ChatStore
    var focused: FocusState<Bool>.Binding
    @State private var photo: PhotosPickerItem?
    @State private var showSteps = false
    @Environment(\.motionMode) private var mode
    @Environment(SendLift.self) private var lift: SendLift?

    private var hasDraft: Bool {
        !store.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.pendingAttachments.isEmpty
    }
    private var canSend: Bool { hasDraft && !store.sending && !store.uploading }
    /// The turn the box is watching: the one running, else the newest one still waiting to start.
    private var working: RunModel? { store.workingModel }
    /// The trailing button stops the turn when there's nothing to send.
    private var showsStop: Bool { working != nil && !hasDraft }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !store.queued.isEmpty {
                QueueTray(store: store)
                    .transition(.rise(.small))
            }
            if !store.pendingAttachments.isEmpty || store.uploading { attachments.transition(.rise(.small)) }
            VStack(alignment: .leading, spacing: 0) {
                if let working {
                    WorkingLine(model: working, offline: store.loadError != nil, showSteps: $showSteps)
                        .transition(.fold)
                }
                row
            }
            .floating(in: RoundedRectangle(cornerRadius: 26, style: .continuous))
            .motion(Motion.morph, value: working?.id)
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 4)
        .motion(Motion.move, value: store.queued.map(\.id))
        .alignmentBarrier()
        .onChange(of: working?.id) { _, id in if id == nil { showSteps = false } }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            Task {
                // Decoded at most 2,048 px (a photo can be huge); re-encoding drops its location data.
                if let data = try? await item.loadTransferable(type: Data.self), let image = SafeImage.downsampled(data), let jpeg = image.jpegData(compressionQuality: 0.85) {
                    await store.attach(data: jpeg, filename: "photo-\(Int(Date().timeIntervalSince1970)).jpg", mimeType: "image/jpeg")
                }
                photo = nil
            }
        }
    }

    private var row: some View {
        HStack(alignment: .bottom, spacing: 8) {
            PhotosPicker(selection: $photo, matching: .images) {
                Image(systemName: "plus").font(Glyph.font(.p16)).foregroundStyle(Ink.text2)
                    .frame(width: 36, height: 36)
                    .background(Ink.inset, in: Circle())
                    .frame(width: 44, height: 44).contentShape(Circle())
            }
            .accessibilityLabel("Attach a photo")
            .disabled(store.threadId == nil)
            TextField(placeholder, text: $store.draft, axis: .vertical)
                .font(Typo.body)
                .lineLimit(1...6)
                .focused(focused)
                .accessibilityIdentifier("composer")
                // While your words lift out to the chat, the box doesn't show them twice.
                .opacity(lift?.hidesDraft(store.draft) == true ? 0 : 1)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { lift?.fieldFrame = $0 }
                .padding(.vertical, 11)
                .alignmentBarrier()
            trailingButton.padding(.bottom, 2)
        }
        .padding(.leading, 2)
        .padding(.trailing, 4)
        .padding(.vertical, 2)
    }

    /// No placeholder under words that are lifting out of the box.
    private var placeholder: String {
        if lift?.isActive == true { return "" }
        return store.place == .newSide ? "Start a side chat…" : "Message \(store.title)…"
    }

    /// Sends the draft. A plain text message that goes straight into the chat lifts out of the box
    /// and lands as its bubble (signature moment 2); anything else sends as before.
    private func send() {
        let lifting = !store.isBusy && store.place != .newSide && store.pendingAttachments.isEmpty
            && (lift?.lift(store.draft, mode) ?? false)
        Task {
            var shown = false
            await store.send { id in
                shown = true
                if lifting { lift?.sent(runId: id) }
            }
            // No bubble (a new side chat, a failed send): the words aren't flying anywhere.
            if lifting && (!shown || store.actionError != nil) { lift?.release() }
        }
    }

    /// One circle that is Send or Stop: the symbol swaps in place.
    private var trailingButton: some View {
        let stop = showsStop
        let lit = stop || canSend
        return Button {
            if stop, let working {
                // Send turns into Stop in the same spot: a double tap on Send mustn't stop the turn
                // it just started.
                guard Date().timeIntervalSince(store.sentAt) > Motion.doubleTapGuard else { return }
                Haptic.tap.play()
                Task { await store.stopTurn(working.id) }
            } else {
                send()
            }
        } label: {
            Image(systemName: stop ? "stop.fill" : store.sending ? "ellipsis" : "arrow.up")
                .font(Glyph.font(stop ? .p12 : .p15, .semibold))
                .foregroundStyle(lit ? Ink.onPrimary : Ink.text3)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 36, height: 36)
                .background(lit ? Ink.primary : Ink.inset, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .disabled(!stop && !canSend)
        .accessibilityLabel(stop ? "Stop" : "Send")
        .accessibilityIdentifier(stop ? "composer.stop" : "composer.send")
        .motion(Motion.snap, value: stop)
    }

    private var attachments: some View {
        VStack(alignment: .leading, spacing: 6) {
            SidewaysScroll(indicators: false) {
                HStack(spacing: 6) {
                    ForEach(store.pendingAttachments, id: \.path) { file in
                        HStack(spacing: 4) {
                            FileChip(name: file.name)
                            Button { store.pendingAttachments.removeAll { $0.path == file.path } } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(Ink.text3)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove \(file.name) from this message")
                            .padding(.leading, -10)
                        }
                    }
                    if store.uploading { ProgressView().controlSize(.small) }
                }
            }
            // Honest about what removing does: the upload already happened.
            Text("Photos are saved to tethr's files as soon as you pick them; removing one here only leaves it out of the message.")
                .font(Typo.caption).foregroundStyle(Ink.text3)
                .padding(.leading, 8)
        }
    }
}

/// Inside the message box while a turn runs: what it's doing, how long, how many steps. A tap opens
/// the steps in place (done ones struck, the current one marked); another closes them.
struct WorkingLine: View {
    /// Only this turn is read here, so the line follows its steps without redrawing the box.
    var model: RunModel
    /// The last refresh failed: what tethr is doing isn't known right now, so the line says so
    /// instead of carrying on as if it were still thinking.
    var offline = false
    @Binding var showSteps: Bool
    private var run: ChatRun { model.run }
    @Environment(\.motionMode) private var mode

    private var steps: [Hop] { (run.hops ?? []).filter { $0.layer == "tool" || $0.layer == nil } }

    var body: some View {
        let (activity, words) = offline ? (Activity.waiting, "Reconnecting to tethr") : TurnActivity.of(run)
        VStack(alignment: .leading, spacing: 0) {
            if showSteps && !steps.isEmpty {
                ScrollView {
                    StepList(steps: steps, live: true)
                }
                .frame(maxHeight: 220)
                .defaultScrollAnchor(.bottom)
                .padding(.horizontal, 8)
                .padding(.top, 8)
                .transition(.fold)
            }
            Button {
                guard !steps.isEmpty else { return }
                Haptic.select.play()
                withMotion(Motion.morph, mode) { showSteps.toggle() }
            } label: {
                TimelineView(.periodic(from: .now, by: 1)) { tl in
                    HStack(spacing: 10) {
                        ActivityGlyph(activity: activity, size: 16)
                        Text(words + "…")
                            .font(Typo.small)
                            .foregroundStyle(Ink.text)
                            .lineLimit(1)
                            .id(words)
                            .transition(.swap)
                        Spacer(minLength: 4)
                        if !steps.isEmpty {
                            HStack(spacing: 3) {
                                RollingNumber(steps.count)
                                Text(steps.count == 1 ? "step" : "steps")
                                Image(systemName: "chevron.up").rotationEffect(.degrees(showSteps ? 180 : 0))
                            }
                            .font(Typo.caption)
                            .foregroundStyle(Ink.text3)
                        }
                        Text(When.elapsed(since: run.createdAt, now: tl.date))
                            .font(Typo.caption.monospacedDigit())
                            .foregroundStyle(Ink.text3)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 2)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .motion(Motion.fade, value: words)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(offline ? words : "tethr: \(words)")
            .accessibilityValue(steps.isEmpty ? "" : "\(steps.count) \(steps.count == 1 ? "step" : "steps")")
            .accessibilityHint(steps.isEmpty ? "" : (showSteps ? "Hides the steps" : "Shows the steps"))
            .accessibilityIdentifier("composer.working")
        }
    }
}

/// What a running turn is doing, as one of the activity loops and its words.
enum TurnActivity {
    static func of(_ run: ChatRun) -> (Activity, String) {
        if run.isWaiting { return (.thinking, "Starting") }
        if run.outputs?.contains(where: \.isPending) == true || run.questions?.contains(where: \.isOpen) == true {
            return (.waiting, Activity.waiting.words)
        }
        if let hop = run.hops?.last(where: { $0.status == "running" }) {
            let tool = hop.tool ?? ""
            let said = hop.decision.map { String($0.prefix(80)) }
            if tool.hasPrefix("mcp__") { return (.connection, said ?? Activity.connection.words) }
            switch tool {
            case "Read", "Grep", "Glob", "LS": return (.reading, said ?? Activity.reading.words)
            case "WebSearch", "WebFetch": return (.searching, said ?? Activity.searching.words)
            case "Write", "Edit", "MultiEdit", "NotebookEdit": return (.writing, said ?? Activity.writing.words)
            default: return (.thinking, said ?? Activity.thinking.words)
            }
        }
        return (run.resultText ?? "").isEmpty ? (.thinking, Activity.thinking.words) : (.writing, Activity.writing.words)
    }
}

/// Messages waiting for tethr to finish the one before. Each can be changed in place until it starts
/// (its attachments stay with it). Taking one back isn't offered: tethr's route for that deletes.
struct QueueTray: View {
    var store: ChatStore
    @State private var editing: String?
    @State private var text = ""
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(store.queued.count == 1 ? "Waiting its turn" : "\(store.queued.count) waiting their turn")
                .font(Typo.caption).foregroundStyle(Ink.text3)
                .padding(.leading, 6)
            ForEach(store.queued) { run in
                Group {
                    if editing == run.id { editor(run) } else { row(run) }
                }
                .padding(.leading, 14)
                .padding(.vertical, 2)
                .card(radius: Radius.inner)
                .transition(.fold)
            }
        }
        .motion(Motion.morph, value: editing)
    }

    private func row(_ run: ChatRun) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Text(run.requestText ?? "").font(Typo.small).foregroundStyle(Ink.text2).lineLimit(2)
            Spacer(minLength: 4)
            Button("Edit") {
                text = Self.words(of: run.requestText ?? "")
                editing = run.id
            }
            .buttonStyle(.pill(.glass, compact: true))
            .accessibilityLabel("Edit this waiting message")
            .padding(.trailing, 4)
        }
    }

    private func editor(_ run: ChatRun) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("Message", text: $text, axis: .vertical)
                .font(Typo.small)
                .lineLimit(1...6)
                .padding(.vertical, 8)
                .alignmentBarrier()
            ButtonRow {
                Button("Save") {
                    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !words.isEmpty else { return }
                    saving = true
                    Task {
                        if await store.editQueued(run.id, text: words) { editing = nil }
                        saving = false
                    }
                }
                .buttonStyle(.pill(.primary, compact: true))
                .disabled(saving || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("Cancel") { editing = nil }.buttonStyle(.pill(.ghost, compact: true))
            }
            .padding(.bottom, 8)
        }
        .padding(.trailing, 10)
    }

    /// A waiting message's words without its attachment lines (the server keeps the files).
    static func words(of request: String) -> String {
        request.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.hasPrefix("[Attached file:") }
            .joined(separator: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
