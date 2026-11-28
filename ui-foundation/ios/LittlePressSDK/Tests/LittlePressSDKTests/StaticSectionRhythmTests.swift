import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

// The same decisions are asserted in
// ui-foundation/android/sdk-renderer-compose/src/commonTest/kotlin/ai/littlepress/sdk/compose/a2ui/StaticSectionRhythmTest.kt,
// and measured in a browser by playground/web/tests/e2e/section-rhythm.spec.ts.
final class StaticSectionRhythmTests: XCTestCase {
    private let lead = StaticSectionRhythm.sectionGap - 16

    private func text(_ id: String, _ role: String) -> StaticNode {
        StaticNode(id: id, component: "LPText_Default", props: ["role": role, "text": id])
    }
    private func kicker(_ id: String) -> StaticNode { StaticNode(id: id, component: "LPKicker_Default", props: ["text": id]) }
    private func chart(_ id: String) -> StaticNode { StaticNode(id: id, component: "InsightChart_BarChart", props: [:]) }
    private func stack(_ id: String, _ children: [StaticNode], gap: String? = "md", axis: String = "vertical", rhythm: String? = nil) -> StaticNode {
        var props: [String: Any] = ["axis": axis]
        if let gap { props["gap"] = gap }
        if let rhythm { props["rhythm"] = rhythm }
        return StaticNode(id: id, component: "LPStack_Default", props: props, children: children)
    }
    private func extra(_ stack: StaticNode, _ index: Int) -> Double { StaticSectionRhythm.extraSpaceAbove(stack: stack, index: index) }

    func testASectionHeadingAfterAChartSitsFurtherAwayThanTheChartDoes() {
        let first = stack("first", [text("h1", "title"), text("p1", "body"), chart("chart"), text("cap", "caption")])
        let second = stack("second", [text("h2", "title"), text("p2", "body")])
        let root = stack("root", [first, second])
        XCTAssertEqual(extra(root, 1), lead)
        XCTAssertEqual(lead, 20)
        let flat = stack("flat", [text("p", "body"), chart("c"), text("cap", "caption"), text("h", "title"), text("p2", "body")])
        XCTAssertEqual(extra(flat, 3), lead)
        XCTAssertEqual(extra(flat, 4), 0)
        XCTAssertEqual(extra(first, 1), 0)
    }

    func testTheFirstChildIsNeverPushedDown() {
        let root = stack("root", [stack("first", [text("h1", "title"), text("p1", "body")]), stack("second", [text("h2", "title")])])
        XCTAssertEqual(extra(root, 0), 0)
        XCTAssertEqual(extra(root.children[0], 0), 0)
        XCTAssertEqual(extra(root, 5), 0)
    }

    func testAnAuthorSetGapIsNotStackedAndRowsAreUntouched() {
        for gap in ["xs", "sm", "lg", "none"] {
            XCTAssertEqual(extra(stack("s", [text("p", "body"), text("h", "title")], gap: gap), 1), 0, gap)
        }
        for rhythm in ["tight", "loose"] {
            XCTAssertEqual(extra(stack("s", [text("p", "body"), text("h", "title")], rhythm: rhythm), 1), 0, rhythm)
        }
        XCTAssertEqual(extra(stack("s", [text("p", "body"), text("h", "title")], gap: nil), 1), lead)
        XCTAssertEqual(extra(stack("row", [text("p", "body"), text("h", "title")], axis: "horizontal"), 1), 0)
        let headerRow = stack("row", [text("h", "title"), chart("c")], axis: "horizontal")
        XCTAssertEqual(extra(stack("s", [text("p", "body"), headerRow]), 1), 0)
    }

    func testOnlyTitlesAndHeadlinesOpenASectionAndAKickerKeepsItsHeading() {
        for role in ["heading", "body", "caption", "display"] {
            XCTAssertEqual(extra(stack("s", [chart("c"), text("t", role)]), 1), 0, role)
        }
        XCTAssertEqual(extra(stack("s", [chart("c"), text("t", "headline")]), 1), lead)
        XCTAssertEqual(extra(stack("s", [text("p", "body"), kicker("k"), text("h", "title")]), 2), 0)
    }

    func testAColumnOpensASectionThroughTwoNestedStacksAtMost() {
        let twoDeep = stack("outer", [stack("inner", [text("h", "title"), text("p", "body")])])
        XCTAssertEqual(extra(stack("root", [chart("c"), twoDeep]), 1), lead)
        let threeDeep = stack("outer", [stack("middle", [stack("inner", [text("h", "title")])])])
        XCTAssertEqual(extra(stack("root", [chart("c"), threeDeep]), 1), 0)
        let late = stack("late", [text("p", "body"), text("h", "title")])
        XCTAssertEqual(extra(stack("root", [chart("c"), late]), 1), 0)
    }
}
