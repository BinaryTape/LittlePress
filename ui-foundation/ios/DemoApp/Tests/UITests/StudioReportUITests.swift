import XCTest

final class StudioReportUITests: XCTestCase {
    func testReportFromLocalStudio() throws {
        guard let raw = ProcessInfo.processInfo.environment["STUDIO_TEST_ORIGIN"] else {
            throw XCTSkip("Run with a local offline Studio service.")
        }
        let origin = try XCTUnwrap(URL(string: raw))
        XCTAssertEqual(origin.host(), "127.0.0.1")
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        app.openListRow("studio-report-entry")
        app.segmentedControls["studio-kind"].buttons["Report"].tap()
        let address = app.textFields["studio-address"]
        address.tap()
        address.typeText(origin.absoluteString)
        let token = app.secureTextFields["studio-token"]
        token.tap()
        token.typeText("demo-test-only-local-fixture")
        let question = app.descendants(matching: .any).matching(identifier: "studio-question").firstMatch
        question.tap()
        question.typeText("What did the delivery team ship?")
        app.swipeUp()
        app.buttons["studio-generate"].tap()
        XCTAssertTrue(app.staticTexts["studio-error"].waitForExistence(timeout: 10))
        let material = app.descendants(matching: .any).matching(identifier: "studio-material").firstMatch
        material.tap()
        material.typeText("The team delivered 14 parcels on Monday and 18 on Tuesday.")
        app.swipeUp()
        app.buttons["studio-generate"].tap()
        XCTAssertTrue(app.staticTexts["report-title"].waitForExistence(timeout: 30))
        let entry = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'report-section-'")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["report-title"].label, "Offline draft: What did the delivery team ship?")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "18 on Tuesday")).firstMatch.exists)
        if let directory = ProcessInfo.processInfo.environment["DEMO_SHOTS"] {
            try app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: directory).appendingPathComponent("after.png"))
        }
        entry.tap()
        app.buttons["New report"].tap()
        XCTAssertTrue(app.textFields["studio-address"].exists)
    }

    func testWidgetFromLocalStudio() throws {
        guard let raw = ProcessInfo.processInfo.environment["STUDIO_TEST_ORIGIN"] else {
            throw XCTSkip("Run with a local offline Studio service.")
        }
        let token = ProcessInfo.processInfo.environment["STUDIO_TEST_TOKEN"] ?? "demo-test-only-local-fixture"
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        app.openListRow("studio-report-entry")
        // A Widget is what the page asks for first.
        let address = app.textFields["studio-address"]
        address.tap()
        address.typeText(raw)
        let tokenField = app.secureTextFields["studio-token"]
        tokenField.tap()
        tokenField.typeText(token)
        let question = app.descendants(matching: .any).matching(identifier: "studio-question").firstMatch
        question.tap()
        question.typeText("How many parcels did the team deliver?")
        let material = app.descendants(matching: .any).matching(identifier: "studio-material").firstMatch
        material.tap()
        material.typeText("The team delivered 14 parcels on Monday and 18 on Tuesday.")
        app.swipeUp()
        app.buttons["studio-generate"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "studio-widget").firstMatch.waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "18 on Tuesday")).firstMatch.waitForExistence(timeout: 5))
        if let directory = ProcessInfo.processInfo.environment["DEMO_SHOTS"] {
            try app.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: directory).appendingPathComponent("widget.png"))
        }
        app.buttons["studio-new-widget"].tap()
        XCTAssertTrue(app.textFields["studio-address"].exists)
    }
}
