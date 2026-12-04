import XCTest

/// The system's accessibility audit on every tab (demo backend): labels, tap areas, contrast and
/// clipped text. A finding fails the test with the element and the reason.
///
/// Left out on purpose, and why:
/// - Dynamic Type caps. Chrome stops growing where it would no longer fit (the dock at Large, the
///   chat header at xxLarge, the team chart at xLarge) and display figures have a ceiling; the
///   content under them grows to the largest accessibility size.
/// - Contrast. The audit samples pixels, so text under the dock's glass or the chat's edge fade (where
///   it is meant to fade) and cards still settling fail it. Contrast is checked exactly instead, from
///   the tokens, for every text colour on every surface in Day, Night and Increase Contrast
///   (`ContrastTests`).
/// - "Potentially inaccessible text" that names no element (text seen through the dock's glass).
/// - Clipped text. It flags single-line labels that show whole on screen ("Paid Search",
///   "On track"); text size and clipping are checked in the review captures.
final class AccessibilityAuditTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = true
        app = XCUIApplication()
        app.launchArguments = ["-demo"]
        app.launch()
    }

    private func audit(_ tab: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let button = app.buttons[tab]
        XCTAssertTrue(button.waitForExistence(timeout: 15), "missing \(tab)", file: file, line: line)
        button.tap()
        // Let the screen's arrivals finish (rows rise and scale in) before reading it.
        Thread.sleep(forTimeInterval: 1.5)
        try app.performAccessibilityAudit(for: .all.subtracting([.dynamicType, .contrast, .textClipped])) { issue in
            if let element = issue.element, element.elementType == .tabBar { return true }
            // "Potentially inaccessible text" with no element: on Team it is the spending line seen
            // through the dock's glass (its element is there, under the dock). Nothing to point at.
            if issue.auditType == .elementDetection, issue.element == nil { return true }
            print("AUDIT \(tab): \(issue.auditType) · \(issue.compactDescription) · \(issue.element?.debugDescription.prefix(200) ?? "no element")")
            return false
        }
    }

    func testChat() throws { try audit("dock.chat") }
    func testNeedsYou() throws { try audit("dock.needs") }
    func testTeam() throws { try audit("dock.team") }
    func testAnalytics() throws { try audit("dock.analytics") }
    func testMore() throws { try audit("dock.more") }
}
