import SwiftUI
import XCTest
@testable import Tethr

/// The design system's pieces, drawn in Day and Night at the default size and at accessibility
/// size 3, plus the surfaces in their solid (Reduce Transparency) and more-contrast versions.
/// Screens get their own snapshots as Phases 1 and 2 rebuild them.
@MainActor
final class ComponentSnapshotTests: XCTestCase {
    /// Text styles, titles and figures.
    private var typeSheet: some View {
        VStack(alignment: .leading, spacing: 10) {
            PageTitle(title: "Needs you", subtitle: "Two approvals and a question")
            Text("Sheet title").displayFont(.sheet).foregroundStyle(Ink.text)
            SectionHead(title: "This week", trailing: "3")
            KindLine(tone: .warn, text: "Needs your approval", trailing: "@paid-search")
            Text("Approve the spring push").font(Typo.title).foregroundStyle(Ink.text)
            Text("Paid search moved budget into the travel clinic campaign and wants a second look.")
                .font(Typo.body).foregroundStyle(Ink.text2)
            Text("Updated 3 minutes ago").font(Typo.small).foregroundStyle(Ink.text3)
            Text("WD-12 · @paid-search").font(Typo.mono).foregroundStyle(Ink.text3)
            HStack(alignment: .firstTextBaseline, spacing: 16) {
                Text("1,284").figureFont(.metric).foregroundStyle(Ink.text)
                Text("38%").figureFont(.tile).foregroundStyle(Ink.text)
            }
        }
        .padding(20)
    }

    /// The surfaces with text on each: a card (with a well inside), rows in a card, floating chrome.
    private var surfaceSheet: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                Text("Card: an approval").font(Typo.title).foregroundStyle(Ink.text)
                Text("A well inside it").font(Typo.small).foregroundStyle(Ink.text2)
                    .padding(12).frame(maxWidth: .infinity, alignment: .leading).inset(radius: Radius.inner)
            }
            .padding(Page.cardPadding).frame(maxWidth: .infinity, alignment: .leading).card()
            VStack(spacing: 0) {
                MoreRow(icon: "folder", title: "Drive", detail: "The shared folder")
                Hairline(inset: 66)
                MoreRow(icon: "brain", title: "Memory", detail: nil)
            }
            .card()
            HStack(spacing: 10) {
                Text("Floating: the composer").font(Typo.body).foregroundStyle(Ink.text3)
                    .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .floating(in: RoundedRectangle(cornerRadius: 26, style: .continuous))
                Image(systemName: "bell").font(Glyph.font(.p16)).foregroundStyle(Ink.text)
                    .frame(width: 40, height: 40).floating(in: Circle())
            }
        }
        .padding(20)
    }

    /// Buttons, status dots and the drawn marks.
    private var controlSheet: some View {
        VStack(alignment: .leading, spacing: 16) {
            // In the app's own row, which stacks the buttons when they don't fit side by side (at
            // large text), so a word never breaks across lines.
            ButtonRow {
                Button("Approve") {}.buttonStyle(PillStyle(kind: .primary))
                Button("Comment") {}.buttonStyle(PillStyle(kind: .glass))
                Button("Not now") {}.buttonStyle(PillStyle(kind: .ghost))
            }
            ButtonRow {
                MorphButton(title: "Connect", phase: .idle) {}
                MorphButton(title: "Connect", phase: .done) {}
                Button("Disabled") {}.buttonStyle(PillStyle(kind: .primary)).disabled(true)
            }
            ChoiceBar(options: [(value: 0, label: "Auto"), (value: 1, label: "Day"), (value: 2, label: "Night")], selection: .constant(1))
            Meter(progress: 0.4)
            HStack(spacing: 14) {
                ForEach(Array([Tone.ok, .warn, .changes, .bad, .live, .idle, .paused].enumerated()), id: \.offset) { _, tone in
                    StatusDot(tone: tone)
                }
            }
            HStack(spacing: 18) {
                CheckDraw(done: true)
                CheckDraw(done: false)
                ProgressRing(progress: 0.5)
                ProgressRing(progress: 1)
                RollingNumber(3)
                    .font(Typo.badge)
                    .foregroundStyle(Ink.onPrimary)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Capsule().fill(Ink.primary))
            }
        }
        .padding(20)
    }

    func testTypeScale() {
        Snapshot.assert(typeSheet, named: "type")
    }

    func testSurfaces() {
        Snapshot.assert(surfaceSheet, named: "surfaces", looks: Snapshot.Look.standard + [
            .init(dark: false, size: .large, surface: .solid), .init(dark: true, size: .large, surface: .solid),
            .init(dark: false, size: .large, highContrast: true), .init(dark: true, size: .large, highContrast: true),
        ])
    }

    func testControls() {
        Snapshot.assert(controlSheet, named: "controls")
    }

    /// The tab dock: the chosen tab grown into a pill with its name, a count on Needs you.
    func testDock() {
        Snapshot.assert(Dock(tab: .constant(.needsYou), needsYou: 3).padding(20), named: "dock", looks: [.day, .night, .dayAX3])
        Snapshot.assert(Dock(tab: .constant(.team), needsYou: 12).padding(20), named: "dock-team", looks: [.day, .night])
    }
}
