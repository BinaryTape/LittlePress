#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
import LittlePressContracts
@testable import LittlePressSwiftUI

@MainActor private final class FollowUpHost: WidgetActionHandler {
    let accepts: Bool
    var calls: [WidgetAction] = []
    init(accepts: Bool = true) { self.accepts = accepts }
    func canHandle(_ action: WidgetAction) throws -> Bool { accepts && action.name == "followUp" }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        calls.append(invocation.action)
        return .succeeded(message: "Question selected")
    }
}

@available(iOS 18.0, *)
@MainActor final class AnswerFollowUpRenderTests: XCTestCase {
    func testVisibilityLayoutAndPayload() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "follow-up.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let surface = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let event = try XCTUnwrap(fixture["event"] as? [String: Any])
        let widget = try WidgetSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: surface))

        func view(_ host: FollowUpHost?, bodyOnly: Bool = false, streaming: Bool = false, listRow: Bool = false) throws -> AnyView {
            var bundle = surface
            var messages = try XCTUnwrap(surface["messages"] as? [[String: Any]])
            var create = try XCTUnwrap(messages[0]["createSurface"] as? [String: Any])
            if bodyOnly || listRow {
                var components = try XCTUnwrap(create["components"] as? [[String: Any]])
                var children = try XCTUnwrap(components[0]["children"] as? [String])
                if listRow {
                    components.insert([
                        "id": "last-row", "component": "LPListRow_Default", "title": "Train station",
                    ], at: components.count - 1)
                    children.insert("last-row", at: children.count - 1)
                }
                if bodyOnly {
                    components.removeLast()
                    children.removeLast()
                }
                components[0]["children"] = children
                create["components"] = components
            }
            if streaming { create["dataModel"] = ["runtimeState": ["answerState": "streaming"]] }
            messages[0]["createSurface"] = create
            bundle["messages"] = messages
            let source = String(decoding: try JSONSerialization.data(withJSONObject: bundle), as: UTF8.self)
            return AnyView(LittlePressWidgetSurface(bundleJson: source, themeMode: .light, actionHandler: host)
                .littlePressAppearance(reducedMotion: true).padding(16).frame(width: 390).background(Color.white))
        }

        func png(_ content: AnyView) throws -> Data {
            let renderer = ImageRenderer(content: content)
            renderer.scale = 2
            return try XCTUnwrap(renderer.uiImage?.pngData())
        }

        let bodyOnly = try png(view(nil, bodyOnly: true))
        XCTAssertEqual(try png(view(nil)), bodyOnly)
        XCTAssertEqual(try png(view(FollowUpHost(accepts: false))), bodyOnly)

        let rowOnly = try png(view(nil, bodyOnly: true, listRow: true))
        XCTAssertEqual(try png(view(nil, listRow: true)), rowOnly)
        XCTAssertEqual(try png(view(FollowUpHost(accepts: false), listRow: true)), rowOnly)

        let host = FollowUpHost()
        let ready = try png(view(host))
        XCTAssertNotEqual(ready, bodyOnly)
        XCTAssertNotEqual(try png(view(host, streaming: true)), ready)
        XCTAssertTrue(host.calls.isEmpty)
        let attachment = XCTAttachment(data: ready, uniformTypeIdentifier: "public.png")
        attachment.name = "follow-up-swiftui"
        attachment.lifetime = .keepAlways
        add(attachment)

        let button = try XCTUnwrap(widget.surface.root.children.last)
        let session = WidgetActionSession()
        let streaming = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:],
                                            surfaceId: widget.surfaceId, interactive: true, actionSession: session,
                                            actionHandler: host, answerStreaming: true)
        streaming.dispatchAction(button)
        XCTAssertTrue(session.records.isEmpty)
        let complete = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:],
                                           surfaceId: widget.surfaceId, interactive: true, actionSession: session,
                                           actionHandler: host)
        complete.dispatchAction(button)
        runMainLoop { !host.calls.isEmpty }
        RunLoop.main.run(until: Date().addingTimeInterval(0.2)) // A second call would arrive by now.
        let action = try XCTUnwrap(host.calls.first)
        XCTAssertEqual(host.calls.count, 1)
        XCTAssertEqual(action.name, event["name"] as? String)
        XCTAssertEqual(action.payload as? [String: String], event["payload"] as? [String: String])
    }
}
#endif
