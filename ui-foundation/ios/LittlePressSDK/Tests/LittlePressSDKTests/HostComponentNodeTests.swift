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
        // The actions are bound (below), not kept as a resolved value.
        XCTAssertNil(host.props["actions"])
        XCTAssertEqual(host.actions["group_buy.join"]?.payload["sku_id"] as? String, "SKU-1")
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

    private func changedHost(_ change: (inout [String: Any]) -> Void) throws -> StaticNode {
        let fixture = try loadFixture()
        var artifact = try XCTUnwrap(fixture["artifact"] as? [String: Any])
        var messages = try XCTUnwrap(artifact["messages"] as? [[String: Any]])
        var create = try XCTUnwrap(messages[0]["createSurface"] as? [String: Any])
        create["components"] = try XCTUnwrap(create["components"] as? [[String: Any]]).map { component in
            guard (component["component"] as? String)?.hasPrefix("host:") == true else { return component }
            var changed = component
            change(&changed)
            return changed
        }
        messages[0]["createSurface"] = create
        artifact["messages"] = messages
        let widget = try WidgetSurfaceDecoder.decode(try JSONSerialization.data(withJSONObject: artifact))
        return try XCTUnwrap(flatten(widget.surface.root).first { $0.component.hasPrefix("host:") })
    }

    private func event(_ name: String) -> [String: Any] {
        ["event": ["name": name, "context": ["sku_id": ["path": "/data/v4"]]]]
    }

    func testPropsAndActionsNamedPathOrCallAreKeptOneByOne() throws {
        let host = try changedHost { component in
            var props = component["props"] as? [String: Any] ?? [:]
            props["path"] = "/a/b"
            props["call"] = "x"
            component["props"] = props
            component["actions"] = ["call": event("call"), "message": event("message")]
        }

        let props = try XCTUnwrap(host.props["props"] as? [String: Any])
        XCTAssertEqual(props["path"] as? String, "/a/b")
        XCTAssertEqual(props["call"] as? String, "x")
        XCTAssertEqual(props["title"] as? String, "Tea set")
        XCTAssertEqual(Set(host.actions.keys), ["call", "message"])
    }

    func testAPropWhoseBindingHasNoValueIsLeftOutAsOnWeb() throws {
        let host = try changedHost { component in
            var props = component["props"] as? [String: Any] ?? [:]
            props["price"] = ["path": "/data/missing"]
            component["props"] = props
        }

        XCTAssertNil((host.props["props"] as? [String: Any])?["price"])
    }

    func testATopLevelActionOrAnEmptyKeyOnAHostNodeBindsNothing() throws {
        let host = try changedHost { component in
            component["action"] = ["event": ["name": "admin.delete_all"]]
            component["actions"] = ["action": event("admin.delete_all"), "": event("")]
        }

        XCTAssertTrue(host.actions.isEmpty, "\(host.actions.keys)")
        XCTAssertTrue(host.declaredActions.isEmpty, "\(host.declaredActions)")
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
    @MainActor func testABadNameIsSkippedNotThrownSoItsNodesDrawTheFallback() {
        let renderer: HostComponentRenderer = { _ in AnyView(EmptyView()) }
        var skipped: [String] = []

        let builders = hostComponents(
            ["LPText_Default": renderer, "host:Acme.x": renderer, "host:acme.ok": renderer],
            onSkippedName: { skipped.append($0) }
        )

        XCTAssertEqual(Set(builders.keys), ["host:acme.ok"])
        XCTAssertEqual(skipped, ["LPText_Default", "host:Acme.x"])
    }

    @available(iOS 18.0, *)
    @MainActor func testANodeWithSeveralActionsGetsAHandlerForEach() throws {
        let host = try changedHost { component in
            component["actions"] = ["group_buy.join": event("group_buy.join"), "group_buy.share": event("group_buy.share")]
        }
        var sent: [String] = []
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "s",
                                          onAction: { sent.append($0.name) }, interactive: true)

        let actions = hostComponentProps(host, name: host.component, context: context).actions
        try XCTUnwrap(actions["group_buy.share"])()
        try XCTUnwrap(actions["group_buy.join"])()

        XCTAssertEqual(Set(actions.keys), ["group_buy.join", "group_buy.share"])
        XCTAssertEqual(sent, ["group_buy.share", "group_buy.join"])
    }

    @available(iOS 18.0, *)
    @MainActor func testWhileStreamingTheActionIsDisabledAndInert() throws {
        let host = try interactiveHost()
        var sent: [WidgetAction] = []
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "s",
                                          onAction: { sent.append($0) }, interactive: true, answerStreaming: true)

        let props = hostComponentProps(host, name: host.component, context: context)
        let join = try XCTUnwrap(props.actions["group_buy.join"])
        join()

        XCTAssertTrue(props.streaming)
        XCTAssertFalse(join.enabled)
        XCTAssertFalse(join.pending)
        XCTAssertTrue(sent.isEmpty)
    }

    @available(iOS 18.0, *)
    @MainActor func testNumericAccessibilityLabelStringifiesAsOnWeb() throws {
        let host = try changedHost { component in
            component["accessibility"] = ["label": 129.0]
        }
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:], surfaceId: "s")

        XCTAssertEqual(hostComponentProps(host, name: host.component, context: context).accessibilityLabel, "129")
    }
    #endif
}
