import CryptoKit
import Foundation
@testable import LittlePressAegis
import LittlePressSurfaceSpec
import XCTest

final class AegisRuntimeTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-runtime-conformance", withExtension: "json", subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    private func manifest(_ assets: [String: Data]) throws -> Data {
        func entry(_ role: String, _ key: String, _ media: String) -> [String: Any] {
            ["asset_key": key, "media_type": media, "size_bytes": assets[key]!.count, "sha256": digest(assets[key]!)]
        }
        return try JSONSerialization.data(withJSONObject: [
            "schema_version": "1.0", "runtime_id": "aegis-quickjs-2d", "runtime_version": "1.0.0", "bridge_version": 1,
            "assets": [
                "bootstrap_html": entry("bootstrap_html", "bootstrap.html", "text/html"),
                "bootstrap_script": entry("bootstrap_script", "bootstrap.js", "text/javascript"),
                "display_script": entry("display_script", "display.js", "text/javascript"),
                "worker_script": entry("worker_script", "worker.js", "text/javascript")
            ]
        ])
    }

    func testGeneratedSchemasRejectUnknownFieldsAndInvalidPayload() throws {
        let values = try fixture()
        let manifestData = try JSONSerialization.data(withJSONObject: values["manifest"]!)
        XCTAssertNoThrow(try AegisRuntimeDecoder.manifest(manifestData))
        var badManifest = try XCTUnwrap(values["manifest"] as? [String: Any])
        badManifest["extra"] = true
        XCTAssertThrowsError(try AegisRuntimeDecoder.manifest(JSONSerialization.data(withJSONObject: badManifest)))

        let envelope = try XCTUnwrap(values["envelope"] as? [String: Any])
        XCTAssertNoThrow(try AegisRuntimeDecoder.envelope(envelope))
        var bad = envelope
        bad["unknown"] = "secret"
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(bad))
        bad = envelope
        bad["kind"] = "set_output"
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(bad))
        bad = envelope
        bad["kind"] = "invoke"
        bad["payload"] = ["name": "device.open", "args": [:], "invocation_id": "请求-1"]
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(bad))
        bad["payload"] = ["name": "device.open", "args": [:], "invocation_id": "request-1", "secret": true]
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(bad))
        bad = envelope
        bad["execution_epoch"] = 0
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(bad))
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(["secret": Double.infinity]))
        XCTAssertThrowsError(try AegisRuntimeDecoder.manifest(Data([0xEF, 0xBB, 0xBF]) + manifestData))
        XCTAssertNoThrow(try AegisRuntimeDecoder.actionOutcome(values["action_outcome"] as! [String: Any]))
        XCTAssertTrue(AegisRuntimeDecoder.output("device-1", port: AegisPort(type: "string", nullable: false)))
        XCTAssertFalse(AegisRuntimeDecoder.output(NSNull(), port: AegisPort(type: "string", nullable: false)))
    }

    func testManifestSumAndByteHashBeforeContainer() async throws {
        let files: [String: Data] = [
            "bootstrap.html": Data("<html></html>".utf8),
            "bootstrap.js": Data("const boot = true;".utf8),
            "display.js": Data("const display = true;".utf8),
            "worker.js": Data("const worker = true;".utf8)
        ]
        let bytes = try manifest(files)
        let reference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0", manifestSha256: digest(bytes))
        let verified = try await VerifiedAegisAssets.load(reference: reference) { key in
            if key == "manifest.json" { return bytes }
            return files[key]!
        }
        XCTAssertEqual(verified.bootstrapHTML, files["bootstrap.html"])
        XCTAssertEqual(verified.workerSource, String(data: files["worker.js"]!, encoding: .utf8))
        // A verified manifest is reused; clear it to check the bytes again.
        VerifiedAegisAssetsCache.shared.removeAll()
        do {
            _ = try await VerifiedAegisAssets.load(reference: reference) { key in
                if key == "manifest.json" { return bytes }
                return key == "worker.js" ? Data("tampered".utf8) : files[key]!
            }
            XCTFail("Altered bytes must be rejected")
        } catch let error as AegisRuntimeLoadError { XCTAssertEqual(error, .invalidAsset) }

        var oversized = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        var assets = try XCTUnwrap(oversized["assets"] as? [String: [String: Any]])
        for role in assets.keys { assets[role]!["size_bytes"] = AegisRuntimeLimits.runtimeBytes / 2 }
        oversized["assets"] = assets
        XCTAssertThrowsError(try AegisRuntimeDecoder.manifest(JSONSerialization.data(withJSONObject: oversized)))
    }

    func testVerifiedRuntimeIsReusedAndFailuresAreNot() async throws {
        let files: [String: Data] = [
            "bootstrap.html": Data("<html>\(UUID().uuidString)</html>".utf8),
            "bootstrap.js": Data("boot".utf8),
            "display.js": Data("display".utf8),
            "worker.js": Data("worker".utf8)
        ]
        let bytes = try manifest(files)
        let reference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0", manifestSha256: digest(bytes))
        let reads = ReadCounter()
        do {
            _ = try await VerifiedAegisAssets.load(reference: reference) { key in
                await reads.add()
                if key == "manifest.json" { return bytes }
                return key == "worker.js" ? Data("tamper".utf8) : files[key]!
            }
            XCTFail("Altered bytes must be rejected")
        } catch let error as AegisRuntimeLoadError { XCTAssertEqual(error, .invalidAsset) }
        let failedReads = await reads.count
        let first = try await VerifiedAegisAssets.load(reference: reference) { key in
            await reads.add()
            return key == "manifest.json" ? bytes : files[key]!
        }
        let verifiedReads = await reads.count
        XCTAssertEqual(verifiedReads - failedReads, 5, "A failed verification is not reused")
        let second = try await VerifiedAegisAssets.load(reference: reference) { _ in
            await reads.add()
            throw AegisRuntimeLoadError.invalidAsset
        }
        let finalReads = await reads.count
        XCTAssertEqual(finalReads, verifiedReads, "A verified runtime is not read again")
        XCTAssertEqual(second.workerSource, first.workerSource)

        let cancelled = Task { () -> VerifiedAegisAssets in
            withUnsafeCurrentTask { $0?.cancel() }
            return try await VerifiedAegisAssets.load(reference: reference) { _ in Data() }
        }
        do { _ = try await cancelled.value; XCTFail("A cancelled load must not return the cached runtime") }
        catch let error as AegisRuntimeLoadError { XCTAssertEqual(error, .cancelled) }
    }

    func testWholeAssetPhaseTimesOutAndDiscardsLateReaderBytes() async throws {
        let files: [String: Data] = [
            "bootstrap.html": Data("<html></html>".utf8),
            "bootstrap.js": Data("boot".utf8),
            "display.js": Data("display".utf8),
            "worker.js": Data("worker".utf8)
        ]
        let bytes = try manifest(files)
        let reference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0", manifestSha256: digest(bytes))
        let gate = AssetReaderGate()
        let start = Date()
        do {
            _ = try await VerifiedAegisAssets.load(reference: reference, reader: { key in
                if key == "manifest.json" { return bytes }
                return await gate.wait()
            }, timeoutNanoseconds: 30_000_000)
            XCTFail("A stalled asset reader must time out")
        } catch let error as AegisRuntimeLoadError {
            XCTAssertEqual(error, .timeout)
        }
        XCTAssertLessThan(Date().timeIntervalSince(start), 1)
        await gate.release(files["bootstrap.html"]!)
    }

    func testAssetDeadlineCoversManifestAndAllFourFiles() async throws {
        let files: [String: Data] = [
            "bootstrap.html": Data("<html></html>".utf8),
            "bootstrap.js": Data("boot".utf8),
            "display.js": Data("display".utf8),
            "worker.js": Data("worker".utf8)
        ]
        let bytes = try manifest(files)
        let reference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0", manifestSha256: digest(bytes))
        do {
            _ = try await VerifiedAegisAssets.load(reference: reference, reader: { key in
                try await Task.sleep(nanoseconds: 20_000_000)
                return key == "manifest.json" ? bytes : files[key]!
            }, timeoutNanoseconds: 60_000_000)
            XCTFail("Each file must not receive a fresh asset-phase deadline")
        } catch let error as AegisRuntimeLoadError {
            XCTAssertEqual(error, .timeout)
        }
    }

    func testCancellingAssetLoadSettlesWhileReaderIgnoresCancellation() async throws {
        let files: [String: Data] = [
            "bootstrap.html": Data("<html></html>".utf8),
            "bootstrap.js": Data("boot".utf8),
            "display.js": Data("display".utf8),
            "worker.js": Data("worker".utf8)
        ]
        let bytes = try manifest(files)
        let reference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0", manifestSha256: digest(bytes))
        let gate = AssetReaderGate()
        let load = Task {
            try await VerifiedAegisAssets.load(reference: reference, reader: { key in
                if key == "manifest.json" { return bytes }
                return await gate.wait()
            })
        }
        await gate.waitUntilEntered()
        let start = Date()
        load.cancel()
        let settled = expectation(description: "cancelled asset load settles before Reader returns")
        let observer = Task {
            do {
                _ = try await load.value
                XCTFail("Cancelled load must settle")
            } catch let error as AegisRuntimeLoadError {
                XCTAssertEqual(error, .cancelled)
            } catch {
                XCTFail("Unexpected cancellation error: \(error)")
            }
            settled.fulfill()
        }
        await fulfillment(of: [settled], timeout: 0.5)
        XCTAssertLessThan(Date().timeIntervalSince(start), 1)
        await gate.release(files["bootstrap.html"]!)
        _ = await observer.value
    }

    #if os(iOS)
    @MainActor @available(iOS 18.0, *)
    func testOldAssetFailureCannotReplaceRetriedWebView() async throws {
        let files: [String: Data] = [
            "bootstrap.html": Data("<html></html>".utf8),
            "bootstrap.js": Data("boot".utf8),
            "display.js": Data("display".utf8),
            "worker.js": Data("worker".utf8)
        ]
        let manifestBytes = try manifest(files)
        let reference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0",
                                                manifestSha256: digest(manifestBytes))
        let fixtureURL = try XCTUnwrap(Bundle.module.url(forResource: "aegis-conformance", withExtension: "json", subdirectory: "Fixtures"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixtureURL)) as? [String: Any])
        let source = Data(try XCTUnwrap(fixture["source_text"] as? String).utf8)
        var artifact = try XCTUnwrap(fixture["artifact"] as? [String: Any])
        artifact["runtime"] = ["id": reference.id, "version": reference.version,
                               "manifest_sha256": reference.manifestSha256]
        let artifactBytes = try JSONSerialization.data(withJSONObject: artifact)
        let runtimeReader = RetryRuntimeReader(manifest: manifestBytes, files: files)
        let controller = AegisController(configuration: AegisConfiguration(
            artifactBytes: artifactBytes,
            policy: AegisHostPolicy(enabled: true, runtimes: [reference],
                                      surfaceActions: ["device.open"], registeredActions: ["device.open"],
                                      clientEffects: ["openUrl"], fallbackText: "Unavailable"),
            readSource: { _, _ in source },
            readRuntime: { key in try await runtimeReader.read(key) },
            initialState: AegisSnapshot(revision: 0, inputs: [:]), actions: [:],
            setOutput: { _, _, _, _ in .rejected("unused") }, openURL: { _ in false }
        ))
        controller.start()
        await runtimeReader.waitUntilFirstRead()
        controller.retry()
        for _ in 0..<100 where controller.webView == nil {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertNotNil(controller.webView, "retry did not finish verifying the second asset set")
        await runtimeReader.failFirstRead()
        try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertNotNil(controller.webView, "retired read failure destroyed the newer WebView")
        XCTAssertEqual(controller.phase, .loading)
        controller.dispose()
    }
    #endif

    func testSparseStateAndPresentPortValidation() throws {
        let artifact = AegisArtifact(
            schemaVersion: "1.0", artifactId: "sparse-test", artifactRevision: 0,
            runtime: AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0",
                                             manifestSha256: String(repeating: "a", count: 64)),
            bridgeVersion: 1,
            source: AegisSourceReference(assetKey: "source.js", mediaType: "text/javascript",
                                           sizeBytes: 1, sha256: String(repeating: "b", count: 64)),
            dependencies: [],
            inputs: ["name": AegisPort(type: "string", nullable: false),
                     "optional": AegisPort(type: "number", nullable: true)],
            outputs: [:], requiredActions: [], clientEffects: [], fallback: AegisFallback(text: "Unavailable")
        )
        XCTAssertNoThrow(try AegisRuntimeDecoder.state(revision: 0, inputs: [:], artifact: artifact))
        XCTAssertNoThrow(try AegisRuntimeDecoder.state(revision: 1, inputs: ["name": "A"], artifact: artifact))
        XCTAssertNoThrow(try AegisRuntimeDecoder.state(revision: 2, inputs: ["optional": NSNull()], artifact: artifact))
        XCTAssertThrowsError(try AegisRuntimeDecoder.state(revision: 3, inputs: ["name": NSNull()], artifact: artifact))
        XCTAssertThrowsError(try AegisRuntimeDecoder.state(revision: 4, inputs: ["optional": "wrong"], artifact: artifact))
        XCTAssertThrowsError(try AegisRuntimeDecoder.state(revision: 5, inputs: ["unknown": "A"], artifact: artifact))
    }
}

#if os(iOS)
private actor RetryRuntimeReader {
    let manifest: Data
    let files: [String: Data]
    private var calls = 0
    private var firstRead: CheckedContinuation<Void, Error>?
    private var entered: CheckedContinuation<Void, Never>?
    private var firstStarted = false

    init(manifest: Data, files: [String: Data]) {
        self.manifest = manifest
        self.files = files
    }

    func read(_ key: String) async throws -> Data {
        if key != "manifest.json" { return files[key]! }
        calls += 1
        if calls > 1 { return manifest }
        firstStarted = true
        entered?.resume(); entered = nil
        try await withCheckedThrowingContinuation { firstRead = $0 }
        throw AegisRuntimeLoadError.invalidManifest
    }

    func waitUntilFirstRead() async {
        if firstStarted { return }
        await withCheckedContinuation { entered = $0 }
    }

    func failFirstRead() {
        firstRead?.resume(returning: ())
        firstRead = nil
    }
}
#endif

private actor ReadCounter {
    private(set) var count = 0
    func add() { count += 1 }
}

private actor AssetReaderGate {
    private var continuation: CheckedContinuation<Data, Never>?
    private var entered: CheckedContinuation<Void, Never>?
    private var started = false

    func wait() async -> Data {
        started = true
        entered?.resume(); entered = nil
        return await withCheckedContinuation { continuation = $0 }
    }

    func waitUntilEntered() async {
        if started { return }
        await withCheckedContinuation { entered = $0 }
    }

    func release(_ bytes: Data) {
        continuation?.resume(returning: bytes)
        continuation = nil
    }
}
