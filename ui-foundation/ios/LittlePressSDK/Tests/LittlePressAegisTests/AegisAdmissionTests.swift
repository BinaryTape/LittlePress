import Foundation
import CryptoKit
import XCTest
import LittlePressSurfaceSpec
import LittlePressAegis

final class AegisAdmissionTests: XCTestCase {
    private struct Corpus: Decodable {
        let sourceText: String
        let artifact: [String: JSONValue]
        let cases: [Case]
        enum CodingKeys: String, CodingKey { case sourceText = "source_text", artifact, cases }
    }
    private struct Case: Decodable {
        let name: String
        let valid: Bool
        let changes: [Change]
    }
    private struct Change: Decodable { let path: [String]; let value: JSONValue }
    private enum JSONValue: Codable {
        case object([String: JSONValue]), array([JSONValue]), string(String), number(Double), bool(Bool), null
        init(from decoder: Decoder) throws {
            let box = try decoder.singleValueContainer()
            if box.decodeNil() { self = .null }
            else if let value = try? box.decode(Bool.self) { self = .bool(value) }
            else if let value = try? box.decode(String.self) { self = .string(value) }
            else if let value = try? box.decode([String: JSONValue].self) { self = .object(value) }
            else if let value = try? box.decode([JSONValue].self) { self = .array(value) }
            else { self = .number(try box.decode(Double.self)) }
        }
        func encode(to encoder: Encoder) throws {
            var box = encoder.singleValueContainer()
            switch self {
            case .object(let value): try box.encode(value)
            case .array(let value): try box.encode(value)
            case .string(let value): try box.encode(value)
            case .number(let value): try box.encode(value)
            case .bool(let value): try box.encode(value)
            case .null: try box.encodeNil()
            }
        }
    }
    private func corpus() throws -> Corpus {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "aegis-conformance", withExtension: "json", subdirectory: "Fixtures"))
        return try JSONDecoder().decode(Corpus.self, from: Data(contentsOf: url))
    }
    private func payload(_ value: [String: JSONValue]) throws -> Data { try JSONEncoder().encode(value) }
    private func base() throws -> Data { try payload(corpus().artifact) }
    private func policy(enabled: Bool = true, maxBytes: Int? = nil, timeout: Int? = nil) throws -> AegisHostPolicy {
        let artifact = try AegisArtifactDecoder.decode(base())
        return AegisHostPolicy(enabled: enabled, runtimes: [artifact.runtime], surfaceActions: ["device.open"],
                                 registeredActions: ["device.open"], clientEffects: ["openUrl"],
                                 maxSourceBytes: maxBytes, sourceTimeoutMs: timeout, fallbackText: "Host fallback")
    }
    private func withChange(_ path: [String], value: JSONValue) throws -> Data {
        var artifact = try corpus().artifact
        func assign(_ object: inout [String: JSONValue], _ path: ArraySlice<String>) {
            let key = path.first!
            if path.count == 1 { object[key] = value; return }
            guard case .object(var child) = object[key] else { return }
            assign(&child, path.dropFirst()); object[key] = .object(child)
        }
        assign(&artifact, path[...]); return try payload(artifact)
    }

    func testSharedNineteenCases() throws {
        let corpus = try corpus()
        XCTAssertEqual(corpus.cases.count, 19)
        for sample in corpus.cases {
            var value = corpus.artifact
            for change in sample.changes {
                func assign(_ object: inout [String: JSONValue], _ path: ArraySlice<String>) {
                    let key = path.first!
                    if path.count == 1 { object[key] = change.value; return }
                    guard case .object(var child) = object[key] else { return }
                    assign(&child, path.dropFirst()); object[key] = .object(child)
                }
                assign(&value, change.path[...])
            }
            let accepted = (try? AegisArtifactDecoder.decode(payload(value))) != nil
            XCTAssertEqual(accepted, sample.valid, sample.name)
        }
    }

    func testBoundedMalformedAndSafePaths() throws {
        let invalid: [Data] = [Data(repeating: 32, count: AegisContractLimits.jsonBytes + 1),
                               Data([0xff]), Data("{\"x\":\"\\uD800\"}".utf8),
                               Data("{\"x\":NaN}".utf8), Data((String(repeating: "[", count: 33) + "0" + String(repeating: "]", count: 33)).utf8)]
        for bytes in invalid { XCTAssertThrowsError(try AegisArtifactDecoder.decode(bytes)) }
        let secret = "secret/\nfield"
        for (path, value, expected) in [(["unknown\(secret)"], JSONValue.bool(true), ""),
                                         (["outputs"], .object([secret: .object(["type": .string("string"), "nullable": .bool(true)])]), "/outputs"),
                                         (["source", "asset_key"], .string("../\(secret)"), "/source/asset_key")] {
            do { _ = try AegisArtifactDecoder.decode(withChange(path, value: value)); XCTFail() }
            catch let error as AegisArtifactError {
                XCTAssertTrue(error.issues.contains { $0.path == expected })
                XCTAssertFalse(String(describing: error.issues).contains(secret))
            }
        }
        for bytes in [try withChange(["artifact_revision"], value: .number(1.5)),
                      try withChange(["source", "asset_key"], value: .string(String(repeating: "a", count: 161)))] {
            XCTAssertThrowsError(try AegisArtifactDecoder.decode(bytes))
        }
    }

    func testLeadingBOMInArtifactJSONIsRejectedBeforeAdmission() async throws {
        let bytes = Data([0xEF, 0xBB, 0xBF]) + (try base())
        XCTAssertThrowsError(try AegisArtifactDecoder.decode(bytes))
        XCTAssertThrowsError(try AegisArtifactDecoder.decode(Data([0x20, 0xEF, 0xBB, 0xBF]) + (try base())))
        let reads = ReadCounter()
        let result = await AegisAdmission.prepare(artifactBytes: bytes, policy: try policy(),
                                                    readSource: { _, _ in reads.increment(); return Data() })
        guard case .failed(code: .invalidArtifact, _, _) = result else { return XCTFail() }
        XCTAssertEqual(reads.value, 0)
    }

    func testParsedNumericParity() throws {
        let json = try XCTUnwrap(String(data: base(), encoding: .utf8))
        let token = "\"artifact_revision\":1"
        XCTAssertTrue(json.contains(token))
        for (value, expected) in [("1.0", Int64(1)), ("9007199254740990.5", 9_007_199_254_740_990),
                                  ("9007199254740991.1", 9_007_199_254_740_991), ("1e-400", 0)] {
            let input = Data(json.replacingOccurrences(of: token, with: "\"artifact_revision\":\(value)").utf8)
            XCTAssertEqual(try AegisArtifactDecoder.decode(input).artifactRevision, expected, value)
        }
        for value in ["1.1", "9007199254740992", "1e309"] {
            let input = Data(json.replacingOccurrences(of: token, with: "\"artifact_revision\":\(value)").utf8)
            XCTAssertThrowsError(try AegisArtifactDecoder.decode(input), value)
        }
    }

    func testNoReadOnDisabledVersionPolicyAndCapabilities() async throws {
        let reads = ReadCounter()
        let reader: AegisAdmission.SourceReader = { _, _ in reads.increment(); return Data() }
        let disabled = await AegisAdmission.prepare(artifactBytes: Data([0xff]), policy: try policy(enabled: false), readSource: reader)
        guard case .fallback(reason: .disabled, _) = disabled else { return XCTFail() }
        let future = await AegisAdmission.prepare(artifactBytes: try withChange(["schema_version"], value: .string("2.0")), policy: try policy(), readSource: reader)
        guard case .fallback(reason: .unsupportedSchema, _) = future else { return XCTFail() }
        let bridge = await AegisAdmission.prepare(artifactBytes: try withChange(["bridge_version"], value: .number(2)), policy: try policy(), readSource: reader)
        guard case .fallback(reason: .unsupportedBridge, _) = bridge else { return XCTFail() }
        let basePolicy = try policy()
        let missing = AegisHostPolicy(enabled: true, runtimes: basePolicy.runtimes, surfaceActions: [],
                                        registeredActions: basePolicy.registeredActions, clientEffects: basePolicy.clientEffects,
                                        fallbackText: "Host fallback")
        let denied = await AegisAdmission.prepare(artifactBytes: try base(), policy: missing, readSource: reader)
        guard case .fallback(reason: .missingAction, _) = denied else { return XCTFail() }
        let noEffect = AegisHostPolicy(enabled: true, runtimes: basePolicy.runtimes, surfaceActions: basePolicy.surfaceActions,
                                         registeredActions: basePolicy.registeredActions, clientEffects: [], fallbackText: "Host fallback")
        let deniedEffect = await AegisAdmission.prepare(artifactBytes: try base(), policy: noEffect, readSource: reader)
        guard case .fallback(reason: .missingClientEffect, _) = deniedEffect else { return XCTFail() }
        let invalidLimit = await AegisAdmission.prepare(artifactBytes: try base(), policy: try policy(maxBytes: AegisContractLimits.sourceBytes + 1), readSource: reader)
        guard case .failed(code: .invalidPolicy, _, _) = invalidLimit else { return XCTFail() }
        let preBytes = try base()
        let prePolicy = try policy()
        let preCancelled = Task { () -> AegisAdmissionResult in
            withUnsafeCurrentTask { $0?.cancel() }
            return await AegisAdmission.prepare(artifactBytes: preBytes, policy: prePolicy, readSource: reader)
        }
        let cancelled = await preCancelled.value
        guard case .failed(code: .cancelled, _, _) = cancelled else { return XCTFail() }
        XCTAssertEqual(reads.value, 0)
    }

    func testPolicyTextAndStableCodesMatchC1() async throws {
        XCTAssertEqual(AegisFallbackReason.unsupportedSchema.rawValue, "unsupported_schema")
        XCTAssertEqual(AegisFallbackReason.missingClientEffect.rawValue, "missing_client_effect")
        XCTAssertEqual(AegisFailureCode.sourceReadFailed.rawValue, "source_read_failed")
        XCTAssertEqual(AegisFailureCode.sourceLengthMismatch.rawValue, "source_length_mismatch")
        let original = try policy(enabled: false)
        for text in ["\u{0085}", "\u{0001}", String(repeating: "a", count: 4096)] {
            let host = AegisHostPolicy(enabled: false, runtimes: original.runtimes,
                                         surfaceActions: original.surfaceActions, registeredActions: original.registeredActions,
                                         clientEffects: original.clientEffects, fallbackText: text)
            let result = await AegisAdmission.prepare(artifactBytes: Data([0xff]), policy: host,
                                                        readSource: { _, _ in XCTFail(); return Data() })
            guard case .fallback(reason: .disabled, text: let actual) = result else { return XCTFail() }
            XCTAssertEqual(actual, text)
        }
        for text in ["\u{FEFF}\u{200A}", String(repeating: "😀", count: 2049)] {
            let host = AegisHostPolicy(enabled: false, runtimes: [], surfaceActions: [],
                                         registeredActions: [], clientEffects: [], fallbackText: text)
            let result = await AegisAdmission.prepare(artifactBytes: Data(), policy: host,
                                                        readSource: { _, _ in XCTFail(); return Data() })
            guard case .failed(code: .invalidPolicy, _, text: "Program unavailable.") = result else { return XCTFail() }
        }
        let artifactText = String(repeating: "😀", count: 4096)
        XCTAssertEqual(try AegisArtifactDecoder.decode(withChange(["fallback", "text"], value: .string(artifactText))).fallback.text,
                       artifactText)
        XCTAssertThrowsError(try AegisArtifactDecoder.decode(withChange(["fallback", "text"],
                                                                   value: .string(artifactText + "😀"))))
    }

    func testReadyAndByteFailures() async throws {
        let corpus = try corpus()
        let expected = Data(corpus.sourceText.utf8)
        let artifact = try withChange(["source", "size_bytes"], value: .number(Double(expected.count)))
        let reads = ReadCounter()
        let ready = await AegisAdmission.prepare(artifactBytes: artifact, policy: try policy(), readSource: { assetKey, context in
            reads.increment()
            XCTAssertEqual(assetKey, "devices.js")
            XCTAssertEqual(context.maxBytes, AegisContractLimits.sourceBytes)
            return expected
        })
        guard case .ready(_, let source) = ready else { return XCTFail("expected ready") }
        XCTAssertEqual(reads.value, 1)
        XCTAssertEqual(source, corpus.sourceText)
        XCTAssertFalse(source.isEmpty) // The source contains a throw; admission never evaluates it.
        for (bytes, code) in [(Data([0xff]), AegisFailureCode.sourceLengthMismatch),
                              (Data(repeating: 65, count: AegisContractLimits.sourceBytes + 1), .sourceTooLarge),
                              (Data(repeating: 65, count: expected.count), .sourceHashMismatch)] {
            let result = await AegisAdmission.prepare(artifactBytes: artifact, policy: try policy(), readSource: { _, _ in bytes })
            guard case .failed(let actual, _, _) = result else { return XCTFail() }
            XCTAssertEqual(actual, code)
        }
        let failed = await AegisAdmission.prepare(artifactBytes: artifact, policy: try policy(), readSource: { _, _ in throw NSError(domain: "secret", code: 1) })
        guard case .failed(code: .sourceReadFailed, _, _) = failed else { return XCTFail() }
        let invalidText = await AegisAdmission.prepare(artifactBytes: try withChange(["source", "size_bytes"], value: .number(1)),
                                                         policy: try policy(), readSource: { _, _ in Data([0xff]) })
        guard case .failed(code: .sourceEncoding, _, _) = invalidText else { return XCTFail() }
        let small = await AegisAdmission.prepare(artifactBytes: artifact, policy: try policy(maxBytes: expected.count - 1), readSource: { _, _ in XCTFail(); return Data() })
        guard case .failed(code: .sourceTooLarge, _, _) = small else { return XCTFail() }
    }

    func testBOMPrefixedSourceRetainsFirstScalarAfterHashCheck() async throws {
        let bytes = Data([0xEF, 0xBB, 0xBF, 0x61])
        let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        var artifact = try corpus().artifact
        guard case .object(var source) = artifact["source"] else { return XCTFail() }
        source["size_bytes"] = .number(Double(bytes.count))
        source["sha256"] = .string(hash)
        artifact["source"] = .object(source)
        let result = await AegisAdmission.prepare(artifactBytes: try payload(artifact), policy: try policy(),
                                                    readSource: { _, _ in bytes })
        guard case .ready(_, let text) = result else { return XCTFail() }
        XCTAssertEqual(text.unicodeScalars.map(\.value), [0xFEFF, 0x61])
    }

    func testTimeoutAndCancellationSettleWithoutCooperativeReader() async throws {
        let source = Data(try corpus().sourceText.utf8)
        let reader = SuspendedSourceReader(source: source)
        let late: AegisAdmission.SourceReader = { _, context in
            await reader.read(context: context)
        }
        let timed = await AegisAdmission.prepare(artifactBytes: try base(), policy: try policy(timeout: 1_000), readSource: late)
        // Release only after admission settles, so a delayed timer cannot race
        // an unrelated wall-clock reader callback on a busy Simulator.
        let timedContexts = await reader.release()
        XCTAssertEqual(timedContexts.count, 1, "Exercise a started reader that cannot complete before timeout")
        XCTAssertTrue(timedContexts.allSatisfy { $0 })
        guard case .failed(code: .sourceTimeout, _, _) = timed else { return XCTFail() }
        let cancelledReader = SuspendedSourceReader(source: source)
        let task = Task {
            await AegisAdmission.prepare(artifactBytes: try base(), policy: try policy(), readSource: { _, context in
                await cancelledReader.read(context: context)
            })
        }
        task.cancel()
        let stopped = try await task.value
        let cancelledContexts = await cancelledReader.release()
        XCTAssertTrue(cancelledContexts.allSatisfy { $0 })
        guard case .failed(code: .cancelled, _, _) = stopped else { return XCTFail() }
    }

    func testCancellationDuringReadAndMutableArtifactInput() async throws {
        let gate = ReaderStarted()
        let source = Data(try corpus().sourceText.utf8)
        let backing = NSMutableData(data: try base())
        let input = Data(referencing: backing)
        let task = Task {
            await AegisAdmission.prepare(artifactBytes: input, policy: try policy(), readSource: { _, context in
                await gate.mark()
                return await withCheckedContinuation { continuation in
                    DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(100)) {
                        XCTAssertTrue(context.isCancelled)
                        continuation.resume(returning: source)
                    }
                }
            })
        }
        await gate.wait()
        let changed = Data(repeating: 32, count: backing.length)
        backing.replaceBytes(in: NSRange(location: 0, length: backing.length), withBytes: [UInt8](changed))
        task.cancel()
        let result = try await task.value
        guard case .failed(code: .cancelled, _, _) = result else { return XCTFail() }
        try await Task.sleep(nanoseconds: 150_000_000)
    }

    func testMutableSourceBackingDoesNotChangeReadyText() async throws {
        let original = try corpus().sourceText
        let backing = NSMutableData(data: Data(original.utf8))
        let supplied = Data(referencing: backing)
        let result = await AegisAdmission.prepare(artifactBytes: try base(), policy: try policy(),
                                                    readSource: { _, _ in supplied })
        let overwrite = [UInt8](repeating: 32, count: backing.length)
        backing.replaceBytes(in: NSRange(location: 0, length: backing.length), withBytes: overwrite)
        guard case .ready(_, let text) = result else { return XCTFail() }
        XCTAssertEqual(text, original)
    }
}

private actor SuspendedSourceReader {
    private let source: Data
    private var released = false
    private var contexts: [AegisReadContext] = []
    private var waiters: [CheckedContinuation<Data, Never>] = []

    init(source: Data) { self.source = source }

    func read(context: AegisReadContext) async -> Data {
        contexts.append(context)
        if released { return source }
        return await withCheckedContinuation { waiters.append($0) }
    }

    func release() -> [Bool] {
        released = true
        let cancelled = contexts.map(\.isCancelled)
        for waiter in waiters { waiter.resume(returning: source) }
        waiters.removeAll()
        return cancelled
    }
}

private actor ReaderStarted {
    private var ready = false
    private var waiter: CheckedContinuation<Void, Never>?
    func mark() { ready = true; waiter?.resume(); waiter = nil }
    func wait() async {
        if ready { return }
        await withCheckedContinuation { waiter = $0 }
    }
}

private final class ReadCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.lock(); defer { lock.unlock() }; return count }
    func increment() { lock.lock(); count += 1; lock.unlock() }
}
