import XCTest
import UIKit

/// Uses real packaged games, the sample list and the system screenshot API.
final class GameChatUITests: XCTestCase {
    func testAegisExamplesAreBuiltIn() {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        app.showExamples()
        XCTAssertTrue(app.staticTexts["Built-in examples"].waitForExistence(timeout: 15))
        keep(app, "aegis-examples")
        for (title, start) in [("Neon Breaker", "Start"), ("Snake Garden", "Start / continue")] {
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch.tap()
            XCTAssertTrue(app.navigationBars["Aegis"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.webViews.buttons[start].waitForExistence(timeout: 25))
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.staticTexts["Built-in examples"].waitForExistence(timeout: 5))
        }
        // The saved Widget examples are their own section, below the ones grouped by what they need.
        let saved = app.staticTexts["Saved widget examples"]
        for _ in 0..<8 where !saved.exists { app.collectionViews.firstMatch.swipeUp(velocity: .slow) }
        XCTAssertTrue(saved.exists)
    }

    /// Quick repeated taps on a game control are game input, not WebKit's double-tap zoom.
    /// Before the runtime set `touch-action: manipulation`, quick taps zoomed the page to 1.6x.
    /// Double-tap zoom toggles, so check after every pair rather than after a burst.
    func testRapidTapsOnAControlDoNotZoomTheProgram() {
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        app.showExamples()
        let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Neon Breaker")).firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 15))
        entry.tap()
        let start = app.webViews.buttons["Start"]
        XCTAssertTrue(start.waitForExistence(timeout: 25))
        if !start.isHittable { app.swipeUp() }
        let reference = app.webViews.buttons["Zoom out"]
        let before = reference.frame
        let control = app.webViews.buttons["Move right"].frame
        let point = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: control.midX, dy: control.midY))
        for _ in 0..<6 {
            point.tap()
            point.tap()
            Thread.sleep(forTimeInterval: 0.6)
            XCTAssertEqual(reference.frame.width, before.width, accuracy: 0.5, "Quick taps must not zoom the program page")
            XCTAssertEqual(reference.frame.minY, before.minY, accuracy: 0.5, "Quick taps must not move the program page")
        }
        keep(app, "neon-breaker-after-rapid-taps")
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
    func testBothGamesInChatCanPauseRestartAndReenter() {
        continueAfterFailure = false
        for (id, title, start) in [("neon-breaker", "Neon Breaker", "Start"), ("snake", "Snake Garden", "Start / continue")] {
            let app = XCUIApplication()
            app.launchArguments += ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
            app.launch()
        app.showExamples()
            XCTAssertTrue(app.staticTexts["Built-in examples"].waitForExistence(timeout: 15))
            keep(app, "aegis-examples")
            let entry = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
            XCTAssertTrue(entry.waitForExistence(timeout: 15))
            entry.tap()
            XCTAssertTrue(app.staticTexts["Let’s play \(title)."].waitForExistence(timeout: 5))
            let launch = app.webViews.buttons[start]
            XCTAssertTrue(launch.waitForExistence(timeout: 25))
            if !launch.isHittable { app.swipeUp() }
            verifyMotion(in: app, game: id, start: start)
            if !launch.isHittable { app.swipeUp() }
            // Neon Breaker loses an unmoved ball in ~1.36 s and reverts from Pause to Start; two
            // separate XCTest taps incur ~2–4 s of idle/query overhead between taps, so the second
            // tap can relaunch a new ball (or miss Snake's narrower Pause button at midX). A single
            // doubleTap on the left side of the control button delivers both clicks within ~100 ms
            // (touch-action: manipulation prevents zoom) and lands inside Start, Start / continue,
            // and Pause alike.
            let bounds = launch.frame
            let control = app.coordinate(withNormalizedOffset: .zero).withOffset(
                CGVector(dx: bounds.minX + min(bounds.width / 2, 22), dy: bounds.midY)
            )
            control.doubleTap()
            XCTAssertTrue(
                app.webViews.staticTexts
                    .matching(NSPredicate(format: "label CONTAINS %@", "paused."))
                    .firstMatch
                    .waitForExistence(timeout: 5),
                "\(id) must enter paused state after Start -> Pause"
            )
            XCTAssertTrue(app.webViews.buttons[id == "snake" ? "Start / continue" : "Continue / play again"].waitForExistence(timeout: 5))
            app.swipeDown()
            let pausedRegion = canvasRegion(in: app)
            let pausedPixels = sampleCanvas(in: pausedRegion).pixels
            Thread.sleep(forTimeInterval: 0.25)
            XCTAssertEqual(sampleCanvas(in: pausedRegion).pixels, pausedPixels, "Paused canvas must stop changing actual system pixels")
            keep(app, "\(id)-chat-paused")
            app.buttons["Restart"].tap()
            XCTAssertTrue(app.webViews.buttons[start].waitForExistence(timeout: 25))
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(entry.waitForExistence(timeout: 10))
            entry.tap()
            XCTAssertTrue(app.webViews.buttons[start].waitForExistence(timeout: 25))
            keep(app, "\(id)-chat-reentered")
            app.terminate()
        }
    }


    private var screenPointSize = CGSize.zero

    private func canvasRegion(in app: XCUIApplication) -> CGRect {
        screenPointSize = app.frame.size
        let web = app.webViews.firstMatch.frame
        let zoom = app.webViews.buttons["Zoom out"].frame
        let top = max(web.minY + 65, app.navigationBars.firstMatch.frame.maxY + 1)
        let region = CGRect(x: web.minX + 14, y: top, width: web.width - 28, height: zoom.minY - 8 - top)
        XCTAssertGreaterThan(region.width, 20)
        XCTAssertGreaterThan(region.height, 80)
        return region
    }

    private func sampleCanvas(in region: CGRect) -> (pixels: Data, width: Int, scaleX: CGFloat, scaleY: CGFloat) {
        let original = XCUIScreen.main.screenshot().image.cgImage!
        let scaleX = CGFloat(original.width) / screenPointSize.width
        let scaleY = CGFloat(original.height) / screenPointSize.height
        let pixels = CGRect(x: region.minX * scaleX, y: region.minY * scaleY,
                            width: region.width * scaleX, height: region.height * scaleY).integral
        let cropped = original.cropping(to: pixels)!
        var bytes = [UInt8](repeating: 0, count: cropped.width * cropped.height * 4)
        bytes.withUnsafeMutableBytes { buffer in
            let context = CGContext(data: buffer.baseAddress, width: cropped.width, height: cropped.height,
                                    bitsPerComponent: 8, bytesPerRow: cropped.width * 4,
                                    space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)!
            context.draw(cropped, in: CGRect(x: 0, y: 0, width: cropped.width, height: cropped.height))
        }
        return (Data(bytes), cropped.width, scaleX, scaleY)
    }

    private func blueCenter(in region: CGRect) -> CGPoint {
        let sample = sampleCanvas(in: region)
        let bytes = [UInt8](sample.pixels)
        var count = 0, totalX = 0, totalY = 0
        for index in stride(from: 0, to: bytes.count, by: 4) {
            let red = Int(bytes[index]), green = Int(bytes[index + 1]), blue = Int(bytes[index + 2])
            // The game palette gives only the paddle / snake head this bright blue.
            if blue > 225 && red > 70 && red < 170 && green > 150 && green < 215 {
                count += 1
                totalX += (index / 4) % sample.width
                totalY += (index / 4) / sample.width
            }
        }
        XCTAssertGreaterThan(count, 10, "The actual canvas must contain its paddle or snake head")
        return CGPoint(x: Double(totalX) / Double(max(1, count)) / sample.scaleX,
                       y: Double(totalY) / Double(max(1, count)) / sample.scaleY)
    }

    private func verifyMotion(in app: XCUIApplication, game: String, start: String) {
        let launch = app.webViews.buttons[start]
        var region = canvasRegion(in: app)
        if game == "neon-breaker" {
            let strip = CGRect(x: region.minX, y: region.maxY - 80, width: region.width, height: 65)
            let before = blueCenter(in: strip)
            app.webViews.buttons["Move right"].tap()
            region = canvasRegion(in: app)
            let movedStrip = CGRect(x: region.minX, y: region.maxY - 80, width: region.width, height: 65)
            XCTAssertGreaterThan(blueCenter(in: movedStrip).x, before.x + 5, "Right must move the real paddle")
        } else {
            app.webViews.buttons["Down"].tap()
            region = canvasRegion(in: app)
        }
        let before = game == "snake" ? blueCenter(in: region) : .zero
        let bounds = launch.frame
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: bounds.midX, dy: bounds.midY)).tap()
        let first = sampleCanvas(in: region).pixels
        Thread.sleep(forTimeInterval: 0.25)
        XCTAssertNotEqual(sampleCanvas(in: region).pixels, first, "The actual game canvas must animate")
        if game == "snake" {
            let after = blueCenter(in: region)
            // The RGBA conversion preserves the CGImage's top-to-bottom row order.
            XCTAssertGreaterThan(after.y, before.y + 3, "Down must move the actual snake downward")
            XCTAssertLessThan(abs(after.x - before.x), 3, "Down must replace the default horizontal direction")
        }
        keep(app, "\(game)-system-motion")
        app.buttons["Restart"].tap()
        XCTAssertTrue(launch.waitForExistence(timeout: 25))
    }
}
