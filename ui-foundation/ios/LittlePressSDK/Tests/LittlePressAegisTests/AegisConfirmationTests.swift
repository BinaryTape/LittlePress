#if os(iOS)
import Foundation
import LittlePressSurfaceSpec
@testable import LittlePressAegis
import XCTest

/// Time moves only when a test advances it; sleepers wake in order on the MainActor.
@MainActor
private final class ManualClock {
    private(set) var now: UInt64 = 1_000_000_000
    private var sleepers: [Int: (due: UInt64, wake: CheckedContinuation<Void, Never>)] = [:]
    private var cancelled = Set<Int>()
    private var nextID = 0

    var clock: AegisClock {
        AegisClock(now: { self.now }, sleep: { await self.sleep($0) })
    }

    private func sleep(_ nanoseconds: UInt64) async {
        let id = nextID
        nextID += 1
        let due = now + nanoseconds
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                if cancelled.remove(id) != nil || due <= now { continuation.resume(); return }
                sleepers[id] = (due, continuation)
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.wake(id) }
        }
    }

    private func wake(_ id: Int) {
        if let sleeper = sleepers.removeValue(forKey: id) { sleeper.wake.resume() } else { cancelled.insert(id) }
    }

    /// Time passing inside a synchronous Host callback.
    func move(milliseconds: UInt64) { now += milliseconds * 1_000_000 }

    func advance(milliseconds: UInt64) async {
        move(milliseconds: milliseconds)
        for (id, sleeper) in sleepers.sorted(by: { $0.value.due < $1.value.due }) where sleeper.due <= now {
            sleepers.removeValue(forKey: id)
            sleeper.wake.resume()
        }
        await settle()
    }

    func settle() async {
        for _ in 0..<20 { await Task.yield() }
    }

    /// Yields until `condition` holds (at most 2,000 turns). How many turns a request needs to reach
    /// the Host differs between iOS releases, so a test that must answer a particular request waits
    /// for it instead of counting turns.
    func settle(until condition: () -> Bool) async {
        var turns = 0
        while !condition() && turns < 2_000 { await Task.yield(); turns += 1 }
    }
}

/// A Host that draws its own confirmation and answers when the test says so.
@MainActor
private final class HostAsk {
    var requests: [AegisConfirmationRequest] = []
    var cancellations = 0
    var honorsCancellation = true
    private var pending: CheckedContinuation<Bool, Error>?

    func ask(_ request: AegisConfirmationRequest) async throws -> Bool {
        requests.append(request)
        let honors = honorsCancellation
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { pending = $0 }
        } onCancel: {
            Task { @MainActor in
                self.cancellations += 1
                if honors { self.answer(.failure(CancellationError())) }
            }
        }
    }

    func answer(_ result: Result<Bool, Error>) {
        let continuation = pending
        pending = nil
        continuation?.resume(with: result)
    }
}

private struct HostBroke: Error {}

private struct Unlock: Equatable {
    let deviceId: String
    let name: String
}

@MainActor
private final class Calls {
    var decode = 0
    var authorize = 0
    var describe = 0
    var handle = 0
    var handled: Unlock?
    var opened: [URL] = []
}

@MainActor
@available(iOS 18.0, *)
final class AegisConfirmationTests: XCTestCase {
    private let link = "https://example.com/details?id=1"

    private func artifact() throws -> AegisArtifact {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-conformance", withExtension: "json", subdirectory: "Fixtures"))
        let corpus = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try AegisArtifactDecoder.decode(JSONSerialization.data(withJSONObject: corpus["artifact"]!))
    }

    /// A fake consequential action for the SDK's own test Host, e.g. a remote unlock.
    private func unlock(_ calls: Calls, timeoutMs: Int = 1_000,
                        authorize: @escaping @MainActor (Unlock) -> Bool = { _ in true },
                        describe: (@MainActor (Unlock) -> AegisConfirmation)? = nil,
                        handle: (@MainActor (Unlock) async -> AegisActionOutcome)? = nil) throws -> AegisActionRegistration {
        try AegisActionRegistration(consequence: .confirm, timeoutMs: timeoutMs, decode: { args in
            calls.decode += 1
            guard let body = args as? [String: Any], let id = body["deviceId"] as? String else { return nil }
            return Unlock(deviceId: id, name: "Device \(id)")
        }, authorize: { value in
            calls.authorize += 1
            return authorize(value as! Unlock)
        }, describe: { value in
            calls.describe += 1
            let unlock = value as! Unlock
            return describe?(unlock) ?? AegisConfirmation(title: "Unlock the door",
                fields: [.init(arg: "deviceId", label: "Device", value: unlock.name)])
        }, handle: { value in
            calls.handle += 1
            calls.handled = value as? Unlock
            return await handle?(value as! Unlock) ?? .succeeded(["unlocked": true])
        })
    }

    private func controller(_ registration: AegisActionRegistration, clock: ManualClock, calls: Calls,
                            opens: Bool = true, opener: (@MainActor (URL) async -> Bool)? = nil,
                            confirmAction: (@MainActor (AegisConfirmationRequest) async throws -> Bool)? = nil)
        throws -> (AegisController, Results) {
        let artifact = try artifact()
        let config = AegisConfiguration(
            artifactBytes: Data(),
            policy: AegisHostPolicy(enabled: false, runtimes: [artifact.runtime],
                surfaceActions: ["device.open"], registeredActions: ["device.open"],
                clientEffects: ["openUrl"], fallbackText: "Fallback"),
            readSource: { _, _ in Data() }, readRuntime: { _ in Data() },
            initialState: AegisSnapshot(revision: 0, inputs: [:]),
            actions: ["device.open": registration],
            setOutput: { _, _, _, _ in .rejected("unused") },
            allowedOpenURLOrigins: ["https://example.com"],
            openURL: { url in
                calls.opened.append(url)
                return await opener?(url) ?? opens
            },
            confirmAction: confirmAction)
        let controller = AegisController(configuration: config, clock: clock.clock)
        controller.prepareInvocationsForTesting(artifact: artifact)
        controller.receiveForTesting(["request_id": "ready", "kind": "ready", "payload": [:]])
        controller.receiveForTesting(["request_id": "first-frame", "kind": "first_frame", "payload": ["state_revision": 0]])
        let results = Results()
        controller.resultObserverForTesting = { request, result in results.values[request] = result }
        return (controller, results)
    }

    private final class Results {
        var values: [String: [String: Any]] = [:]
        subscript(_ request: String) -> [String: Any]? { values[request] }
    }

    private func invoke(_ controller: AegisController, _ request: String, id: String? = nil,
                        args: Any = ["deviceId": "A"]) {
        controller.receiveForTesting(["request_id": request, "kind": "invoke", "payload": [
            "name": "device.open", "args": args, "invocation_id": id ?? "inv-\(request)"]])
    }

    private func openLink(_ controller: AegisController, _ request: String) {
        controller.receiveForTesting(["request_id": request, "kind": "client_effect", "payload": [
            "name": "openUrl", "url": link]])
    }

    private func assertOutcome(_ result: [String: Any]?, status: String = "rejected", code: String?,
                               file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(result?["ok"] as? Bool, true, file: file, line: line)
        let value = result?["value"] as? [String: Any]
        XCTAssertEqual(value?["status"] as? String, status, file: file, line: line)
        XCTAssertEqual(value?["code"] as? String, code, file: file, line: line)
    }

    private func assertEffectError(_ result: [String: Any]?, _ code: String,
                                   file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(result?["ok"] as? Bool, false, file: file, line: line)
        XCTAssertEqual((result?["error"] as? [String: String])?["code"], code, file: file, line: line)
    }

    private func shownAction(_ controller: AegisController, file: StaticString = #filePath,
                             line: UInt = #line) -> AegisShownConfirmation? {
        guard case .action(let shown) = controller.confirmationPrompt?.content else {
            XCTFail("no action confirmation is shown", file: file, line: line); return nil
        }
        return shown
    }

    func testZeroClickCallWaitsForTheUserAndExpiresAfter25Seconds() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        XCTAssertEqual(shownAction(controller), AegisShownConfirmation(title: "Unlock the door",
            fields: [.init(label: "Device", text: "Device A")], programText: []))
        XCTAssertEqual(calls.authorize, 1, "the Host refuses before the user is asked")
        await clock.advance(milliseconds: 24_999)
        XCTAssertNil(results["call"])
        XCTAssertEqual(calls.handle, 0, "nothing runs while the user has not decided")
        await clock.advance(milliseconds: 1)
        assertOutcome(results["call"], code: "confirmation_expired")
        XCTAssertNil(controller.confirmationPrompt)
        XCTAssertEqual(calls.handle, 0)
    }

    func testCancelReturnsCancelledWithoutCode() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        controller.confirmationPrompt?.cancel()
        assertOutcome(results["call"], status: "cancelled", code: nil)
        XCTAssertNil(controller.confirmationPrompt)
        await clock.settle()
        XCTAssertEqual(calls.handle, 0)
    }

    func testOnlyAnArmedConfirmRunsOnceWithTheShownValueAndAgainAuthorizes() async throws {
        let clock = ManualClock()
        let calls = Calls()
        var authorized: [Unlock] = []
        var described: Unlock?
        let (controller, results) = try controller(unlock(calls, authorize: { authorized.append($0); return true },
            describe: { value in
                described = value
                return AegisConfirmation(title: "Unlock the door", fields: [.init(arg: "deviceId", label: "Device", value: value.name)])
            }), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call", id: "inv")
        let prompt = try XCTUnwrap(controller.confirmationPrompt)
        prompt.confirm() // A tap meant for the program lands within the arming delay.
        await clock.advance(milliseconds: 499)
        prompt.confirm()
        await clock.settle()
        XCTAssertTrue(controller.confirmationPrompt === prompt, "an early tap is ignored")
        XCTAssertEqual(calls.handle, 0)
        await clock.advance(milliseconds: 101)
        prompt.confirm()
        await clock.settle()
        assertOutcome(results["call"], status: "succeeded", code: nil)
        XCTAssertEqual(calls.decode, 1)
        XCTAssertEqual(calls.handle, 1)
        let expected = Unlock(deviceId: "A", name: "Device A")
        XCTAssertEqual(described, expected)
        XCTAssertEqual(authorized, [expected, expected], "authorized again after the user confirmed")
        XCTAssertEqual(calls.handled, expected, "handle receives exactly the value that was shown")
        // The same invocation id is answered from the record: no second prompt, no second run.
        invoke(controller, "again", id: "inv")
        assertOutcome(results["again"], status: "succeeded", code: nil)
        XCTAssertNil(controller.confirmationPrompt)
        await clock.settle()
        XCTAssertEqual(calls.handle, 1)
    }

    func testConfirmWaitsTheFullDelayFromWhenTheButtonsAppear() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        let prompt = try XCTUnwrap(controller.confirmationPrompt)
        await clock.advance(milliseconds: 400)
        prompt.appeared() // e.g. a short surface moved the panel into a sheet
        await clock.advance(milliseconds: 200)
        prompt.confirm()
        await clock.settle()
        XCTAssertTrue(controller.confirmationPrompt === prompt, "600 ms after the call, 200 ms after the buttons appeared")
        await clock.advance(milliseconds: 300)
        prompt.confirm()
        await clock.settle()
        assertOutcome(results["call"], status: "succeeded", code: nil)
    }

    func testProgramMessagesAfterTheArmingDelayCannotAnswerThePanel() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call", id: "inv")
        let prompt = try XCTUnwrap(controller.confirmationPrompt)
        await clock.advance(milliseconds: 600)
        // Everything the program can send after the delay: a replay, another call, a link, an output.
        invoke(controller, "replay", id: "inv")
        invoke(controller, "other", args: ["deviceId": "B"])
        openLink(controller, "link")
        controller.receiveForTesting(["request_id": "output", "kind": "set_output", "payload": [
            "name": "selectedDeviceId", "value": "A", "expected_revision": 0]])
        await clock.settle()
        XCTAssertTrue(controller.confirmationPrompt === prompt)
        XCTAssertNil(results["call"])
        XCTAssertNil(results["replay"], "a replay waits for the same answer")
        assertOutcome(results["other"], code: "confirmation_pending")
        assertEffectError(results["link"], "effect_pending")
        XCTAssertEqual(calls.handle, 0)
        XCTAssertEqual(calls.opened, [])
        prompt.confirm()
        await clock.settle()
        assertOutcome(results["call"], status: "succeeded", code: nil)
        assertOutcome(results["replay"], status: "succeeded", code: nil)
        XCTAssertEqual(calls.handle, 1)
    }

    func testIncompleteOverlongOrNonObjectCallsAreRefusedBeforeAnyPrompt() async throws {
        let cases: [(describe: (@MainActor (Unlock) -> AegisConfirmation)?, args: Any, code: String)] = [
            ({ _ in AegisConfirmation(title: "Unlock", fields: []) }, ["deviceId": "A"], "confirmation_incomplete"),
            (nil, ["deviceId": "A", "note": "unlisted"], "confirmation_incomplete"),
            ({ _ in AegisConfirmation(title: "Unlock", fields: [.init(arg: "deviceId", label: "Device", value: "A"),
                                                                 .init(arg: "ghost", label: "Ghost", value: "?")]) },
             ["deviceId": "A"], "confirmation_incomplete"),
            ({ _ in AegisConfirmation(title: "Unlock", fields: [.init(arg: "deviceId", label: "Device",
                                                                       value: String(repeating: "x", count: 2_001))]) },
             ["deviceId": "A"], "confirmation_too_long"),
            (nil, ["A"], "invalid_args"),
        ]
        for (index, entry) in cases.enumerated() {
            let clock = ManualClock()
            let calls = Calls()
            let registration = try AegisActionRegistration(consequence: .confirm, decode: { $0 },
                authorize: { _ in true },
                describe: { _ in entry.describe?(Unlock(deviceId: "A", name: "A"))
                    ?? AegisConfirmation(title: "Unlock", fields: [.init(arg: "deviceId", label: "Device", value: "A")]) },
                handle: { _ in calls.handle += 1; return .succeeded(true) })
            let (controller, results) = try controller(registration, clock: clock, calls: calls)
            invoke(controller, "call", args: entry.args)
            assertOutcome(results["call"], code: entry.code)
            XCTAssertNil(controller.confirmationPrompt, "case \(index)")
            await clock.settle()
            XCTAssertEqual(calls.handle, 0, "case \(index)")
            controller.dispose()
        }
    }

    func testProgramTextIsQuotedSeparatelyAsPlainText() throws {
        let clock = ManualClock()
        let calls = Calls()
        let registration = try AegisActionRegistration(consequence: .confirm, decode: { $0 }, authorize: { _ in true },
            describe: { value in
                let body = (value as? [String: Any])?["body"] as? String ?? ""
                return AegisConfirmation(title: "Send a message", fields: [.init(arg: "deviceId", label: "To", value: "Front desk")],
                                         programText: [.init(arg: "body", label: "Message", text: body)])
            }, handle: { _ in .succeeded(true) })
        let (controller, _) = try controller(registration, clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call", args: ["deviceId": "A", "body": "<b>Free</b> today"])
        XCTAssertEqual(shownAction(controller), AegisShownConfirmation(title: "Send a message",
            fields: [.init(label: "To", text: "Front desk")],
            programText: [.init(label: "Message", text: "<b>Free</b> today")]))
    }

    func testOneConfirmationAtATimeSharedWithLinks() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "first")
        invoke(controller, "second", args: ["deviceId": "B"])
        assertOutcome(results["second"], code: "confirmation_pending")
        openLink(controller, "link-while-action")
        assertEffectError(results["link-while-action"], "effect_pending")
        controller.confirmationPrompt?.cancel()
        openLink(controller, "link")
        guard case .link = controller.confirmationPrompt?.content else { return XCTFail("no link confirmation") }
        invoke(controller, "action-while-link")
        assertOutcome(results["action-while-link"], code: "confirmation_pending")
        XCTAssertEqual(calls.describe, 1, "a pending call is refused before the Host describes it")
    }

    func testThreeRefusalsInARowBlockPromptsUntilRetryAndConfirmResetsTheCount() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        // Two refusals, a confirmation, then two more: never three in a row.
        invoke(controller, "c1"); controller.confirmationPrompt?.cancel()
        invoke(controller, "c2"); await clock.advance(milliseconds: 25_000)
        assertOutcome(results["c2"], code: "confirmation_expired")
        invoke(controller, "ok"); await clock.advance(milliseconds: 500); controller.confirmationPrompt?.confirm()
        await clock.settle()
        assertOutcome(results["ok"], status: "succeeded", code: nil)
        invoke(controller, "c3"); controller.confirmationPrompt?.cancel()
        invoke(controller, "c4"); await clock.advance(milliseconds: 25_000)
        invoke(controller, "c5")
        XCTAssertNotNil(controller.confirmationPrompt, "a confirmation resets the refusal count")
        controller.confirmationPrompt?.cancel()
        invoke(controller, "blocked")
        assertOutcome(results["blocked"], code: "confirmation_blocked")
        XCTAssertNil(controller.confirmationPrompt)
        XCTAssertEqual(calls.handle, 1)
        // Retry starts a new execution attempt, and the user can be asked again.
        controller.retry()
        controller.prepareInvocationsForTesting(artifact: try artifact())
        invoke(controller, "after-retry")
        XCTAssertNotNil(controller.confirmationPrompt)
    }

    func testRefusedSecondAuthorizationDoesNotRun() async throws {
        let clock = ManualClock()
        let calls = Calls()
        var allow = true
        let (controller, results) = try controller(unlock(calls, authorize: { _ in
            defer { allow = false }
            return allow
        }), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        await clock.advance(milliseconds: 600)
        controller.confirmationPrompt?.confirm()
        assertOutcome(results["call"], code: "not_authorized")
        await clock.settle()
        XCTAssertEqual(calls.authorize, 2)
        XCTAssertEqual(calls.handle, 0)
    }

    func testPauseAndBackgroundRevokeWithoutCountingAsRefusals() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        for round in 0..<4 {
            invoke(controller, "call-\(round)")
            XCTAssertNotNil(controller.confirmationPrompt)
            // Alternate the Host's pause with the owning scene going to the background.
            if round % 2 == 0 { controller.pause() } else { controller.setSceneActiveForTesting(false) }
            assertOutcome(results["call-\(round)"], code: "confirmation_revoked")
            XCTAssertNil(controller.confirmationPrompt)
            if round % 2 == 0 { controller.resume() } else { controller.setSceneActiveForTesting(true) }
        }
        invoke(controller, "after")
        XCTAssertNotNil(controller.confirmationPrompt, "four revocations later the attempt is not blocked")
        await clock.settle()
        XCTAssertEqual(calls.handle, 0)
    }

    func testRetryTeardownAndDisposeRemoveThePanelAndKeepTheRetireRecord() async throws {
        for retirement in ["retry", "unmount", "dispose"] {
            let clock = ManualClock()
            let calls = Calls()
            let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
            invoke(controller, "call", id: "inv")
            let prompt = try XCTUnwrap(controller.confirmationPrompt)
            switch retirement {
            case "retry": controller.retry()
            case "unmount": controller.unmount()
            default: controller.dispose()
            }
            XCTAssertNil(controller.confirmationPrompt, retirement)
            XCTAssertNil(results["call"], "the retired attempt receives nothing")
            assertOutcome(controller.invocationResultForTesting("inv"), code: "interrupted")
            await clock.advance(milliseconds: 600)
            prompt.confirm()
            await clock.settle()
            XCTAssertEqual(calls.handle, 0, retirement)
            XCTAssertEqual(calls.authorize, 1, retirement)
            controller.dispose()
        }
    }

    func testTheTimeTheUserTakesDoesNotUseTheBudget() async throws {
        let clock = ManualClock()
        let calls = Calls()
        var release: CheckedContinuation<Void, Never>?
        var authorizations = 0
        let (controller, results) = try controller(unlock(calls, timeoutMs: 60_000, authorize: { _ in
            authorizations += 1
            if authorizations == 1 { clock.move(milliseconds: 10_000) } // Host work before the prompt.
            return true
        }, handle: { _ in
            await withCheckedContinuation { release = $0 }
            return .succeeded("late")
        }), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        await clock.advance(milliseconds: 20_000)
        controller.confirmationPrompt?.confirm()
        await clock.settle()
        XCTAssertEqual(calls.handle, 1, "20 s with the panel shown did not consume the 50 s left")
        await clock.advance(milliseconds: 49_999)
        XCTAssertNil(results["call"])
        await clock.advance(milliseconds: 1)
        assertOutcome(results["call"], status: "unknown", code: "action_timeout")
        release?.resume()
        await clock.settle()
        assertOutcome(results["call"], status: "unknown", code: "action_timeout")
    }

    func testDescribeCountsTowardTheBudget() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls, timeoutMs: 1_000, describe: { value in
            clock.move(milliseconds: 1_200)
            return AegisConfirmation(title: "Unlock the door", fields: [.init(arg: "deviceId", label: "Device", value: value.name)])
        }), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        assertOutcome(results["call"], code: "authorization_timeout")
        XCTAssertNil(controller.confirmationPrompt, "an exhausted budget shows no panel")
        await clock.settle()
        XCTAssertEqual(calls.handle, 0)
    }

    func testOneArgumentMayBeShownOnSeveralLines() throws {
        let clock = ManualClock()
        let calls = Calls()
        let registration = try AegisActionRegistration(consequence: .confirm, decode: { $0 }, authorize: { _ in true },
            describe: { _ in AegisConfirmation(title: "Pay", fields: [.init(arg: "quoteId", label: "Amount", value: "12.00"),
                                                                      .init(arg: "quoteId", label: "Currency", value: "EUR")]) },
            handle: { _ in .succeeded(true) })
        let (controller, results) = try controller(registration, clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call", args: ["quoteId": "q-1"])
        XCTAssertNil(results["call"])
        XCTAssertEqual(shownAction(controller)?.fields, [.init(label: "Amount", text: "12.00"),
                                                         .init(label: "Currency", text: "EUR")])
    }

    func testShortBudgetSurvivesALongDecision() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls, timeoutMs: 1_000), clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        await clock.advance(milliseconds: 20_000)
        controller.confirmationPrompt?.confirm()
        await clock.settle()
        assertOutcome(results["call"], status: "succeeded", code: nil)
    }

    func testFocusReturnsToTheProgramOnlyAfterAnAnswerGivenFromInsideThePanel() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, _) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        func shown(focusInside: Bool) throws -> AegisConfirmationPrompt {
            invoke(controller, "call-\(calls.describe)")
            let prompt = try XCTUnwrap(controller.confirmationPrompt)
            XCTAssertFalse(prompt.returnsFocus, "nothing to return while the panel is open")
            prompt.focusInside = focusInside
            return prompt
        }
        let cancelled = try shown(focusInside: true)
        cancelled.cancel()
        XCTAssertTrue(cancelled.returnsFocus)
        let expired = try shown(focusInside: true)
        await clock.advance(milliseconds: 25_000)
        XCTAssertTrue(expired.returnsFocus)
        let movedAway = try shown(focusInside: false)
        await clock.advance(milliseconds: 500)
        movedAway.confirm()
        XCTAssertFalse(movedAway.returnsFocus, "the user already moved focus elsewhere")
        await clock.settle()
        let backgrounded = try shown(focusInside: true)
        controller.setSceneActiveForTesting(false)
        XCTAssertFalse(backgrounded.returnsFocus, "backgrounding does not move focus")
        controller.setSceneActiveForTesting(true)
        let retired = try shown(focusInside: true)
        controller.retry()
        XCTAssertFalse(retired.returnsFocus, "retry does not move focus")
    }

    func testHostHookAsksWithTheCheckedTextAndConfirmsAfterReauthorization() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let host = HostAsk()
        let (controller, results) = try controller(unlock(calls, describe: { value in
            AegisConfirmation(title: "Unlock the door", fields: [.init(arg: "deviceId", label: "Device", value: value.name)],
                              programText: [.init(arg: "note", label: "Note", text: "<b>Now</b>")])
        }), clock: clock, calls: calls, confirmAction: host.ask)
        defer { controller.dispose() }
        invoke(controller, "call", args: ["deviceId": "A", "note": "anything"])
        await clock.settle()
        XCTAssertNotNil(controller.confirmationPrompt, "the request holds the one confirmation slot")
        XCTAssertNil(controller.drawnPrompt, "the SDK draws nothing when the Host draws its own")
        let request = try XCTUnwrap(host.requests.first)
        XCTAssertEqual(request.action, "device.open")
        XCTAssertEqual(request.title, "Unlock the door")
        XCTAssertEqual(request.fields.map { [$0.label, $0.value] }, [["Device", "Device A"]])
        XCTAssertEqual(request.programText.map { [$0.label, $0.text] }, [["Note", "<b>Now</b>"]])
        openLink(controller, "link")
        assertEffectError(results["link"], "effect_pending")
        invoke(controller, "second", args: ["deviceId": "B"])
        assertOutcome(results["second"], code: "confirmation_pending")
        await clock.advance(milliseconds: 20_000) // The budget is paused while the Host asks.
        XCTAssertEqual(calls.handle, 0)
        host.answer(.success(true))
        await clock.settle()
        assertOutcome(results["call"], status: "succeeded", code: nil)
        // Once before asking, once for the refused second call, and again after the Host's Confirm.
        XCTAssertEqual(calls.authorize, 3)
        XCTAssertEqual(calls.handled, Unlock(deviceId: "A", name: "Device A"))
        XCTAssertEqual(host.requests.count, 1)
    }

    func testHostHookFalseIsCancelledAndCountsButFailuresDoNot() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let host = HostAsk()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls, confirmAction: host.ask)
        defer { controller.dispose() }
        for round in 0..<4 {
            invoke(controller, "broken-\(round)")
            await clock.settle(until: { host.requests.count == round + 1 })
            host.answer(.failure(HostBroke()))
            await clock.settle(until: { results["broken-\(round)"] != nil })
            assertOutcome(results["broken-\(round)"], code: "confirmation_failed")
        }
        for round in 0..<3 {
            invoke(controller, "no-\(round)")
            await clock.settle(until: { host.requests.count == 4 + round + 1 })
            host.answer(.success(false))
            await clock.settle(until: { results["no-\(round)"] != nil })
            assertOutcome(results["no-\(round)"], status: "cancelled", code: nil)
        }
        invoke(controller, "blocked")
        assertOutcome(results["blocked"], code: "confirmation_blocked")
        XCTAssertEqual(host.requests.count, 7, "four failures did not count toward the three refusals")
        XCTAssertEqual(calls.handle, 0)
    }

    func testHostHookIsCancelledOnExpiryAndALateAnswerIsIgnored() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let host = HostAsk()
        host.honorsCancellation = false
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls, confirmAction: host.ask)
        defer { controller.dispose() }
        invoke(controller, "call")
        await clock.settle()
        await clock.advance(milliseconds: 25_000)
        assertOutcome(results["call"], code: "confirmation_expired")
        XCTAssertEqual(host.cancellations, 1, "the SDK ended the Host's request")
        host.answer(.success(true))
        await clock.settle()
        assertOutcome(results["call"], code: "confirmation_expired")
        XCTAssertEqual(calls.handle, 0, "a late Confirm runs nothing")
    }

    func testHostHookIsCancelledByBackgroundingAndRetry() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let host = HostAsk()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls, confirmAction: host.ask)
        defer { controller.dispose() }
        for round in 0..<4 {
            invoke(controller, "call-\(round)")
            await clock.settle()
            controller.setSceneActiveForTesting(false)
            assertOutcome(results["call-\(round)"], code: "confirmation_revoked")
            controller.setSceneActiveForTesting(true)
            await clock.settle()
        }
        XCTAssertEqual(host.cancellations, 4)
        invoke(controller, "retired", id: "inv-retired")
        await clock.settle()
        XCTAssertEqual(host.requests.count, 5, "revocations did not count toward the three refusals")
        controller.retry()
        await clock.settle()
        XCTAssertEqual(host.cancellations, 5)
        assertOutcome(controller.invocationResultForTesting("inv-retired"), code: "interrupted")
        XCTAssertEqual(calls.handle, 0)
    }

    // The clock moves without waking sleepers: the expiry timer has not run yet.
    func testALateConfirmExpiresEvenBeforeTheExpiryTimerRuns() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        for round in 0..<2 {
            invoke(controller, "late-\(round)")
            clock.move(milliseconds: 25_000)
            controller.confirmationPrompt?.confirm()
            await clock.settle()
            assertOutcome(results["late-\(round)"], code: "confirmation_expired")
            XCTAssertNil(controller.confirmationPrompt)
        }
        invoke(controller, "third")
        clock.move(milliseconds: 24_999)
        controller.confirmationPrompt?.cancel()
        invoke(controller, "blocked")
        // Two late Confirms and a Cancel are three refusals in a row.
        assertOutcome(results["blocked"], code: "confirmation_blocked")
        XCTAssertEqual(calls.handle, 0)
        XCTAssertEqual(calls.authorize, 4, "an expired Confirm is not authorized again")
    }

    func testALateHostConfirmExpiresAndCountsEvenBeforeTheExpiryTimerRuns() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let host = HostAsk()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls, confirmAction: host.ask)
        defer { controller.dispose() }
        for round in 0..<3 {
            invoke(controller, "late-\(round)")
            await clock.settle()
            clock.move(milliseconds: 25_000)
            host.answer(.success(true))
            await clock.settle()
            assertOutcome(results["late-\(round)"], code: "confirmation_expired")
        }
        invoke(controller, "blocked")
        assertOutcome(results["blocked"], code: "confirmation_blocked")
        XCTAssertEqual(host.requests.count, 3)
        XCTAssertEqual(calls.handle, 0)
    }

    func testALateLinkOpenExpiresEvenBeforeTheExpiryTimerRuns() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        openLink(controller, "late")
        clock.move(milliseconds: 25_000)
        controller.confirmationPrompt?.confirm()
        await clock.settle()
        assertEffectError(results["late"], "effect_expired")
        XCTAssertEqual(calls.opened, [], "the Host's open is never called for an expired link")
    }

    // The display stops waiting for the effect at 30 s; the SDK settles it by 29 s on the clock.
    func testALinkIsNotOpenedOnceTheSettleDeadlineHasPassed() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        openLink(controller, "late")
        clock.move(milliseconds: 24_900)
        controller.confirmationPrompt?.confirm() // Armed and inside the 25 s confirmation.
        clock.move(milliseconds: 4_200) // 29 100 ms: neither the open task nor the timer has run.
        await clock.settle()
        XCTAssertEqual(calls.opened, [], "the Host's open is not called after the settle deadline")
        assertEffectError(results["late"], "effect_not_activated")
    }

    func testALinkThatOpensAfterTheSettleDeadlineIsNotActivated() async throws {
        let clock = ManualClock()
        let calls = Calls()
        var release: CheckedContinuation<Bool, Never>?
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls, opener: { _ in
            await withCheckedContinuation { release = $0 }
        })
        defer { controller.dispose() }
        openLink(controller, "late")
        await clock.advance(milliseconds: 500)
        controller.confirmationPrompt?.confirm()
        await clock.settle()
        XCTAssertEqual(calls.opened.count, 1)
        clock.move(milliseconds: 28_501) // 29 001 ms after the request; the settle timer has not run.
        release?.resume(returning: true)
        await clock.settle()
        assertEffectError(results["late"], "effect_not_activated")
    }

    func testNoneActionsRunWithoutAPrompt() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let registration = try AegisActionRegistration(consequence: .none, decode: { $0 }, authorize: { _ in true },
            handle: { _ in calls.handle += 1; return .succeeded(true) })
        let (controller, results) = try controller(registration, clock: clock, calls: calls)
        defer { controller.dispose() }
        invoke(controller, "call")
        XCTAssertNil(controller.confirmationPrompt)
        await clock.settle()
        assertOutcome(results["call"], status: "succeeded", code: nil)
        XCTAssertEqual(calls.handle, 1)
    }

    func testLinkOpensOnlyAfterAnArmedConfirmInTheSDKPanel() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls)
        defer { controller.dispose() }
        openLink(controller, "open")
        guard case .link(let url) = controller.confirmationPrompt?.content else { return XCTFail("no link confirmation") }
        XCTAssertEqual(url.absoluteString, link, "the panel shows the full normalized address")
        controller.confirmationPrompt?.confirm()
        await clock.advance(milliseconds: 400)
        XCTAssertEqual(calls.opened, [], "the Host's open is not called before an armed Confirm")
        XCTAssertNotNil(controller.confirmationPrompt)
        await clock.advance(milliseconds: 100)
        controller.confirmationPrompt?.confirm()
        await clock.settle()
        XCTAssertEqual(calls.opened, [URL(string: link)!])
        XCTAssertEqual(results["open"]?["ok"] as? Bool, true)
        XCTAssertEqual((results["open"]?["value"] as? [String: String])?["status"], "link_activated")
    }

    func testLinkCancelExpiryPauseAndRefusedOpen() async throws {
        let clock = ManualClock()
        let calls = Calls()
        let (controller, results) = try controller(unlock(calls), clock: clock, calls: calls, opens: false)
        defer { controller.dispose() }
        openLink(controller, "cancel")
        controller.confirmationPrompt?.cancel()
        assertEffectError(results["cancel"], "effect_cancelled")
        openLink(controller, "expire")
        await clock.advance(milliseconds: 24_999)
        XCTAssertNil(results["expire"])
        await clock.advance(milliseconds: 1)
        assertEffectError(results["expire"], "effect_expired")
        openLink(controller, "pause")
        controller.setSceneActiveForTesting(false)
        assertEffectError(results["pause"], "effect_cancelled")
        controller.setSceneActiveForTesting(true)
        XCTAssertEqual(calls.opened, [])
        openLink(controller, "refused")
        await clock.advance(milliseconds: 500)
        controller.confirmationPrompt?.confirm()
        await clock.settle()
        XCTAssertEqual(calls.opened.count, 1)
        assertEffectError(results["refused"], "effect_not_activated")
        // Link refusals do not block consequential actions.
        invoke(controller, "action")
        XCTAssertNotNil(controller.confirmationPrompt)
    }
}
#endif
