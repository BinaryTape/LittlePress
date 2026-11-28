#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

/// `LittlePressWidgetSurface(stream:)` in a window: nothing before the first snapshot, then each
/// applied update redraws in place, and a refused one leaves the drawn answer as it was.
@available(iOS 18.0, *)
@MainActor final class SurfaceStreamRenderTests: XCTestCase {
    // SwiftUI builds its accessibility tree only while an assistive technology is on.
    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    func testTheViewDrawsEachAppliedRevision() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-streaming.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let create = try XCTUnwrap(fixture["create"] as? [String: Any])
        let steps = try XCTUnwrap(fixture["steps"] as? [[String: Any]]).map { try XCTUnwrap($0["message"] as? [String: Any]) }
        let stream = LittlePressSurfaceStream()
        let controller = UIHostingController(rootView: LittlePressWidgetSurface(stream: stream).frame(width: 390).frame(maxHeight: .infinity, alignment: .top))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = controller
        window.isHidden = false
        defer { window.isHidden = true }
        func labels() -> [String] {
            RunLoop.main.run(until: Date().addingTimeInterval(0.4))
            controller.view.layoutIfNeeded()
            return TestAccessibility.elements(controller.view).compactMap(\.accessibilityLabel)
        }
        XCTAssertFalse(labels().contains { $0.contains("按你给的条件") }, "nothing before the first snapshot")
        XCTAssertEqual(stream.snapshot(try artifact([create, steps[0]], 1)), .applied(revision: 1))
        XCTAssertTrue(labels().contains("按你给的条件"), "\(labels())")
        XCTAssertEqual(stream.update(try update(1, 2, steps[1])), .applied(revision: 2))
        XCTAssertTrue(labels().contains("按你给的条件，贷款 ¥800"), "\(labels())")
        // A missing revision is refused; the answer drawn stays.
        XCTAssertEqual(stream.update(try update(5, 6, steps[5])), .needsSnapshot(reason: .baseMismatch))
        XCTAssertTrue(labels().contains("按你给的条件，贷款 ¥800"), "\(labels())")
    }

    private func update(_ base: Int64, _ revision: Int64, _ message: [String: Any]) throws -> String {
        let object: [String: Any] = ["contract_version": "1.0", "surface_id": "surface.answer-streaming", "base_revision": base, "revision": revision, "messages": [message]]
        return String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }

    private func artifact(_ messages: [[String: Any]], _ revision: Int64) throws -> String {
        let created = try XCTUnwrap(messages.first?["createSurface"] as? [String: Any])
        let pin: [String: Any] = ["version": "v1.0", "schema": "agent_to_renderer", "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json"]
        let object: [String: Any] = ["surface_id": created["surfaceId"] ?? NSNull(), "revision": revision, "catalog": ["id": created["catalogId"] ?? NSNull()], "protocol": pin, "messages": messages]
        return String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }
}
#endif
