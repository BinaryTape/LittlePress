import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI
#if canImport(UIKit)
import SwiftUI
#endif

/// The Atlas compositions ship inside `LittlePressSwiftUI`: the default registry draws them, the
/// default diagnostics treat them as supported, and a Host extension cannot take their names.
final class AtlasDefaultRegistryTests: XCTestCase {
    func testFoundationAndAtlasNamesAreDistinct() {
        XCTAssertEqual(foundationStaticComponents.count, 43)
        XCTAssertTrue(foundationStaticComponents.contains("lp.popover"))
        XCTAssertTrue(foundationStaticComponents.contains("lp.map"))
        XCTAssertGreaterThanOrEqual(atlasStaticComponents.count, 16)
        XCTAssertTrue(atlasStaticComponents.isDisjoint(with: foundationStaticComponents))
        XCTAssertTrue(atlasStaticComponents.isDisjoint(with: Set(foundationAliases.keys)))
    }

    /// Every packaged demo preset and shared Atlas fixture uses built-in components only.
    func testServicePresetsNeedNoHostExtension() throws {
        let surfaces = try Self.presetSurfaces()
        XCTAssertFalse(surfaces.isEmpty)
        var used = Set<String>()
        for (_, surface) in surfaces { Self.visit(surface.root) { used.insert($0.component) } }
        let unknown = used.filter { foundationAliases[$0] == nil && !foundationStaticComponents.contains($0)
            && !atlasStaticComponents.contains($0) }
        XCTAssertEqual(unknown, [])
        for (_, surface) in try Self.sharedAtlasSurfaces() {
            Self.visit(surface.root) { used.insert($0.component) }
        }
        // The shared whole answer carries the scatter chart an LP-MDX answer draws.
        Self.visit(try Self.sharedAnswerRoot()) { used.insert($0.component) }
        XCTAssertTrue(atlasStaticComponents.isSubset(of: used),
                      "The presets and shared fixtures exercise every Atlas composition; missing \(atlasStaticComponents.subtracting(used).sorted())")
    }

    #if canImport(UIKit)
    @MainActor func testDefaultDiagnosticsReportAtlasAsSupported() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("The SwiftUI renderer requires iOS 18") }
        // Probe each built-in Atlas component through the default surface diagnostics so the
        // 40-diagnostic cap cannot hide components once the catalog grows past 20 compositions.
        for name in atlasStaticComponents.sorted() {
            let probe = StaticSurface(
                root: StaticNode(id: "root", component: "lp.stack", props: [:], children: [StaticNode(id: name, component: name, props: [:])]),
                diagnostics: [],
                rendererHints: [:]
            )
            let found = StaticSurfaceView.diagnostics(surface: probe)
            XCTAssertTrue(found.filter { $0.code == "unsupported_component" }.isEmpty, name)
            XCTAssertTrue(found.contains { $0.code == "missing_content" && $0.componentId == name }, name)
        }
        let unknownProbe = StaticSurface(
            root: StaticNode(id: "root", component: "lp.stack", props: [:], children: [StaticNode(id: "x", component: "Host_Unknown", props: [:])]),
            diagnostics: [],
            rendererHints: [:]
        )
        XCTAssertEqual(
            StaticSurfaceView.diagnostics(surface: unknownProbe).filter { $0.code == "unsupported_component" }.map(\.componentId),
            ["x"]
        )
    }

    /// The cap holds for the whole list, Atlas's own checks included.
    @MainActor func testDiagnosticsStayWithinTheCap() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("The SwiftUI renderer requires iOS 18") }
        let atlas = (0..<50).map { StaticNode(id: "a\($0)", component: "InsightChart_BarChart", props: [:]) }
        let probe = StaticSurface(root: StaticNode(id: "root", component: "lp.stack", props: [:], children: atlas),
                                  diagnostics: [], rendererHints: [:])
        XCTAssertGreaterThanOrEqual(AtlasStaticExtension.diagnostics(node: probe.root).count, 50, "Every empty chart says so")
        XCTAssertEqual(StaticSurfaceView.diagnostics(surface: probe).count, 40)
    }

    @MainActor func testServicePresetsReportNoUnsupportedComponent() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("The SwiftUI renderer requires iOS 18") }
        for (name, surface) in try Self.presetSurfaces() {
            let codes = StaticSurfaceView.diagnostics(surface: surface).filter { $0.code == "unsupported_component" }
            XCTAssertEqual(codes.map(\.message), [], name)
        }
    }

    @MainActor func testHostExtensionCannotReplaceAtlas() throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("The SwiftUI renderer requires iOS 18") }
        let builder: StaticComponentBuilder = { _, _ in AnyView(EmptyView()) }
        for name in atlasStaticComponents.sorted() {
            XCTAssertThrowsError(try mergeStaticExtensions([[name: builder]]), name)
        }
        XCTAssertEqual(try mergeStaticExtensions([["Host_Custom": builder]]).keys.sorted(), ["Host_Custom"])
    }
    #endif

    /// The demo's presets, exported into this bundle too (`scripts/ci/core.sh` checks the copy):
    /// a Simulator test cannot read the checkout when it sits in a macOS-protected folder such as ~/Desktop.
    private static func presetSurfaces() throws -> [(String, StaticSurface)] {
        let folder = try XCTUnwrap(Bundle.module.url(forResource: "presets", withExtension: nil, subdirectory: "Fixtures"))
        return try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
            .filter { $0.hasSuffix(".json") && $0 != "index.json" }
            .map { ($0, try WidgetSurfaceDecoder.decode(Data(contentsOf: folder.appendingPathComponent($0))).surface) }
    }

    private static func sharedAtlasSurfaces() throws -> [(String, StaticSurface)] {
        let folder = try XCTUnwrap(Bundle.module.url(forResource: "Fixtures", withExtension: nil))
        let urls = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.lastPathComponent.hasPrefix("atlas-") && $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        XCTAssertFalse(urls.isEmpty)
        return try urls.map { url in
            let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
            let surfaceObj = try XCTUnwrap(root["surface"] as? [String: Any])
            let surfaceData = try JSONSerialization.data(withJSONObject: surfaceObj)
            return (url.lastPathComponent, try WidgetSurfaceDecoder.decode(surfaceData).surface)
        }
    }

    private static func sharedAnswerRoot() throws -> StaticNode {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let messages = try XCTUnwrap(fixture["messages"] as? [[String: Any]])
        let create = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let artifact = try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(),
            "catalog": ["id": create["catalogId"] ?? NSNull()],
            "protocol": ["version": "v1.0", "schema": "agent_to_renderer",
                         "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"],
            "messages": messages,
        ] as [String: Any])
        return try StaticSurfaceDecoder.prepare(try StaticSurfaceDecoder.decodeState(artifact), preserveInteractions: true).root
    }

    private static func visit(_ node: StaticNode, _ body: (StaticNode) -> Void) {
        body(node)
        node.children.forEach { visit($0, body) }
    }
}
