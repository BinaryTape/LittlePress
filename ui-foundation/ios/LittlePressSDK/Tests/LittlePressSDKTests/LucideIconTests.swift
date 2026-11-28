import XCTest
@testable import LittlePressSwiftUI

/// The geometry table is generated from the pinned lucide-react package. These
/// checks run on every icon so a malformed command string or a broken alias
/// fails here rather than as one missing glyph in a preview.
final class LucideIconTests: XCTestCase {
    func testEveryBundledIconParsesIntoDrawableGeometry() {
        XCTAssertEqual(LucideIcons.lucideVersion, "1.33.0")
        XCTAssertGreaterThan(LucideIconGeometry.encoded.count, 1_000)
        // Endpoints must stay inside the viewBox; cubic control points may legitimately
        // sit outside it (they do for every arc that hugs an edge).
        let box = CGRect(x: -0.5, y: -0.5, width: 25, height: 25)
        for (name, encoded) in LucideIconGeometry.encoded {
            let elements = LucideIcons.parse(encoded)
            XCTAssertFalse(elements.isEmpty, "\(name) produced no elements")
            XCTAssertEqual(elements.count, encoded.split(separator: "|").count, "\(name) dropped an element while parsing")
            for element in elements {
                XCTAssertFalse(element.path.isEmpty, "\(name) has an empty path")
                element.path.forEach { piece in
                    switch piece {
                    case .move(let point), .line(let point), .curve(let point, _, _), .quadCurve(let point, _):
                        XCTAssertTrue(box.contains(point), "\(name) reaches \(point) outside the 24pt box")
                    case .closeSubpath: break
                    }
                }
            }
        }
    }

    func testAliasesResolveToBundledIcons() {
        XCTAssertEqual(LucideIcons.canonicalName("home"), "house")
        XCTAssertEqual(LucideIcons.canonicalName("filter"), "funnel")
        XCTAssertEqual(LucideIcons.canonicalName("map-pin"), "map-pin")
        XCTAssertNil(LucideIcons.canonicalName("not-a-lucide-icon"))
        for (alias, canonical) in LucideIconGeometry.aliases {
            XCTAssertNotEqual(alias, canonical)
            XCTAssertNotNil(LucideIconGeometry.encoded[canonical], "\(alias) points at missing \(canonical)")
            XCTAssertNil(LucideIconGeometry.encoded[alias], "\(alias) is both alias and canonical")
        }
    }

    func testFilledElementsAreTheUpstreamDots() {
        // Upstream marks 19 dots with fill="currentColor"; everything else strokes.
        let filled = LucideIconGeometry.encoded.values.flatMap { $0.split(separator: "|") }.filter { $0.hasPrefix("f ") }
        XCTAssertEqual(filled.count, 19)
        XCTAssertTrue(LucideIcons.elements(for: "chart-scatter")?.contains { $0.filled } ?? false)
        XCTAssertFalse(LucideIcons.elements(for: "hospital")?.contains { $0.filled } ?? true)
    }
}
