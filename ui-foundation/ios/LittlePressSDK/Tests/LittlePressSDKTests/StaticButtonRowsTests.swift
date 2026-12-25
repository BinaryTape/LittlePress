#if canImport(UIKit)
import SwiftUI
import UIKit
import XCTest
@testable import LittlePressContracts
@testable import LittlePressSwiftUI

/// Which stacks are button rows, and where they stack. Web (`composed-rows.test.mjs`) and Compose
/// (`StaticButtonRowsTest.kt`) test the same cases.
@available(iOS 18.0, *)
@MainActor final class StaticButtonRowsTests: XCTestCase {
    private func node(_ component: String, visible: Bool? = nil) -> StaticNode {
        StaticNode(id: component, component: component, props: visible.map { ["visible": $0] } ?? [:], children: [])
    }
    private func row(_ children: [StaticNode], axis: String = "horizontal", composed: Bool = false) -> StaticNode {
        StaticNode(id: "row", component: "LPStack_Default", props: ["axis": axis], children: children, composedRow: composed)
    }

    func testAHorizontalStackOfButtonsAloneIsAButtonRow() {
        let button = node("LPButton_Default")
        XCTAssertTrue(StaticButtonRows.isButtonRow(row([button, node("LPDownload_Default")])))
        XCTAssertTrue(StaticButtonRows.isButtonRow(row([button])))
        XCTAssertTrue(StaticButtonRows.isButtonRow(row([node("LPText_Default", visible: false), button])))
        XCTAssertFalse(StaticButtonRows.isButtonRow(row([node("LPText_Default"), button])))
        XCTAssertFalse(StaticButtonRows.isButtonRow(row([])))
        XCTAssertFalse(StaticButtonRows.isButtonRow(row([button], axis: "vertical")))
        XCTAssertFalse(StaticButtonRows.isButtonRow(row([button], composed: true)))
    }

    func testOnlyAWidgetWithContentUpTo340WideIsNarrow() {
        let widget: [String: Any] = ["surfaceType": "chat_widget"]
        XCTAssertTrue(StaticButtonRows.isNarrow(width: 340, hints: widget))
        XCTAssertFalse(StaticButtonRows.isNarrow(width: 341, hints: widget))
        XCTAssertFalse(StaticButtonRows.isNarrow(width: 0, hints: widget))
        XCTAssertFalse(StaticButtonRows.isNarrow(width: 300, hints: [:]))
        // A card 390 wide, 24 of padding a side: Web's border leaves 340 of its 342.
        let card: [String: Any] = ["surfaceType": "chat_widget", "frame": "card"]
        XCTAssertTrue(StaticButtonRows.isNarrow(width: 342, hints: card))
        XCTAssertFalse(StaticButtonRows.isNarrow(width: 343, hints: card))
    }

    /// Two buttons drawn in a real widget: one above the other where it is narrow, side by side where it is wide.
    func testTheRowStacksInANarrowWidgetOnly() throws {
        func height(_ width: CGFloat) -> CGFloat {
            let buttons = ["First", "Second"].map { StaticNode(id: $0, component: "LPButton_Default", props: ["label": $0], children: []) }
            let surface = StaticSurface(root: row(buttons), diagnostics: [], rendererHints: ["surfaceType": "chat_widget", "frame": "none"])
            let controller = UIHostingController(rootView: StaticSurfaceView(surface: surface).frame(width: width).fixedSize(horizontal: false, vertical: true))
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: 400))
            window.rootViewController = controller
            window.isHidden = false
            controller.view.layoutIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
            defer { window.isHidden = true }
            return controller.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
        }
        XCTAssertGreaterThan(height(340), 88)
        XCTAssertLessThan(height(400), 60)
    }
}
#endif
