import Foundation
import CryptoKit
import LittlePressSurfaceSpec

public struct AegisHostPolicy: Sendable, Equatable {
    public let enabled: Bool
    public let runtimes: [AegisRuntimeReference]
    public let surfaceActions: Set<String>
    public let registeredActions: Set<String>
    public let clientEffects: Set<String>
    public let maxSourceBytes: Int?
    public let sourceTimeoutMs: Int?
    public let fallbackText: String

    public init(enabled: Bool, runtimes: [AegisRuntimeReference], surfaceActions: Set<String>,
                registeredActions: Set<String>, clientEffects: Set<String>, maxSourceBytes: Int? = nil,
                sourceTimeoutMs: Int? = nil, fallbackText: String) {
        self.enabled = enabled
        self.runtimes = runtimes
        self.surfaceActions = surfaceActions
        self.registeredActions = registeredActions
        self.clientEffects = clientEffects
        self.maxSourceBytes = maxSourceBytes
        self.sourceTimeoutMs = sourceTimeoutMs
        self.fallbackText = fallbackText
    }
}

public final class AegisReadContext: @unchecked Sendable {
    public let maxBytes: Int
    private let lock = NSLock()
    private var stopped = false

    fileprivate init(maxBytes: Int) { self.maxBytes = maxBytes }
    public var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return stopped }
    fileprivate func cancel() { lock.lock(); stopped = true; lock.unlock() }
}

public enum AegisFallbackReason: String, Sendable {
    case disabled = "disabled"
    case unsupportedSchema = "unsupported_schema"
    case unsupportedBridge = "unsupported_bridge"
    case runtimeNotAllowed = "runtime_not_allowed"
    case missingAction = "missing_action"
    case missingClientEffect = "missing_client_effect"
}

public enum AegisFailureCode: String, Sendable {
    case invalidPolicy = "invalid_policy"
    case invalidArtifact = "invalid_artifact"
    case sourceTooLarge = "source_too_large"
    case sourceReadFailed = "source_read_failed"
    case sourceLengthMismatch = "source_length_mismatch"
    case sourceHashMismatch = "source_hash_mismatch"
    case sourceEncoding = "source_encoding"
    case sourceTimeout = "source_timeout"
    case cancelled = "cancelled"
}

public enum AegisAdmissionResult: Sendable {
    case ready(artifact: AegisArtifact, sourceText: String)
    case fallback(reason: AegisFallbackReason, text: String)
    case failed(code: AegisFailureCode, issues: [AegisIssue], text: String)
}

public enum AegisAdmission {
    public typealias SourceReader = @Sendable (String, AegisReadContext) async throws -> Data

    public static func prepare(artifactBytes: Data, policy: AegisHostPolicy,
                               readSource: @escaping SourceReader) async -> AegisAdmissionResult {
        var fallbackText = policy.fallbackText
        let defaultText = "Program unavailable."
        let fail: (AegisFailureCode, [AegisIssue]) -> AegisAdmissionResult = { code, issues in
            .failed(code: code, issues: issues, text: fallbackText)
        }
        guard fallbackText.unicodeScalars.contains(where: { !isJavaScriptTrimWhitespace($0) }),
              fallbackText.utf16.count <= AegisArtifactDecoder.fallbackTextMaxLength else {
            return .failed(code: .invalidPolicy, issues: [], text: defaultText)
        }
        if !policy.enabled { return .fallback(reason: .disabled, text: fallbackText) }
        let maxBytes = policy.maxSourceBytes ?? AegisContractLimits.sourceBytes
        let timeoutMs = policy.sourceTimeoutMs ?? AegisContractLimits.sourceTimeoutMs
        guard (1...AegisContractLimits.sourceBytes).contains(maxBytes),
              (1...AegisContractLimits.sourceTimeoutMs).contains(timeoutMs) else { return fail(.invalidPolicy, []) }
        if Task.isCancelled { return fail(.cancelled, []) }
        let artifact: AegisArtifact
        do {
            switch try AegisArtifactDecoder.decodeForAdmission(artifactBytes) {
            case .artifact(let value): artifact = value
            case .unsupportedSchema: return .fallback(reason: .unsupportedSchema, text: fallbackText)
            case .unsupportedBridge: return .fallback(reason: .unsupportedBridge, text: fallbackText)
            }
        } catch let error as AegisArtifactError { return fail(.invalidArtifact, error.issues) }
        catch { return fail(.invalidArtifact, []) }
        fallbackText = artifact.fallback.text
        guard policy.runtimes.contains(where: {
            $0.id == artifact.runtime.id && $0.version == artifact.runtime.version &&
            $0.manifestSha256 == artifact.runtime.manifestSha256
        }) else { return .fallback(reason: .runtimeNotAllowed, text: fallbackText) }
        guard artifact.requiredActions.allSatisfy({ policy.surfaceActions.contains($0) && policy.registeredActions.contains($0) })
        else { return .fallback(reason: .missingAction, text: fallbackText) }
        guard artifact.clientEffects.allSatisfy({ policy.clientEffects.contains($0) })
        else { return .fallback(reason: .missingClientEffect, text: fallbackText) }
        guard artifact.source.sizeBytes <= maxBytes else { return fail(.sourceTooLarge, []) }
        if Task.isCancelled { return fail(.cancelled, []) }

        let context = AegisReadContext(maxBytes: maxBytes)
        let resultText = fallbackText
        let cancellation = AdmissionCancellation(context: context, fallbackText: resultText)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                let wait = AdmissionWait(continuation: continuation, context: context)
                guard cancellation.install(wait) else { return }
                let timer = Task.detached { [weak wait] in
                    try? await Task.sleep(nanoseconds: UInt64(timeoutMs) * 1_000_000)
                    wait?.finish(.failed(code: .sourceTimeout, issues: [], text: resultText), stopReader: true)
                }
                wait.installTimer(timer)
                if context.isCancelled { return }
                let reader = Task.detached { [weak wait] in
                    if context.isCancelled || Task.isCancelled { return }
                    let result: AegisAdmissionResult
                    do {
                        if context.isCancelled || Task.isCancelled { return }
                        let supplied = try await readSource(artifact.source.assetKey, context)
                        // A timed-out or cancelled read can still complete. Discard its
                        // result before copying, decoding, or hashing its bytes.
                        if context.isCancelled || Task.isCancelled { return }
                        if supplied.count > maxBytes { result = .failed(code: .sourceTooLarge, issues: [], text: resultText) }
                        else if supplied.count != artifact.source.sizeBytes { result = .failed(code: .sourceLengthMismatch, issues: [], text: resultText) }
                        else {
                            // Copy before decoding or hashing; the Host may reuse its original buffer.
                            let bytes = Data(supplied.map { $0 })
                            if String(data: bytes, encoding: .utf8) != nil {
                                // Foundation's strict Data initializer consumes a leading
                                // BOM. Decode again only after validation to retain U+FEFF.
                                let sourceText = String(decoding: bytes, as: UTF8.self)
                                let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
                                result = hash == artifact.source.sha256
                                    ? .ready(artifact: artifact, sourceText: sourceText)
                                    : .failed(code: .sourceHashMismatch, issues: [], text: resultText)
                            } else { result = .failed(code: .sourceEncoding, issues: [], text: resultText) }
                        }
                    } catch { result = .failed(code: .sourceReadFailed, issues: [], text: resultText) }
                    wait?.finish(result, stopReader: false)
                }
                wait.installReader(reader)
                if Task.isCancelled { cancellation.cancel() }
            }
        } onCancel: {
            cancellation.cancel()
        }
    }

    static func isJavaScriptTrimWhitespace(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x0009...0x000D, 0x0020, 0x00A0, 0x1680, 0x2000...0x200A,
             0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
            return true
        default: return false
        }
    }
}

private final class AdmissionCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private let context: AegisReadContext
    private let fallbackText: String
    private var wait: AdmissionWait?
    private var cancelled = false

    init(context: AegisReadContext, fallbackText: String) { self.context = context; self.fallbackText = fallbackText }
    func install(_ value: AdmissionWait) -> Bool {
        lock.lock(); wait = value; let stopped = cancelled; lock.unlock()
        if stopped { value.finish(.failed(code: .cancelled, issues: [], text: fallbackText), stopReader: true) }
        return !stopped
    }
    func cancel() {
        lock.lock(); cancelled = true; let value = wait; lock.unlock()
        context.cancel()
        value?.finish(.failed(code: .cancelled, issues: [], text: fallbackText), stopReader: true)
    }
}

private final class AdmissionWait: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<AegisAdmissionResult, Never>?
    private let context: AegisReadContext
    private var timer: Task<Void, Never>?
    private var reader: Task<Void, Never>?

    init(continuation: CheckedContinuation<AegisAdmissionResult, Never>, context: AegisReadContext) {
        self.continuation = continuation
        self.context = context
    }

    func installTimer(_ task: Task<Void, Never>) {
        lock.lock(); let stopped = continuation == nil; if !stopped { timer = task }; lock.unlock()
        if stopped { task.cancel() }
    }
    func installReader(_ task: Task<Void, Never>) {
        lock.lock(); let stopped = continuation == nil; if !stopped { reader = task }; lock.unlock()
        if stopped { task.cancel() }
    }
    func finish(_ result: AegisAdmissionResult, stopReader: Bool) {
        lock.lock()
        let next = continuation
        continuation = nil
        let timerTask = timer
        timer = nil
        let readerTask = reader
        reader = nil
        lock.unlock()
        guard let next else { return }
        timerTask?.cancel()
        if stopReader { context.cancel(); readerTask?.cancel() }
        next.resume(returning: result)
    }
}
