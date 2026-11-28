import XCTest

final class SurfaceEntranceUITests: XCTestCase {
    func testPresetSwitchKeepsContentAndNavigationAvailable() {
        let app = XCUIApplication()
        app.launch()
        app.openListRow("Open Flight status")
        let next = app.buttons["Next preset"]
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        let firstImage = XCTAttachment(screenshot: app.screenshot())
        firstImage.name = "Native entrance — flight status"
        firstImage.lifetime = .keepAlways
        add(firstImage)
        next.tap()
        XCTAssertTrue(app.navigationBars["Restaurant booking"].waitForExistence(timeout: 5))
        app.buttons["Previous preset"].tap()
        XCTAssertTrue(app.navigationBars["Flight status"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Flight status"].firstMatch.exists)
    }
}
