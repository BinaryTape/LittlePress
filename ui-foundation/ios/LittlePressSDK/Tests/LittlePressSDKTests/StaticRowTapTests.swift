import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// A flights list (stack rows), a hotel list (card rows), a list-row list, a composed text list,
/// an ordinary horizontal stack and a card outside any list. `tapping` names the components that
/// carry a `tapAction`; the drawn rows are in `StaticRowTapRenderTests`.
enum RowTapFixture {
    static func bundle(tapping: Set<String>, flights: [[String: Any]] = flights, updates: [[String: Any]] = []) throws -> Data {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let model: [String: Any] = ["data": ["flights": flights, "hotels": hotels]]
        let create: [String: Any] = ["surfaceId": "test", "catalogId": "catalog", "components": components(tapping: tapping), "dataModel": model]
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": create]] + updates
        return try JSONSerialization.data(withJSONObject: ["surface_id": "test", "catalog": ["id": "catalog"], "protocol": pin, "messages": messages])
    }
    static let flights: [[String: Any]] = [
        ["id": "f-1", "times": "07:40 → 10:15", "detail": "Nonstop · 2h 35m", "price": "$1,295"],
        ["id": "f-2", "times": "12:05 → 14:40", "detail": "1 stop · 4h 10m", "price": "$980"],
    ]
    static let hotels: [[String: Any]] = [["id": "h-1", "name": "Hanami Machiya Inn"], ["id": "h-2", "name": "Casa Limone"]]
    /// Every component here that may carry a `tapAction` but must ignore it.
    static let ignored: Set<String> = ["banner", "flight_info", "hotel_head", "standalone", "flights", "note_row"]

    static func components(tapping: Set<String>) -> [[String: Any]] {
        var list: [[String: Any]] = [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["banner", "flights", "hotels", "plain", "notes", "standalone"]],
            ["id": "banner", "component": "LPStack_Default", "axis": "horizontal", "children": ["banner_text"]],
            ["id": "banner_text", "component": "LPText_Default", "text": "Outside"],
            ["id": "flights", "component": "LPStack_Default", "axis": "vertical", "gap": "sm", "children": ["componentId": "flight_row", "path": "/data/flights"]],
            ["id": "flight_row", "component": "LPStack_Default", "axis": "horizontal", "gap": "md", "align": "center", "justify": "between", "wrap": false,
             "children": ["flight_info", "flight_price"]],
            ["id": "flight_info", "component": "LPStack_Default", "axis": "vertical", "gap": "xs", "children": ["flight_times", "flight_detail"]],
            ["id": "flight_times", "component": "LPText_Default", "text": ["path": "times"]],
            ["id": "flight_detail", "component": "LPText_Default", "role": "caption", "text": ["path": "detail"]],
            ["id": "flight_price", "component": "LPStat_Default", "value": ["path": "price"], "label": "per person"],
            ["id": "hotels", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "hotel_card", "path": "/data/hotels"]],
            ["id": "hotel_card", "component": "LPCard_Default", "padding": "compact", "children": ["hotel_head"]],
            ["id": "hotel_head", "component": "LPStack_Default", "axis": "horizontal", "children": ["hotel_name", "hotel_chip"]],
            ["id": "hotel_name", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "hotel_chip", "component": "LPChip_Default", "label": "Free cancellation", "tone": "positive"],
            ["id": "plain", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "plain_row", "path": "/data/hotels"]],
            ["id": "plain_row", "component": "LPListRow_Default", "title": ["path": "name"]],
            ["id": "notes", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "note_row", "path": "/data/hotels"]],
            ["id": "note_row", "component": "LPText_Default", "text": ["path": "name"]],
            ["id": "standalone", "component": "LPCard_Default", "children": ["standalone_text"]],
            ["id": "standalone_text", "component": "LPText_Default", "text": "A card outside any list"],
        ]
        for index in list.indices {
            let id = list[index]["id"] as! String
            if tapping.contains(id) {
                list[index]["tapAction"] = ["event": ["name": "\(id).open", "context": ["id": ["path": "id"], "_littlepress": ["handler": "host", "risk": "low"]]]]
            }
        }
        return list
    }

    static func find(_ node: StaticNode, _ id: String) -> StaticNode? {
        if node.id == id { return node }
        for child in node.children { if let found = find(child, id) { return found } }
        return nil
    }
}

/// R7 tappable composed rows: which node honours a `tapAction`, and what activating it sends.
@MainActor final class StaticRowTapTests: XCTestCase {
    private func node(_ surface: StaticSurface, _ id: String, file: StaticString = #filePath, line: UInt = #line) throws -> StaticNode {
        try XCTUnwrap(RowTapFixture.find(surface.root, id), "No \(id)", file: file, line: line)
    }

    func testTheDecoderMarksTheRowItselfButNothingInsideOrOutsideIt() throws {
        let surface = try WidgetSurfaceDecoder.decode(RowTapFixture.bundle(tapping: [])).surface
        for id in ["flight_row@/data/flights/1", "hotel_card@/data/hotels/0", "note_row@/data/hotels/0"] {
            XCTAssertTrue(try node(surface, id).composedRowRoot, "\(id) is a composed row")
        }
        for id in ["root", "banner", "flights", "standalone", "flight_info@/data/flights/0", "flight_times@/data/flights/0",
                   "hotel_head@/data/hotels/1", "plain_row@/data/hotels/0"] {
            XCTAssertFalse(try node(surface, id).composedRowRoot, "\(id) is not the root of a composed row")
        }
    }

    func testOnlyTheRootStackOrCardOfAComposedRowIsTappable() throws {
        let surface = try WidgetSurfaceDecoder.decode(RowTapFixture.bundle(tapping: RowTapFixture.ignored.union(["flight_row", "hotel_card"]))).surface
        for id in ["flight_row@/data/flights/0", "flight_row@/data/flights/1", "hotel_card@/data/hotels/0", "hotel_card@/data/hotels/1"] {
            XCTAssertTrue(StaticComposedRows.tapsRow(try node(surface, id)), "\(id) is one control")
        }
        // A stack or card outside a composed row, a stack nested inside one and a composed row
        // whose root is not a stack or card all ignore the field.
        for id in ["banner", "flights", "standalone", "flight_info@/data/flights/0", "hotel_head@/data/hotels/0", "note_row@/data/hotels/0"] {
            let node = try node(surface, id)
            XCTAssertNotNil(node.actions["tapAction"], "\(id) declares it")
            XCTAssertFalse(StaticComposedRows.tapsRow(node), "\(id) ignores it")
        }
        // An `lp.list-row` row is not a composed row; it keeps its own tappable row.
        let listRow = try WidgetSurfaceDecoder.decode(RowTapFixture.bundle(tapping: ["plain_row"])).surface
        XCTAssertFalse(StaticComposedRows.tapsRow(try node(listRow, "plain_row@/data/hotels/0")))
    }

    func testRowsWithoutATapActionAreNotTappable() throws {
        let surface = try WidgetSurfaceDecoder.decode(RowTapFixture.bundle(tapping: [])).surface
        for id in ["flight_row@/data/flights/0", "hotel_card@/data/hotels/1"] {
            let node = try node(surface, id)
            XCTAssertTrue(node.actions.isEmpty)
            XCTAssertFalse(StaticComposedRows.tapsRow(node), id)
        }
    }

    func testAPreviewHasNoTappableRowsBecauseItHasNoActions() throws {
        let preview = try StaticSurfaceDecoder.decode(RowTapFixture.bundle(tapping: ["flight_row", "hotel_card"]))
        let row = try node(preview, "flight_row@/data/flights/0")
        XCTAssertTrue(row.composedRowRoot)
        XCTAssertTrue(row.actions.isEmpty)
        XCTAssertFalse(StaticComposedRows.tapsRow(row))
    }

    func testTheRowSendsItsItemAndItsStateFollowsTheItem() async throws {
        let surface = try WidgetSurfaceDecoder.decode(RowTapFixture.bundle(tapping: ["flight_row"])).surface
        let first = try node(surface, "flight_row@/data/flights/0"), second = try node(surface, "flight_row@/data/flights/1")
        let binding = try XCTUnwrap(second.actions["tapAction"])
        XCTAssertEqual(binding.name, "flight_row.open")
        XCTAssertEqual(binding.payload as? [String: String], ["id": "f-2"])
        XCTAssertEqual(binding.metadata as? [String: String], ["handler": "host", "risk": "low"])
        // R5: keyed by the component and what the row sends, not by its position.
        XCTAssertEqual(second.actionIdentity, #"flight_row@{"id":"f-2"}"#)
        XCTAssertEqual(first.actionIdentity, #"flight_row@{"id":"f-1"}"#)
        let reorder: [String: Any] = ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": "/data/flights", "value": Array(RowTapFixture.flights.reversed())]]
        let reordered = try WidgetSurfaceDecoder.decode(RowTapFixture.bundle(tapping: ["flight_row"], updates: [reorder])).surface
        XCTAssertEqual(try node(reordered, "flight_row@/data/flights/0").actionIdentity, second.actionIdentity)
    }
}
