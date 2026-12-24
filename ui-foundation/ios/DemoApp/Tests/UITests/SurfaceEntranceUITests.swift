import XCTest

final class SurfaceEntranceUITests: XCTestCase {
    func testPresetSwitchKeepsContentAndNavigationAvailable() {
        let app = XCUIApplication()
        app.launch()
        app.openExample("widget/flight-status", group: "travel")
        let next = app.buttons["next"]
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        let firstImage = XCTAttachment(screenshot: app.screenshot())
        firstImage.name = "Native entrance — flight status"
        firstImage.lifetime = .keepAlways
        add(firstImage)
        next.tap()
        XCTAssertTrue(app.navigationBars["Restaurant booking"].waitForExistence(timeout: 5))
        app.buttons["previous"].tap()
        XCTAssertTrue(app.navigationBars["Flight status"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Flight status"].firstMatch.exists)
    }
}
