import XCTest
@testable import LittlePressSwiftUI

/// `foundationStaticComponents` is what the renderer tells Hosts and extensions it draws: a name in
/// it is never reported as `unsupported_component`. A listed name without a `case` in the component
/// switch would fall to `default` and draw the "Unsupported component" line anyway. This keeps the
/// two equal, like `renderer-web/test/registry.test.mjs` does for the Web registry.
final class StaticRegistryCoverageTests: XCTestCase {
    func testEveryListedComponentHasASwitchCase() throws {
        // This reads the package's own source. A Simulator test cannot read the checkout when it sits
        // in a macOS-protected folder such as ~/Desktop; `swift test` on the Mac runs this check.
        #if targetEnvironment(simulator)
        let onSimulator = true
        #else
        let onSimulator = false
        #endif
        try XCTSkipIf(onSimulator, "Reads the source file; runs under `swift test` on macOS")
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../Sources/LittlePressSwiftUI/StaticSurfaceView.swift").standardized
        let source = try String(contentsOf: file, encoding: .utf8)
        let start = try XCTUnwrap(source.range(of: "@ViewBuilder private var component: some View {"))
        let end = try XCTUnwrap(source.range(of: "\n        default:", range: start.upperBound..<source.endIndex))
        let body = String(source[start.upperBound..<end.lowerBound])
        var names: [String] = []
        for line in body.split(separator: "\n") where line.hasPrefix("        case \"lp.") {
            let labels = line.dropFirst("        case ".count).prefix { $0 != ":" }
            names += labels.split(separator: ",").map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " \"")) }
        }
        XCTAssertEqual(names.count, Set(names).count, "A component has two switch cases")
        XCTAssertEqual(Set(names), foundationStaticComponents)
    }
}
