import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// While a whole answer streams, every new bundle of the same surface replaces it in place; the
/// compiler keeps `/runtimeState/answerState` at `"streaming"` until the answer's last update.
/// Afterwards, and for another surface, a bundle is a new Widget again, so no state leaks into it.
/// Compose (`WidgetSurfaceIdentityTest.kt`) asserts the same cases.
final class WidgetSurfaceIdentityTests: XCTestCase {
    private func bundle(_ surfaceId: String, answerStreaming: Bool?, _ blocks: (String, Bool)...) throws -> String {
        var components: [[String: Any]] = [["id": "root", "component": "LPStack_Default", "axis": "vertical", "children": blocks.map(\.0)]]
        for (id, streaming) in blocks {
            var block: [String: Any] = ["id": id, "component": "LPRichText_Default", "role": "body", "content": [["text": id]]]
            if streaming { block["streaming"] = true }
            components.append(block)
        }
        let model: [String: Any] = answerStreaming.map { ["runtimeState": ["answerState": $0 ? "streaming" : "done"]] } ?? [:]
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let messages: [[String: Any]] = [["version": "v1.0", "createSurface": ["surfaceId": surfaceId, "catalogId": "base", "components": components, "dataModel": model]]]
        let data = try JSONSerialization.data(withJSONObject: ["surface_id": surfaceId, "catalog": ["id": "base"], "protocol": pin, "messages": messages])
        return String(decoding: data, as: UTF8.self)
    }

    private func walk(_ bundles: [String]) throws -> [WidgetIdentity] {
        var previous: WidgetIdentity?
        return try bundles.map { source in
            let identity = widgetSurfaceIdentity(previous: previous, bundleJson: source, next: try WidgetSurfaceDecoder.decode(Data(source.utf8)))
            previous = identity
            return identity
        }
    }

    func testOneAnswerKeepsOneIdentityFromTheEmptyRootToTheLastToken() throws {
        let identities = try walk([
            bundle("answer", answerStreaming: true),                                   // empty root
            bundle("answer", answerStreaming: true, ("b1", true)),                     // first block
            bundle("answer", answerStreaming: true, ("b1", false)),                    // gap between blocks
            bundle("answer", answerStreaming: true, ("b1", false), ("b2", true)),
            bundle("answer", answerStreaming: true, ("b1", false), ("b2", false)),     // everything done, tokens still to come
            bundle("answer", answerStreaming: false, ("b1", false), ("b2", false)),    // the last message
        ])
        XCTAssertEqual(Set(identities.map(\.key)).count, 1, "one answer is one surface")
        XCTAssertEqual(identities.map(\.streaming), [true, true, true, true, true, false])
    }

    func testAWidgetThatIsNotAStreamedAnswerKeepsOneIdentityPerBundle() throws {
        let identities = try walk([bundle("widget", answerStreaming: nil, ("b1", true)), bundle("widget", answerStreaming: nil, ("b1", false))])
        // A block's own `streaming` never decides the surface: only the answer state does.
        XCTAssertNotEqual(identities[0].key, identities[1].key)
    }

    func testAFinishedSurfaceOrAnotherSurfaceStartsANewIdentity() throws {
        let finished = try walk([bundle("answer", answerStreaming: false, ("b1", false)), bundle("answer", answerStreaming: false, ("b1", false), ("b2", false))])
        // Once the answer is complete, a later bundle is a new Widget, as before.
        XCTAssertNotEqual(finished[0].key, finished[1].key)
        let switched = try walk([bundle("answer", answerStreaming: true, ("b1", true)), bundle("next", answerStreaming: true, ("b1", true))])
        // A different surface never inherits a streaming one's state.
        XCTAssertNotEqual(switched[0].key, switched[1].key)
    }
}
