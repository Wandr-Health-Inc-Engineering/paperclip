import XCTest

/// The phase 1 flows, driven like a person would (demo backend): send and watch it work, cards after
/// the words, one decision per card, a checklist ticked to done, a report dismissed and brought back.
final class MotionFlowTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-demo", "-draft", "Send a note to Sam about the spring push"]
        app.launch()
    }

    private func waitFor(_ element: XCUIElement, _ seconds: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: seconds), "missing: \(element)", file: file, line: line)
    }

    private func text(containing words: String) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// Any element whose label holds `words` (a decided line reads as one combined element).
    private func any(containing words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func button(containing words: String) -> XCUIElement {
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// Sending: the message box says what tethr is doing and Send becomes Stop; the answer arrives,
    /// and only then its card.
    func testSendWorksInTheBoxAndCardsComeAfterTheWords() {
        let send = app.buttons["composer.send"]
        waitFor(send)
        send.tap()
        waitFor(app.descendants(matching: .any)["composer.working"].firstMatch, 5)
        XCTAssertTrue(app.buttons["composer.stop"].waitForExistence(timeout: 5), "Stop sits where Send was")

        let approve = app.buttons["Approve"].firstMatch
        waitFor(approve, 25)
        XCTAssertTrue(text(containing: "staged it below as a card").exists, "the card came before the words")
        XCTAssertTrue(app.buttons["composer.send"].waitForExistence(timeout: 5), "Stop goes back to Send when the turn ends")

        // Approve folds the card into its one line; the button is gone, so a second tap can't send twice.
        approve.tap()
        waitFor(any(containing: "Approved, running now"), 10)
        XCTAssertFalse(app.buttons["Approve"].exists)
    }

    /// Needs you: answering a question folds it to its line and it leaves; the count rolls down.
    func testNeedsYouAnswersResolveThemselves() {
        waitFor(app.buttons["dock.needs"])
        app.buttons["dock.needs"].tap()
        waitFor(text(containing: "Which monthly budget"))
        let option = button(containing: "$3,000")
        waitFor(option)
        option.tap()
        // It folds into "You answered: …", draws its check, and leaves; the count rolls down.
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: text(containing: "Which monthly budget"))
        waitForExpectations(timeout: 10)
        waitFor(any(containing: "2 things waiting"), 10)
    }

    /// A checklist ticked to the end folds into "Done" and leaves Needs you.
    func testChecklistTicksToDone() {
        waitFor(app.buttons["dock.needs"])
        app.buttons["dock.needs"].tap()
        waitFor(text(containing: "Connect Google Search Console"))
        for step in ["Settings, then Users and permissions, then Add user", "Give it Restricted access and save"] {
            // A tick reads as a toggle, labelled with the step's own words.
            let tick = app.descendants(matching: .any)[step]
            waitFor(tick)
            tick.tap()
        }
        // The last tick closes the ring; the card folds into "Done" and leaves.
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: text(containing: "Connect Google Search Console"))
        waitForExpectations(timeout: 10)
    }

    /// A report dismissed in the chat sweeps away, leaves an Undo row, and Undo brings it back.
    func testDismissedReportCanBeUndone() {
        let dismiss = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Dismiss report")).firstMatch
        waitFor(dismiss)
        dismiss.tap()
        let undo = button(containing: "Undo")
        waitFor(undo, 5)
        undo.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Dismiss report")).firstMatch.waitForExistence(timeout: 5), "the report is back")
    }
}
