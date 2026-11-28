import XCTest
import LittlePressSurfaceSpec
@testable import LittlePressSwiftUI

@MainActor private final class TestActionHost: WidgetActionHandler {
    var accepts: (WidgetAction) throws -> Bool = { _ in true }
    var execution: (WidgetActionInvocation) async throws -> ActionOutcome = { _ in .unknown }
    var lookup: ((WidgetActionInvocation) async throws -> ActionOutcome)?
    func canHandle(_ action: WidgetAction) throws -> Bool { try accepts(action) }
    func execute(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome { try await execution(invocation) }
    func canQuery(_ invocation: WidgetActionInvocation) -> Bool { lookup != nil }
    func query(_ invocation: WidgetActionInvocation) async throws -> ActionOutcome { try await lookup?(invocation) ?? .unknown }
}

@MainActor final class WidgetActionSessionTests: XCTestCase {
    private var action: WidgetAction { WidgetAction(surfaceId: "surface", componentId: "button", name: "ticket.create", payload: [:]) }
    private func settled() async { for _ in 0..<20 { await Task.yield() } }

    func testRunningIsOnlyWhileTheActionIsUnderWayWhileBlockedAlsoCoversFinishedOutcomes() async {
        let session = WidgetActionSession(), host = TestActionHost()
        var finish: CheckedContinuation<Void, Never>?
        host.execution = { _ in
            await withCheckedContinuation { finish = $0 }
            return .failed(code: "declined", message: "Declined.", retryable: false)
        }
        session.dispatch("button", action: action, scope: "button", handler: host)
        await settled()
        XCTAssertTrue(session.running("button", action))
        finish?.resume()
        await settled()
        // Finished but not retryable: still blocked, no longer running, so no spinner.
        XCTAssertTrue(session.blocked("button", action))
        XCTAssertFalse(session.running("button", action))
    }

    func testLostResponseQueriesOriginalWithoutRedispatchAndRecoversAfterQueryError() async {
        let session = WidgetActionSession(), host = TestActionHost()
        var calls = 0, queries = 0
        host.accepts = { _ in calls += 1; return true }
        host.execution = { _ in throw NSError(domain: "response_lost", code: 1) }
        host.lookup = { _ in
            queries += 1
            if queries == 1 { throw NSError(domain: "offline", code: 1) }
            return .succeeded(message: "Saved")
        }
        session.dispatch("button", action: action, scope: "button", handler: host)
        session.dispatch("button", action: action, scope: "button", handler: host)
        XCTAssertEqual(calls, 1)
        await settled()
        let id = session.records.keys.first!
        XCTAssertEqual(session.records[id]?.outcome, .unknown)
        XCTAssertTrue(session.blocked("button", action))
        session.recover(id); session.recover(id)
        await settled()
        XCTAssertEqual(queries, 1)
        XCTAssertEqual(session.records[id]?.outcome, .unknown)
        session.recover(id); await settled()
        XCTAssertEqual(session.records[id]?.outcome, .succeeded(message: "Saved"))
        XCTAssertEqual(calls, 1)
    }

    func testMalformedOutcomeAndThrowingRoutingStayUnknown() async {
        let session = WidgetActionSession(), host = TestActionHost()
        host.execution = { _ in .succeeded(message: "") }
        session.dispatch("button", action: action, scope: "button", handler: host)
        await settled()
        XCTAssertEqual(session.records.values.first?.outcome, .unknown)
        let thrown = WidgetActionSession()
        host.accepts = { _ in throw NSError(domain: "routing_error", code: 1) }
        thrown.dispatch("button", action: action, scope: "button", handler: host)
        XCTAssertEqual(thrown.records.values.first?.outcome, .unknown)
    }

    func testLateCompletionCannotUpdateDisposedSession() async {
        let session = WidgetActionSession(), host = TestActionHost()
        var continuation: CheckedContinuation<ActionOutcome, Never>?
        host.execution = { _ in await withCheckedContinuation { continuation = $0 } }
        session.dispatch("button", action: action, scope: "button", handler: host)
        await settled()
        session.dispose(); session.activate()
        continuation?.resume(returning: .succeeded(message: "Old object"))
        await settled()
        XCTAssertTrue(session.records.isEmpty)
    }

    func testDeclineIsUnavailableAndDoesNotBlockIndependentControls() {
        let session = WidgetActionSession(), host = TestActionHost()
        var calls = 0
        host.accepts = { _ in calls += 1; return false }
        session.dispatch("button", action: action, scope: "button", handler: host)
        session.dispatch("button", action: action, scope: "button", handler: host)
        session.dispatch("row", action: action, scope: "row", handler: host)
        XCTAssertEqual(calls, 2)
        XCTAssertEqual(session.records.count, 2)
    }

    func testQueryKeepsOriginalInvocationAndHostAndRetryGetsNewIdentity() async {
        let session = WidgetActionSession(), host = TestActionHost(), replacement = TestActionHost()
        var original: WidgetActionInvocation?, queried: WidgetActionInvocation?
        host.execution = { original = $0; return .unknown }
        host.lookup = { queried = $0; return .succeeded(message: "Original") }
        replacement.execution = { _ in .cancelled }
        session.dispatch("button", action: action, scope: "button", handler: host)
        await settled()
        // Replacement input is blocked; it must not replace the original query target.
        session.dispatch("button", action: action, scope: "button", handler: replacement)
        let key = session.records.keys.first!
        session.recover(key); await settled()
        XCTAssertEqual(queried?.id, original?.id)
        XCTAssertEqual(queried?.action.name, action.name)
        session.dispatch("button", action: action, scope: "button", handler: replacement)
        await settled()
        XCTAssertNotEqual(session.records[key]?.invocation.id, original?.id)
    }

    func testNoQueryCapabilityByDefault() async {
        let session = WidgetActionSession(), host = TestActionHost()
        session.dispatch("button", action: action, scope: "button", handler: host)
        await settled()
        let key = session.records.keys.first!
        session.recover(key); await settled()
        XCTAssertFalse(session.records[key]!.queryable)
        XCTAssertFalse(session.records[key]!.querying)
    }

    func testCanonicalOutcomesRejectExtraFieldsAndUseUnicodeScalars() throws {
        let decoder = JSONDecoder()
        XCTAssertThrowsError(try decoder.decode(ActionOutcome.self, from: Data(#"{"status":"unknown","message":"x"}"#.utf8)))
        XCTAssertThrowsError(try decoder.decode(ActionOutcome.self, from: Data(#"{"status":"succeeded","message":""}"#.utf8)))
        XCTAssertEqual(ActionOutcome.succeeded(message: String(repeating: "😀", count: 1000)).validated(), .succeeded(message: String(repeating: "😀", count: 1000)))
        XCTAssertEqual(ActionOutcome.succeeded(message: String(repeating: "😀", count: 1001)).validated(), .unknown)
        for value in [ActionOutcome.cancelled, .unknown, .succeeded(message: "保存完成"), .failed(code: "denied", message: "Unavailable", retryable: false)] {
            XCTAssertEqual(try decoder.decode(ActionOutcome.self, from: JSONEncoder().encode(value)), value)
        }
    }
}
