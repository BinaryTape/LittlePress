import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The shared field-validation table from `ui-foundation/surface/contracts/fixtures/renderer/`,
/// copied into this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web
/// renderer (`renderer-web/test/field-validation.test.mjs`) and Compose
/// (`FieldValidationConformanceTest.kt`) assert the same cases.
final class FieldValidationConformanceTests: XCTestCase {
    func testSharedFieldValidationCasesHoldOnSwiftUI() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "field-validation.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 50)
        for entry in cases {
            let id = entry["id"] as? String ?? "?"
            var props = entry["props"] as? [String: Any] ?? [:]
            // A renderer node carries the resolved bound value as `props.value`.
            if let value = entry["value"], !(value is NSNull) { props["value"] = value }
            let actual = staticFieldValidationError(component: entry["component"] as? String ?? "", props: props)
            XCTAssertEqual(actual?.code, entry["error"] as? String, id)
            XCTAssertEqual(actual?.message, entry["message"] as? String, id)
        }
    }

    func testARefusedSubmitNamesTheFirstFailingFieldInReadingOrderAndSkipsDisabledOnes() {
        func field(_ id: String, _ value: String, disabled: Bool = false) -> StaticNode {
            StaticNode(id: id, component: "LPInputField_Default", props: [
                "inputType": "email", "validation": "email", "value": value, "required": true, "disabled": disabled,
            ], children: [])
        }
        func container(_ id: String, _ component: String, _ children: [StaticNode]) -> StaticNode {
            StaticNode(id: id, component: component, props: [:], children: children)
        }
        let tabs = container("tabs", "lp.tabs", [
            container("details", "lp.stack", [field("ok", "mina@example.com")]),
            container("contact", "lp.stack", [field("email", "mina@localhost")]),
        ])
        let form = container("form", "lp.form", [field("locked", "", disabled: true), tabs])
        XCTAssertEqual(staticFirstInvalidField(form)?.id, "email")
        // The tab reveal walks the same tree to find the panel that holds the field.
        XCTAssertEqual(tabs.children.firstIndex { $0.containsNode(id: "email") }, 1)
        XCTAssertNil(staticFirstInvalidField(container("form", "lp.form", [field("ok", "mina@example.com")])))
    }
}
