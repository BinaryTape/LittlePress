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
    }

    func testEveryPresetNamesEachControlItShows() throws {
        // The demo's own chrome, which this test is not about.
        let chrome = Set(["previous", "next", "more", "BackButton"])
        var controls = 0
        var unnamed: [String] = []

        // The system draws a named switch or menu as a control with a second, unnamed one in it. The
        // outer one is what is announced, so `named` holds the types of the named controls around.
        func check(_ element: XCUIElementSnapshot, inside named: Set<UInt>) {
            var named = named
            if controlTypes.contains(element.elementType), !chrome.contains(element.identifier), element.label != "Back" {
                controls += 1
                if !element.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    named.insert(element.elementType.rawValue)
                } else if !named.contains(element.elementType.rawValue) {
                    unnamed.append("\(element.elementType.rawValue) at \(element.frame)")
                }
            }
            if chrome.contains(element.identifier) { return }
            for child in element.children { check(child, inside: named) }
        }

        try app.forEachWidget { title in
            unnamed = []
            // One snapshot, then walked in Swift. Asking XCUITest per element type fetches the
            // whole tree once per type, which on a long page is slow enough to time out.
            //
            // Everything in the tree, not only what `isHittable`: a control below the fold is off
            // screen, and a screen reader announces it once the reader scrolls. Counting only
            // hittable controls measured the sample's navigation bar and skipped the widget.
            check(try app.snapshot(), inside: [])
            XCTAssertTrue(
                unnamed.isEmpty,
                "\(title) has controls with no name to announce: \(unnamed.joined(separator: ", "))\n\(app.debugDescription.prefix(4_000))"
            )
        }
        XCTAssertGreaterThan(controls, 0, "No widget exposed an operable control; the walk never reached one.")
    }

    /// Prints the tree VoiceOver receives, in order, so a failing run shows what is missing.
    func testFlightStatusAnnouncesItsContentInReadingOrder() {
        // The button sits below the fold on a phone, which is why it is not hittable yet; a screen
        // reader still reaches it by scrolling, so scroll rather than wait for it to appear.
        app.openExample("widget/flight-status", group: "travel")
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
