#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The image viewer actually closing, which UIKit completes only in a window of a connected scene:
/// the SDK package's own tests (`CarouselConformanceTests`) run without one, so this test runs in
/// the demo app. The close button and the VoiceOver escape gesture each dismiss the viewer, and
/// VoiceOver focus is sent back to the photo the viewer opened from.
@available(iOS 18.0, *)
@MainActor final class ImagePreviewDismissTests: XCTestCase {
    private static let url = "https://example.com/room.webp"

    private func surface() throws -> StaticSurface {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let components: [[String: Any]] = [["id": "root", "component": "LPImage_Default", "source": Self.url, "alt": "A bright room",
                                            "caption": "Tap the photo to see it larger.", "ratio": "wide", "preview": true]]
        let value: [String: Any] = ["surface_id": "photo", "catalog": ["id": "catalog"], "protocol": pin,
            "messages": [["version": "v1.0", "createSurface": ["surfaceId": "photo", "catalogId": "catalog", "components": components]]]]
        return try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: value))
    }

    /// Every accessibility element under `root`, in reading order.
    private func elements(_ root: NSObject) -> [NSObject] {
        var found: [NSObject] = []
        func walk(_ object: NSObject, _ depth: Int) {
            guard depth < 64 else { return }
            if object.isAccessibilityElement { found.append(object); return }
            if let elements = object.accessibilityElements as? [NSObject] { elements.forEach { walk($0, depth + 1) }; return }
            let count = object.accessibilityElementCount()
            if count != NSNotFound, count > 0 {
                for index in 0..<count { if let element = object.accessibilityElement(at: index) as? NSObject { walk(element, depth + 1) } }
                return
            }
            (object as? UIView)?.subviews.forEach { walk($0, depth + 1) }
        }
        walk(root, 0)
        return found
    }

    private func automation(_ enabled: Bool) {
        guard let library = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW),
              let symbol = dlsym(library, "_AXSSetAutomationEnabled") else { return }
        typealias SetEnabled = @convention(c) (Int32) -> Void
        unsafeBitCast(symbol, to: SetEnabled.self)(enabled ? 1 : 0)
    }

    private func wait(_ condition: () -> Bool) {
        for _ in 0..<40 where !condition() { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
    }

    func testTheCloseButtonAndTheEscapeGestureCloseTheViewerAndFocusReturnsToThePhoto() throws {
        automation(true)
        UIView.setAnimationsEnabled(false)
        var returned: [String] = []
        let before = StaticImagePreviewFocus.returned
        StaticImagePreviewFocus.returned = { returned.append($0) }
        defer {
            StaticImagePreviewFocus.returned = before
            UIView.setAnimationsEnabled(true)
            automation(false)
        }
        let image = UIGraphicsImageRenderer(size: CGSize(width: 16, height: 9)).image { UIColor.gray.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 16, height: 9)) }
        let context = StaticRenderContext(extensions: [:], images: [Self.url: image], rendererHints: [:], interactive: true)
        let host = UIHostingController(rootView: context.render(try surface().root))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            previousKey?.makeKeyAndVisible()
        }
        wait { elements(host.view).contains { $0.accessibilityHint == StaticImagePreview.open } }

        for close in ["close button", "escape gesture"] {
            let photo = try XCTUnwrap(elements(host.view).first { $0.accessibilityHint == StaticImagePreview.open }, close)
            XCTAssertEqual(photo.accessibilityLabel, "A bright room")
            XCTAssertTrue(photo.accessibilityActivate(), close)
            wait { host.presentedViewController != nil }
            let viewer = try XCTUnwrap(host.presentedViewController, "\(close): the viewer is presented")
            wait { elements(viewer.view).contains { $0.accessibilityLabel == StaticImagePreview.close } }
            let inside = elements(viewer.view)
            XCTAssertTrue(inside.contains { $0.accessibilityLabel == "Tap the photo to see it larger." }, close)
            if close == "close button" {
                XCTAssertTrue(try XCTUnwrap(inside.first { $0.accessibilityLabel == StaticImagePreview.close }).accessibilityActivate())
            } else {
                XCTAssertTrue(inside.contains { $0.accessibilityPerformEscape() }, "an element takes the escape gesture")
            }
            wait { host.presentedViewController == nil && !returned.isEmpty }
            XCTAssertNil(host.presentedViewController, "\(close) dismisses the viewer")
            XCTAssertEqual(returned, ["A bright room"], "\(close): VoiceOver focus goes back to the photo")
            returned = []
        }
    }
}
#endif
