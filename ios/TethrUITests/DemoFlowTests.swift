import XCTest

/// Drives the demo end to end the way a person would: chat, approve a card, then every tab.
final class DemoFlowTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
        // The draft is filled by a launch argument: typing depends on the Simulator's
        // keyboard setting (a connected hardware keyboard swallows typeText).
        app.launchArguments = ["-demo", "-draft", "Send a note to Sam about the spring push"]
        app.launch()
    }

    private func waitFor(_ element: XCUIElement, _ seconds: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: seconds), "missing: \(element)", file: file, line: line)
    }

    private func text(containing words: String) -> XCUIElement {
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// The Needs you count shows at launch with nothing touched. A count written while the app was still
    /// becoming active used to be drawn as the old 0 and never redrawn (half of fresh launches).
    func testNeedsYouCountShowsAtLaunch() {
        let tab = app.buttons["dock.needs"]
        waitFor(tab)
        let counted = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "3 waiting"), object: tab)
        XCTAssertEqual(XCTWaiter.wait(for: [counted], timeout: 5), .completed, "the dock should count 3 waiting, not \(String(describing: tab.value))")
    }

    /// The chats drawer comes in from the left (where its button is), not up from the bottom; a swipe
    /// back closes it, and so does a tap on the dimmed chat.
    func testChatsDrawerFromTheLeft() {
        let button = app.buttons["Chats"]
        waitFor(button)
        button.tap()
        let newSide = app.buttons["New side chat"]
        waitFor(newSide, 5)
        // It sits at the left edge and runs the screen's height, with the dock put away.
        let panel = app.staticTexts["Chats"].firstMatch
        waitFor(panel, 5)
        XCTAssertLessThan(panel.frame.minX, app.frame.width / 3, "the drawer should come from the left")
        XCTAssertLessThan(panel.frame.minY, app.frame.height / 4, "the drawer should start at the top, not rise from the bottom")
        XCTAssertFalse(app.buttons["dock.team"].isHittable, "the dock steps aside while the drawer is out")

        // Choosing a chat closes it and opens that chat.
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Paid Search")).firstMatch.tap()
        waitFor(text(containing: "@paid-search"), 10)
        XCTAssertTrue(app.buttons["dock.team"].waitForExistence(timeout: 3))

        // Closed, nothing in the drawer can be read or reached.
        XCTAssertFalse(newSide.exists, "a closed drawer must be out of VoiceOver's reach")

        // A swipe to the right anywhere on the chat opens it, as in other chat apps (Mark, 2026-12-03:
        // the swipe in from the edge lost to the chat's own scrolling on his phone).
        let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.45))
        from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.46)),
                   withVelocity: .fast, thenHoldForDuration: 0)
        waitFor(newSide, 5)

        // A swipe back across the panel closes it (it follows the finger), and a swipe that starts on a
        // row doesn't open that row.
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Pricing page")).firstMatch
        waitFor(row, 5)
        row.swipeLeft()
        XCTAssertTrue(newSide.waitForNonExistenceOrUnhittable(timeout: 5), "a swipe back should close the drawer")
        XCTAssertFalse(text(containing: "Ideas for the pricing page").waitForExistence(timeout: 2), "the swipe opened the row it started on")

        // Tapping the dimmed chat closes it too.
        button.tap()
        waitFor(newSide, 5)
        app.descendants(matching: .any)["edgePanel.close"].firstMatch.tap()
        XCTAssertTrue(newSide.waitForNonExistenceOrUnhittable(timeout: 5), "the drawer should close")
    }

    /// A swipe that starts on a card opens the drawer and never taps the card (on iOS 18 the card's
    /// button outranked the swipe: the drawer stayed shut and the suggestion filled the message box).
    func testASwipeOverACardOpensTheDrawerAndNeverTapsIt() {
        let button = app.buttons["Chats"]
        waitFor(button)
        button.tap()
        let keywords = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Keywords")).firstMatch
        waitFor(keywords, 5)
        keywords.tap()
        let suggestion = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "What are you working on")).firstMatch
        waitFor(suggestion, 10)

        let from = suggestion.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 220, dy: 3)), withVelocity: .fast, thenHoldForDuration: 0)
        let newSide = app.buttons["New side chat"]
        waitFor(newSide, 5)
        app.descendants(matching: .any)["edgePanel.close"].firstMatch.tap()
        XCTAssertTrue(newSide.waitForNonExistenceOrUnhittable(timeout: 5))
        let box = app.textFields["composer"].exists ? app.textFields["composer"] : app.textViews["composer"]
        XCTAssertFalse(String(describing: box.value ?? "").contains("What are you working on"), "the swipe tapped the card it started on")
    }

    /// Taps a dock tab and waits until the dock shows it selected, tapping once more if the first tap
    /// was dropped mid-animation.
    private func openTab(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
        let tab = app.buttons[id]
        tab.tap()
        // By position: on iOS 26 the element tap can be dropped while the chat still settles
        // (a person's tap there works; checked by hand).
        if !tab.wait(for: \.isSelected, toEqual: true, timeout: 3) { tab.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
        XCTAssertTrue(tab.wait(for: \.isSelected, toEqual: true, timeout: 5), "\(id) didn't open", file: file, line: line)
    }

    func testChatApproveAndEveryTab() {
        // Chat: a message that stages an approval card.
        let send = app.buttons["composer.send"]
        waitFor(send)
        send.tap()
        // Wait for the card (it comes after the words) before reading text: a query that reads every
        // label while the answer is still being revealed can time out on iOS 26.
        let approve = app.buttons["Approve"].firstMatch
        waitFor(approve, 25)
        XCTAssertTrue(text(containing: "staged it below as a card").exists)
        approve.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Approved")).firstMatch.waitForExistence(timeout: 10))

        XCTAssertTrue(app.buttons["dock.needs"].waitForExistence(timeout: 5))

        // Needs you. Check the tab really changed: "Needs you" alone also matches the folding card's
        // "Needs your approval".
        openTab("dock.needs")
        waitFor(text(containing: "Meta Ads"))

        // Team: the org chart and an agent's sheet.
        app.buttons["dock.team"].tap()
        waitFor(text(containing: "Paid Search"))
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Paid Search")).firstMatch.tap()
        waitFor(text(containing: "Answers to"))
        app.buttons["Done"].tap()

        // Analytics.
        app.buttons["dock.analytics"].tap()
        waitFor(text(containing: "New customers per month"))

        // More → Drive → a file.
        app.buttons["dock.more"].tap()
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Drive")).firstMatch.tap()
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "01 Briefs")).firstMatch.tap()
        app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Weekly plan")).firstMatch.tap()
        waitFor(text(containing: "This week"))
    }
}

private extension XCUIElement {
    /// Gone, or off screen (a closing drawer slides off the left edge before it is removed, and the
    /// query can still see it on the way). Judged by the frame: on iOS 26 asking a moved-away element
    /// whether it can be tapped is an error, not a no.
    func waitForNonExistenceOrUnhittable(timeout: TimeInterval) -> Bool {
        let screen = XCUIApplication().frame
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if !exists { return true }
            let f = frame
            if f.isEmpty || f.maxX <= screen.minX + 1 || !screen.intersects(f) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return false
    }
}
