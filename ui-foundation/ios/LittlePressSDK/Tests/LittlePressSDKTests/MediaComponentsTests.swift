import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI
#if canImport(UIKit)
import SwiftUI
#endif

final class MediaComponentsTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "atlas-media", withExtension: "json", subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    func testPreviewUsesBuiltInMediaWithoutHostActions() throws {
        let fixture = try fixture()
        let surface = try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["surface"])))
        let nodes = surface.root.children
        let names = try XCTUnwrap(fixture["components"] as? [String])
        XCTAssertEqual(nodes.map(\.component), names)
        XCTAssertTrue(Set(names).isSubset(of: atlasStaticComponents))
        XCTAssertTrue(nodes.allSatisfy { $0.actions.isEmpty })
        let feature = featureFigure(try XCTUnwrap(nodes.first { $0.id == "feature" }).props)
        XCTAssertEqual(feature.caption, "A quiet table before opening time.")
        XCTAssertEqual(feature.credit, "Photo by Maya Chen")
        XCTAssertEqual(feature.media?.alt, "Open windows frame a table and the street beyond")
        let gallery = galleryFigures(try XCTUnwrap(nodes.first { $0.id == "gallery" }))
        let captions = try XCTUnwrap(fixture["galleryCaptions"] as? [String])
        XCTAssertEqual(gallery.map(\.caption), captions.map(Optional.some))
    }

    #if canImport(UIKit)
    @available(iOS 18.0, *)
    @MainActor func testHeroActionsKeepHostContextAndDecodeLegacyStartAction() throws {
        let fixture = try fixture()
        let object = try JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["surface"]))
        let json = String(decoding: object, as: UTF8.self).replacingOccurrences(of: "\"primaryAction\"", with: "\"startAction\"")
        let state = try StaticSurfaceDecoder.decodeState(Data(json.utf8))
        let nodes = try StaticSurfaceDecoder.prepare(state, preserveInteractions: true).root.children
        var received: [WidgetAction] = []
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:],
                                          surfaceId: state.surfaceId, onAction: { received.append($0) }, interactive: true)
        for entry in try XCTUnwrap(fixture["expectedActions"] as? [[String: Any]]) {
            let id = try XCTUnwrap(entry["componentId"] as? String)
            let node = try XCTUnwrap(nodes.first { $0.id == id })
            let key = try XCTUnwrap(entry["actionKey"] as? String)
            context.dispatchAction(node, actionKey: key == "primaryAction" ? "startAction" : key)
            let action = try XCTUnwrap(received.first)
            received.removeFirst()
            XCTAssertEqual(action.componentId, id)
            XCTAssertEqual(action.name, entry["name"] as? String)
            XCTAssertEqual(action.kind, .event)
            XCTAssertEqual(action.payload as NSDictionary, entry["payload"] as? NSDictionary)
            XCTAssertEqual(action.metadata as NSDictionary, entry["metadata"] as? NSDictionary)
        }
    }

    @available(iOS 18.0, *)
    @MainActor func testMediaSurfaceReflowsAtAccessibilityTextSize() throws {
        let fixture = try fixture()
        let surface = try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["surface"])))
        func dimensions(_ category: DynamicTypeSize) throws -> CGSize {
            let content = StaticSurfaceView(surface: surface).frame(width: 320).dynamicTypeSize(category)
            let renderer = ImageRenderer(content: content)
            renderer.proposedSize = ProposedViewSize(width: 320, height: nil)
            return try XCTUnwrap(renderer.uiImage).size
        }
        let standard = try dimensions(.large)
        let expanded = try dimensions(.accessibility3)
        XCTAssertEqual(standard.width, 320)
        XCTAssertEqual(expanded.width, 320)
        XCTAssertGreaterThan(expanded.height, standard.height)
    }
    #endif
}
