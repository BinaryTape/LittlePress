#if os(iOS)
import Foundation
import LittlePressSurfaceSpec
@testable import LittlePressAegis
import XCTest

/// What the Host does with the `aegis-quickjs-ui` notices and with failures, without a web view.
@MainActor
@available(iOS 18.0, *)
final class AegisUiHostTests: XCTestCase {
    private final class Seen {
        var statuses: [String] = []
        var reports: [(String, Any)] = []
    }

    private func artifact(runtime id: String) throws -> AegisArtifact {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-conformance", withExtension: "json", subdirectory: "Fixtures"))
        let corpus = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let base = try AegisArtifactDecoder.decode(JSONSerialization.data(withJSONObject: corpus["artifact"]!))
        return AegisArtifact(
            schemaVersion: base.schemaVersion, artifactId: base.artifactId, artifactRevision: base.artifactRevision,
            runtime: AegisRuntimeReference(id: id, version: "2.0.0", manifestSha256: base.runtime.manifestSha256),
            bridgeVersion: base.bridgeVersion, source: base.source, dependencies: base.dependencies,
            inputs: base.inputs, outputs: base.outputs, requiredActions: base.requiredActions,
            clientEffects: base.clientEffects, fallback: base.fallback)
    }

    private func controller(runtime id: String = AegisUiRuntimeDecoder.runtimeId, seen: Seen = Seen(),
                            autoHeight: Bool = true,
                            maxContentHeight: CGFloat = AegisConfiguration.defaultMaxContentHeight,
                            appearance: AegisAppearance? = nil) throws -> AegisController {
        let artifact = try artifact(runtime: id)
        let config = AegisConfiguration(
            artifactBytes: Data(),
            policy: AegisHostPolicy(enabled: false, runtimes: [artifact.runtime], surfaceActions: [],
                registeredActions: [], clientEffects: ["openUrl"], fallbackText: "Fallback"),
            readSource: { _, _ in Data() }, readRuntime: { _ in Data() },
            initialState: AegisSnapshot(revision: 0, inputs: [:]), actions: [:],
            setOutput: { _, _, _, _ in .rejected("unused") },
            allowedOpenURLOrigins: ["https://docs.example"],
            openURL: { _ in false },
            onReport: { name, data in seen.reports.append((name, data)) },
            onStatus: { seen.statuses.append($0) },
            autoHeight: autoHeight,
            maxContentHeight: maxContentHeight,
            appearance: appearance)
        let controller = AegisController(configuration: config)
        controller.prepareInvocationsForTesting(artifact: artifact)
        return controller
    }

    private func notice(_ controller: AegisController, _ kind: String, _ payload: [String: Any], request: String = "notice") {
        controller.receiveForTesting(["request_id": request, "kind": kind, "payload": payload])
    }

    private func markReady(_ controller: AegisController) {
        notice(controller, "ready", [:], request: "runner-ready")
        notice(controller, "first_frame", ["state_revision": 0], request: "initial-frame")
    }

    func testTheSurfaceFollowsTheContentHeightUpToTheSameLimitAsAndroid() throws {
        // The default is Android's `maxContentHeightDp`; both platforms assert the number.
        XCTAssertEqual(AegisConfiguration.defaultMaxContentHeight, 4000)
        let controller = try controller()
        markReady(controller)
        XCTAssertNil(controller.contentHeight)
        XCTAssertFalse(controller.isInternalScrollEnabled)
        notice(controller, "content_size", ["height": 480, "width": 320])
        XCTAssertEqual(controller.contentHeight, 480)
        XCTAssertFalse(controller.isInternalScrollEnabled)
        notice(controller, "content_size", ["height": 100_000, "width": 320])
        XCTAssertEqual(controller.contentHeight, 4000)
        XCTAssertTrue(controller.isInternalScrollEnabled)
        // Shrinking back within the cap disables internal scrolling again.
        notice(controller, "content_size", ["height": 4000, "width": 320])
        XCTAssertEqual(controller.contentHeight, 4000)
        XCTAssertFalse(controller.isInternalScrollEnabled)
        // A Host may choose a lower limit.
        let short = try self.controller(maxContentHeight: 600)
        markReady(short)
        notice(short, "content_size", ["height": 900, "width": 320])
        XCTAssertEqual(short.contentHeight, 600)
        XCTAssertTrue(short.isInternalScrollEnabled)
        // Not a whole number of points: ignored, the last height stays.
        notice(short, "content_size", ["height": "tall", "width": 320])
        XCTAssertEqual(short.contentHeight, 600)
    }

    func testPreFirstFrameContentSizeRetainsLatestUntilFirstFrame() throws {
        let controller = try controller()
        notice(controller, "ready", [:], request: "runner-ready")
        notice(controller, "content_size", ["height": 24, "width": 320], request: "early-1")
        notice(controller, "content_size", ["height": 371, "width": 320], request: "early-2")
        XCTAssertNil(controller.contentHeight)
        notice(controller, "first_frame", ["state_revision": 0], request: "initial-frame")
        XCTAssertEqual(controller.phase, .ready)
        XCTAssertEqual(controller.contentHeight, 371)
        XCTAssertFalse(controller.isInternalScrollEnabled)
    }

    func testANewAttemptForgetsTheOldHeight() throws {
        let controller = try controller()
        markReady(controller)
        notice(controller, "content_size", ["height": 480, "width": 320])
        controller.unmount()
        XCTAssertNil(controller.contentHeight)
    }

    func testAReportReachesTheHostAndTakesNoRequestSlot() throws {
        let seen = Seen()
        let controller = try controller(seen: seen)
        notice(controller, "report", ["name": "score", "data": ["value": 3]], request: "same")
        // The same request id again is not a conflict: notices are not requests.
        notice(controller, "report", ["name": "done", "data": NSNull()], request: "same")
        XCTAssertEqual(seen.reports.map(\.0), ["score", "done"])
        XCTAssertEqual((seen.reports[0].1 as? [String: Any])?["value"] as? Int, 3)
        XCTAssertTrue(seen.reports[1].1 is NSNull)
        XCTAssertEqual(controller.phase, .loading)
    }

    func testAReportOverTheByteLimitFailsWithInvalidMessage() throws {
        let seen = Seen()
        let controller = try controller(seen: seen)
        // 700 three-byte characters: inside the limit by characters, over it by UTF-8 bytes.
        let long = String(repeating: "界", count: 700)
        XCTAssertGreaterThan(long.utf8.count, AegisUiRuntimeLimits.reportBytes)
        XCTAssertLessThan(long.count, AegisUiRuntimeLimits.reportBytes)
        notice(controller, "report", ["name": "big", "data": long])
        XCTAssertTrue(seen.reports.isEmpty)
        XCTAssertEqual(controller.failureCode, "invalid_message")
        XCTAssertEqual(seen.statuses.last, "failed:invalid_message")
    }

    func testAReportCountsUnescapedSlashes() throws {
        let seen = Seen()
        let controller = try controller(seen: seen)
        // 1500 slashes are 1502 bytes of compact JSON (under 2048); escaping `/` would double it to 3002.
        let slashes = String(repeating: "/", count: 1500)
        notice(controller, "report", ["name": "path", "data": slashes])
        XCTAssertEqual(seen.reports.map(\.0), ["path"])
        XCTAssertEqual(seen.reports.first?.1 as? String, slashes)
        XCTAssertNil(controller.failureCode)
    }

    func testDecimalReportUsesCompactJsonByteCount() throws {
        // 120 copies of 0.1 serialize to 481 bytes in compact JSON (not Foundation's 2401 bytes).
        let okDecimals = Array(repeating: 0.1, count: 120)
        let okSeen = Seen()
        let okController = try controller(seen: okSeen)
        okController.receivePageEnvelopeForTesting([
            "bridge_version": 1, "instance_id": "i", "session_id": "s", "execution_epoch": 1,
            "request_id": "dec-ok", "kind": "report",
            "payload": ["name": "readings", "data": okDecimals]
        ] as [String: Any])
        XCTAssertEqual(okSeen.reports.map(\.0), ["readings"])
        XCTAssertNil(okController.failureCode)

        // 600 copies of 0.1 serialize to 2401 bytes (> 2048) and must still fail with invalid_message.
        let bigDecimals = Array(repeating: 0.1, count: 600)
        let bigSeen = Seen()
        let bigController = try controller(seen: bigSeen)
        bigController.receivePageEnvelopeForTesting([
            "bridge_version": 1, "instance_id": "i", "session_id": "s", "execution_epoch": 1,
            "request_id": "dec-big", "kind": "report",
            "payload": ["name": "readings", "data": bigDecimals]
        ] as [String: Any])
        XCTAssertTrue(bigSeen.reports.isEmpty)
        XCTAssertEqual(bigController.failureCode, "invalid_message")
        XCTAssertEqual(bigSeen.statuses.last, "failed:invalid_message")
    }

    func testLowMaxContentHeightAndAutoHeightOff() throws {
        let capped = try controller(maxContentHeight: 100)
        markReady(capped)
        XCTAssertFalse(capped.hostControlsHeight)
        notice(capped, "content_size", ["height": 900, "width": 320])
        XCTAssertEqual(capped.contentHeight, 100)
        XCTAssertTrue(capped.isInternalScrollEnabled)

        let fixed = try controller(autoHeight: false)
        markReady(fixed)
        XCTAssertTrue(fixed.hostControlsHeight)
        XCTAssertTrue(fixed.isInternalScrollEnabled)
        notice(fixed, "content_size", ["height": 480, "width": 320])
        XCTAssertNil(fixed.contentHeight)

        // The first 2D runtime keeps its default layout even if autoHeight is false.
        let first = try controller(runtime: "aegis-quickjs-2d", autoHeight: false)
        XCTAssertFalse(first.hostControlsHeight)
        XCTAssertTrue(first.isInternalScrollEnabled)
    }

    func testHostOnlyMessagesFromThePageFailWithUnexpectedMessage() throws {
        for kind in ["environment", "state", "result", "pause", "resume", "dispose"] {
            let seen = Seen()
            let controller = try controller(seen: seen)
            notice(controller, kind, [:], request: "unexpected-\(kind)")
            XCTAssertEqual(controller.failureCode, "unexpected_message", kind)
            XCTAssertEqual(seen.statuses.last, "failed:unexpected_message", kind)
        }
    }

    func testLinkBeforeFirstFrameIsRejected() throws {
        let controller = try controller()
        var answers: [String: [String: Any]] = [:]
        controller.resultObserverForTesting = { request, value in answers[request] = value }
        notice(controller, "ready", [:], request: "runner-ready")
        notice(controller, "client_effect", ["name": "openUrl", "url": "https://docs.example/guide"], request: "between")
        XCTAssertEqual(answers["between"]?["ok"] as? Bool, false)
        XCTAssertEqual((answers["between"]?["error"] as? [String: String])?["code"], "effect_rejected")
        XCTAssertNil(controller.confirmationPrompt)

        notice(controller, "first_frame", ["state_revision": 0], request: "initial-frame")
        notice(controller, "client_effect", ["name": "openUrl", "url": "https://docs.example/guide"], request: "after")
        XCTAssertNotNil(controller.confirmationPrompt)
        controller.dispose()
    }

    func testAFailureCarriesTheCodeThePageReported() throws {
        let seen = Seen()
        let controller = try controller(seen: seen)
        notice(controller, "failed", ["code": "worker_timeout"])
        XCTAssertEqual(controller.failureCode, "worker_timeout")
        XCTAssertEqual(controller.status, "failed:worker_timeout")
        XCTAssertEqual(seen.statuses, ["failed:worker_timeout"])
        if case .failed = controller.phase {} else { XCTFail("phase is \(controller.phase)") }
        // Retrying starts clean.
        controller.unmount()
        XCTAssertNil(controller.failureCode)
        XCTAssertEqual(controller.status, "loading")
        XCTAssertEqual(seen.statuses, ["failed:worker_timeout", "loading"])
    }

    func testAFailureWithoutACodeIsPlainFailed() throws {
        let seen = Seen()
        let controller = try controller(seen: seen)
        notice(controller, "failed", [:])
        XCTAssertNil(controller.failureCode)
        XCTAssertEqual(seen.statuses, ["failed"])
    }

    func testARepeatedRequestIdIsARequestConflict() throws {
        let seen = Seen()
        let controller = try controller(seen: seen)
        let effect: [String: Any] = ["name": "openUrl", "url": "https://example.com/"]
        notice(controller, "client_effect", effect, request: "twice")
        notice(controller, "client_effect", effect, request: "twice")
        XCTAssertEqual(controller.failureCode, "request_conflict")
        XCTAssertEqual(seen.statuses.last, "failed:request_conflict")
    }

    func testDisposedIsReportedOnce() throws {
        let seen = Seen()
        let controller = try controller(seen: seen)
        controller.dispose()
        controller.dispose()
        XCTAssertEqual(controller.status, "disposed")
        XCTAssertEqual(seen.statuses, ["disposed"])
    }

    func testAnAppearanceOutOfRangeFailsWithInvalidEnvironment() throws {
        let seen = Seen()
        let controller = try controller(seen: seen, appearance: AegisAppearanceTests.sample())
        XCTAssertTrue(controller.textSizedByHost, "the appearance's text sizes replace Dynamic Type scaling")
        controller.updateAppearance(AegisAppearanceTests.sample(body: 20))
        XCTAssertNil(controller.failureCode)
        XCTAssertEqual(controller.appearance?.text.body, 20)
        controller.updateAppearance(AegisAppearanceTests.sample(body: 2))
        XCTAssertEqual(controller.failureCode, "invalid_environment")
        XCTAssertEqual(seen.statuses.last, "failed:invalid_environment")
    }

    func testWithoutAnAppearanceTheSdkKeepsScalingText() throws {
        let controller = try controller()
        XCTAssertFalse(controller.textSizedByHost)
        controller.updateAppearance(AegisAppearanceTests.sample())
        XCTAssertTrue(controller.textSizedByHost)
        controller.updateAppearance(nil)
        XCTAssertFalse(controller.textSizedByHost)
        // The first runtime has no appearance: giving it one changes nothing it does.
        let first = try self.controller(runtime: "aegis-quickjs-2d", appearance: AegisAppearanceTests.sample())
        XCTAssertFalse(first.textSizedByHost)
    }

    func testFirstRuntimeIgnoresOutOfRangeAppearance() throws {
        let seen = Seen()
        let invalid = AegisAppearanceTests.sample(body: 4)
        let first = try self.controller(runtime: "aegis-quickjs-2d", seen: seen, appearance: invalid)
        XCTAssertFalse(first.textSizedByHost)
        first.updateAppearance(AegisAppearanceTests.sample(body: 2))
        XCTAssertNil(first.failureCode)
        XCTAssertFalse(seen.statuses.contains("failed:invalid_environment"))
    }

    func testLowContrastAppearanceKeepsDynamicTypeScaling() throws {
        let seen = Seen()
        var lowContrast = AegisAppearanceTests.sample(body: 46)
        lowContrast.colors.text = lowContrast.colors.bg
        XCTAssertTrue(lowContrast.isValid)
        let controller = try self.controller(seen: seen, appearance: lowContrast)
        XCTAssertFalse(controller.textSizedByHost, "contrast fallback keeps Dynamic Type scaling active")
        XCTAssertNil(controller.failureCode)
        controller.updateAppearance(AegisAppearanceTests.sample())
        XCTAssertTrue(controller.textSizedByHost)
        controller.updateAppearance(lowContrast)
        XCTAssertFalse(controller.textSizedByHost)
        XCTAssertNil(controller.failureCode)
    }

    func testTheFirstRuntimeKeepsItsFixedHeight() throws {
        // Its page never sends `content_size`: the envelope schema refuses the kind before the Host
        // sees it. The surface then keeps the least height.
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope([
            "bridge_version": 1, "instance_id": "i", "session_id": "s", "execution_epoch": 1,
            "request_id": "r", "kind": "content_size", "payload": ["height": 480, "width": 320]
        ] as [String: Any]))
        let controller = try controller(runtime: "aegis-quickjs-2d")
        XCTAssertNil(controller.contentHeight)
        XCTAssertEqual(AegisController.minimumContentHeight, 220)
    }
}
#endif
