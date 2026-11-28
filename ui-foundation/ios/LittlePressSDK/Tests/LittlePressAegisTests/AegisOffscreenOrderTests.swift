import Foundation
@testable import LittlePressAegis
import XCTest

final class AegisOffscreenOrderTests: XCTestCase {
    func testKeepsTheLatestAndReleasesTheEarliestFirst() {
        var order = AegisOffscreenOrder<String>()
        for (index, item) in ["a", "b", "c"].enumerated() {
            order.left(item, at: UInt64(index))
        }
        XCTAssertEqual(order.due(keep: 3, keepMs: 1_000, now: 10), [])
        order.left("d", at: 11)
        order.left("e", at: 12)
        XCTAssertEqual(order.due(keep: 3, keepMs: 1_000, now: 12), ["a", "b"])
        XCTAssertEqual(order.count, 3)
    }

    func testOneThatComesBackLeavesTheCountAndCountsFromItsNextLeaving() {
        var order = AegisOffscreenOrder<String>()
        order.left("a", at: 0)
        order.left("b", at: 1)
        order.left("c", at: 2)
        XCTAssertTrue(order.returned("a"))
        XCTAssertFalse(order.returned("a"))
        order.left("d", at: 3)
        XCTAssertEqual(order.due(keep: 3, keepMs: 1_000, now: 3), [])
        // "b" leaves again: it is now the latest, so "c" is the earliest.
        order.left("b", at: 4)
        order.left("a", at: 5)
        XCTAssertEqual(order.due(keep: 3, keepMs: 1_000, now: 5), ["c"])
    }

    func testReleasesThoseAwayTooLongEvenUnderTheCount() {
        var order = AegisOffscreenOrder<String>()
        order.left("a", at: 0)
        order.left("b", at: 400)
        XCTAssertEqual(order.nextDue(keepMs: 1_000), 1_000)
        XCTAssertEqual(order.due(keep: 3, keepMs: 1_000, now: 999), [])
        XCTAssertEqual(order.due(keep: 3, keepMs: 1_000, now: 1_000), ["a"])
        XCTAssertEqual(order.nextDue(keepMs: 1_000), 1_400)
        XCTAssertEqual(order.due(keep: 3, keepMs: 1_000, now: 5_000), ["b"])
        XCTAssertNil(order.nextDue(keepMs: 1_000))
    }

    func testKeepZeroReleasesEveryOneThatLeaves() {
        var order = AegisOffscreenOrder<String>()
        order.left("a", at: 0)
        XCTAssertEqual(order.due(keep: 0, keepMs: UInt64.max, now: 0), ["a"])
    }

    func testNoTimeLimitNeverBecomesDueByTime() {
        var order = AegisOffscreenOrder<String>()
        order.left("a", at: 5)
        XCTAssertNil(order.nextDue(keepMs: UInt64.max))
        XCTAssertEqual(order.due(keep: 3, keepMs: UInt64.max, now: UInt64.max), [])
    }

    func testRemoveAllAndDrainEmptyIt() {
        var order = AegisOffscreenOrder<String>()
        order.left("a1", at: 0)
        order.left("b1", at: 1)
        order.left("a2", at: 2)
        XCTAssertEqual(order.removeAll { $0.hasPrefix("a") }, ["a1", "a2"])
        XCTAssertEqual(order.drain(), ["b1"])
        XCTAssertEqual(order.count, 0)
    }
}

#if os(iOS)
import LittlePressSurfaceSpec
import UIKit

@MainActor
@available(iOS 18.0, *)
final class AegisOffscreenPolicyTests: XCTestCase {
    override func tearDown() async throws {
        AegisOffscreen.resetForTesting()
        try await super.tearDown()
    }

    func testSnapshotHasContentRejectsSolidColorAndAcceptsVariedContent() {
        let solidRenderer = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64))
        let solid = solidRenderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
        XCTAssertFalse(AegisController.snapshotHasContent(solid))

        let variedRenderer = UIGraphicsImageRenderer(size: CGSize(width: 64, height: 64))
        let varied = variedRenderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
            UIColor.black.setFill()
            ctx.fill(CGRect(x: 20, y: 20, width: 24, height: 24))
        }
        XCTAssertTrue(AegisController.snapshotHasContent(varied))
    }

    func testOffscreenExpiryReleasesAfterKeepMsWithManualClock() async throws {
        var nowNs: UInt64 = 10_000_000_000
        var sleeps: [CheckedContinuation<Void, Never>] = []
        let clock = AegisClock(
            now: { nowNs },
            sleep: { _ in
                await withCheckedContinuation { continuation in
                    sleeps.append(continuation)
                }
            }
        )
        AegisOffscreen.resetForTesting(clock: clock)
        AegisOffscreen.keep = 3
        AegisOffscreen.keepMs = 5_000

        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-conformance", withExtension: "json", subdirectory: "Fixtures"))
        let corpus = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let base = try AegisArtifactDecoder.decode(JSONSerialization.data(withJSONObject: corpus["artifact"]!))
        let uiArtifact = AegisArtifact(
            schemaVersion: base.schemaVersion, artifactId: base.artifactId, artifactRevision: base.artifactRevision,
            runtime: AegisRuntimeReference(id: AegisUiRuntimeDecoder.runtimeId, version: "2.0.0", manifestSha256: base.runtime.manifestSha256),
            bridgeVersion: base.bridgeVersion, source: base.source, dependencies: base.dependencies,
            inputs: base.inputs, outputs: base.outputs, requiredActions: base.requiredActions,
            clientEffects: base.clientEffects, fallback: base.fallback
        )
        let config = AegisConfiguration(
            artifactBytes: Data(),
            policy: AegisHostPolicy(enabled: true, runtimes: [uiArtifact.runtime], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: "Fallback"),
            readSource: { _, _ in Data() },
            readRuntime: { _ in Data() },
            initialState: AegisSnapshot(revision: 0, inputs: [:]),
            actions: [:],
            setOutput: { _, _, _, _ in .rejected("unused") },
            openURL: { _ in false }
        )
        let controller = AegisController(configuration: config, clock: clock)
        controller.prepareInvocationsForTesting(artifact: uiArtifact, active: true)
        AegisOffscreen.left(controller, drawn: true)
        XCTAssertEqual(AegisOffscreen.trackedCountForTesting, 1)

        // Let the scheduled expiry Task enter `clock.sleep` before advancing the manual clock.
        for _ in 0..<20 where sleeps.isEmpty {
            await Task.yield()
        }
        XCTAssertFalse(sleeps.isEmpty, "expiry task should have armed a sleep")

        // Advance past keepMs (5s) and wake the expiry sleep.
        nowNs += 5_000_000_000
        let pending = sleeps
        sleeps.removeAll()
        for continuation in pending { continuation.resume() }
        for _ in 0..<20 where AegisOffscreen.trackedCountForTesting > 0 {
            await Task.yield()
        }
        XCTAssertEqual(AegisOffscreen.trackedCountForTesting, 0)
    }
}
#endif
