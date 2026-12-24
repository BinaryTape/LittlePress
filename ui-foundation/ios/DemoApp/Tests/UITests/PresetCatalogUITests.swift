import XCTest

/// Pages through every saved widget the way a person would, and fails on any line the
/// SwiftUI renderer or the sample draws in place of content it cannot show. Android checks the
/// same bundles in `WidgetPresetSmokeTest`.
final class PresetCatalogUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launch()
    }

    func testEveryPresetRendersWithoutAFallback() {
        app.forEachWidget(checkWholePage)
    }

    func testFlightActionReachesTheHost() {
        app.openExample("widget/flight-status", group: "travel")
        let button = app.buttons["Open boarding pass"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        // The button fades in with its group; wait until a tap can land on it.
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: button)
        waitForExpectations(timeout: 5)
        button.tap()
        let notice = app.staticTexts["notice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 5))
        XCTAssertTrue(notice.label.contains("flight.open_pass"), notice.label)
        XCTAssertTrue(notice.waitForNonExistence(timeout: 10), "The notice does not go by itself")
    }

    /// Looks again after each scroll, so content below the fold is checked too; a grid builds
    /// only the cells on screen.
    private func checkWholePage(_ title: String) {
        let page = app.scrollViews["example-page"]
        let first = page.staticTexts.firstMatch
        // Groups fade in over about 0.8 s, so the first look waits that long.
        var timeout: TimeInterval = 1.2
        for _ in 0..<15 {
            XCTAssertFalse(fallback.waitForExistence(timeout: timeout), "\(title) shows \(fallback.label)")
            timeout = 0.2
            let before = first.frame.minY
            page.swipeUp(velocity: .slow)
            if first.frame.minY == before { return }
        }
        XCTFail("\(title) did not reach its end after 15 swipes")
    }

    private var fallback: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: """
            label BEGINSWITH 'Unsupported component:' OR label == 'Icon unavailable' \
            OR label BEGINSWITH 'Content unavailable' OR label BEGINSWITH 'Widget unavailable'
            """)).firstMatch
    }
}
