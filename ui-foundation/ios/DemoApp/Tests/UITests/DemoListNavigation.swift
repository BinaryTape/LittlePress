import XCTest

extension XCUIApplication {
    /// Opens a row of the app's first list, scrolling down to it first. The saved Widget examples
    /// come after the Aegis section and the Whole answer and Report entries, so their first row
    /// ("Open Flight status") starts at the bottom edge of a 6.1-inch screen, and below it on a
    /// shorter screen or with larger text. A row the list has not laid out yet does not exist.
    func openListRow(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
        let list = collectionViews.firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 10), "The list did not appear", file: file, line: line)
        let row = buttons[label]
        for _ in 0..<10 {
            if row.exists && row.isHittable { break }
            list.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(row.exists && row.isHittable, "No row \(label) in the list", file: file, line: line)
        row.tap()
    }
}
