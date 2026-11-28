import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

final class SurfaceEntranceTests: XCTestCase {
    func testOnlyTopLevelGroupsEnterAndLongReportsHaveBoundedDelay() {
        func node(_ id: String, _ type: String = "lp.stack", _ children: [StaticNode] = [], axis: String = "vertical") -> StaticNode {
            StaticNode(id: id, component: type, props: ["axis": axis], children: children)
        }
        let sections = (0...6).map { node("section\($0)", "lp.stack", [node("heading\($0)", "lp.text")]) }
        let expected = Dictionary(uniqueKeysWithValues: sections.enumerated().map { ($1.id, 160 + min($0, 4) * 80) })
        XCTAssertEqual(surfaceEntranceDelays(node("root", "LPStack_Default", sections)), expected)
        XCTAssertEqual(surfaceEntranceDelays(node("root", "lp.grid", sections)), expected)
        XCTAssertEqual(surfaceEntranceDelays(node("wrapper", "lp.stack", [node("root", "lp.stack", sections)])), expected)
        XCTAssertEqual(surfaceEntranceDelays(node("wrapper", "lp.stack", [node("row", "lp.stack", sections, axis: "horizontal")])), ["row": 160])
        XCTAssertEqual(surfaceEntranceDelays(node("root", "lp.stack", sections, axis: "horizontal")), ["root": 160])
        XCTAssertEqual(surfaceEntranceDelays(node("root", "lp.card", sections)), ["root": 160])
        XCTAssertEqual(surfaceEntranceDelays(node("root")), [:])
    }
}
