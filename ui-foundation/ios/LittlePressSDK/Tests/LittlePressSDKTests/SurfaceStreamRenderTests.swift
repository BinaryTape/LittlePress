#if canImport(UIKit)
import XCTest
import SwiftUI
import UIKit
import LittlePressContracts
@testable import LittlePressSwiftUI

/// `LittlePressWidgetSurface(stream:)` in a window: nothing before the first snapshot, then each
/// applied update redraws in place, and a refused one leaves the drawn answer as it was.
@available(iOS 18.0, *)
@MainActor final class SurfaceStreamRenderTests: XCTestCase {
    // SwiftUI builds its accessibility tree only while an assistive technology is on.
    override func setUp() { super.setUp(); TestAccessibility.automation(true) }
    override func tearDown() { TestAccessibility.automation(false); super.tearDown() }

    func testTheViewDrawsEachAppliedRevision() async throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "answer-streaming.json", withExtension: nil, subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let create = try XCTUnwrap(fixture["create"] as? [String: Any])
        let steps = try XCTUnwrap(fixture["steps"] as? [[String: Any]]).map { try XCTUnwrap($0["message"] as? [String: Any]) }
        let stream = LittlePressSurfaceStream()
        let hostLabel = "Test host"
        let controller = UIHostingController(rootView: VStack(spacing: 0) {
            Text(hostLabel)
            LittlePressWidgetSurface(stream: stream).frame(width: 390).frame(maxHeight: .infinity, alignment: .top)
        })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = controller
        window.isHidden = false
        defer { window.isHidden = true }
        func labels() -> [String] {
            controller.view.layoutIfNeeded()
            return TestAccessibility.elements(controller.view).compactMap(\.accessibilityLabel)
        }
        @discardableResult
        func expectRendered(_ expected: String, replacing previous: String? = nil,
                            file: StaticString = #filePath, line: UInt = #line) async throws -> [String] {
            func matches(_ observed: [String]) -> Bool {
                observed.contains(expected) && !observed.contains { $0 == previous }
            }
            let deadline = ContinuousClock.now + .seconds(3)
            var observed = labels()
            // Applying a revision publishes state before SwiftUI redraws and exposes its labels.
            while !matches(observed) && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(20))
                observed = labels()
            }
            XCTAssertTrue(matches(observed), "Expected \(expected), saw \(observed)", file: file, line: line)
            return observed
        }
        let firstRevisionLabel = "按你给的条件"
        let beforeSnapshot = try await expectRendered(hostLabel)
        XCTAssertFalse(beforeSnapshot.contains { $0.contains(firstRevisionLabel) }, "nothing before the first snapshot")
        XCTAssertEqual(stream.snapshot(try artifact([create, steps[0]], 1)), .applied(revision: 1))
        try await expectRendered(firstRevisionLabel)
        let secondRevisionLabel = "按你给的条件，贷款 ¥800"
        XCTAssertEqual(stream.update(try update(1, 2, steps[1])), .applied(revision: 2))
        try await expectRendered(secondRevisionLabel, replacing: firstRevisionLabel)
        // A missing revision is refused; the answer drawn stays.
        XCTAssertEqual(stream.update(try update(5, 6, steps[5])), .needsSnapshot(reason: .baseMismatch))
        XCTAssertEqual(stream.revision, 2)
        let observed = labels()
        XCTAssertTrue(observed.contains(secondRevisionLabel), "\(observed)")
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
