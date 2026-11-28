import XCTest

/// Reads the accessibility tree VoiceOver walks and fails when a control has nothing to announce.
///
/// The Simulator exposes no spoken-output log, so this checks the tree the screen reader reads
/// from, not the synthesised audio. Android checks the same property by dumping Compose's merged
/// semantics in `WidgetAccessibilityTreeTest`; a control with an empty label is announced as an
/// unlabeled button on both platforms.
///
/// Run on a Simulator (the suite needs XCUITest, so it cannot run in `swift test`):
/// `xcodebuild test -project LittlePressDemo.xcodeproj -scheme LittlePressDemo -destination 'platform=iOS Simulator,id=<udid>'`
final class AccessibilityTreeUITests: XCTestCase {
    private var app: XCUIApplication!

    /// Roles a person can operate. Each one is announced with its name, so an empty name makes
    /// the control unreachable by speech.
    private let controlTypes: [XCUIElement.ElementType] = [
        .button, .switch, .textField, .secureTextField, .textView,
        .slider, .segmentedControl, .link, .searchField, .picker, .stepper,
    ]

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launch()
        app.openListRow("Open Flight status")
    }

    func testEveryPresetNamesEachControlItShows() {
        let position = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "1 / [0-9]+")).firstMatch
        XCTAssertTrue(position.waitForExistence(timeout: 10))
        let count = Int(position.label.components(separatedBy: " / ")[1]) ?? 0
        XCTAssertGreaterThan(count, 1)

        // The sample's own chrome, which this test is not about; a preset page has its own bar.
        let chrome = Set(["Next preset", "Previous preset", "Back"])

        for page in 1...count {
            XCTAssertTrue(app.staticTexts["\(page) / \(count)"].waitForExistence(timeout: 10), "Page \(page) did not open")
            let title = app.navigationBars.firstMatch.identifier
            var unnamed: [String] = []
            var controls = 0

            // One snapshot, then filter in Swift. Asking XCUITest per element type fetches the
            // whole tree once per type, which on a long page is slow enough to time out.
            //
            // `exists`, not `isHittable`: a control below the fold is off screen but still in the
            // tree, so a screen reader announces it once the reader scrolls. Counting only
            // hittable controls measured the sample's navigation bar and skipped the widget.
            for element in app.descendants(matching: .any).allElementsBoundByIndex {
                guard controlTypes.contains(element.elementType), element.exists else { continue }
                if chrome.contains(element.label) { continue }
                // Text inside the sample's host report is not a control the reader operates.
                if element.label.hasPrefix("Action ") || element.label.hasPrefix("Edit ") { continue }
                controls += 1
                if element.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    unnamed.append("\(element.elementType.rawValue) at \(element.frame)")
                }
            }

            print("A11Y \(title) page \(page)/\(count): \(controls) controls, \(unnamed.count) unnamed")

            XCTAssertGreaterThan(controls, 0, "\(title) exposed no operable control; the walk never reached the widget.")
            XCTAssertTrue(
                unnamed.isEmpty,
                "\(title) has controls with no name to announce: \(unnamed.joined(separator: ", "))\n\(app.debugDescription.prefix(4_000))"
            )

            if page < count { app.buttons["Next preset"].tap() }
        }
    }

    /// Prints the tree VoiceOver receives, in order, so a failing run shows what is missing.
    func testFlightStatusAnnouncesItsContentInReadingOrder() {
        // The button sits below the fold on a phone, which is why it is not hittable yet; a screen
        // reader still reaches it by scrolling, so scroll rather than wait for it to appear.
        let button = app.buttons["Open boarding pass"]
        XCTAssertTrue(button.waitForExistence(timeout: 10))
        var swipes = 0
        while !button.isHittable && swipes < 10 {
            app.scrollViews.firstMatch.swipeUp(velocity: .slow)
            swipes += 1
        }

        print("A11Y TREE\n\(app.debugDescription)")

        XCTAssertTrue(button.isHittable, "Scrolling did not bring the action button into reach.")
        XCTAssertEqual(button.label, "Open boarding pass")
        XCTAssertTrue(app.staticTexts["Boarding starts in 18 minutes"].exists)
        // The status line must be a readable string, not a run of digits.
        XCTAssertTrue(app.staticTexts["On time"].exists)
    }
}
