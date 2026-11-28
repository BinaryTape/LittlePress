import XCTest
import SwiftUI
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The shared streaming steps from `ui-foundation/surface/contracts/fixtures/renderer/answer-streaming.json`,
/// copied into this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`: after `create`
/// and each step, the answer state, which blocks are still streaming and what they draw. Every
/// bundle keeps one surface identity until the answer is done. Compose
/// (`AnswerStreamingConformanceTest.kt`) asserts the same steps.
final class AnswerStreamingConformanceTests: XCTestCase {
    func testEachStepDrawsWhatTheFixtureExpects() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-streaming.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        var messages = [try XCTUnwrap(fixture["create"] as? [String: Any])]
        var identity: WidgetIdentity?
        var keys: Set<String> = []
        for (index, step) in try XCTUnwrap(fixture["steps"] as? [[String: Any]]).enumerated() {
            messages.append(try XCTUnwrap(step["message"] as? [String: Any]))
            let bundle = try artifact(messages)
            let widget = try WidgetSurfaceDecoder.decode(Data(bundle.utf8))
            identity = widgetSurfaceIdentity(previous: identity, bundleJson: bundle, next: widget)
            keys.insert(identity!.key)
            let root = widget.surface.root
            let expect = try XCTUnwrap(step["expect"] as? [String: Any])
            let label = "step \(index)"
            XCTAssertEqual(widget.answerState, expect["answerState"] as? String, "\(label) answerState")
            if let children = expect["rootChildren"] as? [String] { XCTAssertEqual(root.children.map(\.sourceId), children, label) }
            if let ids = expect["streaming"] as? [String] { XCTAssertEqual(streamingIds(root), Set(ids), "\(label) streaming") }
            for (id, text) in (expect["text"] as? [String: String]) ?? [:] {
                XCTAssertEqual(String(drawn(try XCTUnwrap(find(root, id), "\(label): no \(id)")).characters), text, "\(label) \(id)")
            }
            for (id, markers) in (expect["listMarkers"] as? [String: [String]]) ?? [:] {
                let list = try XCTUnwrap(find(root, id))
                let start = (list.props["start"] as? NSNumber)?.intValue ?? 1
                XCTAssertEqual(list.children.indices.map { answerListMarker(ordered: list.props["ordered"] as? Bool == true, number: start + $0, depth: 0) }, markers, "\(label) \(id)")
            }
            for (id, count) in (expect["tableRows"] as? [String: Int]) ?? [:] {
                XCTAssertEqual(answerTableRows(try XCTUnwrap(find(root, id)).props).filter { $0.section == "rows" }.count, count, "\(label) \(id) rows")
            }
            for (id, count) in (expect["codeTokens"] as? [String: Int]) ?? [:] {
                let code = try XCTUnwrap(find(root, id))
                let tokens = code.props["tokens"] as? [Any]
                XCTAssertEqual(tokens?.count ?? 0, count, "\(label) \(id) tokens")
                // With no tokens yet, the code is drawn as plain code.
                let source = try XCTUnwrap(code.props["code"] as? String)
                XCTAssertEqual(answerCodeRuns(code: source, tokens: tokens).map(\.text).joined(), source, "\(label) \(id)")
            }
        }
        XCTAssertEqual(keys.count, 1, "one answer keeps one surface identity from create to done")
        // Once it is done, the next bundle of the same surface is a new Widget again.
        let done = try artifact(messages)
        XCTAssertEqual(identity?.streaming, false)
        XCTAssertEqual(widgetSurfaceIdentity(previous: identity, bundleJson: done, next: try WidgetSurfaceDecoder.decode(Data(done.utf8))).key, done)
    }

    private func drawn(_ node: StaticNode) -> AttributedString {
        answerAttributedString(node.props["content"] as? [Any], size: 15, weight: .regular, codeBackground: .gray, linkColor: .red)
    }

    private func streamingIds(_ node: StaticNode) -> Set<String> {
        Set(node.answerStreaming ? [node.sourceId] : []).union(node.children.flatMap(streamingIds))
    }

    private func artifact(_ messages: [[String: Any]]) throws -> String {
        let create = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let data = try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(),
            "catalog": ["id": create["catalogId"] ?? NSNull()],
            "protocol": pin,
            "messages": messages,
        ] as [String: Any])
        return String(decoding: data, as: UTF8.self)
    }

    private func find(_ node: StaticNode, _ sourceId: String?) -> StaticNode? {
        if node.sourceId == sourceId { return node }
        for child in node.children { if let found = find(child, sourceId) { return found } }
        return nil
    }
}
