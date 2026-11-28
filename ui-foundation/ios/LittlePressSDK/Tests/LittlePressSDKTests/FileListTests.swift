import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor
final class FileListTests: XCTestCase {
    private final class StubHostHandler: WidgetActionHandler {
        let acceptedNames: Set<String>
        var executed: [WidgetAction] = []

        init(acceptedNames: Set<String>) {
            self.acceptedNames = acceptedNames
        }

        func canHandle(_ action: WidgetAction) throws -> Bool {
            acceptedNames.contains(action.name)
        }

        func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
            executed.append(invocation.action)
            return .succeeded(message: "ok")
        }
    }

    private func decodeFixture(messagesKey: String) throws -> WidgetSurfaceState {
        let url = try XCTUnwrap(
            Bundle.module.url(forResource: "file-list", withExtension: "json", subdirectory: "Fixtures")
                ?? Bundle.module.url(forResource: "file-list", withExtension: "json"),
            "Missing synced file-list.json fixture"
        )
        let data = try Data(contentsOf: url)
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let msgs = try XCTUnwrap(root[messagesKey] as? [[String: Any]])
        let surfaceId = try XCTUnwrap((msgs[0]["createSurface"] as? [String: Any])?["surfaceId"] as? String)
        let answerState = try XCTUnwrap((msgs[1]["updateDataModel"] as? [String: Any])?["value"] as? String)
        let files = try XCTUnwrap((msgs[2]["updateDataModel"] as? [String: Any])?["value"])
        let components = try XCTUnwrap((msgs[3]["updateComponents"] as? [String: Any])?["components"])

        let bundle: [String: Any] = [
            "surface_id": surfaceId,
            "catalog": ["id": "https://littlepress.dev/catalogs/base/v1"],
            "protocol": [
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            ],
            "messages": [[
                "version": "v1.0",
                "createSurface": [
                    "surfaceId": surfaceId,
                    "catalogId": "https://littlepress.dev/catalogs/base/v1",
                    "components": components,
                    "dataModel": [
                        "runtimeState": ["answerState": answerState],
                        "data": ["files": files],
                    ],
                ],
            ]],
        ]
        let bundleData = try JSONSerialization.data(withJSONObject: bundle)
        return try WidgetSurfaceDecoder.decode(bundleData)
    }

    func testFileListRowsRouteOpenUrlAndGateOpenFileOnHostCapability() throws {
        #if canImport(UIKit)
        let decoded = try decodeFixture(messagesKey: "messages")
        let stack = try XCTUnwrap(decoded.surface.root.children.last)
        XCTAssertEqual(stack.children.count, 8)

        let urlRow = stack.children[0]
        let fileRow = stack.children[1]
        XCTAssertEqual(urlRow.props["leadingIcon"] as? String, "file-text")
        XCTAssertEqual(fileRow.props["leadingIcon"] as? String, "file-code")
        XCTAssertEqual(urlRow.actions["tapAction"]?.name, "openUrl")
        XCTAssertEqual(fileRow.actions["tapAction"]?.name, "openFile")
        XCTAssertEqual(fileRow.actions["tapAction"]?.payload["id"] as? String, "f-compiler")

        // No Host handler -> openUrl available, openFile NOT available.
        let noHostCtx = StaticRenderContext(
            extensions: [:],
            images: [:],
            rendererHints: [:],
            surfaceId: decoded.surfaceId,
            interactive: true,
            actionSession: WidgetActionSession(),
            actionHandler: nil
        )
        XCTAssertTrue(noHostCtx.actionAvailable(urlRow))
        XCTAssertFalse(noHostCtx.actionAvailable(fileRow))

        // Declining Host handler -> openFile NOT available.
        let declining = StubHostHandler(acceptedNames: ["openUrl"])
        let decliningCtx = StaticRenderContext(
            extensions: [:],
            images: [:],
            rendererHints: [:],
            surfaceId: decoded.surfaceId,
            interactive: true,
            actionSession: WidgetActionSession(),
            actionHandler: declining
        )
        XCTAssertTrue(decliningCtx.actionAvailable(urlRow))
        XCTAssertFalse(decliningCtx.actionAvailable(fileRow))

        // Accepting Host handler -> both available; streaming blocks dispatch.
        let accepting = StubHostHandler(acceptedNames: ["openUrl", "openFile"])
        let streamingCtx = StaticRenderContext(
            extensions: [:],
            images: [:],
            rendererHints: [:],
            surfaceId: decoded.surfaceId,
            interactive: true,
            actionSession: WidgetActionSession(),
            actionHandler: accepting,
            answerStreaming: true
        )
        XCTAssertTrue(streamingCtx.actionAvailable(fileRow))
        streamingCtx.dispatchAction(fileRow)
        XCTAssertTrue(accepting.executed.isEmpty)
        #endif
    }
}
