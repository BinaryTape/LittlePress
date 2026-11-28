#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@available(iOS 18.0, *)
@MainActor final class WidgetImageLoadingRenderTests: XCTestCase {
    private final class Loader: WidgetImageLoader {
        var calls: [(URL, CGSize)] = []
        var delay: UInt64 = 0
        func loadImage(url: URL, pixelSize: CGSize) async -> UIImage? {
            calls.append((url, pixelSize))
            if delay > 0 { try? await Task.sleep(nanoseconds: delay) }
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
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 300)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        return window
    }
    private func pixels(_ window: UIWindow, centerOnly: Bool) -> [UInt8] {
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        guard let bitmap = image.cgImage else { return [] }
        let side = centerOnly ? 1 : 200
        let area = CGRect(x: bitmap.width / 2 - side / 2, y: bitmap.height / 2 - side / 2, width: side, height: side)
        guard let crop = bitmap.cropping(to: area) else { return [] }
        var rgba = [UInt8](repeating: 0, count: side * side * 4)
        rgba.withUnsafeMutableBytes { bytes in
            let context = CGContext(data: bytes.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.draw(crop, in: CGRect(x: 0, y: 0, width: side, height: side))
        }
        return rgba
    }
    private func isRed(_ window: UIWindow) -> Bool {
        let pixel = pixels(window, centerOnly: true)
        return pixel.count == 4 && pixel[0] > 200 && pixel[1] < 40 && pixel[2] < 40
    }
    func testLoadingHasNoFailureTextAndResizingKeepsTheLoadedPhoto() async throws {
        let loader = Loader()
        loader.delay = 800_000_000
        let previousKey = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.windows.first(where: \.isKeyWindow)
        let window = mount(try surface(), images: [:], loader: loader, interactive: true)
        defer { window.isHidden = true; previousKey?.makeKey() }
        for _ in 0..<20 {
            if !loader.calls.isEmpty { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let loading = pixels(window, centerOnly: false)
        XCTAssertFalse(loading.isEmpty)
        XCTAssertFalse(stride(from: 0, to: loading.count, by: 4).contains { loading[$0] < 200 && loading[$0 + 1] < 200 && loading[$0 + 2] < 200 }, "Loading is a blank placeholder, without the dark failure text")
        for _ in 0..<60 {
            if isRed(window) { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertTrue(isRed(window))
        window.frame.size.width = 200
        window.rootViewController?.view.frame = window.bounds
        window.rootViewController?.view.layoutIfNeeded()
        for _ in 0..<30 {
            if loader.calls.count > 1 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertGreaterThan(loader.calls.count, 1)
        XCTAssertTrue(isRed(window), "Keep the same photo while a new size is loading")
    }

}
#endif
