import Foundation
import LittlePressAnswerFFI

/// A request the compiler refused, with the reason `code` and, when it is one place, its `path`.
public struct LocalAnswerError: Error, Equatable, CustomStringConvertible {
    public let code: String
    public let path: String
    public let message: String

    public var description: String { path.isEmpty ? "\(code): \(message)" : "\(code) at \(path): \(message)" }
}

/// The LP-MDX answer compiler running in process, through the Rust core
/// (`generation/answer-core`). Calls are synchronous and deterministic; each compiles the whole
/// text so far.
///
/// Formulas keep their TeX and code is not highlighted. A `<script-block>` or `<svg>` program
/// runs only with a verdict from an Aegis checker (see ``LocalScriptChecker``); without one it
/// degrades as `unavailable` and its fallback text is shown.
public enum LocalAnswerCompiler {
    /// The authoring guide to put in the model's system prompt.
    public static let authoringGuide: String = take(lp_answer_authoring_guide())

    /// SHA-256 of ``authoringGuide``, hex encoded.
    public static let authoringGuideSHA256: String = take(lp_answer_authoring_guide_sha256())

    /// Compiles `text` into a `SurfaceArtifact` JSON string for `revision`.
    ///
    /// - Parameters:
    ///   - done: false while the model is still writing; an open tail is held back.
    ///   - format: `"lp-mdx"` or `"markdown"`.
    public static func compileArtifact(
        text: String,
        surfaceId: String,
        revision: Int,
        done: Bool,
        format: String = "lp-mdx",
        requestId: String? = nil,
        verdicts: [String: LocalScriptVerdict] = [:]
    ) throws -> String {
        var request: [String: Any] = [
            "text": text,
            "surface_id": surfaceId,
            "revision": revision,
            "done": done,
            "format": format,
        ]
        if let requestId { request["request_id"] = requestId }
        if !verdicts.isEmpty { request["script_verdicts"] = verdicts.mapValues(\.jsonObject) }
        let body = try JSONSerialization.data(withJSONObject: request)
        let raw = String(decoding: body, as: UTF8.self)
        let reply = Data(raw.withCString { take(lp_answer_compile_artifact($0)) }.utf8)
        guard let object = try JSONSerialization.jsonObject(with: reply) as? [String: Any] else {
            throw LocalAnswerError(code: "internal", path: "", message: "unreadable compiler reply")
        }
        if let error = object["error"] as? [String: Any] {
            throw LocalAnswerError(
                code: error["code"] as? String ?? "internal",
                path: error["path"] as? String ?? "",
                message: error["message"] as? String ?? ""
            )
        }
        guard let artifact = object["ok"] else {
            throw LocalAnswerError(code: "internal", path: "", message: "unreadable compiler reply")
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: artifact), as: UTF8.self)
    }

    /// The complete script programs in `text` (at most three), each to check before compiling.
    /// While the answer is being written (`finalFrame` false), an unclosed block is left out.
    public static func scriptPrograms(in text: String, finalFrame: Bool) -> [String] {
        let json = text.withCString { take(lp_answer_extract_script_programs($0, finalFrame)) }
        return (try? JSONDecoder().decode([String].self, from: Data(json.utf8))) ?? []
    }

    private static func take(_ pointer: UnsafeMutablePointer<CChar>?) -> String {
        guard let pointer else { return "" }
        defer { lp_answer_string_free(pointer) }
        return String(cString: pointer)
    }
}

/// What an Aegis checker said about one program (`ScriptCheckOutput` of the Rust core).
public struct LocalScriptVerdict: Equatable, Sendable {
    public struct Runtime: Equatable, Sendable {
        public let id: String
        public let version: String
        public let manifestSHA256: String

        public init(id: String, version: String, manifestSHA256: String) {
            self.id = id
            self.version = version
            self.manifestSHA256 = manifestSHA256
        }
    }

    /// `ok`, `invalid`, `timeout` or `unavailable`.
    public let status: String
    /// The checker's first error code, or why there is no verdict; empty for `ok`.
    public let code: String
    /// The compiled program; only for `ok`.
    public let compiled: Data?
    /// The runtime the program was checked against and runs in; only for `ok`.
    public let runtime: Runtime?

    public init(status: String, code: String, compiled: Data? = nil, runtime: Runtime? = nil) {
        self.status = status
        self.code = code
        self.compiled = compiled
        self.runtime = runtime
    }

    public static func unavailable(_ code: String) -> LocalScriptVerdict {
        LocalScriptVerdict(status: "unavailable", code: code)
    }

    var jsonObject: [String: Any] {
        var object: [String: Any] = ["status": status, "code": code]
        if let compiled { object["compiled_base64"] = compiled.base64EncodedString() }
        if let runtime {
            object["runtime"] = ["id": runtime.id, "version": runtime.version, "manifest_sha256": runtime.manifestSHA256]
        }
        return object
    }
}

/// Checks a `<script-block>` / `<svg>` program before it may run: the Aegis UI checker, as the
/// LittlePress server runs it. `LittlePressAegisCheck` provides one in a web view.
@MainActor public protocol LocalScriptChecker: AnyObject {
    func check(_ program: String) async -> LocalScriptVerdict
}

/// One answer being written: each call compiles all the text so far into the next revision.
/// Hand each result to `LittlePressSurfaceStream.snapshot(_:)`; a newer revision of the same
/// surface replaces the one shown.
///
/// With a ``LocalScriptChecker``, each program is checked once its block closes. While the answer
/// streams, a program still being checked shows its fallback; ``finalArtifact(for:)`` waits for
/// every check, so the finished answer runs each program that passed.
@MainActor public final class LocalAnswerSession {
    public let surfaceId: String
    public let format: String
    public private(set) var revision = 0
    private let checker: LocalScriptChecker?
    private var verdicts: [String: LocalScriptVerdict] = [:]
    private var checks: [String: Task<LocalScriptVerdict, Never>] = [:]

    public init(
        surfaceId: String = "answer.local.\(UUID().uuidString.lowercased())",
        format: String = "lp-mdx",
        checker: LocalScriptChecker? = nil
    ) {
        self.surfaceId = surfaceId
        self.format = format
        self.checker = checker
    }

    /// The `SurfaceArtifact` JSON for `text`, written so far (`done` false) or whole (`done` true),
    /// with the verdicts known now. Starts checking any program that just closed.
    public func artifact(for text: String, done: Bool) throws -> String {
        startChecks(in: text, finalFrame: done)
        return try compile(text, done: done)
    }

    /// The finished answer: waits for the check of every program in `text`, then compiles it done.
    public func finalArtifact(for text: String) async throws -> String {
        startChecks(in: text, finalFrame: true)
        for (program, task) in checks {
            verdicts[program] = await task.value
        }
        checks = [:]
        try Task.checkCancellation()
        return try compile(text, done: true)
    }

    private func startChecks(in text: String, finalFrame: Bool) {
        guard let checker else { return }
        for program in LocalAnswerCompiler.scriptPrograms(in: text, finalFrame: finalFrame)
        where verdicts[program] == nil && checks[program] == nil {
            checks[program] = Task { [weak self] in
                let verdict = await checker.check(program)
                self?.verdicts[program] = verdict
                self?.checks[program] = nil
                return verdict
            }
        }
    }

    private func compile(_ text: String, done: Bool) throws -> String {
        let next = revision + 1
        let json = try LocalAnswerCompiler.compileArtifact(
            text: text, surfaceId: surfaceId, revision: next, done: done, format: format, verdicts: verdicts
        )
        revision = next
        return json
    }
}
