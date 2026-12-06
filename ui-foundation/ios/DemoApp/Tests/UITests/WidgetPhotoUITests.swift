import XCTest

/// Open each saved photo example through the app's ordinary preset browser.
final class WidgetPhotoUITests: XCTestCase {
    func testPhotoExamplesOpenAndKeepTheirContent() {
        let app = XCUIApplication()
        app.launch()
        app.showExamples()
        for title in ["Compare stays with photos", "Explore a bistro and its dishes", "Compare headphones with photos"] {
            let link = app.buttons["Open \(title)"]
            for _ in 0..<60 {
                if link.exists && link.isHittable { break }
                app.swipeUp(velocity: .fast)
            }
            XCTAssertTrue(link.isHittable, "Missing example: \(title)")
            link.tap()
            let ready = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Saved result'")).firstMatch
            XCTAssertTrue(ready.waitForExistence(timeout: 10))
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = title
            shot.lifetime = .keepAlways
            add(shot)
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
    }
}
