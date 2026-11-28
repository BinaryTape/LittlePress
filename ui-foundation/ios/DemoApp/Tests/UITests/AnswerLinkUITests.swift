import XCTest

/// A finger tap on a link in a whole answer, in a running app. The bundle comes from
/// `TEST_RUNNER_LP_LINK_BUNDLE=<path>`: a table whose linked cell sits after a spanning cell. With the Host taking `openUrl`, the tap reaches the Host; without, the system
/// opens the URL in Safari.
final class AnswerLinkUITests: XCTestCase {
    private func launch(hostTakesLinks: Bool) throws -> XCUIApplication {
        guard let path = ProcessInfo.processInfo.environment["LP_LINK_BUNDLE"] else {
            throw XCTSkip("Set TEST_RUNNER_LP_LINK_BUNDLE to a link-check bundle")
        }
        let app = XCUIApplication()
        app.launchEnvironment["LP_WIDGET_BUNDLE_FILE"] = path
        if hostTakesLinks { app.launchEnvironment["LP_HOST_TAKES_LINKS"] = "1" }
        app.launch()
        return app
    }

    /// SwiftUI exposes a Text with links as one static text, so the tap lands on the cell whose
    /// whole text is the link.
    private func tapLink(_ app: XCUIApplication, _ label: String) {
        let text = app.staticTexts[label]
        XCTAssertTrue(text.waitForExistence(timeout: 10), "No text \(label)")
        // The answer fades in; wait until a tap can land.
        expectation(for: NSPredicate(format: "hittable == true"), evaluatedWith: text)
        waitForExpectations(timeout: 5)
        text.tap()
    }

    func testALinkAfterASpanningCellReachesTheHost() throws {
        let app = try launch(hostTakesLinks: true)
        tapLink(app, "Terms")
        XCTAssertTrue(app.staticTexts["Host got openUrl https://example.com/terms"].waitForExistence(timeout: 5))
    }

    func testALinkTheHostDoesNotTakeOpensInTheSystem() throws {
        let app = try launch(hostTakesLinks: false)
        tapLink(app, "Terms")
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 10), "Safari did not open the link")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Host got'")).firstMatch.exists)
    }
}
