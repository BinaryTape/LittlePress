import XCTest

/// Open each saved photo example through the app's examples.
final class WidgetPhotoUITests: XCTestCase {
    func testPhotoExamplesOpenAndKeepTheirContent() {
        let app = XCUIApplication()
        app.launch()
        for (id, title) in [("hotels-with-photos", "Compare stays with photos"), ("restaurant-with-photos", "Explore a bistro and its dishes"),
                            ("headphones-with-photos", "Compare headphones with photos")] {
            app.openExample("widget/\(id)")
            XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 10))
            XCTAssertTrue(app.scrollViews["example-page"].staticTexts.firstMatch.waitForExistence(timeout: 10))
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = title
            shot.lifetime = .keepAlways
            add(shot)
            app.goBack()
        }
    }
}
