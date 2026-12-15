#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
@testable import LittlePressContracts
@testable import LittlePressSwiftUI

/// What VoiceOver reaches in a table with sections and row spans, and in a password field, on the
/// iOS Simulator.
@available(iOS 18.0, *)
@MainActor final class AnswerTableAndPasswordRenderTests: XCTestCase {
    private static let width: CGFloat = 390

    // SwiftUI builds its accessibility tree only while an assistive technology is on.
    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    private func settle(_ controller: UIViewController, _ seconds: Double = 0.6) {
        controller.view.setNeedsLayout(); controller.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
        controller.view.layoutIfNeeded()
    }

    private func artifact(_ messages: [[String: Any]]) throws -> Data {
        let create = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        return try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(), "catalog": ["id": create["catalogId"] ?? NSNull()], "protocol": pin, "messages": messages,
        ] as [String: Any])
    }

    /// Hosts the surface in a window and returns its controller; the window stays up until `body` returns.
    private func host(_ messages: [[String: Any]], _ body: (UIHostingController<AnyView>) throws -> Void) throws {
        let widget = try WidgetSurfaceDecoder.decode(artifact(messages))
        let view = StaticSurfaceView(surface: widget.surface, extensions: [:], images: [:], isDarkTheme: false, surfaceId: widget.surfaceId,
                                     actionSession: WidgetActionSession(), onInputChange: { _ in }, interactive: true)
        let controller = UIHostingController(rootView: AnyView(view.frame(width: Self.width).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)))
        let fitted = controller.sizeThatFits(in: CGSize(width: Self.width, height: .greatestFiniteMagnitude))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: Self.width, height: fitted.height + 120))
        window.rootViewController = controller
        window.isHidden = false
        controller.view.frame = window.bounds
        defer { window.isHidden = true }
        settle(controller, 1.2)
        try body(controller)
    }

    func testTableCellsReadRowByRowWithHeadersAndSectionsMarked() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-blocks.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        try host(try XCTUnwrap(fixture["messages"] as? [[String: Any]])) { controller in
            runMainLoop { TestAccessibility.elements(controller.view).contains { $0.accessibilityLabel == "¥3,280" } }
            let elements = TestAccessibility.elements(controller.view)
            let labels = elements.map { $0.accessibilityLabel ?? "" }
            func run(from first: String, count: Int) throws -> [NSObject] {
                let start = try XCTUnwrap(labels.firstIndex(of: first), first)
                return Array(elements[start..<min(start + count, elements.count)])
            }
            let header = UIAccessibilityTraits.header
            // b14: a row-spanning cell is read once, before the rest of its first row.
            let schedule = try run(from: "时间", count: 11)
            XCTAssertEqual(schedule.map { $0.accessibilityLabel ?? "" },
                           ["时间", "本周", "周一", "周二", "09:00", "晨会", "设计评审", "10:00", "代码评审", "11:00", "午餐"])
            XCTAssertEqual(schedule.map { $0.accessibilityTraits.contains(header) }, [true, true, true, true] + Array(repeating: false, count: 7))
            // b13: section titles are headers for the rows below them; the footer is not.
            let stores = try run(from: "门店", count: 21)
            let traits = Dictionary(stores.map { ($0.accessibilityLabel ?? "", $0.accessibilityTraits.contains(header)) }, uniquingKeysWith: { first, _ in first })
            XCTAssertEqual(traits["华东"], true)
            XCTAssertEqual(traits["华南"], true)
            XCTAssertEqual(traits["上海"], false)
            XCTAssertEqual(traits["合计"], false)
            XCTAssertEqual(stores.last?.accessibilityLabel, "¥3,280")
        }
    }

    func testAPasswordIsNeverReadAloudAndItsToggleSaysWhatItDoes() throws {
        let secret = "s3cret-Word"
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": ["surfaceId": "s", "catalogId": "base", "components": [
            ["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ["pw"]],
            ["id": "pw", "component": "LPInputField_Default", "fieldId": "password", "value": ["path": "/data/password"],
             "valuePath": "/data/password", "inputType": "password", "validation": "none", "required": true, "label": "Password"],
        ], "dataModel": ["data": ["password": secret]]] as [String: Any]]]
        try host(messages) { controller in
            @MainActor func everything() -> [NSObject] { TestAccessibility.elements(controller.view) }
            @MainActor func spoken(_ elements: [NSObject]) -> String {
                elements.map { "\($0.accessibilityLabel ?? "") \($0.accessibilityValue ?? "") \($0.accessibilityHint ?? "")" }.joined(separator: "|")
            }
            // The field is a secure text field: UIKit reads it as dots, never the text.
            XCTAssertEqual(controller.view.allTextFields().map(\.isSecureTextEntry), [true])
            @MainActor func shows(_ label: String) -> Bool { everything().contains { $0.accessibilityLabel == label } }
            runMainLoop { shows("Show password") }
            var elements = everything()
            XCTAssertFalse(spoken(elements).contains(secret), spoken(elements))
            let toggle = try XCTUnwrap(elements.first { $0.accessibilityLabel == "Show password" })
            XCTAssertTrue(toggle.accessibilityTraits.contains(.button))
            XCTAssertTrue(toggle.accessibilityActivate())
            settle(controller)
            runMainLoop { shows("Hide password") }
            elements = everything()
            XCTAssertNotNil(elements.first { $0.accessibilityLabel == "Hide password" })
            XCTAssertNil(elements.first { $0.accessibilityLabel == "Show password" })
            // Shown on screen, still never named by the renderer.
            XCTAssertFalse(spoken(elements).contains(secret), spoken(elements))
            XCTAssertEqual(controller.view.allTextFields().map { [$0.isSecureTextEntry ? "secure" : "plain", $0.text ?? ""] }, [["plain", secret]])
        }
    }
}

private extension UIView {
    func allTextFields() -> [UITextField] { ((self as? UITextField).map { [$0] } ?? []) + subviews.flatMap { $0.allTextFields() } }
}
#endif
