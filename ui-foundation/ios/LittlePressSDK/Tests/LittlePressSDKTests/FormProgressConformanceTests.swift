import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The shared form-progress cases from `ui-foundation/surface/contracts/fixtures/renderer/form-progress.json`,
/// copied into this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: the required count,
/// the field a submit stops on and the submit button's state for each set of values. The Web
/// renderer (`renderer-web/test/form-progress.test.mjs`) and Compose
/// (`FormProgressConformanceTest.kt`) assert the same cases.
final class FormProgressConformanceTests: XCTestCase {
    static func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "form-progress.json", withExtension: nil, subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    /// The fixture's artifact with `signup` over `/data/signup` and the answer in `answerState`.
    static func artifact(_ fixture: [String: Any], signup: [String: Any], answerState: String = "done") throws -> Data {
        var messages = try XCTUnwrap(fixture["messages"] as? [[String: Any]])
        var create = try XCTUnwrap(messages[0]["createSurface"] as? [String: Any])
        var model = try XCTUnwrap(create["dataModel"] as? [String: Any])
        var data = try XCTUnwrap(model["data"] as? [String: Any])
        data["signup"] = try XCTUnwrap(data["signup"] as? [String: Any]).merging(signup) { _, new in new }
        model["data"] = data
        model["runtimeState"] = ["answerState": answerState]
        create["dataModel"] = model
        messages[0]["createSurface"] = create
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        return try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(), "catalog": ["id": create["catalogId"] ?? NSNull()], "protocol": pin, "messages": messages,
        ] as [String: Any])
    }

    static func find(_ node: StaticNode, _ sourceId: String) -> StaticNode? {
        if node.sourceId == sourceId { return node }
        for child in node.children { if let found = find(child, sourceId) { return found } }
        return nil
    }

    private func form(_ fixture: [String: Any], _ signup: [String: Any], answerState: String = "done") throws -> StaticNode {
        let widget = try WidgetSurfaceDecoder.decode(Self.artifact(fixture, signup: signup, answerState: answerState))
        return try XCTUnwrap(Self.find(widget.surface.root, try XCTUnwrap(fixture["formId"] as? String)))
    }

    func testEveryCaseCountsTheRequiredFieldsAndStopsWhereWebDoes() throws {
        let fixture = try Self.fixture()
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 8)
        for entry in cases {
            let name = entry["name"] as? String ?? ""
            let answerState = entry["answerState"] as? String ?? "done"
            let form = try form(fixture, try XCTUnwrap(entry["signup"] as? [String: Any]), answerState: answerState)
            let validation = staticValidateForm(form)
            let available = staticFormSubmitIsEnabled(interactive: true, disabled: form.props["disabled"] as? Bool == true || answerState == "streaming", hasSubmitAction: true)
            let expect = try XCTUnwrap(entry["expect"] as? [String: Any])
            XCTAssertEqual(validation.requiredDone, expect["requiredDone"] as? Int, name)
            XCTAssertEqual(validation.requiredTotal, expect["requiredTotal"] as? Int, name)
            XCTAssertEqual(validation.firstInvalid?.props["fieldId"] as? String, expect["firstInvalid"] as? String, name)
            XCTAssertEqual(staticFormSubmitState(available: available, validation: validation).rawValue, expect["submit"] as? String, name)
            // The refused submit reveals the same field.
            XCTAssertEqual(staticFirstInvalidField(form)?.id, validation.firstInvalid?.id, name)
        }
    }

    func testTheProgressLineAndTheButtonHintFollowTheSurfaceLanguage() throws {
        for entry in try XCTUnwrap(try Self.fixture()["copy"] as? [[String: Any]]) {
            let done = try XCTUnwrap(entry["done"] as? Int), total = try XCTUnwrap(entry["total"] as? Int)
            let locale = entry["locale"] as? String
            let copy = staticFormProgressCopy(done: done, total: total, locale: locale)
            XCTAssertEqual(copy.shown, entry["shown"] as? String)
            XCTAssertEqual(copy.spoken, entry["spoken"] as? String)
            XCTAssertEqual(staticRequiredFieldsLeft(total - done, locale: locale), entry["left"] as? String)
        }
    }

    func testAControlItsAuthorDisabledIsNotMarkedRequiredButAHeldOneIs() throws {
        let fixture = try Self.fixture()
        func all(_ node: StaticNode) -> [StaticNode] { [node] + node.children.flatMap(all) }
        let nodes = all(try form(fixture, [:]))
        // The referral code is `required disabled`: neither counted nor marked.
        XCTAssertEqual(nodes.filter { staticRequiredShown($0.props) }.map { $0.props["fieldId"] as? String },
                       ["name", "email", "date", "track", "company", "terms"])
        let code = try XCTUnwrap(nodes.first { $0.props["fieldId"] as? String == "code" })
        XCTAssertEqual(staticFieldAccessibleName("Referral code", required: staticRequiredShown(code.props)), "Referral code")
        // Streaming holds the controls without changing their own `disabled`, so the marks stay.
        let streaming = all(try form(fixture, [:], answerState: "streaming"))
        XCTAssertTrue(staticRequiredShown(try XCTUnwrap(streaming.first { $0.props["fieldId"] as? String == "name" }).props))
    }

    func testHiddenAndDisabledControlsAreNotCounted() throws {
        let fixture = try Self.fixture()
        let hidden = staticValidateForm(try form(fixture, [:])).fields.map { $0.node.props["fieldId"] as? String }
        XCTAssertEqual(hidden, ["name", "email", "date", "track", "site", "invoice", "terms"])
        let shown = staticValidateForm(try form(fixture, ["invoice": true])).fields.map { $0.node.props["fieldId"] as? String }
        XCTAssertEqual(shown, ["name", "email", "date", "track", "site", "invoice", "company", "terms"])
    }
}
