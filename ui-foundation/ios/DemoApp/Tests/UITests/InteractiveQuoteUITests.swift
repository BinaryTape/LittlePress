import XCTest

/// Types into the packaged `interactive-quote` preset through the real SwiftUI renderer: the
/// original price, saving and total follow the quantity on the device, and an out-of-range
/// quantity makes them unavailable with one reason at the field. Android checks the same preset
/// in `WidgetPresetSmokeTest`.
final class InteractiveQuoteUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launch()
        app.showExamples()
        let row = app.buttons["Open Interactive quote"]
        for _ in 0..<60 where !(row.exists && row.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(row.isHittable, "Missing the Interactive quote preset")
        row.tap()
    }

    func testTheQuantityRecalculatesTheQuote() {
        XCTAssertTrue(stat("原价", shows: "CNY 290.00").waitForExistence(timeout: 10))
        XCTAssertTrue(stat("总价", shows: "CNY 290.00").exists)

        let quantity = app.textFields["数量, required"]
        XCTAssertTrue(quantity.waitForExistence(timeout: 5))
        replace(quantity, with: "20")
        XCTAssertTrue(stat("原价", shows: "CNY 580.00").waitForExistence(timeout: 5))
        XCTAssertTrue(stat("总价", shows: "CNY 580.00").exists)

        replace(quantity, with: "0")
        XCTAssertTrue(app.staticTexts["请输入 1 到 9999 之间的整数。"].waitForExistence(timeout: 5), "The field does not say why")
        for label in ["原价", "优惠", "总价"] {
            XCTAssertTrue(stat(label, shows: "不可用").exists, "\(label) is not unavailable")
        }
        XCTAssertFalse(stat("总价", shows: "CNY").exists, "An old amount is still shown")
        let unitPrice = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "CNY 29.00")).firstMatch
        XCTAssertTrue(unitPrice.exists, "The unit price does not depend on the quantity")

        replace(quantity, with: "20")
        XCTAssertTrue(stat("总价", shows: "CNY 580.00").waitForExistence(timeout: 5))
        XCTAssertFalse(stat("总价", shows: "不可用").exists)
    }

    /// The element VoiceOver reads for a stat: its value (or "unavailable") together with its label.
    private func stat(_ label: String, shows value: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", value, label)).firstMatch
    }

    private func replace(_ field: XCUIElement, with text: String) {
        field.tap()
        let current = field.value as? String ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: max(current.count, 4)) + text)
        XCTAssertTrue(app.staticTexts["Edit /data/v2 → \(text)"].waitForExistence(timeout: 5), "The edit did not reach the Host")
    }
}
