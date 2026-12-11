import SwiftUI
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

    func testAHostNodeWithoutARendererDrawsWhatWebDraws() throws {
        let fixture = try loadFixture()
        let artifact = try JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["artifact"]))
        let host = try XCTUnwrap(flatten(try WidgetSurfaceDecoder.decode(artifact).surface.root).first { $0.component.hasPrefix("host:") })

        XCTAssertEqual(unregisteredDraw(host), .fallbackText)
        XCTAssertEqual(unregisteredDraw(node("host:acme.card", "hide")), .hidden)
        // Web's withFallback(..., null) draws nothing for render_degraded on a Host node.
        XCTAssertEqual(unregisteredDraw(node("host:acme.card", "render_degraded")), .hidden)
        // Only host: nodes honour a fallback; without one, the unsupported line, as on Web.
        XCTAssertEqual(unregisteredDraw(node("acme.card", "replace_with_text")), .unsupported)
        XCTAssertEqual(unregisteredDraw(node("host:acme.card", nil)), .unsupported)
    }

    private func interactiveHost(_ transform: (String) -> String = { $0 }) throws -> StaticNode {
        let fixture = try loadFixture()
        let json = String(decoding: try JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["artifact"])), as: UTF8.self)
        let widget = try WidgetSurfaceDecoder.decode(Data(transform(json).utf8))
        return try XCTUnwrap(flatten(widget.surface.root).first { $0.component.hasPrefix("host:") })
    }

    func testAHostNodeBindsEachDeclaredActionUnderItsName() throws {
        let host = try interactiveHost()
        let binding = try XCTUnwrap(host.actions["group_buy.join"])

        XCTAssertEqual(Set(host.actions.keys), ["group_buy.join"])
        XCTAssertEqual(binding.payload["sku_id"] as? String, "SKU-1")
        XCTAssertEqual(binding.metadata["handler"] as? String, "host")
        XCTAssertTrue(host.declaredActions.contains("group_buy.join"))
    }

    func testAnActionWhoseEventNameDiffersFromItsKeyIsDropped() throws {
        let host = try interactiveHost {
            $0.replacingOccurrences(of: #""name":"group_buy.join""#, with: #""name":"admin.delete_all""#)
        }

        XCTAssertTrue(host.actions.isEmpty, "\(host.actions.keys)")
    }

    #if canImport(UIKit)
    @available(iOS 18.0, *)
    @MainActor func testARegisteredRendererGetsResolvedPropsAndAHandlerThatSendsTheAction() throws {
        let fixture = try loadFixture()
        let host = try interactiveHost()
        var sent: [WidgetAction] = []
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "s",
                                          onAction: { sent.append($0) }, interactive: true)

        let props = hostComponentProps(host, name: host.component, context: context)
        try XCTUnwrap(props.actions["group_buy.join"])()

        let expected = try XCTUnwrap(fixture["resolved_props"] as? [String: Any])
        XCTAssertEqual(NSDictionary(dictionary: props.props), NSDictionary(dictionary: expected))
        XCTAssertEqual(props.id, fixture["host_node_id"] as? String)
        XCTAssertEqual(props.accessibilityLabel, "Group buy")
        XCTAssertFalse(props.streaming)
        XCTAssertEqual(sent.map(\.name), ["group_buy.join"])
        XCTAssertEqual(sent.first?.payload["sku_id"] as? String, "SKU-1")
    }

    @available(iOS 18.0, *)
    @MainActor func testAReadOnlySurfaceGivesTheRendererNoActions() throws {
        let host = try interactiveHost()
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "s")

        XCTAssertTrue(hostComponentProps(host, name: host.component, context: context).actions.isEmpty)
    }

    @available(iOS 18.0, *)
    @MainActor func testOnlyHostNamesCanBeRegistered() throws {
        let renderer: HostComponentRenderer = { _ in AnyView(EmptyView()) }

        XCTAssertEqual(Set(try hostComponents(["host:acme.sku-group-buy": renderer]).keys), ["host:acme.sku-group-buy"])
        XCTAssertThrowsError(try hostComponents(["LPText_Default": renderer, "host:Acme.x": renderer, "host:acme.ok": renderer])) { error in
            XCTAssertEqual(error as? HostComponentNameError, HostComponentNameError(componentNames: ["LPText_Default", "host:Acme.x"]))
        }
    }
    #endif
}
