import XCTest
@testable import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The shared local-calculation cases from `ui-foundation/surface/contracts/fixtures/renderer/local-calculation.json`,
/// copied into this bundle with `interactive-quote.json` by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`.
/// Web (`renderer-web/test/local-calculation-fixture.test.mjs`) and Compose
/// (`LocalCalculationConformanceTest.kt`) assert the same file.
final class LocalCalculationConformanceTests: XCTestCase {
    private func fixtureData(_ name: String) throws -> Data {
        try Data(contentsOf: XCTUnwrap(Bundle.module.url(forResource: name, withExtension: nil, subdirectory: "Fixtures")))
    }

    private func fixture() throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: fixtureData("local-calculation.json")) as? [String: Any])
    }

    /// What a renderer shows, as one comparable line: a failure's code, a number, or text.
    private func shown(_ result: Any?) -> String {
        if let failure = CalculationFailure.from(result) { return "error \(failure.code)" }
        if let number = result as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() { return "number \(number.doubleValue)" }
        if let text = result as? String { return "text \(text)" }
        return "other \(String(describing: result))"
    }

    private func expected(_ entry: Any?) -> String {
        let object = entry as? [String: Any] ?? [:]
        if let code = object["error"] as? String { return "error \(code)" }
        return shown(object["value"])
    }

    func testSharedCalculationCasesHoldOnSwiftUI() throws {
        let fixture = try fixture()
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 90)
        let model = try XCTUnwrap(fixture["model"] as? [String: Any])
        for entry in cases {
            let id = entry["id"] as? String ?? "?"
            var caseModel: Any = model
            if let whole = entry["model"] { caseModel = whole } else if let data = entry["data"] as? [String: Any] {
                var merged = model
                merged["data"] = (model["data"] as? [String: Any] ?? [:]).merging(data) { _, new in new }
                caseModel = merged
            }
            let invalid = Dictionary(uniqueKeysWithValues: (entry["invalid"] as? [String] ?? []).map { ($0, "refused") })
            let session = CalculationSession.over(caseModel, invalidInputs: invalid)
            let result = session.resolve(try XCTUnwrap(entry["expression"]), item: entry["item"] as? String)
            XCTAssertEqual(shown(result), expected(entry["expected"]), id)
        }
    }

    func testSharedReasonsAndWordsHoldOnSwiftUI() throws {
        let fixture = try fixture()
        for (locale, reasons) in try XCTUnwrap(fixture["messages"] as? [String: [String: String]]) {
            for (code, text) in reasons {
                XCTAssertEqual(staticCalculationMessage(CalculationFailure(code: code), locale: locale), text, "\(locale) \(code)")
            }
        }
        XCTAssertEqual(staticCalculationMessage(CalculationFailure(code: "invalid_input", message: "Quantity: Enter a whole number."), locale: "zh-CN"),
                       "Quantity: Enter a whole number.")
        for (locale, words) in try XCTUnwrap(fixture["copy"] as? [String: [String: String]]) {
            XCTAssertEqual(staticFieldCopy(locale).unavailable, words["unavailable"], locale)
            XCTAssertEqual(staticFieldCopy(locale).unavailableLong, words["amountsUnavailable"], locale)
        }
    }

    func testARefusedFieldGivesTheSharedMessage() throws {
        for entry in try XCTUnwrap(try fixture()["fieldMessages"] as? [[String: Any]]) {
            var props = entry["props"] as? [String: Any] ?? [:]
            props["value"] = entry["value"]
            let node = StaticNode(id: "field", component: entry["component"] as? String ?? "", props: props, valuePath: "/data/field")
            XCTAssertEqual(staticCalculationFieldCheck(node, entry["hints"] as? [String: Any] ?? [:]), entry["expected"] as? String,
                           entry["id"] as? String ?? "?")
        }
    }

    func testTheInteractiveQuoteFollowsTheSharedSteps() throws {
        let quote = try XCTUnwrap(try fixture()["quote"] as? [String: Any])
        let reads = try XCTUnwrap(quote["reads"] as? [String: String])
        var widget = try WidgetSurfaceDecoder.decode(fixtureData(try XCTUnwrap(quote["artifact"] as? String)), fieldCheck: staticCalculationFieldCheck)
        var revision: Int64 = 0
        for step in try XCTUnwrap(quote["steps"] as? [[String: Any]]) {
            let id = step["id"] as? String ?? "?"
            if let edit = step["edit"] as? [String: Any] {
                widget = try widget.update(valuePath: try XCTUnwrap(edit["path"] as? String), value: try XCTUnwrap(edit["value"]))
            }
            if let change = step["hostUpdate"] as? [String: Any] {
                let update: [String: Any] = [
                    "contract_version": "1.0", "surface_id": widget.surfaceId, "base_revision": revision, "revision": revision + 1,
                    "messages": [["version": "v1.0", "updateDataModel": ["surfaceId": widget.surfaceId, "path": change["path"]!, "value": change["value"]!]]],
                ]
                widget = try widget.apply(WidgetSurfaceUpdate.decode(JSONSerialization.data(withJSONObject: update)))
                revision += 1
            }
            var nodes: [String: StaticNode] = [:]
            func collect(_ node: StaticNode) { nodes[node.sourceId] = node; node.children.forEach(collect) }
            collect(widget.surface.root)
            let expect = step["expect"] as? [String: Any] ?? [:]
            for (component, key) in reads {
                XCTAssertEqual(shown(nodes[component]?.props[key]), expected(expect[component]), "\(id) \(component)")
            }
            var errors: [String: String] = [:]
            for node in nodes.values {
                if let path = node.valuePath, widget.surface.calculationInputs.contains(path),
                   let message = staticCalculationFieldCheck(node, widget.surface.rendererHints) { errors[path] = message }
            }
            XCTAssertEqual(errors, step["fieldErrors"] as? [String: String], id)
        }
    }

    func testTheCapabilityIsTheContractsAndIsDeclared() {
        XCTAssertEqual(CalculationSpec.capability, "local-calculation-v1")
        XCTAssertTrue(LittlePressRendererCapabilities.all.contains(CalculationSpec.capability))
    }

    /// One snapshot shares its call budget and cache; a new snapshot starts over.
    func testASnapshotSharesItsCallBudgetAndCache() {
        let model: [String: Any] = ["data": ["one": 1, "n": "1", "budget": Array(0..<1024)]]
        let session = CalculationSession.over(model)
        let parse: [String: Any] = ["call": "parseInteger", "args": ["value": ["path": "/data/n"]]]
        for _ in 0..<1100 { XCTAssertEqual(shown(session.resolve(parse)), "number 1.0") }
        func add(_ index: Int) -> [String: Any] {
            ["call": "add", "args": ["left": ["path": "/data/budget/\(index)"], "right": ["path": "/data/one"]]]
        }
        for index in 0..<1023 { XCTAssertEqual(shown(session.resolve(add(index))), "number \(Double(index + 1))") }
        XCTAssertEqual(shown(session.resolve(add(1023))), "error calculation_budget")
        XCTAssertEqual(shown(CalculationSession.over(model).resolve(add(1023))), "number 1024.0")
    }

    /// Only the seven calculation functions run; other functions still never execute in a snapshot.
    func testPrepareEvaluatesCalculationsAndOnlyThem() throws {
        let bundle = """
        {"surface_id":"test","catalog":{"id":"base"},
         "protocol":{"version":"v1.0","schema":"agent_to_renderer","schema_commit":"05437cb7283a5f6e09eec4c4cd627d3f88072e48","media_type":"application/a2ui+json"},
         "messages":[{"version":"v1.0","createSurface":{"surfaceId":"test","catalogId":"base","components":[
           {"id":"root","component":"lp.stack","children":["total","duration","rows"]},
           {"id":"total","component":"lp.stat","value":{"call":"formatMoney","args":{"minor":{"path":"/data/price"},"currency":{"path":"/data/currency"}}}},
           {"id":"duration","component":"lp.text","text":{"call":"formatDuration","args":{"ms":{"path":"/data/price"}}}},
           {"id":"rows","component":"lp.stack","children":{"componentId":"row","path":"/data/rows"}},
           {"id":"row","component":"lp.text","text":{"call":"parseInteger","args":{"value":{"path":"n"}}}}
         ],"dataModel":{"data":{"price":2900,"currency":"CNY","rows":[{"n":"3"},{"n":"4"}]}}}}]}
        """
        let surface = try StaticSurfaceDecoder.decode(Data(bundle.utf8))
        XCTAssertEqual(surface.root.children[0].props["value"] as? String, "CNY 29.00")
        XCTAssertTrue(surface.root.children[1].props["text"] is NSNull)
        XCTAssertTrue(surface.diagnostics.contains { $0.code == "unsupported_function" && $0.componentId == "duration" })
        XCTAssertEqual(surface.root.children[2].children.map { shown($0.props["text"]) }, ["number 3.0", "number 4.0"])
        XCTAssertEqual(surface.calculationInputs, ["/data/price", "/data/currency", "/data/rows/0/n", "/data/rows/1/n"])
    }
}
