#if DEBUG
import SwiftUI
import UIKit

/// Every motion token, transition, component, loop and haptic on one screen, for review gates.
/// Launch with `-gallery` (debug builds only). The speed control slows SwiftUI motion and the Core
/// Animation loops together; "Calm" and "Solid" preview Reduce Motion and Reduce Transparency.
struct MotionGallery: View {
    @State private var speed = 1.0
    @State private var calm = LaunchFlags.calm
    @State private var solid = LaunchFlags.solid

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    controls
                    TokensSection()
                    TransitionsSection()
                    ComponentsSection()
                    LoopsSection()
                    HapticsSection()
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 40)
            }
            .tethrGround()
            .navigationTitle("Motion")
        }
        .environment(\.motionMode, calm ? .calm : .full)
        .environment(\.surfaceMode, solid ? .solid : .glass)
        .onChange(of: speed) { _, s in setSpeed(s) }
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Speed", selection: $speed) {
                Text("1x").tag(1.0)
                Text("0.5x").tag(0.5)
                Text("0.25x").tag(0.25)
            }
            .pickerStyle(.segmented)
            Toggle("Calm (Reduce Motion)", isOn: $calm).font(Typo.body)
            Toggle("Solid (Reduce Transparency)", isOn: $solid).font(Typo.body)
        }
        .tint(Ink.text)
        .padding(14)
        .frost()
    }

    private func setSpeed(_ s: Double) {
        Motion.debugSpeed = s
        for scene in UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }) {
            for window in scene.windows { window.layer.speed = Float(s) }
        }
    }
}

private struct GallerySection<Content: View>: View {
    var title: String
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHead(title: title)
            content()
        }
    }
}

private struct Row<Content: View>: View {
    var name: String
    var detail: String
    @ViewBuilder var content: () -> Content

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(Typo.bodyMedium).foregroundStyle(Ink.text)
                Text(detail).font(Typo.mono).foregroundStyle(Ink.text3)
            }
            Spacer(minLength: 8)
            content()
        }
        .padding(12)
        .frost()
    }
}

// MARK: - Tokens

private struct TokensSection: View {
    var body: some View {
        GallerySection(title: "Tokens") {
            ForEach(Motion.all, id: \.name) { token in
                TokenRow(token: token)
            }
        }
    }
}

private struct TokenRow: View {
    var token: MotionToken
    @State private var right = false
    @Environment(\.motionMode) private var mode

    private var words: String {
        switch token.full {
        case let .spring(r, d): "spring \(r) / \(d)"
        case let .easeOut(t): "ease out \(t) s"
        case let .easeIn(t): "ease in \(t) s"
        case let .easeInOut(t): "ease in-out \(t) s"
        case let .linear(t): "linear \(t) s"
        }
    }

    var body: some View {
        Button {
            withMotion(token, mode) { right.toggle() }
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(token.name).font(Typo.bodyMedium).foregroundStyle(Ink.text)
                    Spacer()
                    Text(words).font(Typo.mono).foregroundStyle(Ink.text3)
                }
                GeometryReader { g in
                    Circle().fill(Ink.text).frame(width: 14, height: 14)
                        .offset(x: right ? g.size.width - 14 : 0)
                }
                .frame(height: 14)
            }
            .padding(12)
            .frost()
        }
        .buttonStyle(.pressable(.tap))
    }
}

// MARK: - Transitions

private struct TransitionsSection: View {
    @State private var rise = true
    @State private var riseBlur = true
    @State private var fold = true
    @State private var swapped = false
    @State private var panel = false
    @Environment(\.motionMode) private var mode

    var body: some View {
        GallerySection(title: "Transitions") {
            toggleRow("rise", "12 pt, from 0.98", $rise) { if rise { sample("Rises in").transition(.rise) } }
            toggleRow("riseBlur", "cards, from a blur", $riseBlur) { if riseBlur { sample("A card arrives").glass().transition(.riseBlur) } }
            toggleRow("fold", "closes toward its top", $fold) { if fold { sample("Folds away").transition(.fold) } }
            toggleRow("swap", "in place, through a blur", $swapped) {
                sample(swapped ? "Writing" : "Thinking").id(swapped).transition(.swap)
            }
            toggleRow("edgePanel", "from the leading edge", $panel) {
                if panel { sample("A panel").transition(.edgePanel()) }
            }
        }
    }

    private func sample(_ words: String) -> some View {
        Text(words).font(Typo.body).foregroundStyle(Ink.text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .frost()
    }

    private func toggleRow<C: View>(_ name: String, _ detail: String, _ flag: Binding<Bool>, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withMotion(Motion.move, mode) { flag.wrappedValue.toggle() }
            } label: {
                HStack {
                    Text(name).font(Typo.bodyMedium).foregroundStyle(Ink.text)
                    Spacer()
                    Text(detail).font(Typo.mono).foregroundStyle(Ink.text3)
                }
            }
            .buttonStyle(.pressable(.tap))
            content()
        }
        .clipped()
    }
}

// MARK: - Components

private struct Note: Identifiable, Equatable {
    let id: Int
    let words: String
    let tone: Tone
}

private struct ComponentsSection: View {
    @State private var phase: MorphButton.Phase = .idle
    @State private var done = false
    @State private var steps = 1
    @State private var count = 3
    @State private var shown = true
    @State private var note: Note?
    @State private var rows = ["Ad copy needs Meta Ads", "Weekly plan is ready", "Budget question"]
    @State private var sweeping: String?
    @State private var dismissed: String?
    @Environment(\.motionMode) private var mode

    var body: some View {
        GallerySection(title: "Components") {
            Row(name: "Pressable", detail: "0.97 on press") {
                Button("Press") { Haptic.tap.play() }.buttonStyle(.pill(.glass, compact: true))
            }
            Row(name: "MorphButton", detail: "label, working, check") {
                MorphButton(title: "Approve", phase: phase) {
                    Haptic.commit.play()
                    phase = .working
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(1.2 / Motion.debugSpeed))
                        phase = .done
                        try? await Task.sleep(for: .seconds(1.6 / Motion.debugSpeed))
                        phase = .idle
                    }
                }
            }
            Row(name: "CheckDraw", detail: "ring, tick, one bounce") {
                Button { done.toggle() } label: {
                    // A faint well shows where to tap while the check is undone.
                    CheckDraw(done: done, size: 24).background(Circle().fill(Ink.inset))
                }
                .buttonStyle(.pressable(.tick))
            }
            Row(name: "ProgressRing", detail: "\(steps) of 4") {
                Button { steps = steps >= 4 ? 0 : steps + 1 } label: { ProgressRing(progress: Double(steps) / 4, size: 24) }
                    .buttonStyle(.pressable(.tick))
            }
            Row(name: "RollingNumber", detail: "digits roll") {
                HStack(spacing: 10) {
                    Button("-") { count -= 1 }.buttonStyle(.pill(.ghost, compact: true))
                    RollingNumber(count).figureFont(.tile).foregroundStyle(Ink.text)
                    Button("+") { count += 1 }.buttonStyle(.pill(.ghost, compact: true))
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Button("Replay arrival") { shown = false; Task { @MainActor in shown = true } }
                    .buttonStyle(.pill(.glass, compact: true))
                ForEach(0..<8, id: \.self) { i in
                    Text("Item \(i + 1)").font(Typo.body).foregroundStyle(Ink.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10).frost(radius: 12)
                        .staggered(i, shown: shown)
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text("A connection").font(Typo.bodyMedium).foregroundStyle(Ink.text)
                BannerSlot(item: note) { n in
                    HStack(alignment: .top, spacing: 8) {
                        StatusDot(tone: n.tone).padding(.top, 5)
                        Text(n.words).font(Typo.small).foregroundStyle(Ink.text2)
                    }
                    .padding(10)
                    .inset()
                }
                Button("Next state") {
                    withMotion(Motion.move, mode) {
                        switch note?.id {
                        case nil: note = Note(id: 1, words: "This account is already connected to another workspace.", tone: .warn)
                        case 1: note = Note(id: 2, words: "Sign-in expired. Sign in again to keep it working.", tone: .bad)
                        default: note = nil
                        }
                    }
                }
                .buttonStyle(.pill(.ghost, compact: true))
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frost()
            VStack(spacing: 8) {
                if let dismissed {
                    UndoRow(text: "Dismissed \(dismissed)") {
                        withMotion(Motion.move, mode) { rows.insert(dismissed, at: 0); self.dismissed = nil }
                    } expire: {
                        withMotion(Motion.move, mode) { self.dismissed = nil }
                    }
                    .transition(.rise(.small))
                }
                ForEach(rows, id: \.self) { row in
                    HStack {
                        Text(row).font(Typo.body).foregroundStyle(Ink.text)
                        Spacer()
                        Button("Not now") { sweeping = row }.buttonStyle(.pill(.ghost, compact: true))
                    }
                    .padding(.leading, 12)
                    .frost()
                    .sweepAway(sweeping == row) {
                        withMotion(Motion.move, mode) {
                            rows.removeAll { $0 == row }
                            dismissed = row
                            sweeping = nil
                        }
                    }
                    .transition(.fold)
                }
                if rows.isEmpty {
                    Button("Bring them back") { withMotion(Motion.move, mode) { rows = ["Ad copy needs Meta Ads", "Weekly plan is ready", "Budget question"] } }
                        .buttonStyle(.pill(.glass, compact: true))
                }
            }
            ScrollView {
                VStack(spacing: 6) {
                    ForEach(0..<20, id: \.self) { i in
                        Text("Row \(i + 1) under the edge fade").font(Typo.small).foregroundStyle(Ink.text2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(.vertical, 10)
            }
            .frame(height: 140)
            .edgeFade(top: 18, bottom: 18)
        }
    }
}

// MARK: - Loops

private struct LoopsSection: View {
    var body: some View {
        GallerySection(title: "Loops (Core Animation)") {
            Row(name: "Nebula", detail: "turning, and still") {
                HStack(spacing: 16) {
                    Nebula(size: 64, animating: true)
                    Nebula(size: 64, animating: false)
                }
            }
            Row(name: "Orbit", detail: "one turn, \(Motion.orbitPeriod) s") { Orbit(size: 24) }
            ForEach(Activity.allCases, id: \.self) { a in
                Row(name: a.words, detail: "ActivityGlyph .\(a.rawValue)") { ActivityGlyph(activity: a, size: 24) }
            }
            Row(name: "Status dots", detail: "live pulses in step") {
                HStack(spacing: 14) {
                    ForEach([Tone.ok, .warn, .changes, .bad, .live, .live, .idle, .paused], id: \.self) { StatusDot(tone: $0) }
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("Placeholder").font(Typo.bodyMedium).foregroundStyle(Ink.text)
                Placeholder()
            }
            .padding(12)
            .frost()
        }
    }
}

extension Tone: Hashable {}

// MARK: - Haptics

private struct HapticsSection: View {
    var body: some View {
        GallerySection(title: "Haptics") {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 8)], spacing: 8) {
                ForEach(Haptic.allCases, id: \.self) { h in
                    Button(h.rawValue) { h.play() }.buttonStyle(.pill(.glass, compact: true))
                }
            }
        }
    }
}
#endif
