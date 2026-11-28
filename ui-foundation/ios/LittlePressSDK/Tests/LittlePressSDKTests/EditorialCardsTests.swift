import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI
#if canImport(UIKit)
import SwiftUI
#endif

final class EditorialCardsTests: XCTestCase {
    private func fixture() throws -> ([String: Any], A2uiSurfaceState) {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "atlas-editorial", withExtension: "json", subdirectory: "Fixtures"))
        let document = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let surface = try XCTUnwrap(document["surface"])
        return (document, try StaticSurfaceDecoder.decodeState(JSONSerialization.data(withJSONObject: surface)))
    }

    func testSampleUsesRegisteredEditorialNodesWithoutStaticActions() throws {
        let (fixture, state) = try fixture()
        let nodes = try StaticSurfaceDecoder.prepare(state).root.children
        let names = try XCTUnwrap(fixture["components"] as? [String])
        XCTAssertEqual(nodes.map(\.component), names)
        XCTAssertTrue(Set(names).isSubset(of: atlasStaticComponents))
        XCTAssertTrue(nodes.allSatisfy { $0.actions.isEmpty })
        XCTAssertEqual(nodes.first { $0.id == "chapters" }?.declaredActions, ["itemAction"])
    }

    func testPlaybackUsesTheSameModelForTimestampsAndProgress() throws {
        let (fixture, initial) = try fixture()
        let surface = try StaticSurfaceDecoder.prepare(initial)
        let chapters = try XCTUnwrap(surface.root.children.first { $0.id == "chapters" })
        let model = timelineChapters(chapters.props)
        XCTAssertEqual(model.map(\.time), fixture["expectedTimestamps"] as? [String])
        XCTAssertEqual(model.map(\.played), fixture["expectedProgress"] as? [Bool])
        var next = initial
        next.dataModel = A2uiPointer.write(root: next.dataModel, pointer: "/data/player/positionMs", value: 63_000)
        let updated = try XCTUnwrap(try StaticSurfaceDecoder.prepare(next).root.children.first { $0.id == "chapters" })
        XCTAssertEqual(timelineChapters(updated.props).map(\.played), [true, true, false])
    }

    #if canImport(UIKit)
    @available(iOS 18.0, *)
    @MainActor func testEditorialSurfaceReflowsAtAccessibilityTextSize() throws {
        let (_, state) = try fixture()
        let surface = try StaticSurfaceDecoder.prepare(state)

        func render(_ size: DynamicTypeSize) throws -> CGSize {
            let renderer = ImageRenderer(content: StaticSurfaceView(surface: surface)
                .frame(width: 320).dynamicTypeSize(size))
            renderer.proposedSize = ProposedViewSize(width: 320, height: nil)
            return try XCTUnwrap(renderer.uiImage).size
        }

        let standard = try render(.large)
        let large = try render(.accessibility3)
        XCTAssertEqual(standard.width, 320)
        XCTAssertEqual(large.width, 320)
        XCTAssertGreaterThan(large.height, standard.height)
    }

    @available(iOS 18.0, *)
    @MainActor func testHostGetsExactlyTheSharedEditorialActions() throws {
        let (fixture, state) = try fixture()
        let interactive = try StaticSurfaceDecoder.prepare(state, preserveInteractions: true)
        let nodes = Dictionary(uniqueKeysWithValues: interactive.root.children.map { ($0.id, $0) })
        var received: [WidgetAction] = []
        let context = StaticRenderContext(extensions: [:], images: [:], rendererHints: [:],
                                          surfaceId: state.surfaceId, onAction: { received.append($0) }, interactive: true)
        let expected = try XCTUnwrap(fixture["expectedActions"] as? [[String: Any]])
        for entry in expected {
            let id = try XCTUnwrap(entry["componentId"] as? String)
            let node = try XCTUnwrap(nodes[id])
            let actionNode: StaticNode
            if let row = entry["row"] as? Int {
                actionNode = chapterActionNode(node, index: row, chapter: timelineChapters(node.props)[row])
            } else {
                actionNode = node
            }
            context.dispatchAction(actionNode, actionKey: try XCTUnwrap(entry["actionKey"] as? String))
            let action = try XCTUnwrap(received.first)
            received.removeFirst()
            XCTAssertEqual(action.componentId, id)
            XCTAssertEqual(action.name, entry["name"] as? String)
            XCTAssertEqual(action.kind, .event)
            XCTAssertEqual(action.payload as NSDictionary, entry["payload"] as? NSDictionary)
            XCTAssertEqual(action.metadata as NSDictionary, entry["metadata"] as? NSDictionary)
        }
    }
    #endif
}
