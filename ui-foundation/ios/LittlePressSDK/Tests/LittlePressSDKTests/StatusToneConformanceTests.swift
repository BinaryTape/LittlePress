import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// The shared chip and icon tone table from `ui-foundation/surface/contracts/fixtures/renderer/`,
/// copied into this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web
/// renderer and Compose (`StatusToneConformanceTest.kt`) assert the same cases.
final class StatusToneConformanceTests: XCTestCase {
    func testSharedStatusToneCasesHoldOnSwiftUI() throws {
        let cases = try XCTUnwrap(fixture()["cases"] as? [[String: Any]])
        XCTAssertEqual(Set(cases.map { $0["component"] as? String }), ["lp.chip", "lp.icon"])
        for entry in cases {
            let id = entry["id"] as? String ?? "?"
            // `tone` is the value a binding resolved to: a string, a number, or null for a missing field.
            switch entry["component"] as? String {
            case "lp.chip":
                let tone = staticChipTone(entry["tone"])
                XCTAssertEqual(tone, entry["drawnTone"] as? String, id)
                XCTAssertEqual(staticChipIcon(tone: tone, leadingIcon: entry["leadingIcon"] as? String), entry["drawnIcon"] as? String, id)
            case "lp.icon":
                XCTAssertEqual(StaticIconTone(entry["tone"]).rawValue, entry["drawnTone"] as? String, id)
            default:
                XCTFail("\(id): unexpected component")
            }
        }
    }

    func testABoundToneFollowsADataRefresh() throws {
        let refresh = try XCTUnwrap(fixture()["refresh"] as? [String: Any])
        let messages = try XCTUnwrap(refresh["messages"] as? [[String: Any]])
        let update = try XCTUnwrap(refresh["update"] as? [String: Any])
        let before = try drawn(messages, refresh)
        XCTAssertEqual(before, try XCTUnwrap(refresh["before"] as? NSDictionary))
        let after = try drawn(messages + [update], refresh)
        XCTAssertEqual(after, try XCTUnwrap(refresh["after"] as? NSDictionary))
    }

    func testSharedScalarTextAndRefreshUseTheRealTextConsumer() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "scalar-text.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        for entry in cases {
            XCTAssertEqual(staticDisplayText(entry["value"]), entry["drawnText"] as? String, entry["id"] as? String ?? "?")
        }
        let messages = try XCTUnwrap(fixture["messages"] as? [[String: Any]])
        let update = try XCTUnwrap(fixture["update"] as? [String: Any])
        for (frames, key) in [(messages, "before"), (messages + [update], "after")] {
            let root = try StaticSurfaceDecoder.decode(artifact(frames)).root
            let expected = try XCTUnwrap(fixture[key] as? [String: String])
            for (id, value) in expected {
                let node = try XCTUnwrap(find(root, id))
                XCTAssertEqual(staticDisplayText(node.props["text"]), value, id)
            }
        }
    }

    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "status-tone.json", withExtension: nil, subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    /// What the chip and the icon draw once the decoder has resolved their bindings.
    private func drawn(_ messages: [[String: Any]], _ refresh: [String: Any]) throws -> NSDictionary {
        let root = try StaticSurfaceDecoder.decode(artifact(messages)).root
        let chip = try XCTUnwrap(find(root, refresh["chipId"] as? String), "No chip")
        let icon = try XCTUnwrap(find(root, refresh["iconId"] as? String), "No icon")
        let chipTone = staticChipTone(chip.props["tone"])
        return [
            "chipLabel": chip.props["label"] ?? NSNull(),
            "chipTone": chipTone,
            "chipIcon": staticChipIcon(tone: chipTone, leadingIcon: chip.props["leadingIcon"] as? String) ?? NSNull(),
            "iconTone": StaticIconTone(icon.props["tone"]).rawValue,
        ]
    }

    /// The fixture holds bare A2UI messages, and the decoder reads messages only from a Cloud
    /// bundle or a correlated local artifact. This wraps them in the local one: the A2UI pin plus
    /// the surface and catalog ids of their `createSurface`.
    private func artifact(_ messages: [[String: Any]]) throws -> Data {
        let create = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        return try JSONSerialization.data(withJSONObject: [
            "surface_id": create["surfaceId"] ?? NSNull(),
            "catalog": ["id": create["catalogId"] ?? NSNull()],
            "protocol": pin,
            "messages": messages,
        ] as [String: Any])
    }

    private func find(_ node: StaticNode, _ sourceId: String?) -> StaticNode? {
        if node.sourceId == sourceId { return node }
        for child in node.children { if let found = find(child, sourceId) { return found } }
        return nil
    }
}
