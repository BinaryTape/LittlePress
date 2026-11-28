import XCTest

// Xcode 27.2 supplies the VoiceOver automation SDK; older toolchains keep building the demo.
#if compiler(>=6.4)
@MainActor
final class VoiceOverAcceptanceUITests: XCTestCase {
    func testQueryTransfersVoiceOverFocusToOriginalResult() throws {
        guard #available(iOS 27.0, *) else {
            throw XCTSkip("VoiceOver automation requires iOS 27.")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.openListRow("Open Flight status")
        let lost = app.switches["Simulate a lost action response"]
        XCTAssertTrue(lost.waitForExistence(timeout: 5))
        lost.tap()
        let trigger = app.buttons["Open boarding pass"]
        for _ in 0..<8 {
            if trigger.exists && trigger.isHittable { break }
            app.scrollViews.firstMatch.swipeUp(velocity: .slow)
        }
        trigger.tap()
        let query = app.buttons["Check result"]
        XCTAssertTrue(query.waitForExistence(timeout: 5))
        let voiceOver = XCUIDevice.shared.voiceOverService
        let wasEnabled = voiceOver.isEnabled
        defer { if !wasEnabled { try? voiceOver.disable() } }
        print("VOICEOVER_BEFORE_ENABLE \(voiceOver.debugDescription)")
        try voiceOver.enable()
        XCTAssertTrue(voiceOver.isEnabled)
        print("VOICEOVER_ENABLED \(voiceOver.debugDescription)")
        // Wait for actual navigation on the device home screen, not just the enabled flag.
        XCUIDevice.shared.press(.home)
        var bootstrapError: Error?
        var serviceReady = false
        for _ in 0..<3 {
            do {
                print("VOICEOVER_READY \(try voiceOver.moveForward().utterance)")
                serviceReady = true
                break
            } catch { bootstrapError = error }
        }
        if !serviceReady, let bootstrapError { throw bootstrapError }
        XCTAssertTrue(serviceReady)
        app.activate()
        // A newly enabled service may not have focused an element yet.
        var speech = (try? voiceOver.currentSpeech().utterance) ?? ""
        var foundQuery = speech.contains("Check result")
        for index in 0..<60 {
            if foundQuery { break }
            speech = try voiceOver.moveForward().utterance
            print("VOICEOVER_NAV \(index): \(speech)")
            foundQuery = speech.contains("Check result")
        }
        XCTAssertTrue(foundQuery, "VoiceOver could not reach the query button: \(speech)")
        saveScreenshot(app, name: "voiceover-query")
        query.doubleTap()
        let result = app.staticTexts["The demo Host recorded this action."]
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertFalse(query.exists)
        XCTAssertTrue(trigger.isEnabled)
        let resultSpeech = try voiceOver.currentSpeech().utterance
        print("VOICEOVER_RESULT_FOCUS \(resultSpeech)")
        saveScreenshot(app, name: "voiceover-result")
        XCTAssertTrue(resultSpeech.contains("The demo Host recorded this action."),
                      "VoiceOver focus did not move from query to result: \(resultSpeech)")
    }

    private func saveScreenshot(_ app: XCUIApplication, name: String) {
        let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        try? app.screenshot().pngRepresentation.write(to: directory.appendingPathComponent("\(name).png"))
    }
}
#endif
