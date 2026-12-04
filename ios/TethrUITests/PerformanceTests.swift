import XCTest

/// Frame-time guards for the flows the motion plan measures (docs/design/MOTION_PLAN.md, section 5).
/// Only numbers from a real phone count, so these run only when asked (the hitch metric reports
/// nothing on the simulator):
/// `TEST_RUNNER_TETHR_PERF=1 xcodebuild test -only-testing:TethrUITests/PerformanceTests ...`.
/// Baselines are set in Xcode on the phone, not here.
final class PerformanceTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["TETHR_PERF"] == "1", "set TETHR_PERF=1 to measure (a real phone only counts)")
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-demo"]
        app.launch()
    }

    private func metrics(_ signpost: XCTMetric) -> [XCTMetric] {
        var all: [XCTMetric] = [signpost]
        if #available(iOS 26, *) { all.append(XCTHitchMetric(application: app)) }
        return all
    }

    /// Scrolling the chat's transcript.
    func testTranscriptScroll() {
        let transcript = app.scrollViews.firstMatch
        XCTAssertTrue(transcript.waitForExistence(timeout: 15))
        let options = XCTMeasureOptions()
        options.invocationOptions = [.manuallyStop]
        measure(metrics: metrics(XCTOSSignpostMetric.scrollingAndDecelerationMetric), options: options) {
            transcript.swipeDown(velocity: .fast)
            stopMeasuring()
            transcript.swipeUp(velocity: .fast)
        }
    }

    /// A navigation push and pop (More, then Drive). A tab switch is not measured: it isn't a
    /// navigation transition, so the system records no signposts for it.
    func testNavigationPush() {
        let more = app.buttons["dock.more"]
        XCTAssertTrue(more.waitForExistence(timeout: 15))
        more.tap()
        let drive = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Drive")).firstMatch
        XCTAssertTrue(drive.waitForExistence(timeout: 10))
        let options = XCTMeasureOptions()
        options.invocationOptions = [.manuallyStop]
        measure(metrics: metrics(XCTOSSignpostMetric.navigationTransitionMetric), options: options) {
            drive.tap()
            stopMeasuring()
            app.navigationBars.buttons.firstMatch.tap()
        }
    }
}
