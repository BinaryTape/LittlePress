import XCTest
import LittlePressContracts
@testable import LittlePressSwiftUI

/// A Widget carrying a declared Host component node (`host-component.json`, shared with Web and
/// Compose and copied here by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`).
final class HostComponentNodeTests: XCTestCase {
    private func loadFixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "host-component.json", withExtension: nil, subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func flatten(_ node: StaticNode) -> [StaticNode] { [node] + node.children.flatMap(flatten) }

    func testAHostNodeDecodesBesideTheRestOfTheSurfaceWithResolvedProps() throws {
        let fixture = try loadFixture()
        let artifact = try JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["artifact"]))
        let widget = try WidgetSurfaceDecoder.decode(artifact)
        let nodes = flatten(widget.surface.root)
        let name = try XCTUnwrap(fixture["host_component"] as? String)
        let hosts = nodes.filter { $0.component == name }

        XCTAssertEqual(hosts.count, 1)
        let host = try XCTUnwrap(hosts.first)
        XCTAssertEqual(host.id, fixture["host_node_id"] as? String)
        XCTAssertGreaterThanOrEqual(nodes.count, 3, "the title beside the Host node is kept")
        // An extension registered for the name reads the props and the action context resolved.
        let props = try XCTUnwrap(host.props["props"] as? [String: Any])
        let expected = try XCTUnwrap(fixture["resolved_props"] as? [String: Any])
        XCTAssertEqual(NSDictionary(dictionary: props), NSDictionary(dictionary: expected))
        let fallback = try XCTUnwrap(host.props["fallback"] as? [String: Any])
        XCTAssertEqual(fallback["text"] as? String, fixture["fallback_text"] as? String)
        let actions = try XCTUnwrap(host.props["actions"] as? [String: Any])
        let event = try XCTUnwrap((actions["group_buy.join"] as? [String: Any])?["event"] as? [String: Any])
        XCTAssertEqual((event["context"] as? [String: Any])?["sku_id"] as? String, "SKU-1")
    }

    private func node(_ component: String, _ strategy: String?) -> StaticNode {
        let props: [String: Any] = strategy.map { ["fallback": ["strategy": $0, "text": "Open the app."]] } ?? [:]
        return StaticNode(id: "n", component: component, props: props, children: [])
    }

    func testAHostNodeWithoutARendererDrawsItsDeclaredFallbackLikeWeb() throws {
        let fixture = try loadFixture()
        let artifact = try JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["artifact"]))
        let host = try XCTUnwrap(flatten(try WidgetSurfaceDecoder.decode(artifact).surface.root).first { $0.component.hasPrefix("host:") })

        XCTAssertEqual(hostComponentFallback(host), "replace_with_text")
        XCTAssertEqual(hostComponentFallback(node("host:acme.card", "hide")), "hide")
        // Only host: nodes, and only the two strategies Web honours; anything else keeps the unsupported line.
        XCTAssertNil(hostComponentFallback(node("acme.card", "replace_with_text")))
        XCTAssertNil(hostComponentFallback(node("host:acme.card", "render_degraded")))
        XCTAssertNil(hostComponentFallback(node("host:acme.card", nil)))
    }
}
