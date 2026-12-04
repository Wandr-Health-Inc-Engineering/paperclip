import SwiftUI
import XCTest
@testable import Tethr

/// The motion system keeps the vision's rules (docs/design/TETHR_VISION.md, principles 3 to 8).
final class MotionTests: XCTestCase {
    func testSpringsAreTheVisionsValues() {
        let expected: [String: (Double, Double)] = [
            "press": (0.20, 0.90), "snap": (0.28, 0.88), "move": (0.38, 0.86), "morph": (0.46, 0.82),
            "settle": (0.58, 0.90), "tick": (0.32, 0.62), "hero": (0.90, 0.80), "drag": (0.28, 0.86),
        ]
        for token in Motion.all {
            guard case let .spring(response, damping) = token.full else { continue }
            let want = expected[token.name]
            XCTAssertNotNil(want, "an unplanned spring: \(token.name)")
            XCTAssertEqual(response, want?.0 ?? -1, accuracy: 0.0001, token.name)
            XCTAssertEqual(damping, want?.1 ?? -1, accuracy: 0.0001, token.name)
        }
    }

    func testCalmWithOneAccent() {
        // Everything is close to critically damped; only `tick` bounces (and the launch mark).
        for token in Motion.all {
            guard case let .spring(_, damping) = token.full else { continue }
            if token.name == "tick" || token.name == "hero" { continue }
            XCTAssertGreaterThanOrEqual(damping, 0.82, token.name)
        }
    }

    func testNothingButTheLaunchMarkLastsOverPointSix() {
        for token in Motion.all where token.name != "hero" {
            XCTAssertLessThanOrEqual(token.full.duration, 0.60, token.name)
        }
    }

    func testEveryTokenHasAQuietVersion() {
        for token in Motion.all {
            guard let calm = token.calm else { continue } // nil: under Reduce Motion it happens at once
            if case .spring = calm { XCTFail("\(token.name): a spring under Reduce Motion can overshoot") }
            XCTAssertLessThanOrEqual(calm.duration, 0.20, token.name)
        }
        XCTAssertNil(Motion.scroll.animation(.calm), "under Reduce Motion the transcript jumps, it doesn't glide")
    }

    func testFadesLeaveFasterThanTheyArrive() {
        for fade in [Motion.fadeFast, Motion.fade, Motion.fadeSlow] {
            let exit = Motion.exit(fade)
            XCTAssertEqual(exit.full.duration, fade.full.duration * 0.75, accuracy: 0.0001)
            if case .easeIn = exit.full {} else { XCTFail("\(fade.name): a way out eases in") }
        }
    }

    func testStaggerIsSixItemsWithA175msTail() {
        XCTAssertEqual(Motion.staggerDelay(0), 0)
        XCTAssertEqual(Motion.staggerDelay(1), 0.035, accuracy: 0.0001)
        XCTAssertEqual(Motion.staggerDelay(5), 0.175, accuracy: 0.0001)
        XCTAssertEqual(Motion.staggerDelay(6), 0.175, accuracy: 0.0001, "the seventh arrives with the sixth")
        XCTAssertEqual(Motion.staggerDelay(40), 0.175, accuracy: 0.0001)
        XCTAssertEqual(Motion.staggerDelay(-1), 0)
    }

    func testDelayOnlyInFullMotion() {
        XCTAssertNotNil(Motion.move.delayed(0.1).delayedAnimation(.full))
        XCTAssertEqual(Motion.move.delayed(0.1).delay, 0.1)
        XCTAssertNotNil(Motion.move.delayed(0.1).delayedAnimation(.calm))
    }

    func testEntranceNumbers() {
        XCTAssertEqual(Motion.Rise.small.rawValue, 6)
        XCTAssertEqual(Motion.Rise.medium.rawValue, 12)
        XCTAssertEqual(Motion.Rise.large.rawValue, 20)
        XCTAssertEqual(Motion.riseScale, 0.98)
        XCTAssertEqual(Motion.pressScale, 0.97)
        XCTAssertEqual(Motion.riseBlurText, 6)
    }
}

@MainActor
final class HapticTests: XCTestCase {
    override func tearDown() {
        HapticPlayer.shared.recorder = nil
        super.tearDown()
    }

    func testEachHapticPlaysOnceAndPrepareIsSilent() {
        var played: [Haptic] = []
        HapticPlayer.shared.recorder = { played.append($0) }
        for h in Haptic.allCases {
            h.prepare()
            h.play()
        }
        XCTAssertEqual(played, Haptic.allCases)
    }
}

/// The launch mark's flight to the chat's avatar (signature moment 1).
@MainActor
final class MarkFlightTests: XCTestCase {
    private let launch = CGRect(x: 150, y: 400, width: 96, height: 96)
    private let avatar = CGRect(x: 20, y: 60, width: 26, height: 26)

    func testCalmLandsAtOnce() {
        let flight = MarkFlight()
        flight.launchMark(at: launch)
        flight.begin(.calm)
        XCTAssertEqual(flight.stage, .landed)
        XCTAssertFalse(flight.isActive)
    }

    func testNoLaunchMarkNoFlight() {
        let flight = MarkFlight()
        flight.begin(.full)
        XCTAssertEqual(flight.stage, .landed)
    }

    func testWaitsThenFliesToTheAvatar() {
        let flight = MarkFlight()
        flight.launchMark(at: launch)
        flight.begin(.full)
        XCTAssertEqual(flight.stage, .waiting)
        XCTAssertTrue(flight.isActive)
        flight.avatar(at: .zero, .full)
        XCTAssertEqual(flight.stage, .waiting, "an avatar not laid out yet is not a target")
        flight.avatar(at: avatar, .full)
        // With nothing on screen to animate, the flight's end comes at once.
        XCTAssertTrue([.flying, .landed].contains(flight.stage))
        XCTAssertEqual(flight.target, avatar)
        XCTAssertEqual(flight.progress, 1)
        // The launch mark moving after it began doesn't move where the flight starts.
        flight.launchMark(at: .init(x: 0, y: 0, width: 10, height: 10))
        XCTAssertEqual(flight.source, launch)
    }

    func testSomethingElseFirstLetsTheMarkGo() {
        let flight = MarkFlight()
        flight.launchMark(at: launch)
        flight.begin(.full)
        flight.cancel(.full)
        XCTAssertEqual(flight.stage, .landed)
        XCTAssertFalse(flight.isActive)
        // A landed flight never starts again.
        flight.begin(.full)
        flight.avatar(at: avatar, .full)
        XCTAssertEqual(flight.stage, .landed)
    }
}

/// Your words lifting from the message box to their bubble (signature moment 2).
@MainActor
final class SendLiftTests: XCTestCase {
    private let field = CGRect(x: 60, y: 700, width: 260, height: 20)
    private let bubble = CGRect(x: 140, y: 560, width: 240, height: 42)

    private func ready() -> SendLift {
        let lift = SendLift()
        lift.fieldFrame = field
        return lift
    }

    func testCalmOrNoFieldMeansNoLift() {
        let calm = ready()
        XCTAssertFalse(calm.lift("Hello", .calm))
        XCTAssertFalse(calm.isActive)
        let unplaced = SendLift()
        XCTAssertFalse(unplaced.lift("Hello", .full))
        XCTAssertFalse(ready().lift("   ", .full), "nothing to lift")
    }

    func testLiftsThenLandsOnItsOwnBubbleOnly() {
        let lift = ready()
        XCTAssertTrue(lift.lift("  Hello there \n", .full))
        XCTAssertEqual(lift.stage, .lifted)
        XCTAssertEqual(lift.source, field)
        // The box hides its copy of the same words, and only those.
        XCTAssertTrue(lift.hidesDraft("Hello there"))
        XCTAssertFalse(lift.hidesDraft("Hello there, and"))
        // A bubble before the server has the message, or another run's bubble, doesn't claim it.
        lift.bubble("r1", at: bubble, .full)
        XCTAssertEqual(lift.stage, .lifted)
        lift.sent(runId: "r1")
        XCTAssertTrue(lift.hides("r1"))
        XCTAssertFalse(lift.hides("r2"))
        lift.bubble("r2", at: bubble, .full)
        XCTAssertEqual(lift.stage, .lifted)
        lift.bubble("r1", at: bubble, .full)
        // With nothing on screen to animate, the landing comes at once.
        XCTAssertTrue([.flying, .idle].contains(lift.stage))
        XCTAssertEqual(lift.target, bubble)
    }

    func testAFailedSendPutsTheWordsBack() {
        let lift = ready()
        lift.lift("Hello", .full)
        lift.release()
        XCTAssertFalse(lift.isActive)
        XCTAssertFalse(lift.hidesDraft("Hello"))
        XCTAssertFalse(lift.hides("r1"))
    }

    func testASecondSendWhileLiftingDoesNotStartAnother() {
        let lift = ready()
        XCTAssertTrue(lift.lift("First", .full))
        XCTAssertFalse(lift.lift("Second", .full))
        XCTAssertTrue(lift.hidesDraft("First"))
    }
}

/// A motion that sequences the next one always gets its end, once, even when SwiftUI never reports it.
@MainActor
final class AnimationEndTests: XCTestCase {
    func testTheEndComesOnceEvenWithNothingOnScreen() {
        // No view is animating here, so SwiftUI may or may not report an end: either way, exactly one.
        let ended = expectation(description: "ended")
        ended.assertForOverFulfill = true
        animate(.linear(duration: 0.05), lasting: 0.05, {}) { ended.fulfill() }
        wait(for: [ended], timeout: 0.05 + Motion.completionGrace + 1)
        // Past the deadline as well: still once (a second end would over-fulfil and fail).
        let quiet = expectation(description: "nothing more")
        quiet.isInverted = true
        wait(for: [quiet], timeout: Motion.completionGrace + 0.3)
    }

    func testNoAnimationEndsAtOnce() {
        var steps: [String] = []
        animate(nil, lasting: 1, { steps.append("change") }) { steps.append("end") }
        XCTAssertEqual(steps, ["change", "end"])
    }

    func testOnceRunsOnce() {
        var count = 0
        let once = Once { count += 1 }
        once.run()
        once.run()
        XCTAssertEqual(count, 1)
    }

    func testTheDeadlineIsNeverBeforeTheMotionHasSettled() {
        for token in Motion.all {
            XCTAssertGreaterThanOrEqual(token.full.settles, token.full.duration - 0.0001, token.name)
            if let calm = token.calm { XCTAssertEqual(token.settles(.calm), calm.settles, accuracy: 0.0001, token.name) }
        }
        XCTAssertEqual(Motion.fade.delayed(0.1).settles(.full), 0.1 + 0.20, accuracy: 0.0001)
    }
}
