import CryptoKit
import Foundation
@testable import LittlePressAegis
@testable import LittlePressSurfaceSpec
import XCTest

/// The shared `aegis-quickjs-ui` Host conformance set, `aegis-ui-host-conformance.json`, copied into
/// this bundle by `ui-foundation/surface/scripts/sync-mobile-test-fixtures.py`. The Web and Android Host
/// tests read the same file. Each case is held to the file's expectation, changed only by the file's
/// own exceptions for iOS. Host cases drive a real `AegisController` without a web view (iOS only);
/// the contract and module cases also run in `swift test` on macOS.
final class AegisUiHostConformanceTests: XCTestCase {
    static let platform = "ios"

    static func corpus() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-ui-host-conformance", withExtension: "json",
                                                  subdirectory: "Fixtures"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    static func cases(_ corpus: [String: Any], _ section: String) throws -> [[String: Any]] {
        try XCTUnwrap(corpus[section] as? [[String: Any]], section)
    }

    /// Whether iOS runs the case; the file must say why for a case it cannot reach.
    static func exercised(_ entry: [String: Any], label: String? = nil) -> Bool {
        guard let reason = (entry["not_exercised"] as? [String: Any])?[platform] else { return true }
        let name = label ?? (entry["name"] as? String ?? "?")
        XCTAssertFalse((reason as? String ?? "").trimmingCharacters(in: .whitespaces).isEmpty,
                       "\(name): the file says why iOS does not run it")
        return false
    }

    /// The case's expectation with the iOS exception applied. Every exception gives its reason.
    static func expected(_ entry: [String: Any], base: [String: Any]? = nil) -> [String: Any] {
        var result = base ?? (entry["expect"] as? [String: Any] ?? [:])
        guard let exception = (entry["exceptions"] as? [String: Any])?[platform] as? [String: Any] else { return result }
        XCTAssertFalse((exception["reason"] as? String ?? "").trimmingCharacters(in: .whitespaces).isEmpty,
                       "\(entry["name"] ?? "?"): the exception gives a reason")
        for (key, value) in exception where key != "reason" { result[key] = value }
        return result
    }

    /// Canonical JSON, to compare decoded and built values by content.
    static func canonical(_ value: Any) -> String {
        let data = AegisUiRuntimeDecoder.compactJSONData(value)
        return data.flatMap { String(data: $0, encoding: .utf8) } ?? "<not JSON>"
    }

    private static func changed(_ base: Any, _ changes: [[String: Any]]) -> Any {
        func apply(_ node: Any, _ path: ArraySlice<Any>, _ change: [String: Any]) -> Any {
            let last = path.count == 1
            if var object = node as? [String: Any], let key = path.first as? String {
                if last, change["remove"] as? Bool == true { object.removeValue(forKey: key) }
                else { object[key] = last ? change["value"]! : apply(object[key]!, path.dropFirst(), change) }
                return object
            }
            if var array = node as? [Any], let index = path.first as? Int {
                array[index] = last ? change["value"]! : apply(array[index], path.dropFirst(), change)
                return array
            }
            return node
        }
        return changes.reduce(base) { value, change in apply(value, ArraySlice(change["path"] as! [Any]), change) }
    }

    func testTheLimitsAreTheGeneratedLimits() throws {
        let limits = try XCTUnwrap(Self.corpus()["limits"] as? [String: Int])
        XCTAssertEqual(limits["manifest_bytes"], AegisUiRuntimeLimits.manifestBytes)
        XCTAssertEqual(limits["runtime_bytes"], AegisUiRuntimeLimits.runtimeBytes)
        // One file may not pass the shared asset schema's 5 MiB, in either runtime.
        XCTAssertEqual(limits["asset_bytes"], AegisRuntimeLimits.runtimeBytes)
        XCTAssertEqual(limits["modules"], AegisUiRuntimeLimits.modules)
        XCTAssertEqual(limits["message_bytes"], AegisUiRuntimeLimits.messageBytes)
        XCTAssertEqual(limits["report_bytes"], AegisUiRuntimeLimits.reportBytes)
        XCTAssertEqual(limits["content_extent"], AegisUiRuntimeLimits.contentExtent)
        XCTAssertEqual(limits["first_frame_ms"], AegisUiRuntimeLimits.firstFrameMs)
        // The controller's first-frame timer uses the first runtime's constant for both runtimes.
        XCTAssertEqual(limits["first_frame_ms"], AegisRuntimeLimits.firstFrameMs)
        XCTAssertEqual(limits["action_pending"], AegisUiRuntimeLimits.actionPending)
        XCTAssertEqual(limits["invocation_records"], AegisUiRuntimeLimits.invocationRecords)
        // `default_max_content_height` and `executable_request_ids` are exercised by host cases.
    }

    func testManifestCases() throws {
        let corpus = try Self.corpus()
        for entry in try Self.cases(corpus, "manifest_cases") {
            let manifest = Self.changed(corpus["manifest"]!, entry["changes"] as! [[String: Any]])
            let bytes = try JSONSerialization.data(withJSONObject: manifest)
            let valid = (try? AegisUiRuntimeDecoder.manifest(bytes)) != nil
            XCTAssertEqual(valid, Self.expected(entry, base: entry)["valid"] as? Bool, entry["name"] as! String)
        }
    }

    func testEnvelopeCases() throws {
        let corpus = try Self.corpus()
        let identity = try XCTUnwrap(corpus["envelope_identity"] as? [String: Any])
        for entry in try Self.cases(corpus, "envelope_cases") {
            let name = entry["name"] as! String
            if let bytes = entry["data_bytes"] as? Int {
                let data = (entry["payload"] as! [String: Any])["data"]!
                let text = try XCTUnwrap(AegisUiRuntimeDecoder.compactJSONData(data))
                XCTAssertEqual(text.count, bytes, name)
            }
            var message = identity
            message["kind"] = entry["kind"]
            message["payload"] = entry["payload"]
            let valid = (try? AegisUiRuntimeDecoder.envelope(message)) != nil
            XCTAssertEqual(valid, Self.expected(entry, base: entry)["valid"] as? Bool, name)
        }
    }

    private final class Reads: @unchecked Sendable {
        private let lock = NSLock()
        private var count = 0
        var loaded = false
        func add() { lock.lock(); if loaded { count += 1 }; lock.unlock() }
        var total: Int { lock.lock(); defer { lock.unlock() }; return count }
    }

    private static func bytes(_ spec: [String: Any]) -> Data {
        if let text = spec["text"] as? String { return Data(text.utf8) }
        let hex = spec["hex"] as! String
        return Data(stride(from: 0, to: hex.count, by: 2).map { offset in
            let start = hex.index(hex.startIndex, offsetBy: offset)
            return UInt8(hex[start..<hex.index(start, offsetBy: 2)], radix: 16)!
        })
    }

    private static func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    /// What `AegisController.requestModule` answers the page and tells the Host, after the request check.
    func testModuleCases() async throws {
        for entry in try Self.cases(Self.corpus(), "module_cases") where Self.exercised(entry) {
            let name = entry["name"] as! String
            let listed = Self.bytes(entry["listed"] as! [String: Any])
            let reader = entry["reader"] as! [String: Any]
            let answer: Data? = reader["fails"] as? Bool == true ? nil : Self.bytes(reader)
            let files: [String: Data] = [
                // Unique, so the process-wide cache of verified runtimes never answers for another case.
                "bootstrap.html": Data("<html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\"><!-- \(UUID().uuidString) --></html>".utf8),
                "bootstrap.js": Data("void 0;".utf8), "display.js": Data("void 0;".utf8), "worker.js": Data("void 0;".utf8)
            ]
            func item(_ key: String, _ media: String, _ bytes: Data) -> [String: Any] {
                ["asset_key": key, "media_type": media, "size_bytes": bytes.count, "sha256": Self.digest(bytes)]
            }
            let manifest = try JSONSerialization.data(withJSONObject: [
                "schema_version": "1.0", "runtime_id": "aegis-quickjs-ui", "runtime_version": "2.0.0", "bridge_version": 1,
                "assets": [
                    "bootstrap_html": item("bootstrap.html", "text/html", files["bootstrap.html"]!),
                    "bootstrap_script": item("bootstrap.js", "text/javascript", files["bootstrap.js"]!),
                    "display_script": item("display.js", "text/javascript", files["display.js"]!),
                    "worker_script": item("worker.js", "text/javascript", files["worker.js"]!)
                ],
                "modules": [item("scene3d.js", "text/javascript", listed)]
            ] as [String: Any])
            let reads = Reads()
            let read: VerifiedAegisAssets.Reader = { key in
                reads.add()
                if key == "manifest.json" { return manifest }
                if !reads.loaded, let file = files[key] { return file }
                guard let answer else { throw CocoaError(.fileNoSuchFile) }
                return answer
            }
            let reference = AegisRuntimeReference(id: "aegis-quickjs-ui", version: "2.0.0", manifestSha256: Self.digest(manifest))
            let runtime = try await VerifiedAegisAssets.load(reference: reference, reader: read)
            reads.loaded = true
            var source: String?
            var failure: String?
            do { source = try await runtime.module(entry["request"] as! String, reader: read) }
            catch let error as AegisModuleReadError { failure = error.rawValue }
            let expect = Self.expected(entry)
            XCTAssertEqual(source, expect["source"] as? String, "\(name): source")
            XCTAssertEqual(failure, expect["failure"] as? String, "\(name): failure")
            if let count = expect["reads"] as? Int { XCTAssertEqual(reads.total, count, "\(name): reads") }
        }
    }

    func testModuleRequestCasesSayWhyIOSDoesNotRunThem() throws {
        for entry in try Self.cases(Self.corpus(), "module_request_cases") {
            XCTAssertFalse(Self.exercised(entry), "\(entry["name"] ?? "?") has no iOS test; add one or remove the reason")
        }
    }
}

#if os(iOS)
/// The host cases, which need `AegisController` (UIKit and WebKit).
@MainActor
@available(iOS 18.0, *)
final class AegisUiHostConformanceControllerTests: XCTestCase {
    private typealias Cases = AegisUiHostConformanceTests

    private final class Run {
        var answers: [String: [String: Any]] = [:]
        var reports: [[String: Any]] = []
    }

    /// Runs one host case; returns the codes it produced (its failure and the codes in its answers).
    private func run(_ entry: [String: Any], host: [String: Any], identity: [String: Any]) throws -> Set<String> {
        let name = entry["name"] as! String
        let options = entry["host"] as? [String: Any] ?? [:]
        let artifact = try AegisArtifactDecoder.decode(JSONSerialization.data(withJSONObject: host["artifact"]!))
        let state = host["state"] as! [String: Any]
        let seen = Run()
        let action = try AegisActionRegistration(consequence: .none, timeoutMs: 1000, decode: { $0 }, authorize: { _ in true },
                                                 handle: { _ in .succeeded(NSNull()) })
        let config = AegisConfiguration(
            artifactBytes: Data(),
            policy: AegisHostPolicy(enabled: false, runtimes: [artifact.runtime],
                                    surfaceActions: Set(host["surface_actions"] as! [String]),
                                    registeredActions: Set(host["registered_actions"] as! [String]),
                                    clientEffects: Set(host["client_effects"] as! [String]), fallbackText: "Unavailable"),
            readSource: { _, _ in Data() }, readRuntime: { _ in Data() },
            initialState: AegisSnapshot(revision: state["revision"] as! Int, inputs: state["inputs"] as! [String: Any]),
            actions: Dictionary(uniqueKeysWithValues: (host["registered_actions"] as! [String]).map { ($0, action) }),
            setOutput: { _, _, _, _ in .rejected("unused") },
            allowedOpenURLOrigins: Set(host["allowed_origins"] as! [String]),
            openURL: { _ in false },
            onReport: { name, data in seen.reports.append(["name": name, "data": data]) },
            autoHeight: (options["auto_height"] as? Bool) ?? true,
            maxContentHeight: (options["max_content_height"] as? Int).map { CGFloat($0) } ?? AegisConfiguration.defaultMaxContentHeight)
        let controller = AegisController(configuration: config)
        defer { controller.dispose() }
        controller.prepareInvocationsForTesting(artifact: artifact)
        controller.resultObserverForTesting = { request, value in
            if seen.answers[request] == nil { seen.answers[request] = value }
        }
        var failed: String? {
            guard case .failed = controller.phase else { return nil }
            return controller.failureCode ?? "failed"
        }
        func send(_ kind: String, _ request: String, _ payload: Any) {
            guard failed == nil else { return }
            var message = identity
            message["request_id"] = request
            message["kind"] = kind
            message["payload"] = payload
            // The bridge checks each message against the contract before the controller sees it.
            controller.receivePageEnvelopeForTesting(message)
        }
        for step in entry["steps"] as! [[String: Any]] {
            if let kind = step["send"] as? String {
                let request = step["request_id"] as! String
                if let repeatCount = step["repeat"] as? Int {
                    for index in 0..<repeatCount { send(kind, "\(request)-\(index)", step["payload"]!) }
                } else { send(kind, request, step["payload"]!) }
                continue
            }
            switch step["host"] as? String {
            case "pause": controller.pause()
            case "resume": controller.resume()
            default: XCTFail("\(name): iOS cannot run the host step \(step)")
            }
        }
        let expect = Cases.expected(entry)
        if let reports = expect["reports"] {
            XCTAssertEqual(Cases.canonical(seen.reports), Cases.canonical(reports), "\(name): reports")
        }
        if let height = expect["content_height"] {
            XCTAssertEqual(controller.contentHeight.map { Int($0) }, height as? Int, "\(name): content height")
        }
        if let failure = expect["failed"] {
            XCTAssertEqual(failed, failure as? String, "\(name): failure")
        }
        for (request, answer) in expect["answers"] as? [String: Any] ?? [:] {
            if answer is NSNull { XCTAssertNil(seen.answers[request], "\(name): \(request) is not answered yet") }
            else { XCTAssertEqual(seen.answers[request].map(Cases.canonical), Cases.canonical(answer), "\(name): answer to \(request)") }
        }
        let codes = seen.answers.values.compactMap { answer in
            (answer["error"] as? [String: Any])?["code"] as? String ?? (answer["value"] as? [String: Any])?["code"] as? String
        }
        return Set(codes + [failed].compactMap { $0 })
    }

    private func runAll() throws -> [String: Set<String>] {
        let corpus = try Cases.corpus()
        let host = try XCTUnwrap(corpus["host"] as? [String: Any])
        let identity = try XCTUnwrap(corpus["envelope_identity"] as? [String: Any])
        var produced: [String: Set<String>] = [:]
        for entry in try Cases.cases(corpus, "host_cases") where Cases.exercised(entry) {
            produced[entry["name"] as! String] = try run(entry, host: host, identity: identity)
        }
        return produced
    }

    func testHostCases() throws { _ = try runAll() }

    func testEveryFailureCodeIsProducedOrExcused() throws {
        let produced = try runAll()
        for entry in try Cases.cases(Cases.corpus(), "failure_codes") {
            let code = entry["code"] as! String
            guard Cases.exercised(entry, label: code) else { continue }
            let cases = entry["cases"] as! [String]
            XCTAssertTrue(cases.contains { produced[$0]?.contains(code) == true }, "\(code) is produced by one of \(cases)")
        }
    }
}
#endif
