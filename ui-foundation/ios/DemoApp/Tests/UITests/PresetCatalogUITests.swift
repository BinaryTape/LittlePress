import XCTest

/// Pages through every packaged preset the way a person would, and fails on any line the
/// SwiftUI renderer or the sample draws in place of content it cannot show. Android checks the
/// same bundles in `WidgetPresetSmokeTest`.
final class PresetCatalogUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launch()
        app.openListRow("Open Flight status")
    }

    func testEveryPresetRendersWithoutAFallback() {
        let position = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "1 / [0-9]+")).firstMatch
        XCTAssertTrue(position.waitForExistence(timeout: 10))
        let count = Int(position.label.components(separatedBy: " / ")[1]) ?? 0
        XCTAssertGreaterThan(count, 1)
        for page in 1...count {
            XCTAssertTrue(app.staticTexts["\(page) / \(count)"].waitForExistence(timeout: 10), "Page \(page) did not open")
            checkWholePage(app.navigationBars.firstMatch.identifier)
            if page < count { app.buttons["Next preset"].tap() }
        }
    }

    func testFlightActionReachesTheHost() {
        let button = app.buttons["Open boarding pass"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        // The button fades in with its group; wait until a tap can land on it.
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: button)
        waitForExpectations(timeout: 5)
        button.tap()
        let report = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Action flight.open_pass from '")).firstMatch
        XCTAssertTrue(report.waitForExistence(timeout: 5))
    }

    /// Looks again after each scroll, so content below the fold is checked too; a grid builds
    /// only the cells on screen.
    private func checkWholePage(_ title: String) {
        let caption = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Saved result'")).firstMatch
        XCTAssertTrue(caption.waitForExistence(timeout: 10), "\(title) did not load")
        // Groups fade in over about 0.8 s, so the first look waits that long.
        var timeout: TimeInterval = 1.2
        for _ in 0..<15 {
            XCTAssertFalse(fallback.waitForExistence(timeout: timeout), "\(title) shows \(fallback.label)")
            timeout = 0.2
            let before = caption.frame.minY
            app.scrollViews.firstMatch.swipeUp(velocity: .slow)
            if caption.frame.minY == before { return }
        }
        XCTFail("\(title) did not reach its end after 15 swipes")
    }

    private var fallback: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: """
            label BEGINSWITH 'Unsupported component:' OR label == 'Icon unavailable' \
            OR label BEGINSWITH 'Content unavailable' OR label BEGINSWITH 'Widget unavailable' \
            OR label == 'Preset unavailable'
            """)).firstMatch
    }
}
