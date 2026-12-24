import XCTest

/// The app around the generated content: the side menu, the three sections and the settings they share.
final class DemoShellUITests: XCTestCase {
    private let english = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
    /// No address and no name, whatever this Simulator has saved.
    private let withoutAModel = ["-localAnswer.baseURL", "", "-localAnswer.model", ""]
    private let withAModel = ["-localAnswer.baseURL", "http://127.0.0.1:9/v1", "-localAnswer.model", "none"]

    override func setUp() { continueAfterFailure = false }

    private func launch(_ arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += arguments
        app.launch()
        return app
    }

    private func show(_ section: String, in app: XCUIApplication) {
        app.buttons["side-menu"].firstMatch.tap()
        let entry = app.buttons["menu-\(section)"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        entry.tap()
        XCTAssertTrue(entry.waitForNonExistence(timeout: 5), "The menu stayed open")
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        // Review evidence only: `TEST_RUNNER_DEMO_SHOTS=<directory>` also saves the picture there.
        if let directory = ProcessInfo.processInfo.environment["DEMO_SHOTS"] {
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: directory).appendingPathComponent("\(name).png"))
        }
    }

    func testASectionIsAsItWasLeft() {
        let app = launch(english + withAModel)
        show("aegis", in: app)
        let input = app.descendants(matching: .any)["aegis-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        input.tap()
        input.typeText("half a thought")

        app.showExamples()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 3), "The keyboard stayed over the next section")
        // VoiceOver reads only the section on screen.
        XCTAssertFalse(input.exists, "Aegis can be reached under Examples")
        XCTAssertFalse(app.descendants(matching: .any)["chat-input"].exists, "Chat can be reached under Examples")
        app.buttons["filter-widgets"].tap()
        app.buttons["group-forms"].tap()
        XCTAssertTrue(app.buttons["example-quick-feedback"].waitForExistence(timeout: 5))
        keep(app, "shell-widgets")

        show("aegis", in: app)
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "half a thought")
        keep(app, "shell-aegis")
        XCTAssertFalse(app.buttons["example-quick-feedback"].exists, "Examples can be reached under Aegis")
        show("examples", in: app)
        XCTAssertTrue(app.buttons["example-quick-feedback"].waitForExistence(timeout: 5), "The open group closed")
    }

    func testTheStartPicturesKeepTheirNamesInSightInLandscape() {
        let app = launch(english + withAModel)
        show("aegis", in: app)
        XCUIDevice.shared.orientation = .landscapeLeft
        addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
        let picture = app.buttons["example-projectile"].firstMatch
        XCTAssertTrue(picture.waitForExistence(timeout: 5))
        let page = app.scrollViews.containing(.button, identifier: "example-projectile").firstMatch
        let turned = NSPredicate { _, _ in app.frame.width > app.frame.height }
        wait(for: [expectation(for: turned, evaluatedWith: nil)], timeout: 10)
        keep(app, "shell-aegis-landscape")
        XCTAssertLessThanOrEqual(picture.frame.maxY, page.frame.maxY, "The names are cut off above the composer")
    }

    func testEveryKindOfExampleHasItsList() {
        let app = launch(english)
        app.showExamples()
        XCTAssertTrue(app.buttons["example-kyoto"].firstMatch.waitForExistence(timeout: 5))
        keep(app, "shell-examples")
        for (kind, example) in [("programs", "example-orbits"), ("widgets", "example-hotels-with-photos"), ("answers", "example-mortgage"), ("reports", "example-field-ops-1")] {
            app.buttons["filter-\(kind)"].tap()
            XCTAssertTrue(app.buttons[example].firstMatch.waitForExistence(timeout: 5), "\(kind) has no \(example)")
        }
        app.buttons["filter-widgets"].tap()
        for (group, _) in widgetGroups { XCTAssertTrue(app.buttons["group-\(group)"].waitForExistence(timeout: 5), group) }
    }

    /// Without a model Chat offers the examples and the way to connect one; Back from an example returns.
    func testWithoutAModelChatOffersAnExampleAndTheSettings() {
        let app = launch(english + withoutAModel)
        XCTAssertTrue(app.buttons["chat-setup"].waitForExistence(timeout: 10))
        keep(app, "shell-chat-no-model")
        let tile = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'example-'")).firstMatch
        XCTAssertTrue(tile.waitForExistence(timeout: 5))
        tile.tap()
        XCTAssertTrue(app.buttons["more"].waitForExistence(timeout: 10), "The example did not open")
        app.goBack()
        XCTAssertTrue(app.buttons["chat-setup"].waitForExistence(timeout: 5), "Back did not return to Chat")

        app.buttons["chat-setup"].tap()
        XCTAssertTrue(app.textFields["chat-model"].waitForExistence(timeout: 5))
        // Nothing was typed, so someone here for another setting can save.
        XCTAssertTrue(app.buttons["settings-save"].isEnabled)
        app.textFields["chat-model"].tap()
        app.textFields["chat-model"].typeText("some-model")
        XCTAssertFalse(app.buttons["settings-save"].isEnabled, "A model without an address can be saved")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["chat-setup"].waitForExistence(timeout: 5))
    }

    /// Light or dark applies at once, also to the sheet it is chosen in, and Cancel keeps it.
    func testTheLookAppliesAtOnce() {
        let app = launch(english + withAModel)
        func choose(_ title: String) {
            app.buttons["side-menu"].firstMatch.tap()
            app.buttons["open-settings"].tap()
            let mode = app.buttons["look-mode"].firstMatch
            for _ in 0..<8 where !(mode.exists && mode.isHittable) { app.swipeUp() }
            mode.tap()
            let option = app.buttons[title].firstMatch
            XCTAssertTrue(option.waitForExistence(timeout: 5))
            option.tap()
            sleep(1)
            keep(app, "shell-settings-\(title.lowercased())")
        }
        choose("Dark")
        let sheet = app.screenshot()
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForNonExistence(timeout: 5))
        XCTAssertLessThan(brightness(sheet), 0.4, "The sheet stayed light")
        XCTAssertLessThan(brightness(app.screenshot()), 0.4, "The app stayed light")
        choose("System")
        app.buttons["Cancel"].tap()
    }

    /// The mean brightness of a screenshot, 0 to 1.
    private func brightness(_ shot: XCUIScreenshot) -> Double {
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.interpolationQuality = .high
        context.draw(shot.image.cgImage!, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return Double(Int(pixel[0]) + Int(pixel[1]) + Int(pixel[2])) / 765
    }
}
