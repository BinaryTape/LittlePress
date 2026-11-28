import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

final class AtlasActionsConformanceTests: XCTestCase {
    private func loadFixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "atlas-actions", withExtension: "json", subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func findNode(_ root: StaticNode, sourceId: String) -> StaticNode? {
        if root.sourceId == sourceId { return root }
        for child in root.children {
            if let found = findNode(child, sourceId: sourceId) { return found }
        }
        return nil
    }

    @MainActor
    func testSharedFixtureDecodesAllNineComponentsAndStructuredActions() throws {
        let fixture = try loadFixture()
        let surfaceObj = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let surfaceData = try JSONSerialization.data(withJSONObject: surfaceObj)

        let staticSurface = try StaticSurfaceDecoder.decode(surfaceData)
        let interactiveSurface = try WidgetSurfaceDecoder.decode(surfaceData).surface

        let components = try XCTUnwrap(fixture["components"] as? [String])
        XCTAssertEqual(components.count, 2)
        for name in components {
            XCTAssertTrue(atlasStaticComponents.contains(name), "\(name) must be in atlasStaticComponents")
        }

        #if canImport(UIKit)
        if #available(iOS 18.0, *) {
            XCTAssertEqual(AtlasStaticExtension.diagnostics(node: staticSurface.root), [])
        }
        #endif

        let expectedActions = try XCTUnwrap(fixture["expectedActions"] as? [[String: Any]])
        XCTAssertEqual(expectedActions.count, 3)

        #if canImport(UIKit)
        if #available(iOS 18.0, *) {
            var emitted: [WidgetAction] = []
            let context = StaticRenderContext(
                extensions: [:],
                images: [:],
                rendererHints: [:],
                surfaceId: "atlas-actions",
                onAction: { emitted.append($0) },
                interactive: true
            )
            let storyEndNode = try XCTUnwrap(findNode(interactiveSurface.root, sourceId: "story_end"))
            XCTAssertNotEqual(
                context.actionIdentity(storyEndNode, actionKey: "shareAction"),
                context.actionIdentity(storyEndNode, actionKey: "replayAction")
            )
            for expected in expectedActions {
                let componentId = try XCTUnwrap(expected["componentId"] as? String)
                let actionKey = try XCTUnwrap(expected["actionKey"] as? String)
                let expectedName = try XCTUnwrap(expected["name"] as? String)
                let extra = try XCTUnwrap(expected["extraPayload"] as? [String: Any])
                let expectedPayload = try XCTUnwrap(expected["payload"] as? [String: Any])
                let expectedMetadata = try XCTUnwrap(expected["metadata"] as? [String: Any])

                let previewNode = try XCTUnwrap(findNode(staticSurface.root, sourceId: componentId))
                XCTAssertTrue(previewNode.actions.isEmpty)
                XCTAssertTrue(previewNode.declaredActions.contains(actionKey), "\(componentId) should declare \(actionKey)")

                let node = try XCTUnwrap(findNode(interactiveSurface.root, sourceId: componentId))
                let before = emitted.count
                context.dispatchAction(node, actionKey: actionKey, extraPayload: extra, qualifier: expected["trigger"] as? String)
                XCTAssertEqual(emitted.count, before + 1)
                let actual = try XCTUnwrap(emitted.last)
                XCTAssertEqual(actual.name, expectedName)
                XCTAssertEqual(actual.kind, .event)
                XCTAssertEqual(NSDictionary(dictionary: actual.payload), NSDictionary(dictionary: expectedPayload))
                XCTAssertEqual(NSDictionary(dictionary: actual.metadata), NSDictionary(dictionary: expectedMetadata))
            }
        }
        #else
        for expected in expectedActions {
            let componentId = try XCTUnwrap(expected["componentId"] as? String)
            let actionKey = try XCTUnwrap(expected["actionKey"] as? String)
            let expectedName = try XCTUnwrap(expected["name"] as? String)
            let extra = try XCTUnwrap(expected["extraPayload"] as? [String: Any])
            let expectedPayload = try XCTUnwrap(expected["payload"] as? [String: Any])
            let expectedMetadata = try XCTUnwrap(expected["metadata"] as? [String: Any])

            let previewNode = try XCTUnwrap(findNode(staticSurface.root, sourceId: componentId))
            XCTAssertTrue(previewNode.actions.isEmpty)
            XCTAssertTrue(previewNode.declaredActions.contains(actionKey))

            let node = try XCTUnwrap(findNode(interactiveSurface.root, sourceId: componentId))
            let binding = try XCTUnwrap(node.actions[actionKey])
            let merged = binding.payload.merging(extra) { _, new in new }
            XCTAssertEqual(binding.name, expectedName)
            XCTAssertEqual(binding.kind, .event)
            XCTAssertEqual(NSDictionary(dictionary: merged), NSDictionary(dictionary: expectedPayload))
            XCTAssertEqual(NSDictionary(dictionary: binding.metadata), NSDictionary(dictionary: expectedMetadata))
        }
        #endif
    }

    @MainActor
    func testSharedMissingContentCasesReportMissingContent() throws {
        let fixture = try loadFixture()
        let cases = try XCTUnwrap(fixture["missingContentCases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 2)
        for entry in cases {
            let id = try XCTUnwrap(entry["id"] as? String)
            let component = try XCTUnwrap(entry["component"] as? String)
            let props = try XCTUnwrap(entry["props"] as? [String: Any])
            let node = StaticNode(id: id, component: component, props: props)
            let diags = AtlasStaticExtension.diagnostics(node: node)
            XCTAssertTrue(diags.contains { $0.code == "missing_content" && $0.componentId == id },
                          "\(component) (\(id)) must report missing_content")
        }
    }

    #if canImport(UIKit)
    @MainActor
    private func measureHeight(surface: StaticSurface, width: CGFloat, category: ContentSizeCategory) throws -> CGFloat {
        guard #available(iOS 18.0, *) else { throw XCTSkip("Requires iOS 18") }
        let root = StaticSurfaceView(surface: surface)
            .environment(\.sizeCategory, category)
            .frame(width: width)
        let host = UIHostingController(rootView: root)
        let uiCategory: UIContentSizeCategory = switch category {
        case .accessibilityExtraLarge: .accessibilityExtraLarge
        case .accessibilityMedium: .accessibilityMedium
        default: .large
        }
        host.traitOverrides.preferredContentSizeCategory = uiCategory
        let target = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        return target.height
    }

    @MainActor
    func testAllCtaCardsGrowUnderAccessibilityDynamicTypeAtNarrowWidth() throws {
        let fixture = try loadFixture()
        let surfaceObj = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let decoded = try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: surfaceObj))
        let expectedIds = [
            "story_end",
            "share_cta",
        ]
        for id in expectedIds {
            let child = try XCTUnwrap(findNode(decoded.root, sourceId: id))
            let single = StaticSurface(root: child, diagnostics: [], rendererHints: decoded.rendererHints)
            let normal = try measureHeight(surface: single, width: 320, category: .large)
            let large = try measureHeight(surface: single, width: 320, category: .accessibilityExtraLarge)
            XCTAssertGreaterThan(normal, 20, "\(id) must render non-zero height at .large")
            XCTAssertGreaterThan(large, normal, "\(id) must grow under Accessibility Dynamic Type at 320pt (normal=\(normal), large=\(large))")
        }
    }
    #endif
}
