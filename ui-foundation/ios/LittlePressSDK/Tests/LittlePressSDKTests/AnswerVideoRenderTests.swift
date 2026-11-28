#if canImport(UIKit)
import LittlePressSurfaceSpec
import SwiftUI
import UIKit
import XCTest
@testable import LittlePressSwiftUI

@MainActor private final class VideoHost: WidgetActionHandler {
    let acceptsPlayback: Bool
    var calls: [WidgetAction] = []

    init(acceptsPlayback: Bool) { self.acceptsPlayback = acceptsPlayback }
    func canHandle(_ action: WidgetAction) throws -> Bool {
        action.name == "openUrl" || (acceptsPlayback && action.name == "playVideo")
    }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome {
        calls.append(invocation.action)
        return .succeeded(message: "Handled")
    }
}

@available(iOS 18.0, *)
@MainActor final class AnswerVideoRenderTests: XCTestCase {
    func testVideoPlaybackAndOpenActionsFollowHostAdmission() throws {
        let fixture = try XCTUnwrap(Bundle.module.url(forResource: "answer-video", withExtension: "json", subdirectory: "Fixtures"))
        let decoded = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let artifact = try XCTUnwrap(decoded["surface"] as? [String: Any])
        TestAccessibility.automation(true)
        defer { TestAccessibility.automation(false) }

        for mode in ["play", "open", "streaming", "invalid"] {
            var surface = artifact
            var messages = try XCTUnwrap(surface["messages"] as? [[String: Any]])
            var create = try XCTUnwrap(messages[0]["createSurface"] as? [String: Any])
            var model = try XCTUnwrap(create["dataModel"] as? [String: Any])
            if mode == "streaming" { model["runtimeState"] = ["answerState": "streaming"] }
            if mode == "invalid" {
                model["data"] = ["clip": ["id": "clip.room-tour", "title": "Room walkthrough", "url": "javascript:alert(1)"]]
            }
            create["dataModel"] = model
            messages[0]["createSurface"] = create
            surface["messages"] = messages
            let source = String(decoding: try JSONSerialization.data(withJSONObject: surface), as: UTF8.self)
            let host = VideoHost(acceptsPlayback: mode == "play" || mode == "streaming")
            let image = UIGraphicsImageRenderer(size: CGSize(width: 160, height: 90)).image { context in
                UIColor.systemTeal.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 160, height: 90))
            }
            let content = AnyView(LittlePressWidgetSurface(bundleJson: source,
                images: ["https://media.example.test/room-poster.webp": image], themeMode: .light, actionHandler: host)
                .littlePressAppearance(reducedMotion: true).padding(16).frame(width: 390).background(Color.white))
            let controller = UIHostingController(rootView: content)
            let bounds = CGRect(x: 0, y: 0, width: 390, height: 530)
            let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
                .map { UIWindow(windowScene: $0) } ?? UIWindow(frame: bounds)
            window.frame = bounds
            window.rootViewController = controller
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            controller.view.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.12))
            let elements = TestAccessibility.elements(controller.view)
            XCTAssertTrue(elements.contains { $0.accessibilityLabel == "Room walkthrough" }, mode)
            let buttons = elements.filter { $0.accessibilityTraits.contains(.button) }
            if mode == "invalid" {
                XCTAssertTrue(buttons.isEmpty)
                continue
            }
            let button = try XCTUnwrap(buttons.first, mode)
            let plays = mode != "open"
            XCTAssertEqual(button.accessibilityLabel, plays ? "Play Room walkthrough" : "Open Room walkthrough")
            if mode == "streaming" {
                XCTAssertTrue(button.accessibilityTraits.contains(.notEnabled))
                XCTAssertTrue(host.calls.isEmpty)
                continue
            }
            if mode == "play" {
                let renderer = ImageRenderer(content: content)
                renderer.scale = 2
                let png = try XCTUnwrap(renderer.uiImage?.pngData())
                let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
                attachment.name = "answer-video-swiftui"
                attachment.lifetime = .keepAlways
                add(attachment)
            }
            XCTAssertTrue(button.accessibilityActivate())
            RunLoop.main.run(until: Date().addingTimeInterval(0.12))
            XCTAssertEqual(host.calls.count, 1)
            XCTAssertEqual(host.calls.first?.name, plays ? "playVideo" : "openUrl")
            XCTAssertEqual(host.calls.first?.payload as? [String: String],
                           plays ? ["id": "clip.room-tour"] : ["url": "https://media.example.test/room-tour"])
        }
    }
}
#endif
