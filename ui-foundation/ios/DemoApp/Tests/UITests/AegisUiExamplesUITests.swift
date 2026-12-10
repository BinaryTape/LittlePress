import XCTest

/// Opens the `aegis-quickjs-ui` examples from the app's regular list on an iOS 18 Simulator.
final class AegisUiExamplesUITests: XCTestCase {
    private func keep(_ screenshot: XCUIScreenshot, named name: String) {
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        // Review evidence only: `TEST_RUNNER_AEGIS_UI_SHOTS=<directory>` also saves the picture there.
        if let directory = ProcessInfo.processInfo.environment["AEGIS_UI_SHOTS"] {
            try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: directory).appendingPathComponent("\(name).png"))
        }
    }

    func testTheBudgetProgramDrawsAndItsActionOpensTheConfirmation() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.showExamples()
        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Interface programs")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()

        // The program's own controls, drawn by the second runtime inside the web view.
        let apply = app.webViews.buttons["Apply to account"]
        XCTAssertTrue(apply.waitForExistence(timeout: 25))
        XCTAssertTrue(app.webViews.buttons["Save split"].exists)
        XCTAssertTrue(app.webViews.staticTexts["Monthly budget"].exists)
        keep(app.screenshot(), named: "ios-screen-budget")

        // A consequential action: the SDK asks outside the program before the Host runs it. What
        // happens after Confirm is covered by the hosted test `AegisUiExampleHostTests`; XCTest's own
        // queries time out once this panel has been open for a moment, so this test stops here.
        apply.tap()
        XCTAssertTrue(app.buttons["Confirm"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Apply this budget"].exists)
        keep(app.screenshot(), named: "ios-screen-budget-confirmation")
    }

    func testAnotherExampleReplacesTheFirstAndDrawsThe3dScene() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.showExamples()
        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Interface programs")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(app.webViews.staticTexts["Monthly budget"].waitForExistence(timeout: 25))
        app.buttons["aegis-ui-example-picker"].tap()
        app.buttons["Planet orbits"].tap()
        XCTAssertTrue(app.webViews.staticTexts["Planet orbits"].waitForExistence(timeout: 25))
        XCTAssertFalse(app.webViews.staticTexts["Monthly budget"].exists)
        // The scene arrives as an on-demand module a moment after the first frame.
        sleep(3)
        keep(app.screenshot(), named: "ios-screen-orbits")
    }

    func testSeedHillDrawsAndRespondsToATapOnTheGrass() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.showExamples()
        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Interface programs")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(app.webViews.staticTexts["Monthly budget"].waitForExistence(timeout: 25))
        app.buttons["aegis-ui-example-picker"].tap()
        app.buttons["Seed hill"].tap()
        XCTAssertFalse(app.webViews.staticTexts["Monthly budget"].waitForExistence(timeout: 3))
        let hint = app.webViews.staticTexts["Tap the grass to walk"]
        XCTAssertTrue(hint.waitForExistence(timeout: 25))
        sleep(4)
        keep(app.screenshot(), named: "ios-screen-seed-hill")
        let web = app.webViews.firstMatch
        web.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.75)).tap()
        // The scene tells the program where on the hill the tap landed; the program then walks
        // there and takes its hint away. A tap that never reached the program leaves the hint.
        XCTAssertTrue(hint.waitForNonExistence(timeout: 10))
        sleep(2)
        keep(app.screenshot(), named: "ios-screen-seed-hill-after-tap")
    }
}
