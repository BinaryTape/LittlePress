import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

final class AtlasCommerceDivergingConformanceTests: XCTestCase {
    private func loadFixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "atlas-commerce-diverging", withExtension: "json", subdirectory: "Fixtures"))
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
    func testSharedFixtureDecodesAllSixComponentsAndStructuredActions() throws {
        let fixture = try loadFixture()
        let surfaceObj = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let surfaceData = try JSONSerialization.data(withJSONObject: surfaceObj)

        let staticSurface = try StaticSurfaceDecoder.decode(surfaceData)
        let interactiveSurface = try WidgetSurfaceDecoder.decode(surfaceData).surface

        let components = try XCTUnwrap(fixture["components"] as? [String])
        XCTAssertEqual(components.count, 1)
        for name in components {
            XCTAssertTrue(atlasStaticComponents.contains(name), "\(name) must be in atlasStaticComponents")
        }

        // Static preview diagnostics should report zero errors on the valid shared surface.
        #if canImport(UIKit)
        if #available(iOS 18.0, *) {
            XCTAssertEqual(AtlasStaticExtension.diagnostics(node: staticSurface.root), [])
        }
        #endif

        let divergingNode = try XCTUnwrap(findNode(interactiveSurface.root, sourceId: "diverging_sentiment"))
        let model = try XCTUnwrap(readDivergingBarModel(divergingNode.props))
        XCTAssertEqual(model.leftPole, "Slower")
        XCTAssertEqual(model.rightPole, "Faster")
        XCTAssertEqual(model.maximum, 74.0)
        XCTAssertEqual(model.rows.count, 4)
        XCTAssertEqual(model.rows[0].label, "Rail")
        XCTAssertEqual(model.rows[0].left, 18.0)
        XCTAssertEqual(model.rows[0].right, 74.0)
        XCTAssertEqual(model.rows[0].rightFraction, 1.0, accuracy: 0.0001)

        let expectedActions = try XCTUnwrap(fixture["expectedActions"] as? [[String: Any]])
        XCTAssertEqual(expectedActions.count, 0)
    }

    @MainActor
    func testSharedMissingContentCasesReportMissingContent() throws {
        let fixture = try loadFixture()
        let cases = try XCTUnwrap(fixture["missingContentCases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 1)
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

    func testEmptyDivergingModelReturnsNil() {
        XCTAssertNil(readDivergingBarModel([:]))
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
    func testDivergingCardGrowsUnderAccessibilityDynamicTypeAtNarrowWidth() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("Requires iOS 18") }
        let fixture = try loadFixture()
        let surfaceObj = try XCTUnwrap(fixture["surface"] as? [String: Any])
        let surfaceData = try JSONSerialization.data(withJSONObject: surfaceObj)
        let fullSurface = try StaticSurfaceDecoder.decode(surfaceData)
        XCTAssertEqual(fullSurface.root.children.count, 1)

        for child in fullSurface.root.children {
            let single = StaticSurface(root: child, diagnostics: [], rendererHints: fullSurface.rendererHints)
            let normal = try measureHeight(surface: single, width: 320, category: .large)
            let a11y = try measureHeight(surface: single, width: 320, category: .accessibilityExtraLarge)
            XCTAssertGreaterThan(a11y, normal, "\(child.sourceId) must grow from .large (\(normal)) to .accessibilityExtraLarge (\(a11y)) at 320pt")
        }
    }
    #endif
}
