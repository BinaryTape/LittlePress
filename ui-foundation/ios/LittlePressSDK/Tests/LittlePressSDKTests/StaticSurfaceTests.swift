import XCTest
@testable import LittlePressSurfaceSpec

final class StaticSurfaceTests: XCTestCase {
    private func artifact(components: [[String: Any]], model: Any = [:], updates: [[String: Any]] = []) throws -> Data {
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": ["surfaceId": "test", "catalogId": "catalog", "components": components, "dataModel": model]]] + updates
        return try JSONSerialization.data(withJSONObject: ["surface_id": "test", "catalog": ["id": "catalog"], "protocol": pin, "messages": messages])
    }
    private var textRoot: [[String: Any]] { [["id": "root", "component": "lp.text", "text": ["path": "/title"]]] }

    func testResolvesCanonicalFixtureAndUpdates() throws {
        let update: [String: Any] = ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": "/title", "value": "Updated"]]
        let surface = try StaticSurfaceDecoder.decode(artifact(components: textRoot, model: ["title": "Initial"], updates: [update]))
        XCTAssertEqual(surface.root.props["text"] as? String, "Updated")
        XCTAssertTrue(surface.diagnostics.isEmpty)
    }
    /// Every typeset formula names the answer's one glyph dictionary; resolving it into each formula
    /// would charge the whole dictionary once per formula, and a math-heavy answer (40 formulas, a
    /// 190 KB dictionary, as the typesetting gate's formulas make) would fail to decode.
    func testFormulasKeepTheirGlyphPointerAndTheDictionaryIsReadOnce() throws {
        let outline = "f " + Array(repeating: "M 0.1 0.2 L 0.3 0.4 C 0.5 0.6 0.7 0.8 0.9 1 Z", count: 90).joined(separator: " ")
        let glyphs = Dictionary(uniqueKeysWithValues: (0..<172).map { ("Main-Regular.\(String($0, radix: 16))", outline) })
        let pointer = ["path": "/answer/glyphs"]
        let geometry: [String: Any] = ["width": 1, "height": 0.7, "depth": 0.2, "paths": "g Main-Regular.1 0 0.7", "glyphs": pointer]
        let formulas: [[String: Any]] = (0..<40).map { ["id": "m\($0)", "component": "LPMath_Default", "tex": "x_\($0)", "geometry": geometry] }
        let paragraph: [String: Any] = ["id": "p", "component": "LPRichText_Default", "content": [
            ["text": "see "], ["text": "$n$", "math": ["tex": "n", "geometry": geometry]],
        ]]
        let components: [[String: Any]] = [["id": "root", "component": "LPStack_Default", "children": (0..<40).map { "m\($0)" } + ["p"]]] + formulas + [paragraph]
        XCTAssertGreaterThan(glyphs.values.reduce(0) { $0 + $1.count }, 150_000)
        let surface = try StaticSurfaceDecoder.decode(artifact(components: components, model: ["answer": ["glyphs": glyphs]]))
        XCTAssertEqual(surface.mathGlyphs["/answer/glyphs"] as? [String: String], glyphs)
        XCTAssertEqual((surface.root.children.first?.props["geometry"] as? [String: Any])?["glyphs"] as? [String: String], pointer)
        let span = (surface.root.children.last?.props["content"] as? [Any])?[1] as? [String: Any]
        XCTAssertEqual(((span?["math"] as? [String: Any])?["geometry"] as? [String: Any])?["glyphs"] as? [String: String], pointer)
        // Any other one-key `path` object is still a binding, also next to a key named `glyphs`.
        let bound = try StaticSurfaceDecoder.decode(artifact(components: [["id": "root", "component": "lp.text", "text": "x", "meta": ["glyphs": ["path": "/data/a"]]]],
                                                             model: ["data": ["a": "A"]]))
        XCTAssertEqual((bound.root.props["meta"] as? [String: Any])?["glyphs"] as? String, "A")
        XCTAssertTrue(bound.mathGlyphs.isEmpty)
    }

    func testLinkedInlineSpansBindOnlyInTheDeclaredInlinePositions() throws {
        let link: [String: Any] = ["functionCall": ["call": "openUrl", "args": ["url": "https://example.com/bill"]]]
        let help: [String: Any] = ["functionCall": ["call": "openUrl", "args": ["url": "https://example.com/help"]]]
        let components: [[String: Any]] = [
            ["id": "root", "component": "LPStack_Default", "children": ["text", "table", "other"]],
            ["id": "text", "component": "LPRichText_Default", "role": "body", "content": [
                ["text": "See "], ["text": "the bill", "action": link], ["text": " or "], ["text": "help", "action": help],
            ]],
            ["id": "table", "component": "LPTable_Default", "columns": [["align": "start"], ["align": "end"]],
             "header": [[["content": [["text": "Plan"]]], ["content": [["text": "Rules", "action": link]]]]],
             "rows": [[["content": [["text": "A"]]], ["content": [["text": "Terms", "action": link]]]]]],
            ["id": "other", "component": "LPCard_Default", "note": ["text": "Not a span", "action": link], "children": [String]()],
        ]
        let state = try StaticSurfaceDecoder.decodeState(artifact(components: components))
        let interactive = Dictionary(uniqueKeysWithValues: try StaticSurfaceDecoder.prepare(state, preserveInteractions: true).root.children.map { ($0.sourceId, $0) })
        let text = try XCTUnwrap(interactive["text"])
        XCTAssertEqual(Set(text.actions.keys), ["content/1", "content/3"])
        XCTAssertEqual(text.actions["content/1"]?.name, "openUrl")
        // Two links in one paragraph are two bindings with their own identity.
        XCTAssertEqual(text.actions["content/1"]?.payload["url"] as? String, "https://example.com/bill")
        XCTAssertEqual(text.actions["content/3"]?.payload["url"] as? String, "https://example.com/help")
        XCTAssertEqual(Set(try XCTUnwrap(interactive["table"]).actions.keys), ["header/0/1/content/0", "rows/0/1/content/0"])
        // An object with `text` and `action` outside an inline position is ordinary data.
        XCTAssertTrue(try XCTUnwrap(interactive["other"]).actions.isEmpty)

        // A read-only snapshot binds nothing but keeps each link as written, for its style,
        // and reports no unexecuted function for it.
        let snapshot = try StaticSurfaceDecoder.prepare(state)
        let shown = try XCTUnwrap(snapshot.root.children.first { $0.sourceId == "text" })
        XCTAssertTrue(shown.actions.isEmpty)
        let span = try XCTUnwrap((shown.props["content"] as? [Any])?[1] as? [String: Any])
        XCTAssertEqual(((span["action"] as? [String: Any])?["functionCall"] as? [String: Any])?["call"] as? String, "openUrl")
        XCTAssertEqual(snapshot.diagnostics.filter { $0.code == "unsupported_function" }.map(\.componentId), ["other"])
    }
    func testBoundControlValuesKeepTheirTypesAndFormActionsAreRemoved() throws {
        let components: [[String: Any]] = [
            ["id": "root", "component": "lp.stack", "children": ["check", "slider", "choices", "form"]],
            ["id": "check", "component": "lp.checkbox", "valuePath": "/data/check"],
            ["id": "slider", "component": "lp.slider", "valuePath": "/data/amount"],
            ["id": "choices", "component": "lp.choice-group", "valuePath": "/data/choices"],
            ["id": "form", "component": "lp.form", "submitAction": ["name": "save"]],
        ]
        let model: [String: Any] = ["data": ["check": true, "amount": 2.5, "choices": ["a", "b"]]]
        let children = Dictionary(uniqueKeysWithValues: try StaticSurfaceDecoder.decode(artifact(components: components, model: model)).root.children.map { ($0.id, $0) })
        XCTAssertEqual(children["check"]?.props["value"] as? Bool, true)
        XCTAssertEqual(children["slider"]?.props["value"] as? Double, 2.5)
        XCTAssertEqual(children["choices"]?.props["value"] as? [String], ["a", "b"])
        XCTAssertNil(children["form"]?.props["submitAction"])
    }
    func testRepeatUsesRelativePointersAndStripsActions() throws {
        let components: [[String: Any]] = [
            ["id": "root", "component": "lp.stack", "children": ["componentId": "row", "path": "/items"]],
            ["id": "row", "component": "lp.text", "text": ["path": "title"], "action": ["call": "purchase"]],
        ]
        let surface = try StaticSurfaceDecoder.decode(artifact(components: components, model: ["items": [["title": "甲"], ["title": "乙"]]]))
        XCTAssertEqual(surface.root.children.map { $0.props["text"] as? String }, ["甲", "乙"])
        XCTAssertNotEqual(surface.root.children[0].id, surface.root.children[1].id)
        XCTAssertNil(surface.root.children[0].props["action"])
    }
    func testCyclesRejectedAndMissingReferencesRemainVisible() throws {
        XCTAssertThrowsError(try StaticSurfaceDecoder.decode(artifact(components: [["id": "root", "component": "lp.stack", "children": ["root"]]])))
        let surface = try StaticSurfaceDecoder.decode(artifact(components: [["id": "root", "component": "lp.stack", "children": ["missing"]]]))
        XCTAssertEqual(surface.diagnostics.first?.code, "missing_component")
        XCTAssertEqual(surface.root.children.first?.component, "missing")
    }
    func testRejectsNegativeHugeAndMalformedUpdatePointersBeforeFold() throws {
        for path in ["/items/-1", "/items/999999999", "/items/2/~9", "items/0"] {
            let update: [String: Any] = ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": path, "value": "bad"]]
            XCTAssertThrowsError(try StaticSurfaceDecoder.decode(artifact(components: textRoot, model: ["items": []], updates: [update])), path)
        }
        let update: [String: Any] = ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": "/2026", "value": "valid object key"]]
        XCTAssertNoThrow(try StaticSurfaceDecoder.decode(artifact(components: textRoot, updates: [update])))
    }
    func testRejectsBadBindingEscapeAndDeepJSON() throws {
        XCTAssertThrowsError(try StaticSurfaceDecoder.decode(artifact(components: [["id": "root", "component": "lp.text", "text": ["path": "/~9"]]])))
        let nested = String(repeating: "[", count: 60) + "0" + String(repeating: "]", count: 60)
        XCTAssertThrowsError(try StaticSurfaceDecoder.decode(Data(nested.utf8)))
    }
    func testFunctionsAreNeverExecuted() throws {
        let surface = try StaticSurfaceDecoder.decode(artifact(components: [["id": "root", "component": "lp.text", "text": ["call": "format"]]]))
        XCTAssertTrue(surface.root.props["text"] is NSNull)
        XCTAssertEqual(surface.diagnostics.first?.code, "unsupported_function")
    }
    private func refusal(_ body: () throws -> Any) -> String? {
        do { _ = try body(); return nil } catch { return (error as? StaticSurfaceError)?.message }
    }
    func testRepeatedAbsoluteRowsAndSharedComponentsRemainValid() throws {
        let repeated: [[String: Any]] = [
            ["id": "root", "component": "lp.stack", "children": ["componentId": "row", "path": "/items"]],
            ["id": "row", "component": "lp.stack", "children": ["componentId": "leaf", "path": "/items"]],
            ["id": "leaf", "component": "lp.text", "text": ["path": "title"]],
        ]
        let rows = try StaticSurfaceDecoder.decode(artifact(components: repeated, model: ["items": [["title": "First"], ["title": "Second"]]])).root.children
        XCTAssertEqual(rows.count, 2)
        for row in rows { XCTAssertEqual(row.children.map { $0.props["text"] as? String }, ["First", "Second"]) }
        // A valid DAG may reuse a component in different branches, as Web does.
        let shared = try StaticSurfaceDecoder.decode(artifact(components: [
            ["id": "root", "component": "lp.stack", "children": ["first", "second"]],
            ["id": "first", "component": "lp.stack", "children": ["shared"]],
            ["id": "second", "component": "lp.stack", "children": ["shared"]],
            ["id": "shared", "component": "lp.text", "text": "Shared notice"],
        ]))
        XCTAssertEqual(shared.root.children.map { $0.children.first?.props["text"] as? String }, ["Shared notice", "Shared notice"])
        XCTAssertTrue(shared.diagnostics.isEmpty)
        let missing = try StaticSurfaceDecoder.decode(artifact(components: [["id": "root", "component": "lp.stack", "children": ["gone", "gone"]]]))
        XCTAssertEqual(missing.root.children.map(\.component), ["missing", "missing"])
        XCTAssertEqual(missing.diagnostics.map(\.code), ["missing_component", "missing_component"])
    }
    func testSharedGraphsAndAbsoluteRepeatsStopBeforeExcessiveExpansion() throws {
        func graph(_ levels: Int) throws -> Data {
            try artifact(components: (0..<levels).map { index in
                if index == levels - 1 {
                    return ["id": "c\(index)", "component": "lp.text", "text": "Leaf"]
                }
                return ["id": index == 0 ? "root" : "c\(index)", "component": "lp.stack",
                        "children": ["c\(index + 1)", "c\(index + 1)"]]
            })
        }
        func count(_ node: StaticNode) -> Int { 1 + node.children.map(count).reduce(0, +) }
        XCTAssertEqual(count(try StaticSurfaceDecoder.decode(graph(12)).root), 4_095)
        for _ in 0..<2 {
            XCTAssertTrue(refusal { try StaticSurfaceDecoder.decode(graph(16)) }?
                .hasPrefix("Resolved values exceed input-sized budget at c") == true)
        }
        // Missing-reference fallback nodes consume the same resource budget.
        for includeLeaf in [true, false] {
            var components: [[String: Any]] = [
                ["id": "root", "component": "lp.stack", "children": ["componentId": "row", "path": "/items"]],
                ["id": "row", "component": "lp.stack", "children": ["componentId": "leaf", "path": "/items"]],
            ]
            if includeLeaf { components.append(["id": "leaf", "component": "lp.text", "text": "Leaf"]) }
            let source = try artifact(components: components, model: ["items": Array(repeating: NSNull(), count: 160)])
            XCTAssertEqual(refusal { try StaticSurfaceDecoder.decode(source) },
                           includeLeaf ? "Resolved values exceed input-sized budget at leaf" : "Resolved text exceeds input-sized budget at leaf")
        }
    }
    func testResolvedPropertiesStopAmplificationAndKeepNormalReuse() throws {
        func repeated(_ leaf: [String: Any], _ count: Int, _ model: [String: Any]) throws -> Data {
            try artifact(components: [
                ["id": "root", "component": "lp.stack", "children": Array(repeating: "leaf", count: count)], leaf,
            ], model: model)
        }
        let big = String(repeating: "😀", count: 8_000) // 16,000 UTF-16 units on both platforms.
        let model: [String: Any] = ["data": ["big": big, "numbers": Array(0..<1_000)]]
        let literal: [String: Any] = ["id": "leaf", "component": "lp.text", "text": big]
        let binding: [String: Any] = ["id": "leaf", "component": "lp.text", "text": ["path": "/data/big"]]
        for leaf in [literal, binding] {
            XCTAssertEqual(refusal { try StaticSurfaceDecoder.decode(repeated(leaf, 32, model)) },
                           "Resolved text exceeds input-sized budget at leaf")
            XCTAssertEqual(try StaticSurfaceDecoder.decode(repeated(leaf, 16, model)).root.children.count, 16)
        }
        let numeric: [String: Any] = ["id": "leaf", "component": "lp.text", "numbers": ["path": "/data/numbers"]]
        XCTAssertEqual(refusal { try StaticSurfaceDecoder.decode(repeated(numeric, 128, model)) },
                       "Resolved values exceed input-sized budget at leaf")
        let input: [String: Any] = ["id": "leaf", "component": "lp.input-field", "valuePath": "/data/big"]
        XCTAssertEqual(refusal { try WidgetSurfaceDecoder.decode(repeated(input, 32, model)) },
                       "Resolved text exceeds input-sized budget at leaf")
        let action: [String: Any] = ["id": "leaf", "component": "lp.button", "action": [
            "event": ["name": "save", "context": ["value": ["path": "/data/big"]]],
        ]]
        XCTAssertEqual(try StaticSurfaceDecoder.decode(repeated(action, 32, model)).root.children.count, 32)
        XCTAssertEqual(refusal { try WidgetSurfaceDecoder.decode(repeated(action, 32, model)) },
                       "Resolved text exceeds input-sized budget at leaf")
        let long = String(repeating: "x", count: 300_000)
        let reused = try StaticSurfaceDecoder.decode(repeated(binding, 2, ["data": ["big": long]]))
        XCTAssertEqual(reused.root.children.map { $0.props["text"] as? String }, [long, long])

        // Light missing-reference nodes can still reach the separate node budget first.
        let nodeOnly = try artifact(components: [
            ["id": "root", "component": "lp.stack", "children": ["componentId": "row", "path": "/items"]],
            ["id": "row", "component": "lp.stack", "children": ["componentId": "leaf", "path": "/items"]],
        ], model: ["items": Array(repeating: NSNull(), count: 220), "padding": Array(repeating: NSNull(), count: 10_000), "notice": String(repeating: "x", count: 300_000)])
        XCTAssertEqual(refusal { try StaticSurfaceDecoder.decode(nodeOnly) },
                       "Component expansion exceeds input-sized budget at leaf")
    }
    func testExplicitReportBeyondTwentyThousandNodesDecodes() throws {
        let ids = (1...20_001).map { "p\($0)" }
        var components: [[String: Any]] = [["id": "root", "component": "lp.stack", "children": ids]]
        components += ids.map { ["id": $0, "component": "lp.text", "text": "Report paragraph"] }
        let surface = try StaticSurfaceDecoder.decode(artifact(components: components))
        XCTAssertEqual(surface.root.children.count, 20_001)
        XCTAssertEqual(surface.root.children.last?.id, "p20001")
        XCTAssertTrue(surface.diagnostics.isEmpty)
    }
    func testLongReportAndRelativeNestedListsDecode() throws {
        // Past every limit the decoder once had: 512 component definitions, 512 items in one
        // array, 2,048 drawn nodes, 16,384 characters in one text, 32,768 resolved values,
        // 262,144 resolved characters, 2 MiB in all, and writes at item 512 or later.
        let paragraph = String(repeating: "A long report paragraph that runs on. ", count: 21)
        let longText = String(repeating: "x", count: 20_000)
        let ids = (1...3_000).map { "p\($0)" }
        var components: [[String: Any]] = [
            ["id": "root", "component": "lp.stack", "children": ["long"] + ids + ["list"]],
            ["id": "long", "component": "lp.text", "text": longText],
            ["id": "list", "component": "lp.stack", "children": ["componentId": "row", "path": "/data/rows"]],
            // A repeat inside a repeat that reads its own row is drawn once per cell.
            ["id": "row", "component": "lp.stack", "children": ["componentId": "cell", "path": "cells"]],
            ["id": "cell", "component": "lp.text", "text": ["path": "label"]],
        ]
        components += ids.map { ["id": $0, "component": "lp.text", "text": paragraph] }
        let rows: [[String: Any]] = (0..<1_000).map { index in ["cells": ["a", "b"].map { ["label": "\($0)\(index)"] }] }
        let writes: [[String: Any]] = [
            ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": "/data/rows/1000", "value": ["cells": [["label": "added"]]]]],
            ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": "/data/rows/700/cells/0/label", "value": "edited"]],
        ]
        let source = try artifact(components: components, model: ["data": ["rows": rows]], updates: writes)
        XCTAssertGreaterThan(source.count, 2 * 1024 * 1024)

        let surface = try StaticSurfaceDecoder.decode(source)
        func count(_ node: StaticNode) -> Int { 1 + node.children.map(count).reduce(0, +) }
        XCTAssertEqual(count(surface.root), 1 + 1 + 3_000 + 1 + 1_001 + 2_001)
        XCTAssertEqual(surface.root.children.first?.props["text"] as? String, longText)
        XCTAssertEqual(surface.root.children[3_000].props["text"] as? String, paragraph)
        let list = try XCTUnwrap(surface.root.children.last).children
        XCTAssertEqual(list.count, 1_001)
        XCTAssertEqual(list[700].children[0].props["text"] as? String, "edited")
        XCTAssertEqual(list[1_000].children.map { $0.props["text"] as? String }, ["added"])
        XCTAssertTrue(surface.diagnostics.isEmpty, "\(surface.diagnostics)")
    }
    func testAnArrayWriteReplacesOrAppendsButNeverLeavesAGap() throws {
        func write(_ items: Any, _ path: String) throws -> A2uiSurfaceState {
            let update: [String: Any] = ["version": "v1.0", "updateDataModel": ["surfaceId": "test", "path": path, "value": "new"]]
            return try StaticSurfaceDecoder.decodeState(artifact(components: textRoot, model: ["items": items], updates: [update]))
        }
        // A write past the end would make the pointer writer fill the gap with nulls.
        for items: Any in [[Any](), NSNull()] {
            XCTAssertEqual(refusal { try write(items, "/items/2026") }, "Array write would leave a gap at /items/2026")
        }
        XCTAssertEqual(refusal { try write(["a"], "/items/2") }, "Array write would leave a gap at /items/2")
        XCTAssertEqual(refusal { try write(["a"], "/items/-1") }, "Array write needs an item number at /items/-1")
        XCTAssertEqual(A2uiPointer.read(root: try write(["a"], "/items/1").dataModel, pointer: "/items") as? [String], ["a", "new"])
        XCTAssertEqual(A2uiPointer.read(root: try write(NSNull(), "/items/0").dataModel, pointer: "/items") as? [String], ["new"])
    }
    func testLegacyCloudBundleEnvelopeIsRejected() throws {
        let localData = try artifact(components: textRoot)
        let local = try XCTUnwrap(JSONSerialization.jsonObject(with: localData) as? [String: Any])
        var cloud = local
        cloud["catalog_id"] = "catalog"
        cloud["release_manifest"] = [
            "schema_version": "littlepress.release-manifest.v1",
            "surface": ["id": "test"],
            "validation": ["status": "passed"],
        ]
        XCTAssertThrowsError(try StaticSurfaceDecoder.decode(JSONSerialization.data(withJSONObject: ["a2ui": cloud])))
    }
}
