import XCTest
@testable import LittlePressSurfaceSpec

/// The interactive decode path. A preview may silently drop what it cannot honour; a Widget
/// must not, because a Host acts on what it hands back.
final class WidgetSurfaceTests: XCTestCase {
    func testFunctionCallsPreserveKindAndResolveCurrentInput() throws {
        var components = formComponents
        components[2]["tapAction"] = ["functionCall": ["call": "openUrl", "args": ["url": ["path": "/data/note"]]]]
        let data = try bundle(components: components, model: formData)
        let widget = try WidgetSurfaceDecoder.decode(data).update(valuePath: "/data/note", value: "https://example.com/current")
        let binding = try XCTUnwrap(widget.surface.root.children.last?.actions["tapAction"])
        XCTAssertEqual(binding.kind, .functionCall)
        XCTAssertEqual(binding.name, "openUrl")
        XCTAssertEqual(binding.payload["url"] as? String, "https://example.com/current")
        XCTAssertTrue(try StaticSurfaceDecoder.prepare(StaticSurfaceDecoder.decodeState(data)).root.children.last!.actions.isEmpty)
    }

    private func bundle(components: [[String: Any]], model: Any) throws -> Data {
        let pin: [String: Any] = [
            "version": "v1.0",
            "schema": "agent_to_renderer",
            "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
            "media_type": "application/a2ui+json",
        ]
        let messages: [[String: Any]] = [[
            "version": "v1.0",
            "createSurface": ["surfaceId": "test", "catalogId": "catalog", "components": components, "dataModel": model],
        ]]
        return try JSONSerialization.data(withJSONObject: [
            "surface_id": "test", "catalog": ["id": "catalog"], "protocol": pin, "messages": messages,
        ])
    }

    private var formComponents: [[String: Any]] {
        [
            ["id": "root", "component": "lp.stack", "children": ["note", "send"]],
            ["id": "note", "component": "lp.input-field", "label": "Note", "valuePath": "/data/note"],
            [
                "id": "send",
                "component": "lp.button",
                "label": "Send",
                "tapAction": ["event": [
                    "name": "workshop.register",
                    "context": ["note": ["path": "/data/note"], "_littlepress": ["handler": "host", "risk": "low"]],
                ]],
            ],
        ]
    }

    private var formData: [String: Any] {
        ["data": ["note": "Draft"]]
    }

    func testAnInteractiveSurfaceKeepsBindingsAndKeepsActionMetadataOutOfThePayload() throws {
        let widget = try WidgetSurfaceDecoder.decode(bundle(components: formComponents, model: formData))
        let input = try XCTUnwrap(widget.surface.root.children.first { $0.sourceId == "note" })
        XCTAssertEqual(input.valuePath, "/data/note")
        XCTAssertEqual(input.props["value"] as? String, "Draft")

        let button = try XCTUnwrap(widget.surface.root.children.first { $0.sourceId == "send" })
        let action = try XCTUnwrap(button.actions["tapAction"])
        XCTAssertEqual(action.name, "workshop.register")
        XCTAssertEqual(action.payload as NSDictionary, ["note": "Draft"] as NSDictionary)
        XCTAssertEqual(action.metadata as NSDictionary, ["handler": "host", "risk": "low"] as NSDictionary)
    }

    /// A preview resolves the same values but carries no action, so a Host that renders one
    /// cannot be handed a request it never offered a control for.
    func testAPreviewOfTheSameBundleOffersNoAction() throws {
        let state = try StaticSurfaceDecoder.decodeState(bundle(components: formComponents, model: formData))
        let preview = try StaticSurfaceDecoder.prepare(state)
        for node in preview.root.children { XCTAssertTrue(node.actions.isEmpty) }
        XCTAssertEqual(preview.root.children.first { $0.sourceId == "note" }?.props["value"] as? String, "Draft")
    }

    func testAnEditIsAppliedAndLeavesTheRestOfTheModelAlone() throws {
        let widget = try WidgetSurfaceDecoder.decode(bundle(components: formComponents, model: formData))
        let edited = try widget.update(valuePath: "/data/note", value: "Native SwiftUI")

        let input = try XCTUnwrap(edited.surface.root.children.first { $0.sourceId == "note" })
        XCTAssertEqual(input.props["value"] as? String, "Native SwiftUI")
        let action = try XCTUnwrap(edited.surface.root.children.first { $0.sourceId == "send" }?.actions["tapAction"])
        XCTAssertEqual(action.payload["note"] as? String, "Native SwiftUI")
        XCTAssertEqual(widget.surfaceId, edited.surfaceId)
    }

    func testOnlyDeclaredInputPathsAcceptAWrite() throws {
        let widget = try WidgetSurfaceDecoder.decode(bundle(components: formComponents, model: formData))
        // Never declared by this surface.
        XCTAssertThrowsError(try widget.update(valuePath: "/data/unknown", value: "x"))
        // updateData itself only writes inside /data.
        XCTAssertThrowsError(try StaticSurfaceDecoder.updateData(widget.protocolState, path: "/title", value: "outside data"))
    }

    func testAValuePathIsRejectedOnAnythingThatIsNotAnInputControl() throws {
        let components: [[String: Any]] = [
            ["id": "root", "component": "lp.stack", "children": ["label"]],
            ["id": "label", "component": "lp.text", "text": "Hi", "valuePath": "/data/note"],
        ]
        let data = try bundle(components: components, model: formData)
        XCTAssertThrowsError(try WidgetSurfaceDecoder.decode(data))
        // The same bundle is fine as a preview, which never writes anywhere.
        XCTAssertNoThrow(try StaticSurfaceDecoder.decode(data))
    }

    /// A relative path only resolves inside a repeated item. At the root it names nothing, and
    /// accepting it would leave the control writing into an address the surface never had.
    func testARelativeInputPathOutsideARepeatIsRejected() throws {
        let components: [[String: Any]] = [["id": "root", "component": "lp.input-field", "valuePath": "form/name"]]
        XCTAssertThrowsError(try WidgetSurfaceDecoder.decode(bundle(components: components, model: formData)))
    }

    func testAWriteOutsideTheExistingModelIsRejected() throws {
        let components: [[String: Any]] = [["id": "root", "component": "lp.input-field", "valuePath": "/data/items/0"]]
        let widget = try WidgetSurfaceDecoder.decode(bundle(components: components, model: ["data": ["items": []]]))
        XCTAssertThrowsError(try StaticSurfaceDecoder.updateData(widget.protocolState, path: "/data/items/999999", value: "bad"))
    }
}
