import XCTest
@testable import LittlePressSwiftUI

/// The shared grid and flow placement cases from `ui-foundation/surface/contracts/fixtures/renderer/grid-flow-layout.json`,
/// copied into the test bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. Web draws them with
/// CSS Grid and multi-column layout, and Compose asserts the same cases (`GridFlowLayoutConformanceTest.kt`).
final class GridFlowLayoutConformanceTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "grid-flow-layout.json", withExtension: nil, subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func int(_ value: [String: Any], _ key: String) -> Int { (value[key] as? NSNumber)?.intValue ?? 1 }
    private func number(_ value: [String: Any], _ key: String) -> CGFloat { CGFloat((value[key] as? NSNumber)?.doubleValue ?? 0) }

    func testSharedGridCasesHoldOnSwiftUI() throws {
        let grid = try XCTUnwrap(try fixture()["grid"] as? [String: Any])
        for case let entry as [String: Any] in try XCTUnwrap(grid["cases"] as? [Any]) {
            let id = entry["id"] as? String ?? "?"
            let items = try XCTUnwrap(entry["items"] as? [[String: Any]])
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let gap = number(entry, "gap")
            let tracks = StaticGridSizing.columns(width: number(entry, "width"), minimum: number(entry, "minItemWidth"),
                                                  gap: gap, requested: int(entry, "columns"))
            XCTAssertEqual(tracks, int(expect, "tracks"), id)
            let cells = StaticGridSizing.place(tracks: tracks, spans: items.map { (int($0, "columns"), int($0, "rows")) })
            let expected = try XCTUnwrap(expect["cells"] as? [[String: Any]]).map {
                StaticGridCell(column: int($0, "column"), row: int($0, "row"), columnSpan: int($0, "columnSpan"), rowSpan: int($0, "rowSpan"))
            }
            XCTAssertEqual(cells, expected, id)
            let rows = StaticGridSizing.rowHeights(cells: cells, heights: items.map { number($0, "height") }, gap: gap)
            let heights = try XCTUnwrap(expect["rowHeights"] as? [NSNumber]).map { CGFloat($0.doubleValue) }
            XCTAssertEqual(rows.count, heights.count, id)
            for (got, want) in zip(rows, heights) { XCTAssertEqual(got, want, accuracy: 0.01, id) }
        }
    }

    func testSharedFlowCasesHoldOnSwiftUI() throws {
        let flow = try XCTUnwrap(try fixture()["flow"] as? [String: Any])
        for case let entry as [String: Any] in try XCTUnwrap(flow["cases"] as? [Any]) {
            let id = entry["id"] as? String ?? "?"
            let items = try XCTUnwrap(entry["items"] as? [[String: Any]])
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let width = number(entry, "width")
            let gap = number(entry, "gap")
            let tracks = StaticGridSizing.columns(width: width, minimum: number(entry, "minItemWidth"), gap: gap, requested: int(entry, "columns"))
            XCTAssertEqual(tracks, int(expect, "tracks"), id)
            let column = (width - CGFloat(tracks - 1) * gap) / CGFloat(tracks)
            let full = items.map { ($0["fullWidth"] as? NSNumber)?.boolValue == true }
            let heights = items.enumerated().map { index, item in
                max(number(item, "height"), StaticFlowPlacement.minimumHeight(width: full[index] ? width : column, aspectRatio: item["aspectRatio"] as? String))
            }
            let placed = StaticFlowPlacement.place(width: width, tracks: tracks, gap: gap, heights: heights, full: full)
            let wanted = try XCTUnwrap(expect["items"] as? [[String: Any]])
            XCTAssertEqual(placed.items.count, wanted.count, id)
            for (index, (want, got)) in zip(wanted, placed.items).enumerated() {
                XCTAssertEqual(got.column, (want["column"] as? NSNumber)?.intValue, "\(id) item \(index) column")
                XCTAssertEqual(got.y, number(want, "y"), accuracy: 0.01, "\(id) item \(index) y")
                XCTAssertEqual(got.width, number(want, "width"), accuracy: 0.01, "\(id) item \(index) width")
                XCTAssertEqual(got.height, number(want, "height"), accuracy: 0.01, "\(id) item \(index) height")
            }
            XCTAssertEqual(placed.height, number(expect, "height"), accuracy: 0.01, id)
        }
    }
}
