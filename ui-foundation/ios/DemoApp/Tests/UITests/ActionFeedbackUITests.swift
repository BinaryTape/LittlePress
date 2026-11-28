import XCTest

/// Uses the packaged flight preset through the app's normal navigation and Host.
final class ActionFeedbackUITests: XCTestCase {
    func testLostResponseCanQueryOriginalReceipt() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.openListRow("Open Flight status")
        let lost = app.switches["Simulate a lost action response"]
        XCTAssertTrue(lost.waitForExistence(timeout: 5), "The native receipt controls are missing")
        lost.tap()
        let trigger = app.buttons["Open boarding pass"]
        reveal(trigger, in: app)
        trigger.tap()
        let query = app.buttons["Check result"]
        reveal(query, in: app)
        XCTAssertFalse(trigger.isEnabled)
        print("ACTION_QUERY_BOUNDS \(query.frame)")
        // Screen-coordinate conversion can report 44pt as 43.99999999999997.
        XCTAssertGreaterThanOrEqual(query.frame.width + 0.001, 44)
        XCTAssertGreaterThanOrEqual(query.frame.height + 0.001, 44)
        let unknown = XCTAttachment(screenshot: app.screenshot())
        unknown.name = "Action unknown — normal flight preset"
        unknown.lifetime = .keepAlways
        add(unknown)
        // Hit the expanded region above the text, rather than only its label.
        query.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)).tap()
        let confirmed = app.staticTexts["The demo Host recorded this action."]
        XCTAssertTrue(confirmed.waitForExistence(timeout: 5))
        XCTAssertFalse(query.exists)
        XCTAssertTrue(trigger.isEnabled)
        let completed = XCTAttachment(screenshot: app.screenshot())
        completed.name = "Original receipt recovered"
        completed.lifetime = .keepAlways
        add(completed)
        // Replacing the Widget cannot keep the previous execution's feedback.
        app.buttons["Next preset"].tap()
        XCTAssertFalse(confirmed.exists)
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 {
            if element.exists && element.isHittable { return }
            app.scrollViews.firstMatch.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(element.exists && element.isHittable, "Missing control: \(element)")
    }
}
