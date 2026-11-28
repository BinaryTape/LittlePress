import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@MainActor private final class FailingHost: WidgetActionHandler {
    func canHandle(_ action: WidgetAction) throws -> Bool { true }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        .failed(code: "sold_out", message: "Sold out.", retryable: false)
    }
}

/// Composed list rows (a template that is not `lp.list-row`): the decoder's marks and the
/// layout and action decisions the SwiftUI renderer takes from them. Web and Compose follow the
/// same rules; the drawn result is in the SwiftUI preview worker screenshots.
@MainActor final class StaticComposedRowsTests: XCTestCase {
    private func bundle(_ components: [[String: Any]], _ model: Any, hints: [String: Any] = [:], updates: [[String: Any]] = []) throws -> Data {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        var create: [String: Any] = ["surfaceId": "test", "catalogId": "catalog", "components": components, "dataModel": model]
        if !hints.isEmpty { create["metadata"] = ["extensions": ["littlepress": hints]] }
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": create]] + updates
        return try JSONSerialization.data(withJSONObject: ["surface_id": "test", "catalog": ["id": "catalog"], "protocol": pin, "messages": messages])
    }
    private func find(_ node: StaticNode, _ id: String) -> StaticNode? {
        if node.id == id { return node }
        for child in node.children { if let found = find(child, id) { return found } }
        return nil
    }
    private func node(_ surface: StaticSurface, _ id: String, file: StaticString = #filePath, line: UInt = #line) throws -> StaticNode {
        try XCTUnwrap(find(surface.root, id), "No \(id)", file: file, line: line)
    }

    /// A flights list (stack rows), a hotel list (card rows) and a list-row list, plus an
    /// ordinary horizontal stack with an image outside any template.
    private var components: [[String: Any]] {
        [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["banner", "flights", "hotels", "plain"]],
            ["id": "banner", "component": "LPStack_Default", "axis": "horizontal", "children": ["banner_image", "banner_text"]],
            ["id": "banner_image", "component": "LPImage_Default", "source": "https://example.com/a.png", "alt": "A"],
            ["id": "banner_text", "component": "LPText_Default", "text": "Outside"],
            ["id": "flights", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "flight_row", "path": "/data/flights"]],
            ["id": "flight_row", "component": "LPStack_Default", "axis": "horizontal", "justify": "between", "wrap": false,
             "children": ["flight_thumb", "flight_info", "flight_cabin", "flight_price"]],
            ["id": "flight_thumb", "component": "LPImage_Default", "source": ["path": "image"], "alt": ["path": "times"], "caption": "Hidden"],
            ["id": "flight_info", "component": "LPStack_Default", "axis": "vertical", "children": ["flight_times", "flight_logo"]],
            ["id": "flight_times", "component": "LPText_Default", "text": ["path": "times"]],
            ["id": "flight_logo", "component": "LPImage_Default", "source": ["path": "image"], "alt": "Logo"],
            ["id": "flight_cabin", "component": "LPChip_Default", "label": ["path": "cabin"]],
            ["id": "flight_price", "component": "LPStat_Default", "value": ["path": "price"]],
            ["id": "hotels", "component": "lp.stack", "axis": "vertical", "children": ["componentId": "hotel_card", "path": "/data/hotels"]],
            ["id": "hotel_card", "component": "lp.card", "children": ["hotel_image", "hotel_head", "hotel_view"]],
            ["id": "hotel_image", "component": "lp.image", "source": ["path": "image"], "alt": "Hotel"],
            ["id": "hotel_head", "component": "lp.stack", "axis": "horizontal", "children": ["hotel_tag", "hotel_icon"]],
            ["id": "hotel_tag", "component": "lp.chip", "label": ["path": "name"]],
            ["id": "hotel_icon", "component": "lp.icon", "name": "map-pin"],
            ["id": "hotel_view", "component": "LPButton_Default", "label": "View",
             "accessibility": ["description": ["path": "name"]],
             "tapAction": ["event": ["name": "hotel.open", "context": ["id": ["path": "id"], "_littlepress": ["loadingBehavior": "component"]]]]],
            ["id": "plain", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "plain_row", "path": "/data/flights"]],
            ["id": "plain_row", "component": "LPListRow_Default", "title": ["path": "times"],
             "tapAction": ["event": ["name": "flight.open", "context": ["id": ["path": "id"]]]]],
        ]
    }
    private var hotels: [[String: Any]] {
        [["id": "h-1", "name": "Hanami", "image": "https://example.com/h1.png"],
         ["id": "h-2", "name": "Karasuma", "image": "https://example.com/h2.png"],
         ["id": "h-3", "name": "Casa Limone", "image": "https://example.com/h3.png"]]
    }
    private var model: [String: Any] {
        ["data": [
            "flights": [["id": "f-1", "times": "07:40 → 10:15", "cabin": "Economy", "price": "$1,295", "image": "https://example.com/f.png"]],
            "hotels": hotels,
        ]]
    }

    func testTheDecoderMarksComposedRowsAndTheirRepeatingStacksOnly() throws {
        let surface = try StaticSurfaceDecoder.decode(bundle(components, model))
        for id in ["root", "banner", "banner_image", "flights", "hotels", "plain", "plain_row@/data/flights/0"] {
            XCTAssertFalse(try node(surface, id).composedRow, "\(id) is outside a composed row")
        }
        for id in ["flight_row@/data/flights/0", "flight_info@/data/flights/0", "flight_times@/data/flights/0",
                   "hotel_card@/data/hotels/1", "hotel_head@/data/hotels/1", "hotel_view@/data/hotels/1"] {
            XCTAssertTrue(try node(surface, id).composedRow, "\(id) is inside a composed row")
        }
        XCTAssertEqual(try node(surface, "flights").rowTemplate, "LPStack_Default")
        XCTAssertEqual(try node(surface, "hotels").rowTemplate, "lp.card")
        XCTAssertEqual(try node(surface, "plain").rowTemplate, "LPListRow_Default")
        XCTAssertNil(try node(surface, "root").rowTemplate)
        XCTAssertNil(try node(surface, "flight_row@/data/flights/0").rowTemplate)
    }

    func testOnlyAnImageDirectlyInAComposedHorizontalRowIsAThumbnail() throws {
        let surface = try StaticSurfaceDecoder.decode(bundle(components, model))
        let row = try node(surface, "flight_row@/data/flights/0")
        XCTAssertEqual(StaticComposedRows.thumbnailSize, 56)
        XCTAssertTrue(StaticComposedRows.isThumbnail(row.children[0], in: row))
        // The same image in a vertical stack of the row, in a card row, or in an ordinary
        // horizontal stack keeps today's layout.
        let info = try node(surface, "flight_info@/data/flights/0")
        XCTAssertFalse(StaticComposedRows.isThumbnail(info.children[1], in: info))
        let card = try node(surface, "hotel_card@/data/hotels/0")
        XCTAssertFalse(StaticComposedRows.isThumbnail(card.children[0], in: card))
        let banner = try node(surface, "banner")
        XCTAssertFalse(StaticComposedRows.isThumbnail(banner.children[0], in: banner))
    }

    func testFlexibleChildrenShareTheRowAndFixedOnesKeepTheirWidth() throws {
        let surface = try StaticSurfaceDecoder.decode(bundle(components, model))
        // A long title (in the flexible stack) cannot push the stat off the row: the stat is fixed.
        XCTAssertEqual(StaticComposedRows.widths(try node(surface, "flight_row@/data/flights/0")), [.fixed, .flexible, .fixed, .fixed])
        // No flexible child: the row keeps today's widths.
        XCTAssertNil(StaticComposedRows.widths(try node(surface, "hotel_head@/data/hotels/0")))
        // Outside a composed row nothing changes.
        XCTAssertNil(StaticComposedRows.widths(try node(surface, "banner")))
        // Every flexible kind, by wire and catalog name; a wrapping row keeps today's widths.
        let kinds = ["LPStack_Default", "lp.text", "LPMetaRow_Default", "lp.kicker", "LPProgress_Default", "LPChip_Default", "lp.stat",
                     "LPIcon_Default", "lp.avatar", "LPButton_Default", "LPImage_Default"]
        let children = kinds.enumerated().map { StaticNode(id: "c\($0.offset)", component: $0.element, props: [:], composedRow: true) }
        let row = StaticNode(id: "row", component: "lp.stack", props: ["axis": "horizontal"], children: children, composedRow: true)
        XCTAssertEqual(StaticComposedRows.widths(row), Array(repeating: .flexible, count: 5) + Array(repeating: .fixed, count: 6))
        let wrapping = StaticNode(id: "row", component: "lp.stack", props: ["axis": "horizontal", "wrap": true], children: children, composedRow: true)
        XCTAssertNil(StaticComposedRows.widths(wrapping))
    }

    func testARowOfTextPartsOnlyFlowsInsteadOfSplittingTheWidth() throws {
        func row(_ kinds: [String], wrap: Bool? = nil, axis: String = "horizontal", composed: Bool = true) -> StaticNode {
            var props: [String: Any] = ["axis": axis]
            if let wrap { props["wrap"] = wrap }
            let children = kinds.enumerated().map { StaticNode(id: "c\($0.offset)", component: $0.element, props: [:], composedRow: composed) }
            return StaticNode(id: "row", component: "LPStack_Default", props: props, children: children, composedRow: composed)
        }
        // "📍 Gion  ⭐ 4.6" in a row's text column: no fixed child, so it flows, wrap or not.
        for text in [row(["LPMetaRow_Default", "LPMetaRow_Default"]), row(["lp.text", "LPKicker_Default", "lp.stack", "LPProgress_Default"]),
                     row(["LPText_Default", "LPText_Default"], wrap: true)] {
            XCTAssertTrue(StaticComposedRows.flows(text))
            XCTAssertNil(StaticComposedRows.widths(text), "no equal split")
        }
        // A row with a fixed child keeps the R2 split; a row of fixed children keeps today's widths.
        let mixed = row(["LPText_Default", "LPStat_Default"])
        XCTAssertFalse(StaticComposedRows.flows(mixed))
        XCTAssertEqual(StaticComposedRows.widths(mixed), [.flexible, .fixed])
        XCTAssertFalse(StaticComposedRows.flows(row(["LPChip_Default", "LPChip_Default"])))
        XCTAssertFalse(StaticComposedRows.flows(row(["LPText_Default", "LPText_Default"], axis: "vertical")))
        XCTAssertFalse(StaticComposedRows.flows(row(["LPText_Default", "LPText_Default"], composed: false)), "outside a composed row")
        XCTAssertFalse(StaticComposedRows.flows(row([])))
        // The fixture's rows: the flight row keeps its split.
        let surface = try StaticSurfaceDecoder.decode(bundle(components, model))
        XCTAssertFalse(StaticComposedRows.flows(try node(surface, "flight_row@/data/flights/0")))
    }

    func testAWrappingRowFlowsAndTheWordsOfATextAreFoundByLineBreaking() {
        // A wrapping row flows whatever its children: a title beside a stat keeps its words.
        let children = ["LPText_Default", "LPStat_Default"].enumerated().map { StaticNode(id: "c\($0.offset)", component: $0.element, props: [:], composedRow: true) }
        let wrapping = StaticNode(id: "row", component: "LPStack_Default", props: ["axis": "horizontal", "wrap": true], children: children, composedRow: true)
        XCTAssertTrue(StaticComposedRows.flows(wrapping))
        XCTAssertNil(StaticComposedRows.widths(wrapping))
        let outside = StaticNode(id: "row", component: "LPStack_Default", props: ["axis": "horizontal", "wrap": true], children: children)
        XCTAssertFalse(StaticComposedRows.flows(outside), "outside a composed row nothing changes")
        // Unbreakable pieces: words, a break after a hyphen, every CJK character.
        XCTAssertEqual(StaticComposedRows.unbreakablePieces("KAWARAMACHI"), ["KAWARAMACHI"])
        XCTAssertEqual(StaticComposedRows.unbreakablePieces("Glasshouse Central"), ["Glasshouse", "Central"])
        XCTAssertEqual(StaticComposedRows.unbreakablePieces("4.3 · KARASUMA-SHIJO"), ["4.3", "·", "KARASUMA-", "SHIJO"])
        XCTAssertEqual(StaticComposedRows.unbreakablePieces("京都駅"), ["京", "都", "駅"])
        XCTAssertEqual(StaticComposedRows.unbreakablePieces(""), [])
    }

    func testFlexiblePartsShareTheLineButNoneGoesBelowItsLongestWord() {
        // No minimum above the equal share: the plain equal split.
        XCTAssertEqual(StaticComposedRows.shares(free: 270, minimums: [100, 120]), [135, 135])
        // The area's long word needs 150: it keeps 150 and the other part takes the rest.
        XCTAssertEqual(StaticComposedRows.shares(free: 270, minimums: [150, 60]), [150, 120])
        XCTAssertEqual(StaticComposedRows.shares(free: 300, minimums: [200, 10, 10]), [200, 50, 50])
        XCTAssertEqual(StaticComposedRows.shares(free: 100, minimums: [100]), [100])
        XCTAssertEqual(StaticComposedRows.shares(free: 0, minimums: []), [])
    }

    func testAFlowingRowBreaksLikeWords() {
        // Both fit: one line. Too wide together: the next part starts a new line.
        XCTAssertEqual(StaticComposedRows.flowLines(widths: [50, 200], available: 358, gap: 10), [[0, 1]])
        XCTAssertEqual(StaticComposedRows.flowLines(widths: [300, 200], available: 358, gap: 10), [[0], [1]])
        XCTAssertEqual(StaticComposedRows.flowLines(widths: [100, 100, 100, 100], available: 320, gap: 10), [[0, 1, 2], [3]])
        // A part wider than the line has a line of its own; exactly full still fits.
        XCTAssertEqual(StaticComposedRows.flowLines(widths: [40, 500, 40], available: 358, gap: 10), [[0], [1], [2]])
        XCTAssertEqual(StaticComposedRows.flowLines(widths: [174, 174], available: 358, gap: 10), [[0, 1]])
        XCTAssertEqual(StaticComposedRows.flowLines(widths: [], available: 358, gap: 10), [])
    }

    func testOnlyAStatBesideTheItemsTitleInAComposedRowIsATitleRowStat() throws {
        // The live hotel preset: a text column whose first line is the name beside the nightly
        // price (a wrapping row), and the same stat in a column, in a row without a title, and
        // in a row whose title sits one level down; plus the title row outside a template.
        let components: [[String: Any]] = [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical",
             "children": ["stays", "plain_head", "metrics"]],
            ["id": "stays", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "card", "path": "/data/stays"]],
            ["id": "card", "component": "LPCard_Default", "children": ["row"]],
            ["id": "row", "component": "LPStack_Default", "axis": "horizontal", "wrap": false, "children": ["column", "side"]],
            ["id": "column", "component": "LPStack_Default", "axis": "vertical", "children": ["head", "titled", "bare", "nested"]],
            ["id": "head", "component": "LPStack_Default", "axis": "horizontal", "justify": "between", "wrap": true, "children": ["name", "price"]],
            ["id": "name", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "price", "component": "LPStat_Default", "value": ["path": "price"], "unit": "USD", "label": "Nightly"],
            // A `title` role counts as well, in a row that does not wrap, by catalog name.
            ["id": "titled", "component": "lp.stack", "axis": "horizontal", "children": ["titled_name", "titled_price"]],
            ["id": "titled_name", "component": "lp.text", "role": "title", "text": ["path": "name"]],
            ["id": "titled_price", "component": "lp.stat", "value": ["path": "price"]],
            // Body text, a caption and a chip are not the item's title.
            ["id": "bare", "component": "LPStack_Default", "axis": "horizontal", "children": ["bare_text", "bare_caption", "bare_chip", "bare_price"]],
            ["id": "bare_text", "component": "LPText_Default", "text": ["path": "name"]],
            ["id": "bare_caption", "component": "LPText_Default", "role": "caption", "text": "Old Quarter"],
            ["id": "bare_chip", "component": "LPChip_Default", "label": "Deal"],
            ["id": "bare_price", "component": "LPStat_Default", "value": ["path": "price"]],
            // The title in a column beside the stat is not a direct child of the stat's row.
            ["id": "nested", "component": "LPStack_Default", "axis": "horizontal", "wrap": true, "children": ["nested_column", "nested_price"]],
            ["id": "nested_column", "component": "LPStack_Default", "axis": "vertical", "children": ["nested_name"]],
            ["id": "nested_name", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "nested_price", "component": "LPStat_Default", "value": ["path": "price"]],
            // A stat in the column itself, beside the heading.
            ["id": "side", "component": "LPStack_Default", "axis": "vertical", "children": ["side_name", "side_price"]],
            ["id": "side_name", "component": "LPText_Default", "role": "heading", "text": ["path": "name"]],
            ["id": "side_price", "component": "LPStat_Default", "value": ["path": "price"]],
            // The same title row as an ordinary child, and a "Revenue ...... 12k" metric row.
            ["id": "plain_head", "component": "LPStack_Default", "axis": "horizontal", "justify": "between", "wrap": true, "children": ["plain_name", "plain_price"]],
            ["id": "plain_name", "component": "LPText_Default", "role": "heading", "text": "Cedar Lantern House"],
            ["id": "plain_price", "component": "LPStat_Default", "value": "148", "unit": "USD", "label": "Nightly"],
            ["id": "metrics", "component": "LPStack_Default", "axis": "horizontal", "justify": "between", "children": ["metric_name", "metric_value"]],
            ["id": "metric_name", "component": "LPText_Default", "role": "title", "text": "Revenue"],
            ["id": "metric_value", "component": "LPStat_Default", "value": "12k"],
        ]
        let surface = try StaticSurfaceDecoder.decode(bundle(components, ["data": ["stays": [["name": "Cedar Lantern House", "price": 148]]]]))
        func titleRowStat(_ stat: String, in row: String) throws -> Bool {
            let row = try node(surface, row)
            return StaticComposedRows.isTitleRowStat(try XCTUnwrap(row.children.first { $0.sourceId == stat }), in: row)
        }
        XCTAssertTrue(try titleRowStat("price", in: "head@/data/stays/0"))
        XCTAssertTrue(try titleRowStat("titled_price", in: "titled@/data/stays/0"))
        // Only the stat: the title beside it keeps its own look.
        XCTAssertFalse(try titleRowStat("name", in: "head@/data/stays/0"))
        XCTAssertFalse(try titleRowStat("bare_price", in: "bare@/data/stays/0"), "no heading or title beside it")
        XCTAssertFalse(try titleRowStat("nested_price", in: "nested@/data/stays/0"), "the title is not a direct child of the row")
        XCTAssertFalse(try titleRowStat("side_price", in: "side@/data/stays/0"), "a vertical stack is not a title row")
        XCTAssertFalse(try titleRowStat("plain_price", in: "plain_head"), "outside a composed row")
        XCTAssertFalse(try titleRowStat("metric_value", in: "metrics"), "a metric row outside a composed row")
    }

    func testAComposedHorizontalRowNeverSwitchesToAColumnButOtherRowsStillDo() throws {
        let surface = try StaticSurfaceDecoder.decode(bundle(components, model))
        XCTAssertTrue(StaticComposedRows.keepsRow(try node(surface, "flight_row@/data/flights/0")))
        XCTAssertTrue(StaticComposedRows.keepsRow(try node(surface, "hotel_head@/data/hotels/2")))
        XCTAssertFalse(StaticComposedRows.keepsRow(try node(surface, "banner")))
        XCTAssertFalse(StaticComposedRows.keepsRow(try node(surface, "flight_info@/data/flights/0")), "a column is not a row")
    }

    func testStackRowsGetDividersCardsAndListRowsDoNot() throws {
        let surface = try StaticSurfaceDecoder.decode(bundle(components, model))
        let flights = try node(surface, "flights")
        for hint in [nil, "inset", "full", "subtle"] {
            XCTAssertTrue(StaticComposedRows.dividesRows(flights, itemDividers: hint), hint ?? "absent")
        }
        XCTAssertFalse(StaticComposedRows.dividesRows(flights, itemDividers: "none"))
        XCTAssertFalse(StaticComposedRows.dividesRows(try node(surface, "hotels"), itemDividers: "full"))
        // `lp.list-row` keeps its own divider rule in the renderer.
        XCTAssertFalse(StaticComposedRows.dividesRows(try node(surface, "plain"), itemDividers: "full"))
        XCTAssertFalse(StaticComposedRows.dividesRows(try node(surface, "root"), itemDividers: "full"))
    }

    func testARowButtonAnnouncesItsDescription() throws {
        let surface = try StaticSurfaceDecoder.decode(bundle(components, model))
        XCTAssertEqual(StaticComposedRows.buttonHint(try node(surface, "hotel_view@/data/hotels/1")), "Karasuma")
        XCTAssertEqual(try node(surface, "hotel_view@/data/hotels/1").props["label"] as? String, "View")
        let plain = StaticNode(id: "b", component: "lp.button", props: ["label": "View"], composedRow: true)
        XCTAssertNil(StaticComposedRows.buttonHint(plain))
    }

    func testAFailedActionStaysWithItsItemWhenTheRowsAreReordered() async throws {
        let reorder: [String: Any] = ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": "/data/hotels", "value": Array(hotels.reversed())]]
        let before = try WidgetSurfaceDecoder.decode(bundle(components, model)).surface
        let after = try WidgetSurfaceDecoder.decode(bundle(components, model, updates: [reorder])).surface
        let tapped = try node(before, "hotel_view@/data/hotels/0") // Hanami, h-1
        XCTAssertEqual(tapped.actionIdentity, #"hotel_view@{"id":"h-1"}"#)
        XCTAssertEqual(tapped.id, "hotel_view@/data/hotels/0", "the node id itself is unchanged")

        let session = WidgetActionSession()
        let binding = try XCTUnwrap(tapped.actions["tapAction"])
        let action = WidgetAction(surfaceId: "test", componentId: tapped.sourceId, name: binding.name, payload: binding.payload, metadata: binding.metadata)
        let scope = actionFeedbackScope(before.root, nodeId: tapped.actionIdentity, loading: binding.metadata["loadingBehavior"] as? String)
        XCTAssertEqual(scope, tapped.actionIdentity)
        session.dispatch(tapped.actionIdentity, action: action, scope: scope, handler: FailingHost())
        for _ in 0..<20 { await Task.yield() }
        XCTAssertTrue(session.blocked(tapped.actionIdentity, action))

        // Hanami is now the last row; the row now at its old position is Casa Limone.
        let moved = try node(after, "hotel_view@/data/hotels/2")
        let replaced = try node(after, "hotel_view@/data/hotels/0")
        XCTAssertEqual(moved.actionIdentity, tapped.actionIdentity)
        XCTAssertTrue(session.blocked(moved.actionIdentity, action))
        XCTAssertFalse(session.blocked(replaced.actionIdentity, action))
        XCTAssertEqual(session.records.values.map(\.scope), [moved.actionIdentity], "the failure is shown on the moved row")
        // A container scope still finds the row's card through the acting node.
        XCTAssertEqual(actionFeedbackScope(after.root, nodeId: moved.actionIdentity, loading: "container"), "hotel_card@/data/hotels/2")
    }

    func testActionIdentityIsUnchangedOutsideComposedRowsWithAnItemIdOrWithoutAPayload() throws {
        var components = self.components
        components.append(["id": "own", "component": "LPStack_Default", "axis": "vertical", "children": ["componentId": "own_row", "path": "/data/hotels"]])
        components.append(["id": "own_row", "component": "LPStack_Default", "axis": "horizontal", "children": ["own_button", "bare_button"]])
        components.append(["id": "own_button", "component": "LPButton_Default", "label": "Open", "itemId": ["path": "id"],
                           "tapAction": ["event": ["name": "hotel.open", "context": ["id": ["path": "id"]]]]])
        components.append(["id": "bare_button", "component": "LPButton_Default", "label": "More",
                           "tapAction": ["event": ["name": "hotel.more", "context": ["_littlepress": ["handler": "host"]]]]])
        components[0]["children"] = ["banner", "flights", "hotels", "plain", "own"]
        let surface = try WidgetSurfaceDecoder.decode(bundle(components, model)).surface
        let listRow = try node(surface, "plain_row@/data/flights/0")
        XCTAssertFalse(listRow.actions.isEmpty)
        XCTAssertEqual(listRow.actionIdentity, listRow.id, "an lp.list-row keeps its item pointer")
        let own = try node(surface, "own_button@h-2")
        XCTAssertEqual(own.actionIdentity, own.id, "an explicit itemId keeps keying the state")
        let bare = try node(surface, "bare_button@/data/hotels/1")
        XCTAssertEqual(bare.actionIdentity, bare.id, "an empty payload falls back to the item pointer")
        // A preview drops actions, so nothing there is keyed by payload.
        let preview = try StaticSurfaceDecoder.decode(bundle(components, model))
        XCTAssertEqual(try node(preview, "hotel_view@/data/hotels/0").actionIdentity, "hotel_view@/data/hotels/0")
    }

    func testThePayloadKeyIsCanonicalJSON() {
        let binding = WidgetActionBinding(name: "open", payload: ["b": ["z": 1, "y": "a/b"], "a": NSNull()])
        XCTAssertEqual(StaticSurfaceDecoder.actionPayloadKey(["tapAction": binding]), #"{"a":null,"b":{"y":"a/b","z":1}}"#)
        XCTAssertNil(StaticSurfaceDecoder.actionPayloadKey(["tapAction": WidgetActionBinding(name: "open", payload: [:])]))
    }
}
