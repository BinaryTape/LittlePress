#if os(iOS)
import Foundation
import LittlePressSurfaceSpec
@testable import LittlePressAegis
import XCTest

@MainActor
@available(iOS 18.0, *)
final class AegisInvocationTests: XCTestCase {
    private func artifact() throws -> AegisArtifact {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-conformance", withExtension: "json", subdirectory: "Fixtures"))
        let corpus = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try AegisArtifactDecoder.decode(JSONSerialization.data(withJSONObject: corpus["artifact"]!))
    }

    private func controller(_ registration: AegisActionRegistration) throws -> AegisController {
        let artifact = try artifact()
        let config = AegisConfiguration(
            artifactBytes: Data(),
            policy: AegisHostPolicy(enabled: false, runtimes: [artifact.runtime],
                surfaceActions: ["device.open"], registeredActions: ["device.open"],
                clientEffects: [], fallbackText: "Fallback"),
            readSource: { _, _ in Data() }, readRuntime: { _ in Data() },
            initialState: AegisSnapshot(revision: 0, inputs: [:]),
            actions: ["device.open": registration],
            setOutput: { _, _, _, _ in .rejected("unused") }, openURL: { _ in false })
        let controller = AegisController(configuration: config)
        controller.prepareInvocationsForTesting(artifact: artifact)
        return controller
    }

    private func invoke(_ controller: AegisController, request: String = "request", id: String = "invocation",
                        name: String = "device.open", args: Any = ["deviceId": "one"]) {
        controller.receiveForTesting(["request_id": request, "kind": "invoke", "payload": [
            "name": name, "args": args, "invocation_id": id]])
    }

    private func assertOutcome(_ result: [String: Any]?, status: String = "rejected", code: String,
                               file: StaticString = #fileID, line: UInt = #line) {
        XCTAssertEqual(result?["ok"] as? Bool, true, file: file, line: line)
        let value = result?["value"] as? [String: Any]
        XCTAssertEqual(value?["status"] as? String, status, file: file, line: line)
        XCTAssertEqual(value?["code"] as? String, code, file: file, line: line)
        XCTAssertNil(result?["error"], file: file, line: line)
    }

    func testDecodeRetirementSkipsAuthorizationIncludingNilDecode() async throws {
        for retirement in ["retry", "unmount", "dispose"] {
            for decoded in [true, false] {
                var controller: AegisController!
                var authorizationCalls = 0
                var handlerCalls = 0
                let registration = try AegisActionRegistration(consequence: .none, decode: { value in
                    switch retirement {
                    case "retry": controller.retry()
                    case "unmount": controller.unmount()
                    default: controller.dispose()
                    }
                    return decoded ? value : nil
                }, authorize: { _ in authorizationCalls += 1; return true },
                handle: { _ in handlerCalls += 1; return .succeeded("done") })
                controller = try self.controller(registration)
                invoke(controller)
                assertOutcome(controller.invocationResultForTesting("invocation"), code: "interrupted")
                XCTAssertEqual(authorizationCalls, 0, "decode retired through \(retirement)")
                XCTAssertEqual(controller.actionWorkCountForTesting, 0)
                await Task.yield()
                XCTAssertEqual(handlerCalls, 0)
                controller.dispose()
            }
        }
    }

    func testAuthorizeRetirementCannotCreateNewTasks() async throws {
        for retirement in ["retry", "unmount", "dispose"] {
            for authorized in [true, false] {
                var controller: AegisController!
                var handlerCalls = 0
                controller = try self.controller(AegisActionRegistration(consequence: .none, decode: { $0 }, authorize: { _ in
                    switch retirement {
                    case "retry": controller.retry()
                    case "unmount": controller.unmount()
                    default: controller.dispose()
                    }
                    return authorized
                }, handle: { _ in handlerCalls += 1; return .succeeded("done") }))
                invoke(controller)
                assertOutcome(controller.invocationResultForTesting("invocation"), code: "interrupted")
                XCTAssertEqual(controller.actionWorkCountForTesting, 0, "authorize retired through \(retirement)")
                await Task.yield()
                XCTAssertEqual(handlerCalls, 0)
                controller.dispose()
            }
        }
    }

    func testRetryBeforeHandlerStartsCachesRejectedAndNeverReplays() async throws {
        var handlerCalls = 0
        let controller = try self.controller(AegisActionRegistration(consequence: .none, decode: { $0 }, authorize: { _ in true },
            handle: { _ in handlerCalls += 1; return .succeeded("done") }))
        invoke(controller)
        controller.retry() // MainActor has not yielded to the action Task.
        assertOutcome(controller.invocationResultForTesting("invocation"), code: "interrupted")
        controller.prepareInvocationsForTesting(artifact: try artifact())
        var duplicate: [String: Any]?
        controller.resultObserverForTesting = { _, result in duplicate = result }
        invoke(controller, request: "duplicate")
        assertOutcome(duplicate, code: "interrupted")
        await Task.yield()
        XCTAssertEqual(handlerCalls, 0)
        controller.dispose()
    }

    func testRetryAfterHandlerStartsCachesUnknownAndIgnoresLateCompletion() async throws {
        let entered = expectation(description: "handler entered")
        let completed = expectation(description: "handler returned")
        var release: CheckedContinuation<Void, Never>?
        var handlerCalls = 0
        let controller = try self.controller(AegisActionRegistration(consequence: .none, decode: { $0 }, authorize: { _ in true },
            handle: { _ in
                handlerCalls += 1
                entered.fulfill()
                await withCheckedContinuation { release = $0 }
                completed.fulfill()
                return .succeeded("late")
            }))
        invoke(controller)
        await fulfillment(of: [entered], timeout: 2)
        controller.retry()
        assertOutcome(controller.invocationResultForTesting("invocation"), status: "unknown", code: "interrupted")
        controller.prepareInvocationsForTesting(artifact: try artifact())
        var duplicate: [String: Any]?
        controller.resultObserverForTesting = { _, result in duplicate = result }
        invoke(controller, request: "duplicate")
        assertOutcome(duplicate, status: "unknown", code: "interrupted")
        release?.resume()
        await fulfillment(of: [completed], timeout: 2)
        await Task.yield()
        assertOutcome(controller.invocationResultForTesting("invocation"), status: "unknown", code: "interrupted")
        XCTAssertEqual(handlerCalls, 1)
        controller.dispose()
    }

    func testCanonicalPreExecutionRejectionsResolveAsTypedOutcomes() async throws {
        let controller = try self.controller(AegisActionRegistration(consequence: .none, decode: { $0 }, authorize: { _ in true },
            handle: { _ in .succeeded("done") }))
        var results: [String: [String: Any]] = [:]
        controller.resultObserverForTesting = { request, result in results[request] = result }
        invoke(controller, request: "unavailable", name: "not.registered")
        assertOutcome(results["unavailable"], code: "action_unavailable")
        invoke(controller, request: "first")
        invoke(controller, request: "conflict", args: ["deviceId": "two"])
        assertOutcome(results["conflict"], code: "invocation_conflict")
        for index in 1..<32 { invoke(controller, request: "pending-\(index)", id: "pending-\(index)") }
        invoke(controller, request: "limit", id: "limit")
        assertOutcome(results["limit"], code: "invocation_limit")
        controller.dispose()
    }

    func testFinishedConflictAndHistoryLimitUseTypedOutcomes() async throws {
        let controller = try self.controller(AegisActionRegistration(consequence: .none, decode: { _ in nil }, authorize: { _ in
            XCTFail("invalid arguments reached authorization"); return true
        }, handle: { _ in XCTFail("invalid arguments reached handler"); return .cancelled }))
        var results: [String: [String: Any]] = [:]
        controller.resultObserverForTesting = { request, result in results[request] = result }
        for index in 0..<256 { invoke(controller, request: "invalid-\(index)", id: "invalid-\(index)") }
        assertOutcome(results["invalid-0"], code: "invalid_args")
        invoke(controller, request: "finished-conflict", id: "invalid-0", args: ["deviceId": "two"])
        assertOutcome(results["finished-conflict"], code: "invocation_conflict")
        invoke(controller, request: "history-limit", id: "over-limit")
        assertOutcome(results["history-limit"], code: "invocation_limit")
        controller.dispose()
    }

    func testPausedInvokeIsTypedWhileOtherRPCsKeepTransportErrors() async throws {
        let controller = try self.controller(AegisActionRegistration(consequence: .none, decode: { _ in
            XCTFail("paused invocation decoded"); return nil
        }, authorize: { _ in false }, handle: { _ in .cancelled }))
        controller.prepareInvocationsForTesting(artifact: try artifact(), active: false)
        var results: [String: [String: Any]] = [:]
        controller.resultObserverForTesting = { request, result in results[request] = result }
        invoke(controller, request: "paused-invoke")
        assertOutcome(results["paused-invoke"], code: "paused")
        for kind in ["set_output", "client_effect"] {
            controller.receiveForTesting(["request_id": kind, "kind": kind, "payload": [:]])
            XCTAssertEqual(results[kind]?["ok"] as? Bool, false)
            XCTAssertEqual((results[kind]?["error"] as? [String: String])?["code"], "paused")
            XCTAssertNil(results[kind]?["value"])
        }
        controller.dispose()
    }

    func testPausedInvocationReplaysFinishedOutcomeAndKeepsConflict() async throws {
        let controller = try self.controller(AegisActionRegistration(consequence: .none, decode: { _ in nil },
            authorize: { _ in false }, handle: { _ in .cancelled }))
        var results: [String: [String: Any]] = [:]
        controller.resultObserverForTesting = { request, result in results[request] = result }
        invoke(controller, request: "first")
        controller.prepareInvocationsForTesting(artifact: try artifact(), active: false)
        invoke(controller, request: "paused-replay")
        assertOutcome(results["paused-replay"], code: "invalid_args")
        invoke(controller, request: "paused-conflict", args: ["deviceId": "two"])
        assertOutcome(results["paused-conflict"], code: "invocation_conflict")
        controller.dispose()
    }
}
#endif
