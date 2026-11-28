import XCTest
import LittlePressSurfaceSpec

/// The shared action payload cases from `ui-foundation/surface/contracts/fixtures/renderer/`, copied
/// into this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web renderer
/// and Compose (`ActionPayloadConformanceTest.kt`) assert the same taps.
///
/// `StaticRenderContext.dispatchAction` copies the binding's `payload`, `metadata` and
/// `itemId` into `WidgetAction` unchanged; it needs UIKit, so this macOS test checks the
/// binding the decoder resolved.
final class ActionPayloadConformanceTests: XCTestCase {
    func testATappedActionCarriesOnlyThePartnersFieldsAndPassesItsSchema() throws {
        let fixture = try loadFixture()
        let bundle = try JSONSerialization.data(withJSONObject: try XCTUnwrap(fixture["bundle"]))
        let widget = try WidgetSurfaceDecoder.decode(bundle)
        var schemas: [String: [String: Any]] = [:]
        for action in try XCTUnwrap(fixture["actions"] as? [[String: Any]]) {
            schemas[try XCTUnwrap(action["name"] as? String)] = try XCTUnwrap(action["payload_schema"] as? [String: Any])
        }
        let taps = try XCTUnwrap(fixture["taps"] as? [[String: Any]])
        XCTAssertEqual(taps.count, 3)
        for tap in taps {
            let componentId = try XCTUnwrap(tap["componentId"] as? String)
            let itemId = tap["itemId"] as? String
            let node = try XCTUnwrap(find(widget.surface.root, componentId, itemId), "No \(componentId)")
            let action = try XCTUnwrap(node.actions[try XCTUnwrap(tap["actionKey"] as? String)], componentId)

            XCTAssertEqual(action.name, tap["action"] as? String, componentId)
            XCTAssertEqual(action.itemId, itemId, componentId)
            XCTAssertEqual(action.payload as NSDictionary, try XCTUnwrap(tap["payload"] as? NSDictionary), componentId)
            XCTAssertEqual(action.metadata as NSDictionary, try XCTUnwrap(tap["metadata"] as? NSDictionary), componentId)
            assertPasses(action.payload, try XCTUnwrap(schemas[action.name]), componentId)
        }
    }

    private func find(_ node: StaticNode, _ sourceId: String, _ itemId: String?) -> StaticNode? {
        if node.sourceId == sourceId, itemId == nil || node.id == "\(sourceId)@\(itemId!)" { return node }
        for child in node.children {
            if let found = find(child, sourceId, itemId) { return found }
        }
        return nil
    }

    /// The checks a closed payload_schema makes on a flat payload: no extra field, every
    /// required one, the declared type.
    private func assertPasses(_ payload: [String: Any], _ schema: [String: Any], _ label: String) {
        XCTAssertEqual(schema["additionalProperties"] as? Bool, false, label)
        let properties = schema["properties"] as? [String: [String: Any]] ?? [:]
        XCTAssertEqual(Set(payload.keys).subtracting(properties.keys), [], "\(label): fields outside the schema")
        for required in schema["required"] as? [String] ?? [] {
            XCTAssertNotNil(payload[required], "\(label): missing \(required)")
        }
        for (key, value) in payload {
            let type = properties[key]?["type"] as? String
            XCTAssertTrue(hasType(value, type), "\(label): \(key) is not \(type ?? "declared")")
        }
    }

    private func hasType(_ value: Any, _ type: String?) -> Bool {
        let number = value as? NSNumber
        let isBoolean = number.map { CFGetTypeID($0) == CFBooleanGetTypeID() } ?? false
        switch type {
        case "string": return value is String
        case "integer": return number.map { !isBoolean && !CFNumberIsFloatType($0) } ?? false
        case "boolean": return isBoolean
        default: return false
        }
    }

    private func loadFixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "action-payload.json", withExtension: nil, subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }
}
