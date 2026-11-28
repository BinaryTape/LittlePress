import XCTest
@testable import LittlePressDemo
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The packaged `interactive-quote` preset through the same decoder `LittlePressWidgetSurface` uses:
/// the quantity and discount the user edits change the original price, saving and total on the
/// device. `InteractiveQuoteUITests` types into the drawn field.
final class InteractiveQuotePresetTests: XCTestCase {
    private func quote() throws -> WidgetSurfaceState {
        let repository = WidgetPresetRepository()
        let entry = try XCTUnwrap(try repository.loadCatalog().entries.first { $0.id == "interactive-quote" })
        return try WidgetSurfaceDecoder.decode(Data(try repository.loadBundle(entry).utf8), fieldCheck: staticCalculationFieldCheck)
    }

    private func amounts(_ widget: WidgetSurfaceState) -> [String] {
        var nodes: [String: StaticNode] = [:]
        func visit(_ node: StaticNode) { nodes[node.sourceId] = node; node.children.forEach(visit) }
        visit(widget.surface.root)
        return ["stat_08", "stat_09", "stat_10"].map { id in
            let value = nodes[id]?.props["value"]
            return CalculationFailure.from(value).map { "— \($0.code)" } ?? (value as? String ?? "missing")
        }
    }

    func testTheSampleShipsEveryWebPresetIncludingTheQuote() throws {
        let entries = try WidgetPresetRepository().loadCatalog().entries
        XCTAssertEqual(entries.count, 46)
        XCTAssertTrue(entries.contains { $0.id == "interactive-quote" })
    }

    func testEditingTheQuantityAndDiscountRecalculatesTheQuote() throws {
        var widget = try quote()
        XCTAssertEqual(amounts(widget), ["CNY 290.00", "CNY 0.00", "CNY 290.00"])
        widget = try widget.update(valuePath: "/data/v2", value: "20")
        XCTAssertEqual(amounts(widget), ["CNY 580.00", "CNY 0.00", "CNY 580.00"])
        widget = try widget.update(valuePath: "/data/v3", value: "9000")
        XCTAssertEqual(amounts(widget), ["CNY 580.00", "CNY 58.00", "CNY 522.00"])
    }

    func testAnInvalidQuantityMakesEveryDependentAmountUnavailableUntilItIsFixed() throws {
        var widget = try quote().update(valuePath: "/data/v2", value: "0")
        XCTAssertEqual(amounts(widget), Array(repeating: "— invalid_input", count: 3))
        widget = try widget.update(valuePath: "/data/v2", value: "20")
        XCTAssertEqual(amounts(widget), ["CNY 580.00", "CNY 0.00", "CNY 580.00"])
    }
}
