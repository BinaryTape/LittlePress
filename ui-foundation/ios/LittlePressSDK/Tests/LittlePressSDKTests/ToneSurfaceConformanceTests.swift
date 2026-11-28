import XCTest
@testable import LittlePressSwiftUI

/// The shared tinted-surface cases from `ui-foundation/surface/contracts/fixtures/renderer/tone-surfaces.json`,
/// copied into the test bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. Web mixes the same
/// colours with `color-mix` and Compose asserts the same cases (`ToneSurfaceConformanceTest.kt`).
final class ToneSurfaceConformanceTests: XCTestCase {
    private func hex(_ value: UInt32) -> String { String(format: "#%06X", value) }

    func testSharedToneSurfacesHoldOnSwiftUI() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "tone-surfaces.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        XCTAssertEqual((fixture["mix"] as? NSNumber)?.doubleValue, staticToneSurfaceMix)
        XCTAssertEqual((fixture["edgeAlpha"] as? NSNumber)?.doubleValue, staticToneEdgeAlpha)
        for case let entry as [String: Any] in try XCTUnwrap(fixture["toneSurfaces"] as? [Any]) {
            let id = ["theme", "mode", "tone"].compactMap { entry[$0] as? String }.joined(separator: "/")
            let base = try XCTUnwrap(staticHexRGB(try XCTUnwrap(entry["base"] as? String)))
            let surface = try XCTUnwrap(staticHexRGB(try XCTUnwrap(entry["surface"] as? String)))
            let expect = try XCTUnwrap(entry["expect"] as? [String: String])
            let tinted = staticToneSurface(base: base, surface: surface)
            XCTAssertEqual(hex(tinted.background), expect["background"], id)
            XCTAssertEqual(hex(tinted.border) + String(format: "%02X", Int((staticToneEdgeAlpha * 255).rounded())), expect["border"], id)
        }
    }
}
