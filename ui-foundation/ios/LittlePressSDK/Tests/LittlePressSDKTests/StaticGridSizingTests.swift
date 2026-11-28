import XCTest
@testable import LittlePressSwiftUI

final class StaticGridSizingTests: XCTestCase {
    func testMediumTracksReflowAtTheSameWidthsAsWebAndCompose() {
        XCTAssertEqual(StaticGridSizing.columns(width: 300, minimum: 160, gap: 10, requested: 3), 1)
        XCTAssertEqual(StaticGridSizing.columns(width: 354, minimum: 160, gap: 10, requested: 3), 2)
        XCTAssertEqual(StaticGridSizing.columns(width: 640, minimum: 160, gap: 10, requested: 3), 3)
    }
    func testRequestedColumnsRemainAnUpperBound() {
        XCTAssertEqual(StaticGridSizing.columns(width: 800, minimum: 80, gap: 10, requested: 1), 1)
        XCTAssertEqual(StaticGridSizing.columns(width: 800, minimum: 80, gap: 10, requested: 2), 2)
        XCTAssertEqual(StaticGridSizing.columns(width: 800, minimum: 80, gap: 10, requested: 3), 3)
        XCTAssertEqual(StaticGridSizing.columns(width: 120, minimum: 240, gap: 10, requested: 3), 1)
        XCTAssertEqual(StaticGridSizing.columns(width: 800, minimum: 80, gap: 10, requested: 4), 4)
        XCTAssertEqual(StaticGridSizing.columns(width: 800, minimum: 80, gap: 10, requested: 9), 4)
    }
}
