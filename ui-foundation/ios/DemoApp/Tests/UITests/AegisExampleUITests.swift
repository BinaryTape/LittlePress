import XCTest
import UIKit

/// Exercises the packaged program from the app's regular Widget list on an iOS 18 Simulator.
final class AegisExampleUITests: XCTestCase {
    private func keep(_ screenshot: XCUIScreenshot, named name: String) {
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func tapGraphButton(_ name: String, in app: XCUIApplication) {
        let webView = app.webViews.firstMatch
        let button = webView.buttons[name]
        let outerScroll = app.scrollViews["aegis-example-scroll"]
        XCTAssertTrue(outerScroll.exists)
        let navigationBottom = app.navigationBars.firstMatch.frame.maxY
        // The example scales its program container with text. Move the real
        // target into the native viewport before asking XCTest to activate it.
        for _ in 0..<30 {
            let bounds = button.frame
            if bounds.minY >= navigationBottom + 4 && bounds.maxY <= app.frame.maxY - 40 { break }
            let delta = bounds.midY - (navigationBottom + app.frame.maxY - 40) / 2
            let start = outerScroll.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
            let end = start.withOffset(CGVector(dx: 0, dy: -max(-240, min(240, delta))))
            start.press(forDuration: 0.1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTAssertTrue(button.isHittable, "The requested web control remains outside its viewport")
        keep(app.screenshot(), named: "City walk graph before action")
        button.tap()
    }

    private func tapGraphAction(in app: XCUIApplication) {
        tapGraphButton("Explore & plan this stop", in: app)
    }

    #if DEBUG
    func testSourceFailureRetryKeepsExternalSelectionAndDraft() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments.append("-lp-program-fail-source-once")
        app.launch()
        app.showExamples()

        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "A day in Kyoto")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()

        let fallback = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "The route is unavailable. Your itinerary is still here.")).firstMatch
        XCTAssertTrue(fallback.waitForExistence(timeout: 10))
        let retry = app.buttons["Retry"]
        XCTAssertTrue(retry.exists)

        let note = app.descendants(matching: .any).matching(identifier: "program-note").firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 5))
        note.tap()
        note.typeText("Keep this draft")
        app.buttons["external-museum"].tap()
        XCTAssertEqual(note.value as? String, "Keep this draft")
        XCTAssertTrue(fallback.exists)

        let failedAttachment = XCTAttachment(screenshot: app.screenshot())
        failedAttachment.name = "A day in Kyoto source failure before Retry"
        failedAttachment.lifetime = .keepAlways
        add(failedAttachment)

        retry.tap()
        let graphAction = app.webViews.buttons["Explore & plan this stop"]
        XCTAssertTrue(graphAction.waitForExistence(timeout: 25))
        let selected = app.webViews.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Exploring: Kyoto City Art Museum")
        ).firstMatch
        XCTAssertTrue(selected.waitForExistence(timeout: 10))
        XCTAssertEqual(note.value as? String, "Keep this draft")

        tapGraphAction(in: app)
        XCTAssertTrue(app.navigationBars["Plan this stop"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Suggested visit: 90 min"].exists)
        keep(app.screenshot(), named: "Native detail after source Retry")
        app.buttons["Cancel"].tap()

        let recoveredAttachment = XCTAttachment(screenshot: app.screenshot())
        recoveredAttachment.name = "A day in Kyoto after source Retry"
        recoveredAttachment.lifetime = .keepAlways
        add(recoveredAttachment)
    }
    #endif

    func testCompactReplyPhotosAndRouteSelectionAtDefaultTextSize() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.showExamples()
        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "A day in Kyoto")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(app.webViews.buttons["Explore & plan this stop"].waitForExistence(timeout: 25))
        XCTAssertTrue(app.staticTexts["I have a day in Kyoto. Coffee, a quiet garden, and some art?"].exists)
        XCTAssertTrue(app.buttons["external-coffee"].isSelected)
        XCTAssertTrue(app.buttons["external-garden"].exists)
        XCTAssertTrue(app.buttons["external-museum"].exists)
        XCTAssertTrue(app.buttons["external-coffee"].label.contains("Coffee · 45 min"))
        XCTAssertTrue(app.buttons["external-garden"].label.contains("Garden · 60 min"))
        XCTAssertTrue(app.buttons["external-museum"].label.contains("Art · 90 min"))
        XCTAssertFalse(app.webViews.buttons["Zoom in"].exists)
        XCTAssertFalse(app.webViews.buttons["Zoom out"].exists)
        keep(app.screenshot(), named: "Compact Kyoto chat reply and local photos")
        app.buttons["external-museum"].tap()
        XCTAssertTrue(app.buttons["external-museum"].isSelected)
        XCTAssertFalse(app.buttons["external-coffee"].isSelected)
        keep(app.screenshot(), named: "Selected photo card with category and duration")
        tapGraphButton("Murin-an Garden", in: app)
        let selectedGarden = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "selected == true"), object: app.buttons["external-garden"])
        XCTAssertEqual(XCTWaiter.wait(for: [selectedGarden], timeout: 10), .completed)
        tapGraphAction(in: app)
        XCTAssertTrue(app.navigationBars["Plan this stop"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Suggested visit: 60 min"].exists)
        keep(app.screenshot(), named: "Garden Host planning confirmation")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.staticTexts["Your day is open. Add a stop from the route."].exists)
    }

    func testGraphExternalStateDraftAndNativeDetail() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.showExamples()

        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "A day in Kyoto")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()

        let graphAction = app.webViews.buttons["Explore & plan this stop"]
        XCTAssertTrue(graphAction.waitForExistence(timeout: 25), "The packaged program did not draw its first frame")
        XCTAssertTrue(app.webViews.buttons["Weekenders Coffee"].exists)
        XCTAssertTrue(app.webViews.buttons["Murin-an Garden"].exists)

        tapGraphButton("Murin-an Garden", in: app)
        XCTAssertTrue(app.staticTexts["Murin-an Garden"].waitForExistence(timeout: 10))

        let note = app.descendants(matching: .any).matching(identifier: "program-note").firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 5))
        note.tap()
        note.typeText("Keep this draft")

        let external = app.buttons["external-museum"]
        external.tap()
        let selectedSummary = app.webViews.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Exploring: Kyoto City Art Museum")
        ).firstMatch
        XCTAssertTrue(selectedSummary.waitForExistence(timeout: 10))
        XCTAssertEqual(note.value as? String, "Keep this draft")

        tapGraphAction(in: app)
        XCTAssertTrue(app.navigationBars["Plan this stop"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Suggested visit: 90 min"].exists)
        keep(app.screenshot(), named: "Native selected place detail")
        app.buttons["Cancel"].tap()
        XCTAssertFalse(app.navigationBars["Plan this stop"].waitForExistence(timeout: 2))

        tapGraphAction(in: app)
        XCTAssertTrue(app.navigationBars["Plan this stop"].waitForExistence(timeout: 10))
        app.buttons["period-afternoon"].tap()
        app.buttons["Add to my day"].tap()
        XCTAssertFalse(app.navigationBars["Plan this stop"].waitForExistence(timeout: 2))

        XCTAssertTrue(app.staticTexts["Afternoon · Kyoto City Art Museum"].waitForExistence(timeout: 10))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(graphAction.waitForExistence(timeout: 10))
        XCTAssertEqual(note.value as? String, "Keep this draft")

        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "A day in Kyoto after Native detail and resume"
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }
    func testChinesePlaceAndHostSheetUseTheSameLanguage() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        app.showExamples()
        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "京都的一天")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        let action = app.webViews.buttons["查看地点与安排行程"]
        XCTAssertTrue(action.waitForExistence(timeout: 25))
        XCTAssertTrue(app.buttons["external-coffee"].label.contains("咖啡 · 45 分钟"))
        XCTAssertTrue(app.buttons["external-garden"].label.contains("庭园 · 60 分钟"))
        XCTAssertTrue(app.buttons["external-museum"].label.contains("艺术 · 90 分钟"))
        keep(app.screenshot(), named: "Chinese photo categories and durations")
        tapGraphButton("查看地点与安排行程", in: app)
        XCTAssertTrue(app.navigationBars["安排这一站"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["建议停留：45 分钟"].exists)
        app.buttons["period-afternoon"].tap()
        keep(app.screenshot(), named: "Chinese city walk native planning")
        app.buttons["加入行程"].tap()
        XCTAssertTrue(app.staticTexts["下午 · 周末咖啡馆"].waitForExistence(timeout: 10))
    }
}
