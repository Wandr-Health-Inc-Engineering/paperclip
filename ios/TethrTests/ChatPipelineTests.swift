import Observation
import XCTest
@testable import Tethr

private func turn(_ id: String, _ status: String = "done", text: String? = nil) -> ChatRun {
    ChatRun(id: id, status: status, resultText: text, createdAt: "2026-12-03T10:00:00Z")
}

/// A flag an observation callback can set from any thread.
private final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var raised = false
    var value: Bool { lock.withLock { raised } }
    func set() { lock.withLock { raised = true } }
}

final class ThreadDiffTests: XCTestCase {
    func testNothingChanged() {
        let runs = [turn("a"), turn("b")]
        XCTAssertTrue(ThreadDiff.between(runs, runs).isEmpty)
    }

    func testInsertsRemovalsAndChanges() {
        let diff = ThreadDiff.between([turn("a"), turn("b", "running", text: "Hel")],
                                      [turn("b", "running", text: "Hello"), turn("c")])
        XCTAssertEqual(diff.inserted, ["c"])
        XCTAssertEqual(diff.removed, ["a"])
        XCTAssertEqual(diff.changed, ["b"])
        XCTAssertFalse(diff.reordered)
        XCTAssertTrue(diff.changesList)
    }

    func testOnlyContentChangedLeavesTheListAlone() {
        let diff = ThreadDiff.between([turn("a"), turn("b", "running", text: "Hel")],
                                      [turn("a"), turn("b", "running", text: "Hello")])
        XCTAssertEqual(diff.changed, ["b"])
        XCTAssertFalse(diff.changesList)
    }

    func testReorder() {
        let diff = ThreadDiff.between([turn("a"), turn("b")], [turn("b"), turn("a")])
        XCTAssertTrue(diff.reordered)
        XCTAssertTrue(diff.changed.isEmpty)
    }

    func testARepeatedTurnIsDrawnOnce() {
        let diff = ThreadDiff.between([], [turn("a"), turn("a", "running")])
        XCTAssertEqual(diff.inserted, ["a"])
        XCTAssertEqual(ThreadDiff.unique([turn("a"), turn("a", "running")]).map(\.status), ["done"])
    }
}

final class SpliceTests: XCTestCase {
    private let thread = (1...12).map { turn("r\($0)") }

    func testTheNewestTurnsReplaceTheirOldCopies() throws {
        let tail = [turn("r5"), turn("r6"), turn("r7", "running", text: "more"), turn("r8"), turn("r9"), turn("r10"), turn("r11"), turn("r12")]
        let whole = try XCTUnwrap(ThreadDiff.splice(thread, tail: tail, limit: 8))
        XCTAssertEqual(whole.map(\.id), thread.map(\.id))
        XCTAssertEqual(whole[6].resultText, "more")
    }

    func testNewTurnsAreAddedAndGoneOnesLeave() throws {
        // r11 is gone (a queued message cancelled); r13 and r14 are new.
        let tail = ["r7", "r8", "r9", "r10", "r12", "r13", "r14", "r6"].prefix(7).map { turn($0) } + [turn("r15")]
        let whole = try XCTUnwrap(ThreadDiff.splice(thread, tail: Array(tail), limit: 8))
        XCTAssertEqual(whole.map(\.id), (1...6).map { "r\($0)" } + ["r7", "r8", "r9", "r10", "r12", "r13", "r14", "r15"])
    }

    func testMoreThanTheTailHoldsMeansAWholeLoad() {
        XCTAssertNil(ThreadDiff.splice(thread, tail: (20...27).map { turn("r\($0)") }, limit: 8))
    }

    func testAShortTailIsTheWholeThread() {
        XCTAssertEqual(ThreadDiff.splice(thread, tail: [turn("r11"), turn("r12")], limit: 8)?.map(\.id), ["r11", "r12"])
        XCTAssertEqual(ThreadDiff.splice(thread, tail: [], limit: 8)?.map(\.id), [])
    }
}

final class FreshnessTests: XCTestCase {
    func testAnOlderAnswerAfterANewerOneIsDropped() {
        var f = Freshness()
        let first = f.begin()
        let second = f.begin()
        XCTAssertTrue(f.accept(second))
        XCTAssertFalse(f.accept(first), "the older poll must not overwrite the newer one")
        XCTAssertFalse(f.isCurrent(first))
    }

    func testAnswersInOrderAreAllShown() {
        var f = Freshness()
        let first = f.begin()
        let second = f.begin()
        XCTAssertTrue(f.accept(first))
        XCTAssertTrue(f.isCurrent(second))
        XCTAssertTrue(f.accept(second))
    }

    func testPace() {
        XCTAssertEqual(PollPace.wait(busy: true, failures: 0), .milliseconds(500))
        XCTAssertEqual(PollPace.wait(busy: false, failures: 0), .seconds(8))
        // One lost refresh mid-answer is tried again in a second, not eight.
        XCTAssertEqual(PollPace.wait(busy: true, failures: 1), .seconds(1))
        XCTAssertEqual(PollPace.wait(busy: true, failures: 9), .seconds(8))
        XCTAssertEqual(PollPace.wait(busy: false, failures: 1), .seconds(8))
        XCTAssertEqual(PollPace.wait(busy: false, failures: 9), .seconds(60))
    }
}

@MainActor
final class ChatStoreIdentityTests: XCTestCase {
    private func store() -> ChatStore { ChatStore(backend: DemoBackend(), place: .main) }

    func testATurnKeepsItsObjectAcrossRefreshes() throws {
        let store = store()
        store.apply([turn("a"), turn("b", "running", text: "Hel")])
        let a = try XCTUnwrap(store.model("a"))
        let b = try XCTUnwrap(store.model("b"))
        store.apply([turn("a"), turn("b", "running", text: "Hello"), turn("c", "queued")])
        XCTAssertTrue(store.model("a") === a)
        XCTAssertTrue(store.model("b") === b)
        XCTAssertEqual(b.run.resultText, "Hello")
        XCTAssertEqual(store.models.map(\.id), ["a", "b", "c"])
    }

    /// The point of the pipeline: while an answer streams, only its row is told to redraw.
    func testAStreamingTurnNotifiesOnlyItsOwnRow() throws {
        let store = store()
        store.apply([turn("a"), turn("b", "running", text: "Hel")])
        let a = try XCTUnwrap(store.model("a"))
        let b = try XCTUnwrap(store.model("b"))
        let aChanged = Flag(), bChanged = Flag(), listChanged = Flag()
        withObservationTracking { _ = a.run } onChange: { aChanged.set() }
        withObservationTracking { _ = b.run } onChange: { bChanged.set() }
        withObservationTracking { _ = store.models } onChange: { listChanged.set() }

        store.apply([turn("a"), turn("b", "running", text: "Hello")])

        XCTAssertTrue(bChanged.value)
        XCTAssertFalse(aChanged.value, "a finished turn must not redraw while another streams")
        XCTAssertFalse(listChanged.value, "the list itself didn't change")
    }

    func testTheSameCopyChangesNothing() throws {
        let store = store()
        store.apply([turn("a"), turn("b")])
        let b = try XCTUnwrap(store.model("b"))
        let touched = Flag()
        withObservationTracking { _ = store.models; _ = b.run } onChange: { touched.set() }
        store.apply([turn("a"), turn("b")])
        XCTAssertFalse(touched.value)
    }

    func testANewTurnChangesTheList() {
        let store = store()
        store.apply([turn("a")])
        let listChanged = Flag()
        withObservationTracking { _ = store.models } onChange: { listChanged.set() }
        store.apply([turn("a"), turn("b", "queued")])
        XCTAssertTrue(listChanged.value)
    }

    /// What the chat and the message box read is set only when it changes: more answer text in the
    /// running turn tells the end-follower and nothing else.
    func testGrowingTextChangesOnlyTheScrollKey() throws {
        let store = store()
        store.apply([turn("a"), turn("b", "running", text: "Hel"), turn("c", "queued")])
        XCTAssertTrue(store.isBusy)
        XCTAssertEqual(store.workingId, "b")
        let derived = Flag(), key = Flag()
        withObservationTracking {
            _ = store.isBusy; _ = store.workingId; _ = store.queued; _ = store.visibleModels
        } onChange: { derived.set() }
        withObservationTracking { _ = store.scrollKey } onChange: { key.set() }

        store.apply([turn("a"), turn("b", "running", text: "Hello there"), turn("c", "queued")])

        XCTAssertFalse(derived.value, "a growing answer must not redraw the transcript or the message box")
        XCTAssertTrue(key.value)
    }

    func testTheWorkingTurnAndTheQueueFollowTheServer() {
        let store = store()
        store.apply([turn("a"), turn("b", "running", text: "Hel"), turn("c", "queued")])
        XCTAssertEqual(store.queued.map(\.id), ["c"])
        store.apply([turn("a"), turn("b"), turn("c", "running", text: "")])
        XCTAssertEqual(store.workingId, "c")
        XCTAssertTrue(store.queued.isEmpty)
        store.apply([turn("a"), turn("b"), turn("c")])
        XCTAssertFalse(store.isBusy)
        XCTAssertNil(store.workingId)
    }

    func testYourMessageShowsAtOnceAndTheServersCopyTakesOverTheSameRow() async throws {
        let store = store()
        await store.load()
        store.draft = "Draft the spring brief"
        var seenAtOnce: RunModel?
        await store.send { id in
            // Before the server has answered: the bubble is there and the box is free.
            seenAtOnce = store.model(id)
            XCTAssertEqual(store.draft, "")
            XCTAssertTrue(store.isBusy, "the working state shows at once too")
        }
        let row = try XCTUnwrap(seenAtOnce)
        XCTAssertFalse(row.isLocal, "the server's copy took over")
        XCTAssertTrue(store.models.contains { $0 === row }, "in the same row")
        await store.load()
        XCTAssertEqual(store.models.filter { $0.run.requestText == "Draft the spring brief" }.count, 1, "shown once")
        XCTAssertTrue(store.models.contains { $0 === row })
    }

    func testAFailedSendPutsTheWordsBackAndTakesTheBubbleAway() async {
        let backend = DemoBackend()
        let store = ChatStore(backend: backend, place: .main)
        await store.load()
        let before = store.models.count
        await backend.failSends(true)
        store.draft = "This one won't go"
        await store.send()
        XCTAssertEqual(store.draft, "This one won't go")
        XCTAssertEqual(store.models.count, before)
        XCTAssertNotNil(store.actionError)
    }

    func testARefreshBeforeTheServerAnswersKeepsYourBubbleAndMatchesItsCopy() {
        let store = store()
        store.apply([turn("a")])
        let local = ChatRun(id: RunModel.localPrefix + "x", requestText: "hello", status: "queued", createdAt: "2026-12-03T10:01:00Z")
        XCTAssertNil(ChatStore.match(local, in: [turn("a")], taken: ["a"]))
        let server = ChatRun(id: "s1", requestText: "hello", status: "queued", createdAt: "2026-12-03T10:01:00Z")
        XCTAssertEqual(ChatStore.match(local, in: [turn("a"), server], taken: ["a"])?.id, "s1")
        XCTAssertNil(ChatStore.match(local, in: [turn("a"), server], taken: ["a", "s1"]), "a row already shows it")
    }

    func testLoadingTheDemoFillsTheThread() async {
        let store = store()
        await store.load()
        XCTAssertTrue(store.loaded)
        XCTAssertFalse(store.models.isEmpty)
        XCTAssertEqual(Set(store.models.map(\.id)).count, store.models.count)
    }
}
