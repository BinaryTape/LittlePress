import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

final class AtlasProseConformanceTests: XCTestCase {
    private func loadFixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "atlas-prose", withExtension: "json", subdirectory: "Fixtures"))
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
    func testSharedFixtureDecodesAllSevenProseComponentsAndStructuredActions() throws {
        let fixture = try loadFixture()
        let surfaceObj = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let surfaceData = try JSONSerialization.data(withJSONObject: surfaceObj)

        let staticSurface = try StaticSurfaceDecoder.decode(surfaceData)
        let interactiveSurface = try WidgetSurfaceDecoder.decode(surfaceData).surface

        let components = try XCTUnwrap(fixture["components"] as? [String])
        XCTAssertEqual(components.count, 6)
        for name in components {
            XCTAssertTrue(atlasStaticComponents.contains(name), "\(name) must be in atlasStaticComponents")
        }

        #if canImport(UIKit)
        if #available(iOS 18.0, *) {
            XCTAssertEqual(AtlasStaticExtension.diagnostics(node: staticSurface.root), [])
        }
        #endif

        let proseNode = try XCTUnwrap(findNode(interactiveSurface.root, sourceId: "prose_dispatch"))
        XCTAssertEqual(readBodyProseBlocks(proseNode.props).count, 2)

        let expectedActions = try XCTUnwrap(fixture["expectedActions"] as? [[String: Any]])
        XCTAssertEqual(expectedActions.count, 5)

        #if canImport(UIKit)
        if #available(iOS 18.0, *) {
            var emitted: [WidgetAction] = []
            let context = StaticRenderContext(
                extensions: [:],
                images: [:],
                rendererHints: [:],
                surfaceId: "atlas-prose",
                onAction: { emitted.append($0) },
                interactive: true
            )
            for expected in expectedActions {
                let componentId = try XCTUnwrap(expected["componentId"] as? String)
                let actionKey = try XCTUnwrap(expected["actionKey"] as? String)
                let expectedName = try XCTUnwrap(expected["name"] as? String)
                let expectedPayload = try XCTUnwrap(expected["payload"] as? [String: Any])
                let expectedMetadata = try XCTUnwrap(expected["metadata"] as? [String: Any])

                let previewNode = try XCTUnwrap(findNode(staticSurface.root, sourceId: componentId))
                XCTAssertTrue(previewNode.actions.isEmpty)
                XCTAssertTrue(previewNode.declaredActions.contains(actionKey), "\(componentId) should declare \(actionKey)")

                let node = try XCTUnwrap(findNode(interactiveSurface.root, sourceId: componentId))
                let actionNode = (expected["index"] as? Int).map { indexedActionNode(node, actionKey: actionKey, index: $0) } ?? node
                let before = emitted.count
                context.dispatchAction(actionNode, actionKey: actionKey)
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
            let expectedPayload = try XCTUnwrap(expected["payload"] as? [String: Any])
            let expectedMetadata = try XCTUnwrap(expected["metadata"] as? [String: Any])

            let previewNode = try XCTUnwrap(findNode(staticSurface.root, sourceId: componentId))
            XCTAssertTrue(previewNode.actions.isEmpty)
            XCTAssertTrue(previewNode.declaredActions.contains(actionKey))

            let node = try XCTUnwrap(findNode(interactiveSurface.root, sourceId: componentId))
            let actionNode = (expected["index"] as? Int).map { indexedActionNode(node, actionKey: actionKey, index: $0) } ?? node
            let binding = try XCTUnwrap(actionNode.actions[actionKey])
            XCTAssertEqual(binding.name, expectedName)
            XCTAssertEqual(binding.kind, .event)
            XCTAssertEqual(NSDictionary(dictionary: binding.payload), NSDictionary(dictionary: expectedPayload))
            XCTAssertEqual(NSDictionary(dictionary: binding.metadata), NSDictionary(dictionary: expectedMetadata))
        }
        #endif
    }

    @MainActor
    func testSharedMissingContentCasesReportMissingContent() throws {
        let fixture = try loadFixture()
        let cases = try XCTUnwrap(fixture["missingContentCases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 6)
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

    func testDropcapGuardAndProseFallbacksMatchWeb() {
        XCTAssertTrue(isDropcapWorthy("Before sunrise"))
        XCTAssertTrue(isDropcapWorthy("黎明前的渡轮"))
        XCTAssertTrue(isDropcapWorthy("𠮷野家"))
        XCTAssertFalse(isDropcapWorthy("2026年渡轮"))
        XCTAssertFalse(isDropcapWorthy("“Quote”"))
        XCTAssertFalse(isDropcapWorthy("😀笑"))
        XCTAssertFalse(isDropcapWorthy(""))
        XCTAssertEqual(splitDropcap("Before").0, "B")
        XCTAssertEqual(splitDropcap("Before").1, "efore")
        XCTAssertEqual(splitDropcap("黎明").0, "黎")
        XCTAssertEqual(splitDropcap("黎明").1, "明")
        XCTAssertEqual(splitDropcap("𠮷野家").0, "𠮷")
        XCTAssertEqual(splitDropcap("𠮷野家").1, "野家")
        XCTAssertEqual(readBodyProseBlocks(["body": "Fallback body"]), ["Fallback body"])
        XCTAssertTrue(readBodyProseBlocks([:]).isEmpty)
        XCTAssertEqual(quoteWallColumns(width: 320, isLargeText: false), 1)
        XCTAssertEqual(quoteWallColumns(width: 402, isLargeText: false), 1)
        XCTAssertEqual(quoteWallColumns(width: 480, isLargeText: false), 1)
        XCTAssertEqual(quoteWallColumns(width: 481, isLargeText: false), 2)
        XCTAssertEqual(quoteWallColumns(width: 600, isLargeText: false), 2)
        XCTAssertEqual(quoteWallColumns(width: 600, isLargeText: true), 1)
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
    func testAllSevenProseCardsGrowUnderAccessibilityDynamicTypeAtNarrowWidth() throws {
        let fixture = try loadFixture()
        let surfaceObj = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let decoded = try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: surfaceObj))
        let expectedIds = [
            "lede_harbor",
            "numbered_chapter",
            "prose_dispatch",
            "pullquote_pilot",
            "quote_wall_riders",
            "transcript_hearing",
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

    @MainActor
    func testQuoteWallReflowsToTwoColumnsAtWideWidthAndSingleColumnWhenNarrowOrLargeText() throws {
        let fixture = try loadFixture()
        let surfaceObj = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let decoded = try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: surfaceObj))
        let quoteWall = try XCTUnwrap(findNode(decoded.root, sourceId: "quote_wall_riders"))
        let items = try XCTUnwrap(quoteWall.props["items"] as? [[String: Any]])
        XCTAssertEqual(items.count, 2)

        var singleProps = quoteWall.props
        singleProps["items"] = [items[0]]
        let singleNode = StaticNode(id: "quote_wall_single", component: quoteWall.component, props: singleProps)

        let wallSurface = StaticSurface(root: quoteWall, diagnostics: [], rendererHints: decoded.rendererHints)
        let singleSurface = StaticSurface(root: singleNode, diagnostics: [], rendererHints: decoded.rendererHints)

        // At 320pt (.large): 1 column, so 2 tiles stack vertically (~2x single-tile height).
        let single320 = try measureHeight(surface: singleSurface, width: 320, category: .large)
        let wall320 = try measureHeight(surface: wallSurface, width: 320, category: .large)
        XCTAssertGreaterThan(wall320, single320 * 1.6, "QuoteWall at 320pt must stay single-column (single=\(single320), wall=\(wall320))")

        // At 600pt (.large): 2 columns side-by-side, so 2 tiles fit in 1 row (much shorter than 320pt stacked).
        let wall600 = try measureHeight(surface: wallSurface, width: 600, category: .large)
        XCTAssertLessThan(wall600, wall320 * 0.7, "QuoteWall at 600pt must lay out in 2 columns (wall320=\(wall320), wall600=\(wall600))")

        // At 600pt (.accessibilityExtraLarge): falls back to 1 column even on wide screens.
        let single600AX = try measureHeight(surface: singleSurface, width: 600, category: .accessibilityExtraLarge)
        let wall600AX = try measureHeight(surface: wallSurface, width: 600, category: .accessibilityExtraLarge)
        XCTAssertGreaterThan(wall600AX, single600AX * 1.6, "QuoteWall at 600pt Accessibility Dynamic Type must stay single-column (single=\(single600AX), wall=\(wall600AX))")
        XCTAssertGreaterThan(wall600AX, wall600 * 1.6, "QuoteWall at 600pt Accessibility Dynamic Type must grow above 2-column normal height")
    }
    #endif
}
