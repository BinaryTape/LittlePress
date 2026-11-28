import CryptoKit
import Foundation
@testable import LittlePressAegis
import LittlePressSurfaceSpec
import XCTest

/// The `aegis-quickjs-ui` runtime: its manifest, and modules read only when asked for and checked
/// first. The same cases as Android's `AegisUiRuntimeAssetsTest`.
final class AegisUiRuntimeTests: XCTestCase {
    private final class Reads: @unchecked Sendable {
        private let lock = NSLock()
        private var keys: [String] = []
        func add(_ key: String) { lock.lock(); keys.append(key); lock.unlock() }
        func count(_ key: String? = nil) -> Int {
            lock.lock(); defer { lock.unlock() }
            return key.map { wanted in keys.filter { $0 == wanted }.count } ?? keys.count
        }
    }

    private func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    /// A runtime of tiny files with one module. `listed` is what the manifest says about the
    /// module; `module` is what the reader returns for it.
    private func fixture(module: Data = Data("globalThis.scene = 1;".utf8), listed: Data? = nil,
                         moduleKey: String = "scene3d.js", moduleMedia: String = "text/javascript",
                         version: String = "2.0.0", pagePolicy: Bool = true)
        throws -> (reference: AegisRuntimeReference, files: [String: Data]) {
        var files: [String: Data] = [
            // Unique, so the process-wide cache of verified runtimes never answers for another test.
            "bootstrap.html": Data("<html>\(pagePolicy ? "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\">" : "")<!-- \(UUID().uuidString) --></html>".utf8),
            "bootstrap.js": Data("void 0;".utf8),
            "display.js": Data("void 0;".utf8),
            "worker.js": Data("void 0;".utf8)
        ]
        func entry(_ key: String, _ media: String, _ bytes: Data) -> [String: Any] {
            ["asset_key": key, "media_type": media, "size_bytes": bytes.count, "sha256": digest(bytes)]
        }
        var object: [String: Any] = [
            "schema_version": "1.0", "runtime_id": "aegis-quickjs-ui", "runtime_version": version, "bridge_version": 1,
            "assets": [
                "bootstrap_html": entry("bootstrap.html", "text/html", files["bootstrap.html"]!),
                "bootstrap_script": entry("bootstrap.js", "text/javascript", files["bootstrap.js"]!),
                "display_script": entry("display.js", "text/javascript", files["display.js"]!),
                "worker_script": entry("worker.js", "text/javascript", files["worker.js"]!)
            ],
            "modules": [entry(moduleKey, moduleMedia, listed ?? module)]
        ]
        if version != "2.0.0" {
            object["image_limits"] = ["max_bytes": 2_097_152, "total_bytes": 6_291_456, "max_pixels": 4_000_000,
                                      "max_side": 4096, "max_keys": 8, "max_nodes": 24, "media_types": ["image/png"]]
        }
        let manifest = try JSONSerialization.data(withJSONObject: object)
        // The fixed files win when a test names its module after one of them.
        if files[moduleKey] == nil { files[moduleKey] = module }
        files["manifest.json"] = manifest
        return (AegisRuntimeReference(id: "aegis-quickjs-ui", version: version, manifestSha256: digest(manifest)), files)
    }

    private func reader(_ files: [String: Data], reads: Reads? = nil) -> VerifiedAegisAssets.Reader {
        { key in
            reads?.add(key)
            guard let bytes = files[key] else { throw CocoaError(.fileNoSuchFile) }
            return bytes
        }
    }

    private func code(_ work: () async throws -> String) async -> String {
        do { _ = try await work(); return "ok" }
        catch let error as AegisModuleReadError { return error.rawValue }
        catch { return "other" }
    }

    func testThePackagedManifestDecodes() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-quickjs-ui-manifest", withExtension: "json", subdirectory: "Fixtures"))
        let bytes = try Data(contentsOf: url)
        let manifest = try AegisUiRuntimeDecoder.manifest(bytes)
        XCTAssertEqual(manifest.runtimeId, AegisUiRuntimeDecoder.runtimeId)
        XCTAssertEqual(manifest.runtimeVersion, "2.0.0")
        XCTAssertEqual(manifest.modules.map(\.assetKey), ["scene3d.js"])
        // The first runtime's schemas name another runtime and have no `modules`, so they refuse it.
        XCTAssertThrowsError(try AegisRuntimeDecoder.manifest(bytes))
    }

    func testAfterTwoZeroThePageServesTheDisplayAndWorkerInsteadOfTheLaunch() async throws {
        let (frozen, frozenFiles) = try fixture()
        let old = try await VerifiedAegisAssets.load(reference: frozen, reader: reader(frozenFiles))
        XCTAssertFalse(old.servesScripts)
        let (current, files) = try fixture(version: "2.1.0")
        let runtime = try await VerifiedAegisAssets.load(reference: current, reader: reader(files))
        XCTAssertTrue(runtime.servesScripts)
        XCTAssertEqual(runtime.displayScript, files["display.js"])
        XCTAssertEqual(runtime.workerScript, files["worker.js"])
    }

    func testTheServedWorkerCarriesThePagePolicyAndTheFrozenRuntimeServesNoScripts() async throws {
        let (frozen, frozenFiles) = try fixture()
        let old = try await VerifiedAegisAssets.load(reference: frozen, reader: reader(frozenFiles))
        XCTAssertEqual(old.served(path: "/bootstrap.html")?.media, "text/html")
        XCTAssertNil(old.served(path: "/display.js"))
        XCTAssertNil(old.served(path: "/worker.js"))

        let (current, files) = try fixture(version: "2.1.0")
        let runtime = try await VerifiedAegisAssets.load(reference: current, reader: reader(files))
        let worker = try XCTUnwrap(runtime.served(path: "/worker.js"))
        // A Worker started from a URL takes its policy from its response, not from the page.
        XCTAssertEqual(worker.headers, ["Content-Security-Policy": "default-src 'none'"])
        XCTAssertEqual(worker.bytes, files["worker.js"])
        XCTAssertEqual(runtime.served(path: "/display.js")?.headers, [:])
        XCTAssertNil(runtime.served(path: "/manifest.json"))
        XCTAssertNil(runtime.served(path: "/scene3d.js"))
    }

    func testAServingRuntimeWithoutAPagePolicyIsRefused() async throws {
        let (current, files) = try fixture(version: "2.1.0", pagePolicy: false)
        do {
            _ = try await VerifiedAegisAssets.load(reference: current, reader: reader(files))
            XCTFail("a 2.1.0 page without a policy must not load")
        } catch {}
        // The frozen runtime serves no scripts and needs no policy.
        let (frozen, frozenFiles) = try fixture(pagePolicy: false)
        let old = try await VerifiedAegisAssets.load(reference: frozen, reader: reader(frozenFiles))
        XCTAssertTrue(old.displayScript.isEmpty)
        XCTAssertNil(VerifiedAegisAssets.pagePolicy(Data("<html></html>".utf8)))
        XCTAssertNil(VerifiedAegisAssets.pagePolicy(Data("<meta http-equiv=\"Content-Security-Policy\" content=\"\">".utf8)))
        XCTAssertEqual(VerifiedAegisAssets.pagePolicy(Data("<meta http-equiv=\"Content-Security-Policy\" content=\"a; b\">".utf8)), "a; b")
    }

    func testTheFixedFilesAreVerifiedAndModulesWaitUntilAskedFor() async throws {
        let (reference, files) = try fixture()
        let reads = Reads()
        let read = reader(files, reads: reads)
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: read)
        XCTAssertTrue(runtime.ui)
        XCTAssertEqual(Set(runtime.modules.keys), ["scene3d.js"])
        XCTAssertEqual(reads.count("scene3d.js"), 0)
        let first = try await runtime.module("scene3d.js", reader: read)
        XCTAssertEqual(first, "globalThis.scene = 1;")
        XCTAssertEqual(reads.count("scene3d.js"), 1)
        // A second request is answered from the checked copy.
        _ = try await runtime.module("scene3d.js", reader: read)
        XCTAssertEqual(reads.count("scene3d.js"), 1)
    }

    func testTheFirstRuntimeStillLoadsWithoutModules() async throws {
        let files: [String: Data] = [
            "bootstrap.html": Data("<html><!-- \(UUID().uuidString) --></html>".utf8),
            "bootstrap.js": Data("void 0;".utf8), "display.js": Data("void 0;".utf8), "worker.js": Data("void 0;".utf8)
        ]
        func entry(_ key: String, _ media: String) -> [String: Any] {
            ["asset_key": key, "media_type": media, "size_bytes": files[key]!.count, "sha256": digest(files[key]!)]
        }
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schema_version": "1.0", "runtime_id": "aegis-quickjs-2d", "runtime_version": "1.0.0", "bridge_version": 1,
            "assets": [
                "bootstrap_html": entry("bootstrap.html", "text/html"), "bootstrap_script": entry("bootstrap.js", "text/javascript"),
                "display_script": entry("display.js", "text/javascript"), "worker_script": entry("worker.js", "text/javascript")
            ]
        ] as [String: Any])
        let all = files.merging(["manifest.json": manifest]) { first, _ in first }
        let reference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0", manifestSha256: digest(manifest))
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: reader(all))
        XCTAssertFalse(runtime.ui)
        XCTAssertTrue(runtime.modules.isEmpty)
        let asked = await code { try await runtime.module("scene3d.js", reader: self.reader(all)) }
        XCTAssertEqual(asked, "module_unavailable")
    }

    func testAManifestOfOneRuntimeIsRefusedUnderTheOthersName() async throws {
        let (reference, files) = try fixture()
        let renamed = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "2.0.0", manifestSha256: reference.manifestSha256)
        do {
            _ = try await VerifiedAegisAssets.load(reference: renamed, reader: reader(files))
            XCTFail("a ui manifest loaded as the first runtime")
        } catch { XCTAssertEqual(error as? AegisRuntimeLoadError, .invalidManifest) }
    }

    func testAModuleThatDoesNotMatchTheManifestNeverReachesThePage() async throws {
        let (reference, files) = try fixture(module: Data("globalThis.other = 1;".utf8), listed: Data("globalThis.scene = 1;".utf8))
        let read = reader(files)
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: read)
        let result = await code { try await runtime.module("scene3d.js", reader: read) }
        XCTAssertEqual(result, "asset_hash_mismatch")
        XCTAssertNil(runtime.moduleSources.value(for: "scene3d.js"))
    }

    func testOnlyModulesTheManifestNamesCanBeAskedFor() async throws {
        let (reference, files) = try fixture()
        let reads = Reads()
        let read = reader(files, reads: reads)
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: read)
        let before = reads.count()
        let result = await code { try await runtime.module("worker.js", reader: read) }
        XCTAssertEqual(result, "module_unavailable")
        XCTAssertEqual(reads.count(), before)
    }

    func testAModuleMustBeAScriptWithANameOfItsOwn() async throws {
        for (key, media) in [("scene3d.js", "text/html"), ("scene3d.html", "text/javascript"), ("worker.js", "text/javascript")] {
            let (reference, files) = try fixture(moduleKey: key, moduleMedia: media)
            do {
                _ = try await VerifiedAegisAssets.load(reference: reference, reader: reader(files))
                XCTFail("\(key) as \(media) loaded")
            } catch { XCTAssertEqual(error as? AegisRuntimeLoadError, .invalidManifest, "\(key) as \(media)") }
        }
    }

    func testAModuleThatCannotBeGivenSaysWhyAsTheWebHostDoes() async throws {
        let (reference, files) = try fixture()
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: reader(files))
        let listed = try XCTUnwrap(files["scene3d.js"])
        func read(_ key: String = "scene3d.js", _ answer: @escaping @Sendable () async throws -> Data) async -> String {
            await code { try await runtime.module(key, reader: { _ in try await answer() }, timeoutNanoseconds: 50_000_000) }
        }
        let unavailable = await read("other.js") { listed }
        XCTAssertEqual(unavailable, "module_unavailable")
        let failed = await read { throw CocoaError(.fileNoSuchFile) }
        XCTAssertEqual(failed, "asset_read_failed")
        // A reader that never answers and ignores cancellation: the call still settles at the deadline.
        let timedOut = await read {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            return listed
        }
        XCTAssertEqual(timedOut, "asset_timeout")
        let longer = await read { listed + Data([32]) }
        XCTAssertEqual(longer, "asset_too_large")
        let shorter = await read { Data(listed.dropLast()) }
        XCTAssertEqual(shorter, "asset_length_mismatch")
        let altered = Data([UInt8(ascii: "G")]) + listed.dropFirst()
        let changed = await read { altered }
        XCTAssertEqual(changed, "asset_hash_mismatch")
        XCTAssertNil(runtime.moduleSources.value(for: "scene3d.js"))
    }

    func testACancelledModuleReadSaysCancelled() async throws {
        let (reference, files) = try fixture()
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: reader(files))
        let listed = try XCTUnwrap(files["scene3d.js"])
        let task = Task { () -> String in
            await self.code {
                try await runtime.module("scene3d.js", reader: { _ in
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                    return listed
                }, timeoutNanoseconds: 5_000_000_000)
            }
        }
        try await Task.sleep(nanoseconds: 50_000_000)
        task.cancel()
        let result = await task.value
        XCTAssertEqual(result, "cancelled")
        XCTAssertNil(runtime.moduleSources.value(for: "scene3d.js"))
    }

    func testAModuleThatIsNotUtf8IsAnEncodingFailure() async throws {
        let (reference, files) = try fixture(module: Data([0x67, 0xC3, 0x28]))
        let read = reader(files)
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: read)
        let result = await code { try await runtime.module("scene3d.js", reader: read) }
        XCTAssertEqual(result, "asset_encoding")
    }

    func testTheUiRuntimeMayBeLargerThanTheFirstRuntimesBudget() async throws {
        // Two 3 MiB scripts: together over the first runtime's 5 MiB, inside this runtime's 8 MiB.
        // (One file may not pass 5 MiB in either runtime: the shared asset schema says so.)
        let display = Data(repeating: UInt8(ascii: " "), count: 3 * 1024 * 1024)
        let worker = Data(repeating: UInt8(ascii: "\n"), count: 3 * 1024 * 1024)
        var files: [String: Data] = [
            "bootstrap.html": Data("<html><!-- \(UUID().uuidString) --></html>".utf8),
            "bootstrap.js": Data("void 0;".utf8), "display.js": display, "worker.js": worker
        ]
        func entry(_ key: String, _ media: String) -> [String: Any] {
            ["asset_key": key, "media_type": media, "size_bytes": files[key]!.count, "sha256": digest(files[key]!)]
        }
        let manifest = try JSONSerialization.data(withJSONObject: [
            "schema_version": "1.0", "runtime_id": "aegis-quickjs-ui", "runtime_version": "2.0.0", "bridge_version": 1,
            "assets": [
                "bootstrap_html": entry("bootstrap.html", "text/html"), "bootstrap_script": entry("bootstrap.js", "text/javascript"),
                "display_script": entry("display.js", "text/javascript"), "worker_script": entry("worker.js", "text/javascript")
            ],
            "modules": [] as [Any]
        ] as [String: Any])
        files["manifest.json"] = manifest
        let reference = AegisRuntimeReference(id: "aegis-quickjs-ui", version: "2.0.0", manifestSha256: digest(manifest))
        let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: reader(files))
        XCTAssertEqual(runtime.displaySource.utf8.count + runtime.workerSource.utf8.count, 6 * 1024 * 1024)
        // The same files under the first runtime's name are over its budget.
        let old = try JSONSerialization.data(withJSONObject: [
            "schema_version": "1.0", "runtime_id": "aegis-quickjs-2d", "runtime_version": "1.0.0", "bridge_version": 1,
            "assets": [
                "bootstrap_html": entry("bootstrap.html", "text/html"), "bootstrap_script": entry("bootstrap.js", "text/javascript"),
                "display_script": entry("display.js", "text/javascript"), "worker_script": entry("worker.js", "text/javascript")
            ]
        ] as [String: Any])
        files["manifest.json"] = old
        let oldReference = AegisRuntimeReference(id: "aegis-quickjs-2d", version: "1.0.0", manifestSha256: digest(old))
        do {
            _ = try await VerifiedAegisAssets.load(reference: oldReference, reader: reader(files))
            XCTFail("6 MiB loaded as the first runtime")
        } catch { XCTAssertEqual(error as? AegisRuntimeLoadError, .invalidManifest) }
    }

    func testTheUiEnvelopeAddsReportContentSizeAndEnvironment() throws {
        func envelope(_ kind: String, _ payload: [String: Any]) -> [String: Any] {
            ["bridge_version": 1, "instance_id": "i-1", "session_id": "s-1", "execution_epoch": 1,
             "request_id": "r-1", "kind": kind, "payload": payload]
        }
        let report = envelope("report", ["name": "score", "data": ["value": 3]])
        let size = envelope("content_size", ["height": 480, "width": 320])
        XCTAssertNoThrow(try AegisUiRuntimeDecoder.envelope(report))
        XCTAssertNoThrow(try AegisUiRuntimeDecoder.envelope(size))
        // The first runtime has neither kind.
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(report))
        XCTAssertThrowsError(try AegisRuntimeDecoder.envelope(size))
        XCTAssertThrowsError(try AegisUiRuntimeDecoder.envelope(envelope("content_size", ["height": -1, "width": 320])))
        XCTAssertNoThrow(try AegisUiRuntimeDecoder.environment(["theme": "dark", "locale": "zh-CN", "reducedMotion": false]))
        XCTAssertThrowsError(try AegisUiRuntimeDecoder.environment(["theme": "sepia", "locale": "zh-CN", "reducedMotion": false])) {
            XCTAssertEqual($0 as? AegisRuntimeDecodeError, .invalidEnvironment)
        }
    }
}
