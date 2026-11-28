import XCTest
@testable import LittlePressSwiftUI

/// The shared `LPTable_Default` placement, column-width and row-height cases from `ui-foundation/surface/contracts/fixtures/renderer/`,
/// copied into this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web
/// renderer and Compose (`AnswerTableLayoutConformanceTest.kt`) assert the same cases.
final class AnswerTableLayoutConformanceTests: XCTestCase {
    func testTheLimitsAreTheOnesTheRendererUses() throws {
        let limits = try XCTUnwrap(fixture()["limits"] as? [String: Any])
        XCTAssertEqual(limits["minColumnWidth"] as? Double, Double(answerTableMinColumn))
        XCTAssertEqual(limits["maxColumnWidth"] as? Double, Double(answerTableMaxColumn))
    }

    func testSharedColumnWidthCasesHoldOnSwiftUI() throws {
        let cases = try XCTUnwrap(fixture()["cases"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for entry in cases {
            let id = entry["id"] as? String ?? "?"
            let rows = try XCTUnwrap(entry["rows"] as? [[[String: Any]]]).map { row in
                row.map { AnswerTableCell(width: CGFloat($0["width"] as? Double ?? 0), colSpan: $0["colSpan"] as? Int ?? 1, rowSpan: $0["rowSpan"] as? Int ?? 1) }
            }
            let layout = answerTableLayout(
                columns: try XCTUnwrap(entry["columns"] as? Int),
                rows: rows,
                containerWidth: CGFloat(try XCTUnwrap(entry["containerWidth"] as? Double)),
                groupStarts: entry["groupStarts"] as? [Int] ?? []
            )
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            let widths = try XCTUnwrap(expect["columnWidths"] as? [Double])
            XCTAssertEqual(widths.count, layout.columnWidths.count, id)
            for (expected, actual) in zip(widths, layout.columnWidths) {
                XCTAssertEqual(Double(actual), expected, accuracy: 0.01, "\(id): column width")
            }
            XCTAssertEqual(layout.scroll, expect["scroll"] as? Bool, id)
            let wrapped = try XCTUnwrap(expect["wrapped"] as? [[Int]]).map { AnswerTableSlot(row: $0[0], column: $0[1]) }
            XCTAssertEqual(layout.wrapped, wrapped, id)
            if let placed = expect["placed"] as? [[Int]] {
                XCTAssertEqual(layout.placed.map { [$0.row, $0.column, $0.rowSpan, $0.colSpan] }, placed, "\(id): placed")
            }
        }
    }

    func testSharedRowHeightCasesHoldOnSwiftUI() throws {
        let cases = try XCTUnwrap(fixture()["rowCases"] as? [[String: Any]])
        XCTAssertFalse(cases.isEmpty)
        for entry in cases {
            let id = entry["id"] as? String ?? "?"
            let rows = try XCTUnwrap(entry["rows"] as? [[[String: Any]]])
            let placed = answerTablePlacement(
                columns: try XCTUnwrap(entry["columns"] as? Int),
                spans: rows.map { $0.map { ($0["colSpan"] as? Int ?? 1, $0["rowSpan"] as? Int ?? 1) } },
                groupStarts: entry["groupStarts"] as? [Int] ?? []
            )
            let heights = placed.map { CGFloat(rows[$0.row][$0.cellIndex]["height"] as? Double ?? 0) }
            let got = answerTableRowHeights(rowCount: rows.count, placed: placed, heights: heights)
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            XCTAssertEqual(placed.map { [$0.row, $0.column, $0.rowSpan, $0.colSpan] }, expect["placed"] as? [[Int]], "\(id): placed")
            let want = try XCTUnwrap(expect["rowHeights"] as? [Double])
            XCTAssertEqual(want.count, got.count, id)
            for (expected, actual) in zip(want, got) {
                XCTAssertEqual(Double(actual), expected, accuracy: 0.01, "\(id): row height")
            }
        }
    }

    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "table-layout.json", withExtension: nil, subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }
}
