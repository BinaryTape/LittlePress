#if canImport(UIKit)
import XCTest
@testable import LittlePressContracts
@testable import LittlePressSwiftUI

/// A grid and a pager that repeat over bound arrays (`repeated-items.json`, synced from
/// `ui-foundation/surface/contracts/fixtures/renderer`). Web and Compose
/// (`RepeatedItemsConformanceTest.kt`) test the same file.
@available(iOS 18.0, *)
@MainActor final class RepeatedItemsConformanceTests: XCTestCase {
    private func load() throws -> (root: StaticNode, expect: [String: Any]) {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "repeated-items.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let messages = try XCTUnwrap(fixture["messages"] as? [[String: Any]])
        let create = try XCTUnwrap(messages[0]["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let data = try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(), "catalog": ["id": create["catalogId"] ?? NSNull()], "protocol": pin, "messages": messages,
        ] as [String: Any])
        return (try WidgetSurfaceDecoder.decode(data).surface.root, try XCTUnwrap(fixture["expect"] as? [String: Any]))
    }
    private func title(_ card: StaticNode) -> String { card.children.first?.props["text"] as? String ?? "" }

    func testAGridDrawsOneCellPerRowAndSpanIIsForRowI() throws {
        let (root, expect) = try load()
        let want = try XCTUnwrap(expect["grid"] as? [String: Any])
        let grid = try XCTUnwrap(root.children.first { $0.sourceId == want["id"] as? String })
        let spans = StaticGridSizing.spans(grid.props, count: grid.children.count).map { [$0.columns, $0.rows] }
        XCTAssertEqual(spans, want["spans"] as? [[Int]])
        // `visible` is read per row, so the hidden city takes no cell.
        XCTAssertEqual(grid.children.filter { !isExplicitlyHidden($0.props) }.map(title), want["names"] as? [String])
    }

    func testAPagerDrawsEveryRowAlsoPastTwelve() throws {
        let (root, expect) = try load()
        let want = try XCTUnwrap(expect["pager"] as? [String: Any])
        let items = StaticCarousel.items(try XCTUnwrap(root.children.first { $0.sourceId == want["id"] as? String }))
        XCTAssertEqual(items.map(title), want["names"] as? [String])
        XCTAssertGreaterThan(items.count, 12)
        XCTAssertEqual(Set(items.map(\.id)).count, items.count)
    }
}
#endif
