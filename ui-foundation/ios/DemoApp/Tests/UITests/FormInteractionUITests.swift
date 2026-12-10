import XCTest

/// Taps the form controls of the packaged `workshop-registration` preset through the real
/// SwiftUI renderer, the way a person would. Each edit reaches the demo's "Host received"
/// report, so a control that ignores a tap fails here even when dragging it still works.
///
/// Run on a Simulator:
/// `xcodebuild test -project LittlePressDemo.xcodeproj -scheme LittlePressDemo -destination 'platform=iOS Simulator,id=<udid>'`
///
/// With `TEST_RUNNER_LP_SCREENSHOT_DIR=<dir>` set, the walkthrough test pauses at each
/// checkpoint, writes `<dir>/<name>.request` and waits for a host script to save
/// `<dir>/<name>.png` (for example with `xcrun simctl io <udid> screenshot`).
final class FormInteractionUITests: XCTestCase {
    private var app: XCUIApplication!

    private let consentLabel = "I agree to receive workshop updates, required"

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launch()
        app.showExamples()
        openPreset("Workshop registration")
    }

    // MARK: - A tap changes every control type

    func testTapTogglesRequiredCheckbox() {
        openTab("Preferences")
        let consent = app.switches[consentLabel]
        reveal(consent)
        XCTAssertEqual(consent.value as? String, "0")
        tapKnob(consent)
        expectEdit("/data/form/consent", "true")
        XCTAssertEqual(consent.value as? String, "1")
    }

    func testTapTogglesEveryMultiSelectOption() {
        openTab("Preferences")
        // "UI design" starts on and is the option a refused submit would focus.
        let first = app.switches["UI design"]
        reveal(first)
        XCTAssertEqual(first.value as? String, "1")
        tapKnob(first)
        expectEdit("/data/form/topics", "[]")
        XCTAssertEqual(first.value as? String, "0")

        let second = app.switches["Accessible interfaces"]
        reveal(second)
        tapKnob(second)
        expectEdit("/data/form/topics", "[\"accessibility\"]")
        XCTAssertEqual(second.value as? String, "1")
    }

    func testTapSelectsRadioOption() {
        openTab("Preferences")
        let inPerson = app.buttons["In person"]
        reveal(inPerson)
        inPerson.tap()
        expectEdit("/data/form/attendance", "in-person")
        let online = app.buttons["Online"]
        online.tap()
        expectEdit("/data/form/attendance", "online")
    }

    func testSliderMovesByDrag() {
        openTab("Preferences")
        let slider = app.sliders["Years of experience"]
        reveal(slider)
        slider.adjust(toNormalizedSliderPosition: 0.8)
        let edit = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Edit /data/form/experience → ")).firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 5), "The slider did not report an edit")
    }

    func testMenuPickerOpensAndChooses() {
        // Named once by its label, then its value: "Language, required, English".
        let picker = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Language, required'")).firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5), "Buttons: \(app.buttons.allElementsBoundByIndex.map(\.label))")
        XCTAssertFalse(picker.label.hasPrefix("Language, Language"), "The picker says its name twice: \(picker.label)")
        reveal(picker)
        picker.tap()
        let chinese = app.buttons["简体中文"]
        XCTAssertTrue(chinese.waitForExistence(timeout: 5), "The picker menu did not open")
        chinese.tap()
        expectEdit("/data/form/language", "zh")
    }

    func testTextFieldsAcceptTyping() {
        let note = app.textViews["What would you like to learn?"]
        reveal(note)
        note.tap()
        note.typeText("C")
        expectEdit("/data/form/note", "C")

        let date = app.textFields["Session date, required"]
        reveal(date)
        date.tap()
        date.typeText("1")
        expectEdit("/data/form/date", "2026-10-121")
    }

    // MARK: - Return moves to the next text field

    func testReturnMovesToNextTextField() {
        let date = app.textFields["Session date, required"]
        reveal(date)
        date.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "The field did not take keyboard focus")
        let pager = app.buttons["Next preset"]
        // The demo's pager would float above the software keyboard over the field; it steps aside.
        // A keyboard element alone does not mean the keyboard is on screen: while the Simulator's
        // hardware keyboard is attached and the `AutomaticMinimizationEnabled` keyboard preference
        // is on, iOS keeps the software keyboard below the screen and posts no keyboard
        // notifications. Nothing covers the field then, so the pager stays.
        if waitFor(keyboard, timeout: 3, { $0.exists && $0.frame.minY < self.app.frame.maxY }) {
            XCTContext.runActivity(named: "Software keyboard on screen: the pager steps aside") { _ in
                XCTAssertTrue(waitFor(pager, timeout: 3) { !$0.exists }, "The pager covers the keyboard area")
            }
        } else {
            XCTContext.runActivity(named: "Software keyboard kept below the screen: the pager stays") { _ in
                XCTAssertTrue(pager.exists, "The pager hid although no keyboard covers the screen")
            }
        }
        // The Return key says Next while another text field follows in this panel.
        XCTAssertTrue(returnKey("next").exists, "Return key is not labelled Next")
        app.typeText("\n")
        // What is typed next lands in the following field, so focus moved there.
        app.typeText("5")
        expectEdit("/data/form/time", "09:305")
        // The last text field in its panel says Done and ends editing.
        XCTAssertTrue(returnKey("done").exists, "Return key is not labelled Done on the last field")
        app.typeText("\n")
        XCTAssertTrue(waitFor(app.keyboards.firstMatch, timeout: 3) { !$0.exists }, "Return on the last field kept the keyboard")
        XCTAssertTrue(app.buttons["Next preset"].waitForExistence(timeout: 3), "The pager did not come back")
    }

    // MARK: - A refused submit shows the failing control

    func testRefusedSubmitScrollsFailingToggleClearOfPager() {
        let submit = app.buttons["Submit registration"]
        reveal(submit)
        submit.tap()
        // The consent checkbox is the first failing field, at the bottom of the other tab.
        let consent = app.switches[consentLabel]
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        let message = app.staticTexts["This field is required."]
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        let pagerTop = app.buttons["Next preset"].frame.minY
        XCTAssertTrue(waitFor(message, timeout: 3) { $0.frame.maxY <= pagerTop && $0.frame.minY >= 0 },
                      "The error message stayed behind the pager: \(message.frame) vs pager top \(pagerTop)")
        XCTAssertLessThanOrEqual(consent.frame.maxY, pagerTop)
        XCTAssertGreaterThanOrEqual(consent.frame.minY, app.navigationBars.firstMatch.frame.maxY)
    }

    // MARK: - Screenshot walkthrough

    /// Evidence for a manual review; it asserts what the checkpoints show.
    func testWalkthroughCheckpoints() throws {
        guard ProcessInfo.processInfo.environment["LP_SCREENSHOT_DIR"] != nil else {
            throw XCTSkip("Set TEST_RUNNER_LP_SCREENSHOT_DIR to capture the walkthrough")
        }
        let date = app.textFields["Session date, required"]
        reveal(date)
        date.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(returnKey("next").exists)
        sleep(1)
        checkpoint("04-keyboard-next")
        app.typeText("\n")
        XCTAssertTrue(returnKey("done").waitForExistence(timeout: 3))
        app.typeText("\n")
        XCTAssertTrue(waitFor(app.keyboards.firstMatch, timeout: 3) { !$0.exists })

        let submit = app.buttons["Submit registration"]
        reveal(submit)
        submit.tap()
        let consent = app.switches[consentLabel]
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["This field is required."].waitForExistence(timeout: 5))
        sleep(1)
        checkpoint("02-failing-toggle-revealed")
        checkpoint("03-asterisk-on-last-line")

        tapKnob(consent)
        expectEdit("/data/form/consent", "true")
        checkpoint("01-toggle-switched-by-tap")
    }

    // MARK: - Helpers

    private func openPreset(_ title: String) {
        let row = app.buttons["Open \(title)"]
        let list = app.collectionViews.firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 10))
        var swipes = 0
        while !(row.exists && row.isHittable) && swipes < 30 {
            list.swipeUp(velocity: .slow)
            swipes += 1
        }
        row.tap()
        XCTAssertTrue(app.buttons["Submit registration"].waitForExistence(timeout: 10) || app.buttons["Session"].exists)
    }

    private func openTab(_ label: String) {
        let tab = app.buttons[label]
        reveal(tab)
        tab.tap()
    }

    /// Scrolls the preset until `element` sits fully above the pager bar or the keyboard.
    private func reveal(_ element: XCUIElement) {
        let scroll = app.scrollViews.firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: 5), "Missing \(element)")
        var attempts = 0
        while attempts < 12 {
            // The higher of the pager and an on-screen keyboard limits the view. A keyboard kept
            // below the screen (see testReturnMovesToNextTextField) leaves the pager in place.
            var bottom = app.frame.maxY
            let keyboard = app.keyboards.firstMatch
            if keyboard.exists { bottom = min(bottom, keyboard.frame.minY) }
            let pager = app.buttons["Next preset"]
            if pager.exists { bottom = min(bottom, pager.frame.minY) }
            let top = app.navigationBars.firstMatch.frame.maxY
            if element.frame.minY >= top && element.frame.maxY <= bottom { return }
            if element.frame.maxY > bottom { scroll.swipeUp(velocity: .slow) } else { scroll.swipeDown(velocity: .slow) }
            attempts += 1
        }
    }

    /// Taps the switch itself, not its label: the knob is at the trailing edge of the row.
    private func tapKnob(_ toggle: XCUIElement) {
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5)).withOffset(CGVector(dx: -24, dy: 0)).tap()
    }

    private func expectEdit(_ path: String, _ value: String) {
        let edit = app.staticTexts["Edit \(path) → \(value)"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5), "No edit \(path) → \(value); report shows: \(reportedEdits())")
    }

    private func reportedEdits() -> [String] {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Edit '")).allElementsBoundByIndex.map(\.label)
    }

    private func returnKey(_ label: String) -> XCUIElement {
        app.keyboards.buttons.matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
    }

    private func waitFor(_ element: XCUIElement, timeout: TimeInterval, _ condition: @escaping (XCUIElement) -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if condition(element) { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        } while Date() < deadline
        return condition(element)
    }

    private func checkpoint(_ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["LP_SCREENSHOT_DIR"] else { return }
        let request = URL(fileURLWithPath: directory).appendingPathComponent("\(name).request")
        let image = URL(fileURLWithPath: directory).appendingPathComponent("\(name).png")
        try? FileManager.default.removeItem(at: image)
        FileManager.default.createFile(atPath: request.path, contents: Data())
        let deadline = Date().addingTimeInterval(30)
        while !FileManager.default.fileExists(atPath: image.path) && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: image.path), "No screenshot for \(name)")
    }
}
