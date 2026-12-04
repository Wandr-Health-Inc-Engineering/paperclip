import XCTest
@testable import Tethr

/// The reveal's pace, where a live answer stops (its last whole word) and how open Markdown is
/// closed, after the web chat (`paperclip/ui/src/lib/tethr-stream.test.ts`).
final class StreamLagTests: XCTestCase {
    func testTheRevealTrailsSlowBurstsByMoreThanTheirGap() {
        XCTAssertEqual(StreamPacer.lag(forGap: 0.5), StreamPacer.streamLag, "a fast stream keeps the web's pace")
        XCTAssertGreaterThan(StreamPacer.lag(forGap: 1.5), 1.5, "still moving when the next burst lands")
        XCTAssertEqual(StreamPacer.lag(forGap: 10), StreamPacer.maxLag, "never far behind")
        // A slow burst of 120 characters takes about as long as the gap, not 0.7 s.
        XCTAssertGreaterThan(StreamPacer.duration(backlog: 120, live: true, lag: StreamPacer.lag(forGap: 1.5)), 1.5)
        XCTAssertEqual(StreamPacer.duration(backlog: 120, live: false, lag: 2), 120 / StreamPacer.targetRate(backlog: 120, live: false))
    }

    func testOneLongPauseDoesntSlowTheRest() {
        var gap = StreamPacer.streamLag
        gap = StreamPacer.smoothedGap(previous: gap, latest: 30)
        XCTAssertLessThanOrEqual(gap, 0.6 * StreamPacer.streamLag + 0.4 * 4 + 0.0001)
        for _ in 0..<6 { gap = StreamPacer.smoothedGap(previous: gap, latest: 0.5) }
        XCTAssertLessThan(StreamPacer.lag(forGap: gap), 0.85)
    }
}

final class StreamPacerTests: XCTestCase {
    func testTrailsTheStreamWithAFloor() {
        XCTAssertEqual(StreamPacer.targetRate(backlog: 0, live: true), StreamPacer.minCharsPerSecond)
        XCTAssertEqual(StreamPacer.targetRate(backlog: 700, live: true), 700 / StreamPacer.streamLag, accuracy: 0.001)
        XCTAssertGreaterThan(StreamPacer.targetRate(backlog: 700, live: false), StreamPacer.targetRate(backlog: 700, live: true))
    }

    func testDurationFollowsThePace() {
        XCTAssertEqual(StreamPacer.duration(backlog: 0, live: true), 0)
        // A short backlog takes the floor's pace; a long one finishes in the lag.
        XCTAssertEqual(StreamPacer.duration(backlog: 20, live: true), 0.5, accuracy: 0.001)
        XCTAssertEqual(StreamPacer.duration(backlog: 700, live: true), StreamPacer.streamLag, accuracy: 0.001)
        XCTAssertEqual(StreamPacer.duration(backlog: 700, live: false), StreamPacer.finishLag, accuracy: 0.001)
    }

    func testClosesOpenMarkdown() {
        XCTAssertEqual(StreamPacer.closeOpenMarkdown("```js\nconst a"), "```js\nconst a\n```")
        XCTAssertEqual(StreamPacer.closeOpenMarkdown("run `npm"), "run `npm`")
        XCTAssertEqual(StreamPacer.closeOpenMarkdown("**Bold"), "**Bold**")
        XCTAssertEqual(StreamPacer.closeOpenMarkdown("one **x**\n\nnew **bo"), "one **x**\n\nnew **bo**")
    }

    func testLeavesBalancedMarkdownAlone() {
        XCTAssertEqual(StreamPacer.closeOpenMarkdown("**Bold** text and `code`"), "**Bold** text and `code`")
        XCTAssertEqual(StreamPacer.closeOpenMarkdown("```\nx\n```\nafter"), "```\nx\n```\nafter")
    }

    func testLastWordBoundary() {
        XCTAssertEqual(StreamPacer.lastWordBoundary(Array("one two thr")), 7)
        XCTAssertEqual(StreamPacer.lastWordBoundary(Array("alone")), 0)
        XCTAssertEqual(StreamPacer.lastWordBoundary(Array("one\ntwo")), 3)
    }

    /// Only ``` fences count: a ~~~ line is plain text here, as it is to the parser that draws it.
    func testOnlyBacktickFencesAreClosed() {
        XCTAssertEqual(StreamPacer.closeOpenMarkdown("~~~\nnot a fence"), "~~~\nnot a fence")
    }
}

final class MarkdownLayoutTests: XCTestCase {
    /// Parsing an answer as it grows gives the same blocks as parsing it whole (the finished part
    /// comes from the cache).
    func testGrowingParseEqualsFullParse() {
        let answer = """
        ## Plan

        Put this week into **search**.

        - one
        - two

        | Option | Cost |
        |---|---|
        | A | $1 |

        ```
        code here
        ```

        The end.
        """
        var grown = ""
        for character in answer {
            grown.append(character)
            XCTAssertEqual(MarkdownParser.cachedBlocks(grown), MarkdownParser.blocks(grown), "at \(grown.count) characters")
        }
    }

    func testPiecesLineUpWithThePlainText() {
        let layout = MarkdownLayout.of("# Title\n\nHello **there** friend.\n\n- a\n- bee")
        var pieces: [MarkdownLayout.Piece] = []
        for block in layout.blocks {
            switch block {
            case let .heading(_, p), let .paragraph(p), let .quote(p), let .code(_, p): pieces.append(p)
            case let .bullets(items), let .numbered(items): items.forEach { pieces.append($0.marker); pieces.append($0.item) }
            case let .table(header, rows): pieces += header + rows.flatMap { $0 }
            case .rule: break
            }
        }
        XCTAssertEqual(pieces.map { String($0.text.characters) }, ["Title", "Hello there friend.", "•", "a", "•", "bee"])
        for p in pieces {
            XCTAssertEqual(String(layout.plain[p.start..<(p.start + p.length)]), String(p.text.characters))
        }
        XCTAssertEqual(layout.total, layout.plain.count)
    }

    func testRevealNeverMovesBackWhileTheAnswerGrows() {
        // Where a live answer may be revealed to never shrinks as more text arrives.
        var last = 0
        var text = ""
        for word in "Put this week into search: it brings most new customers".split(separator: " ") {
            text += (text.isEmpty ? "" : " ") + word
            let limit = StreamPacer.lastWordBoundary(MarkdownLayout.of(StreamPacer.closeOpenMarkdown(text)).plain)
            XCTAssertGreaterThanOrEqual(limit, last)
            last = limit
        }
    }
}

@MainActor
final class DecisionStoreTests: XCTestCase {
    private var played: [Haptic] = []

    override func setUp() async throws {
        played = []
        HapticPlayer.shared.recorder = { [weak self] in self?.played.append($0) }
    }

    override func tearDown() async throws {
        HapticPlayer.shared.recorder = nil
    }

    func testOneDecisionOneHaptic() async {
        let store = DecisionStore()
        var sent = 0
        let ok = await store.decide("o1", haptic: .commit, words: "Approved") { sent += 1 }
        XCTAssertTrue(ok)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(store.decided("o1"), "Approved")
        XCTAssertEqual(played, [.commit])
    }

    func testASecondTapMakesNoSecondDecision() async {
        let store = DecisionStore()
        var sent = 0
        await store.decide("o1", haptic: .commit, words: "Approved") { sent += 1 }
        let again = await store.decide("o1", haptic: .commit, words: "Approved") { sent += 1 }
        XCTAssertFalse(again)
        XCTAssertEqual(sent, 1)
        XCTAssertEqual(played, [.commit])
    }

    func testAFailurePutsTheCardBackWithItsReason() async {
        let store = DecisionStore()
        let ok = await store.decide("o1", haptic: .commit, words: "Approved") { throw TethrError.http(status: 409, message: "Already decided.") }
        XCTAssertFalse(ok)
        XCTAssertNil(store.decided("o1"))
        XCTAssertFalse(store.isSettling("o1"))
        XCTAssertNotNil(store.failure("o1"))
        XCTAssertEqual(played, [.commit, .failure])
        // It can be tried again.
        let retry = await store.decide("o1", haptic: .commit, words: "Approved") {}
        XCTAssertTrue(retry)
        XCTAssertNil(store.failure("o1"))
    }

    func testTicksShowAtOnceAndRollBackOnFailure() async {
        let store = DecisionStore()
        let key = DecisionStore.stepKey("c1", "s1")
        await store.tick(checklist: "c1", step: "s1", done: true, finishes: false) {}
        XCTAssertEqual(store.tick(for: key), true)
        store.settleTick(key, server: true, changed: true)
        XCTAssertNil(store.tick(for: key))

        let ok = await store.tick(checklist: "c1", step: "s1", done: false, finishes: false) { throw TethrError.notConnected }
        XCTAssertFalse(ok)
        XCTAssertNil(store.tick(for: key))
        XCTAssertNotNil(store.failure("c1"))
        XCTAssertEqual(played, [.tick, .tick, .failure])
    }

    func testTheFinishingTickIsASuccess() async {
        let store = DecisionStore()
        await store.tick(checklist: "c1", step: "s2", done: true, finishes: true) {}
        XCTAssertEqual(played, [.success])
    }

    // MARK: The server's word wins

    /// While the server still shows the card as it was when decided, the local line stands; a status
    /// that agrees keeps it.
    func testTheLocalLineStandsWhileTheServerLagsOrAgrees() async {
        let store = DecisionStore()
        await store.decide("o1", from: "gated", agrees: ["approved", "published"], haptic: .commit, words: "Approved") {}
        XCTAssertFalse(store.serverSpoke("o1", status: "gated"))
        XCTAssertEqual(store.decided("o1"), "Approved")
        XCTAssertFalse(store.serverSpoke("o1", status: "approved"))
        XCTAssertEqual(store.decided("o1"), "Approved")
        XCTAssertFalse(store.serverSpoke("o1", status: "published"))
        XCTAssertEqual(store.decided("o1"), "Approved")
    }

    /// A 200 that came back rejected (the action couldn't be applied) clears the local "Approved".
    func testAServerThatDisagreesWins() async {
        let store = DecisionStore()
        await store.decide("o1", from: "gated", agrees: ["approved", "published"], haptic: .commit, words: "Approved") {}
        XCTAssertTrue(store.serverSpoke("o1", status: "rejected"))
        XCTAssertNil(store.decided("o1"))
        XCTAssertFalse(store.isSettling("o1"))
    }

    /// Approved, then reopened for an admin: once the server has moved, going back to "gated" is news,
    /// not lag, and the card waits again.
    func testACardReopenedAfterItMovedWaitsAgain() async {
        let store = DecisionStore()
        await store.decide("o1", from: "gated", agrees: ["approved", "published"], haptic: .commit, words: "Approved") {}
        XCTAssertFalse(store.serverSpoke("o1", status: "approved"))
        XCTAssertTrue(store.serverSpoke("o1", status: "gated"))
        XCTAssertNil(store.decided("o1"))
        // And it can be decided again.
        let again = await store.decide("o1", from: "gated", agrees: ["approved"], haptic: .commit, words: "Approved") {}
        XCTAssertTrue(again)
    }

    /// A decision with no recorded status (nothing to compare) is never cleared by the server.
    func testADecisionWithNoStartingStatusStays() async {
        let store = DecisionStore()
        await store.decide("q1", haptic: .select, words: "You answered: Yes") {}
        XCTAssertFalse(store.serverSpoke("q1", status: "open"))
        XCTAssertEqual(store.decided("q1"), "You answered: Yes")
    }

    /// Connecting to another server forgets every decision and tick made on the last one.
    func testResetForgetsEverything() async {
        let store = DecisionStore()
        await store.decide("o1", haptic: .commit, words: "Approved") {}
        await store.tick(checklist: "c1", step: "s1", done: true, finishes: false) {}
        await store.decide("o2", haptic: .commit, words: "Approved") { throw TethrError.notConnected }
        store.reset()
        XCTAssertNil(store.phase("o1"))
        XCTAssertNil(store.phase("o2"))
        XCTAssertNil(store.tick(for: DecisionStore.stepKey("c1", "s1")))
    }

    // MARK: Taps while a request is on its way

    /// A second tap while the first decision is still sending is ignored, and plays nothing.
    func testATapWhileSendingIsIgnored() async {
        let store = DecisionStore()
        let gate = Gate()
        let sent = Counter()
        let first = Task { await store.decide("o1", haptic: .commit, words: "Approved") { sent.n += 1; await gate.wait() } }
        while !store.isSending("o1") { await Task.yield() }
        let second = await store.decide("o1", haptic: .commit, words: "Rejected") { sent.n += 1 }
        XCTAssertFalse(second)
        await gate.open()
        let ok = await first.value
        XCTAssertTrue(ok)
        XCTAssertEqual(sent.n, 1)
        XCTAssertEqual(store.decided("o1"), "Approved")
        XCTAssertEqual(played, [.commit])
    }

    /// A second tap on a step whose tick is still on its way is ignored; the checklist reports the tick
    /// as in flight until it lands, and the server's value doesn't clear it meanwhile.
    func testATickWhileItsLastIsSendingIsIgnored() async {
        let store = DecisionStore()
        let gate = Gate()
        let key = DecisionStore.stepKey("c1", "s1")
        let first = Task { await store.tick(checklist: "c1", step: "s1", done: true, finishes: false) { await gate.wait() } }
        while !store.ticksInFlight("c1") { await Task.yield() }
        let second = await store.tick(checklist: "c1", step: "s1", done: false, finishes: false) {}
        XCTAssertFalse(second)
        store.settleTick(key, server: false, changed: true)
        XCTAssertEqual(store.tick(for: key), true)
        await gate.open()
        _ = await first.value
        XCTAssertFalse(store.ticksInFlight("c1"))
        XCTAssertEqual(played, [.tick])
        // Settled once the server agrees.
        store.settleTick(key, server: true, changed: false)
        XCTAssertNil(store.tick(for: key))
    }

    /// The server's old value, unchanged, doesn't undo a tick it hasn't heard of yet.
    func testAnUnchangedServerValueKeepsTheTick() async {
        let store = DecisionStore()
        let key = DecisionStore.stepKey("c1", "s1")
        await store.tick(checklist: "c1", step: "s1", done: true, finishes: false) {}
        store.settleTick(key, server: false, changed: false)
        XCTAssertEqual(store.tick(for: key), true)
        store.settleTick(key, server: false, changed: true)
        XCTAssertNil(store.tick(for: key))
    }
}

@MainActor
private final class Counter { var n = 0 }

/// Holds a request open until the test lets it finish.
private actor Gate {
    private var opened = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if opened { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func open() {
        opened = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}

final class ResolvingTests: XCTestCase {
    private struct Item: Identifiable, Equatable { var id: String }

    func testKeepsALeavingItemWhereItWas() {
        let old = [Item(id: "a"), Item(id: "b"), Item(id: "c")]
        let new = [Item(id: "a"), Item(id: "c")]
        XCTAssertEqual(Resolving.merge(old: old, new: new, keep: ["b"]).map(\.id), ["a", "b", "c"])
    }

    func testDropsWhatIsNotLeavingHere() {
        let old = [Item(id: "a"), Item(id: "b")]
        XCTAssertEqual(Resolving.merge(old: old, new: [Item(id: "a")], keep: []).map(\.id), ["a"])
    }

    func testNewItemsArriveAndNothingDoubles() {
        let old = [Item(id: "a"), Item(id: "b")]
        let new = [Item(id: "b"), Item(id: "d")]
        XCTAssertEqual(Resolving.merge(old: old, new: new, keep: ["a", "b"]).map(\.id), ["a", "b", "d"])
    }
}
