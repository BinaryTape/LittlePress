import Foundation
@testable import LittlePressAegis
import XCTest

final class AegisSafetyTests: XCTestCase {
    func testManualPauseSurvivesOwningSceneUpdatesUntilExplicitResume() {
        var activity = AegisActivityState()
        activity.sceneActive = true
        XCTAssertTrue(activity.shouldRun)
        activity.manualPaused = true
        XCTAssertFalse(activity.shouldRun)
        activity.sceneActive = false
        activity.sceneActive = true
        XCTAssertFalse(activity.shouldRun, "scene activation overrode Host pause")
        activity.manualPaused = false
        XCTAssertTrue(activity.shouldRun)
        activity.sceneActive = false
        XCTAssertFalse(activity.shouldRun, "Host resume overrode scene suspension")
    }

    func testOutputQueueStartsFIFOAndRejectsStaleBeforeHostCall() {
        var queue = AegisOutputQueue()
        queue.enqueue("A", revision: 3)
        queue.enqueue("B", revision: 3)
        guard case .start("A") = queue.takeNext(currentRevision: 3) else {
            return XCTFail("first proposal did not start first")
        }
        XCTAssertNil(queue.takeNext(currentRevision: 3), "second proposal started while first is pending")
        queue.finish("A")
        guard case .stale("B") = queue.takeNext(currentRevision: 4) else {
            return XCTFail("old revision reached Host after first commit")
        }
        queue.finish("B")
        queue.enqueue("C", revision: 4)
        guard case .start("C") = queue.takeNext(currentRevision: 4) else {
            return XCTFail("queue failed to release after stale proposal")
        }
        queue.clear()
        queue.enqueue("new-attempt", revision: 5)
        guard case .start("new-attempt") = queue.takeNext(currentRevision: 5) else {
            return XCTFail("retry waited for retired proposal")
        }
    }

    func testOutputQueueReleasesAfterTimedOutFirstProposalAndRetry() {
        var queue = AegisOutputQueue()
        queue.enqueue("stalled", revision: 8)
        queue.enqueue("following", revision: 8)
        guard case .start("stalled") = queue.takeNext(currentRevision: 8) else {
            return XCTFail("stalled proposal did not start")
        }
        XCTAssertNil(queue.takeNext(currentRevision: 8))
        queue.finish("stalled") // The controller's 29-second timer settles this request.
        guard case .start("following") = queue.takeNext(currentRevision: 8) else {
            return XCTFail("timed-out proposal kept the queue blocked")
        }
        queue.clear() // Retry retires the old execution epoch.
        queue.enqueue("retry", revision: 9)
        guard case .start("retry") = queue.takeNext(currentRevision: 9) else {
            return XCTFail("new attempt waited for an uncooperative old handler")
        }
        queue.finish("following") // A late old completion cannot release the new lane.
        queue.enqueue("after-retry", revision: 9)
        XCTAssertNil(queue.takeNext(currentRevision: 9))
        queue.finish("retry")
        guard case .start("after-retry") = queue.takeNext(currentRevision: 9) else {
            return XCTFail("late old completion corrupted the new lane")
        }
    }

    func testActionDeadlineIncludesAuthorizationTime() {
        let start: UInt64 = 1_000_000_000
        let deadline = AegisActionDeadline(timeoutMs: 60_000, nowNanoseconds: start)
        XCTAssertEqual(deadline.remainingNanoseconds(nowNanoseconds: start + 45_000_000_000), 15_000_000_000)
        XCTAssertFalse(deadline.isExpired(nowNanoseconds: start + 59_999_999_999))
        XCTAssertTrue(deadline.isExpired(nowNanoseconds: start + 60_000_000_000))
        XCTAssertEqual(deadline.remainingNanoseconds(nowNanoseconds: start + 61_000_000_000), 0)
    }

    func testDeadlinePausesForTheConfirmationWithoutRefilling() {
        let start: UInt64 = 1_000_000_000
        var deadline = AegisActionDeadline(timeoutMs: 60_000, nowNanoseconds: start)
        // 10 s of Host work, then 20 s with the confirmation shown.
        deadline.postpone(byNanoseconds: 20_000_000_000)
        XCTAssertEqual(deadline.remainingNanoseconds(nowNanoseconds: start + 30_000_000_000), 50_000_000_000)
        XCTAssertTrue(deadline.isExpired(nowNanoseconds: start + 80_000_000_000))
        deadline.postpone(byNanoseconds: .max)
        XCTAssertFalse(deadline.isExpired(nowNanoseconds: .max - 1), "an overflow saturates instead of wrapping")
    }

    func testConfirmationAccountsForEveryArgumentOnceAndNothingInvented() {
        typealias C = AegisConfirmation
        let device = C.Field(arg: "deviceId", label: "Device", value: "Front door")
        func check(_ confirmation: C, _ keys: [String] = ["deviceId"]) -> AegisConfirmationCheck.Result {
            AegisConfirmationCheck.check(confirmation, keys: keys)
        }
        XCTAssertEqual(check(C(title: "Unlock", fields: [device])), .shown(AegisShownConfirmation(
            title: "Unlock", fields: [.init(label: "Device", text: "Front door")], programText: [])))
        // One argument may back several Host values, as long as it is not also listed as not shown.
        guard case .shown = check(C(title: "Order", fields: [device, .init(arg: "deviceId", label: "Price", value: "$3")]))
        else { return XCTFail("one argument could not back two Host values") }
        guard case .shown = check(C(title: "Send", fields: [device],
                                    programText: [.init(arg: "body", label: "Message", text: "<b>Hi</b>")],
                                    notShown: [.init(arg: "requestId", reason: "Internal retry key")]),
                                  ["deviceId", "body", "requestId"])
        else { return XCTFail("a complete description was refused") }
        let incomplete: [(C, [String])] = [
            (C(title: "Unlock", fields: []), ["deviceId"]),
            (C(title: "Unlock", fields: [device, .init(arg: "ghost", label: "Ghost", value: "?")]), ["deviceId"]),
            (C(title: "Unlock", fields: [device], notShown: [.init(arg: "ghost", reason: "Invented")]), ["deviceId"]),
            (C(title: "Unlock", fields: [device], notShown: [.init(arg: "deviceId", reason: "Twice")]), ["deviceId"]),
            (C(title: " \n\u{3000}", fields: [device]), ["deviceId"]),
            (C(title: "Unlock", fields: [.init(arg: "deviceId", label: "\t", value: "Front door")]), ["deviceId"]),
            (C(title: "Send", fields: [], programText: [.init(arg: "body", label: "", text: "Hi")]), ["body"]),
            (C(title: "Send", fields: [], notShown: [.init(arg: "body", reason: " ")]), ["body"]),
        ]
        for (index, entry) in incomplete.enumerated() {
            XCTAssertEqual(check(entry.0, entry.1), .refused("confirmation_incomplete"), "case \(index)")
        }
        let limit = AegisConfirmationCheck.textLimit
        guard case .shown = check(C(title: "T", fields: [.init(arg: "deviceId", label: "L", value: String(repeating: "x", count: limit))]))
        else { return XCTFail("a value at the limit was refused") }
        XCTAssertEqual(check(C(title: "T", fields: [.init(arg: "deviceId", label: "L", value: String(repeating: "x", count: limit + 1))])),
                       .refused("confirmation_too_long"))
        // UTF-16 units, as on the Web: 1,001 emoji are 2,002 units.
        XCTAssertEqual(check(C(title: "T", fields: [], programText: [.init(arg: "deviceId", label: "L", text: String(repeating: "😀", count: 1_001))])),
                       .refused("confirmation_too_long"))
        // Title, labels, values and program text share 8,000 units; reasons do not count.
        let keys = (0..<4).map { "k\($0)" }
        let atTotal = C(title: "1234", fields: keys.map { .init(arg: $0, label: "L", value: String(repeating: "x", count: 1_998)) },
                        notShown: [.init(arg: "deviceId", reason: String(repeating: "r", count: 3_000))])
        guard case .shown = check(atTotal, keys + ["deviceId"]) else { return XCTFail("8,000 units were refused") }
        let overTotal = C(title: "12345", fields: atTotal.fields, notShown: atTotal.notShown)
        XCTAssertEqual(check(overTotal, keys + ["deviceId"]), .refused("confirmation_too_long"))
    }

    func testExactOriginAndCompleteURL() {
        let allowed: Set<String> = ["https://example.com", "https://example.com:8443"]
        XCTAssertEqual(AegisLinkPolicy.allowed("https://example.com/details?id=1", origins: allowed)?.absoluteString,
                       "https://example.com/details?id=1")
        XCTAssertNotNil(AegisLinkPolicy.allowed("https://example.com:8443/details", origins: allowed))
        for candidate in ["https://example.com.evil.test/details", "http://example.com/details",
                          "https://example.com:8444/details", "https://user@example.com/details",
                          "https://EXAMPLE.com/details", "https://example.com:443/details",
                          "https://example.com", "https://example.com/\n"] {
            XCTAssertNil(AegisLinkPolicy.allowed(candidate, origins: allowed), candidate)
        }
        XCTAssertNil(AegisLinkPolicy.allowed("https://example.com/details", origins: []))
    }

    func testRequestHistoryFailsClosedAt4096WithoutEviction() {
        var history = AegisRequestHistory()
        for index in 0..<AegisRequestHistory.limit {
            guard case .inserted = history.record("request-\(index)", kind: "set_output", active: true) else {
                return XCTFail("early full at \(index)")
            }
        }
        guard case .duplicate = history.record("request-0", kind: "invoke", active: true) else {
            return XCTFail("cross-kind executable replay was accepted")
        }
        guard case .full = history.record("request-over-limit", kind: "client_effect", active: true) else {
            return XCTFail("unbounded request history")
        }
        history.clear()
        guard case .inserted = history.record("request-over-limit", kind: "invoke", active: true) else {
            return XCTFail("retry did not reset history")
        }
    }

    func testMoreThan4096PaintedRevisionsDoNotExhaustExecutableHistory() {
        var history = AegisRequestHistory()
        guard case .control = history.record("shared-id", kind: "ready", active: false) else {
            return XCTFail("ready counted against executable history")
        }
        for revision in 0..<5_000 {
            guard case .control = history.record("frame-\(revision)", kind: "first_frame", active: true) else {
                return XCTFail("first_frame exhausted history at revision \(revision)")
            }
        }
        guard case .control = history.record("frame-0", kind: "first_frame", active: true) else {
            return XCTFail("repeat first_frame was not idempotent")
        }
        guard case .inserted = history.record("shared-id", kind: "set_output", active: true) else {
            return XCTFail("first executable request was denied")
        }
    }

    func testPausedNewRPCIsRejectedBeforeExecutionAndKeepsReplayRecord() {
        var history = AegisRequestHistory()
        guard case .paused = history.record("paused-output", kind: "set_output", active: false) else {
            return XCTFail("paused output was submitted")
        }
        guard case .duplicate = history.record("paused-output", kind: "invoke", active: true) else {
            return XCTFail("paused request ID was reused for an action")
        }
        guard case .paused = history.record("paused-effect", kind: "client_effect", active: false) else {
            return XCTFail("paused effect was submitted")
        }
        guard case .inserted = history.record("new-action", kind: "invoke", active: true) else {
            return XCTFail("new action could not run after resume")
        }
    }
}

#if os(iOS)
@MainActor
final class AegisEffectContextTests: XCTestCase {
    @available(iOS 18.0, *)
    func testAegisTextScaleFollowsDynamicTypeAndReachesTwoHundredPercent() {
        let normal = AegisTextScale.scale(for: .large)
        let enlarged = AegisTextScale.scale(for: .accessibility5)
        XCTAssertEqual(normal, 1, accuracy: 0.01)
        XCTAssertGreaterThanOrEqual(enlarged, 2)
    }

    func testActionRegistrationRejectsTimeoutOutsideOneToSixtySeconds() throws {
        for timeoutMs in [0, -1, 60_001, Int.max] {
            XCTAssertThrowsError(try AegisActionRegistration(consequence: .none, timeoutMs: timeoutMs,
                decode: { $0 }, authorize: { _ in true }, handle: { _ in .cancelled })) { error in
                XCTAssertEqual(error as? AegisActionRegistration.RegistrationError, .invalidTimeoutMs)
            }
        }
        for timeoutMs in [1, 60_000] {
            let registration = try AegisActionRegistration(consequence: .none, timeoutMs: timeoutMs,
                decode: { $0 }, authorize: { _ in true }, handle: { _ in .cancelled })
            XCTAssertEqual(registration.timeoutMs, timeoutMs)
        }
    }

    func testConfirmActionWithoutDescribeCannotBeRegistered() throws {
        XCTAssertThrowsError(try AegisActionRegistration(consequence: .confirm,
            decode: { $0 }, authorize: { _ in true }, handle: { _ in .cancelled })) { error in
            XCTAssertEqual(error as? AegisActionRegistration.RegistrationError, .missingDescribe)
        }
        let confirmed = try AegisActionRegistration(consequence: .confirm, decode: { $0 }, authorize: { _ in true },
            describe: { _ in AegisConfirmation(title: "Send", fields: []) }, handle: { _ in .cancelled })
        XCTAssertEqual(confirmed.consequence, .confirm)
        XCTAssertNotNil(confirmed.describe)
        let plain = try AegisActionRegistration(consequence: .none,
            decode: { $0 }, authorize: { _ in true }, handle: { _ in .cancelled })
        XCTAssertEqual(plain.consequence, .none)
        XCTAssertNil(plain.describe)
    }

    func testOutputContextRevokesStaleHostCommit() {
        let context = AegisOutputContext()
        XCTAssertFalse(context.isCancelled)
        context.cancel()
        XCTAssertTrue(context.isCancelled)
    }

    func testOutputContextExpiresFromReceiptUsingElapsedTime() {
        let start: UInt64 = 1_000_000_000
        var now = start
        let context = AegisOutputContext(now: { now })
        XCTAssertFalse(context.isCancelled)
        now = start + 28_999_999_999
        XCTAssertFalse(context.isCancelled, "queued and running work share the receipt deadline")
        now = start + 29_000_000_000
        XCTAssertTrue(context.isCancelled, "expiry must not wait for the MainActor timer to run")
        now = start + 30_000_000_000
        XCTAssertTrue(context.isCancelled, "a late Host result must remain expired")
        let next = AegisOutputContext(now: { now })
        XCTAssertFalse(next.isCancelled, "a new proposal gets its own receipt deadline")
        next.cancel()
        XCTAssertTrue(next.isCancelled)
    }

    @available(iOS 18.0, *)
    func testSameControllerCanStartAfterUnmount() async {
        let configuration = AegisConfiguration(
            artifactBytes: Data(),
            policy: AegisHostPolicy(enabled: false, runtimes: [], surfaceActions: [],
                                      registeredActions: [], clientEffects: [], fallbackText: "Fallback"),
            readSource: { _, _ in XCTFail("disabled policy must not read source"); return Data() },
            readRuntime: { _ in XCTFail("disabled policy must not read runtime"); return Data() },
            initialState: AegisSnapshot(revision: 0, inputs: [:]), actions: [:],
            setOutput: { _, _, _, _ in .rejected("disabled") },
            openURL: { _ in false }
        )
        let controller = AegisController(configuration: configuration)
        controller.start()
        for _ in 0..<30 where controller.phase != .fallback("Fallback") {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(controller.phase, .fallback("Fallback"))
        controller.unmount()
        XCTAssertEqual(controller.phase, .loading)
        controller.start()
        for _ in 0..<30 where controller.phase != .fallback("Fallback") {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(controller.phase, .fallback("Fallback"))
        controller.dispose()
    }
}
#endif
