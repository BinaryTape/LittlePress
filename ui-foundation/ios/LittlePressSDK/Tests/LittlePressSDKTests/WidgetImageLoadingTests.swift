#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor final class WidgetImageLoadingTests: XCTestCase {
    private final class Loader: WidgetImageLoader {
        var calls: [(URL, CGSize)] = []
        func loadImage(url: URL, pixelSize: CGSize) async -> UIImage? {
            calls.append((url, pixelSize))
            return UIGraphicsImageRenderer(size: CGSize(width: 10, height: 10)).image { UIColor.red.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 10, height: 10)) }
        }
    }
    private func surface() throws -> StaticSurface {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let components: [[String: Any]] = [["id": "root", "component": "LPImage_Default", "source": "https://example.com/room.webp", "alt": "Room", "ratio": "wide"]]
        let value: [String: Any] = ["surface_id": "photo", "catalog": ["id": "catalog"], "protocol": pin,
            "messages": [["version": "v1.0", "createSurface": ["surfaceId": "photo", "catalogId": "catalog", "components": components]]]]
        return try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: value))
    }
    private func mount(_ surface: StaticSurface, images: [String: UIImage], loader: Loader, interactive: Bool) -> UIWindow {
        let context = StaticRenderContext(extensions: [:], images: images, rendererHints: [:], interactive: interactive, imageLoader: loader)
        let host = UIHostingController(rootView: context.render(surface.root))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 300))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        return window
    }
    func testInteractiveLoaderGetsDisplayPixelsButHostAndStaticImagesDoNotDownload() async throws {
        let s = try surface()
        let loader = Loader()
        let provided = UIGraphicsImageRenderer(size: CGSize(width: 10, height: 10)).image { _ in }
        let supplied = mount(s, images: ["https://example.com/room.webp": provided], loader: loader, interactive: true)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(loader.calls.isEmpty, "Host image takes priority")
        supplied.isHidden = true

        // Read-only surfaces still invoke a Host-supplied imageLoader.
        let readOnly = mount(s, images: [:], loader: loader, interactive: false)
        for _ in 0..<40 {
            if !loader.calls.isEmpty { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(loader.calls.count, 1, "Read-only surface must invoke Host-supplied imageLoader")
        readOnly.isHidden = true

        loader.calls.removeAll()
        let online = mount(s, images: [:], loader: loader, interactive: true)
        defer { online.isHidden = true }
        for _ in 0..<40 {
            if !loader.calls.isEmpty { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(loader.calls.count, 1)
        XCTAssertEqual(loader.calls.first?.0.absoluteString, "https://example.com/room.webp")
        XCTAssertGreaterThan(loader.calls.first?.1.width ?? 0, 0)
        XCTAssertGreaterThan(loader.calls.first?.1.height ?? 0, 0)
    }
}
#endif
