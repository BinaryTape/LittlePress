import Foundation
import LittlePressLocalAnswers

/// Has the Host's own model write an Aegis program for a conversation, checked on the device.
///
/// What the model is asked, how its answer is read and when a program is repaired is decided by
/// the loop the LittlePress server runs too (`generation/aegis-check/src/aegis-ui/live-writer.ts`),
/// here with its `device` policy: one request and at most one more to put it right, and the model decides whether
/// a request changes the program on screen, which it then writes whole. The loop runs in
/// `checker`'s web view. Nothing is kept there while the model writes, so a web view reclaimed
/// meanwhile is loaded again for the next step.
@available(iOS 16.0, macOS 13.0, *)
public struct AegisProgramWriter: Sendable {
    public struct Request: Sendable {
        public var request: String
        /// The person's own words, which can hold a wish the request lost.
        public var words: String
        /// The person's language, `en` or `zh`.
        public var language: String
        /// The program on screen.
        public var base: Base?
        /// The Host mounts programs with `sceneScripts` on, so a new one may draw with three.js.
        public var sceneScripts: Bool

        public init(request: String, words: String = "", language: String = "en", base: Base? = nil, sceneScripts: Bool = false) {
            self.request = request
            self.words = words
            self.language = language
            self.base = base
            self.sceneScripts = sceneScripts
        }
    }

    /// What a later request starts from: these three of a `Program`.
    public struct Base: Sendable {
        /// JSON, as `Program.spec`.
        public var spec: String
        public var source: String
        public var sceneScripts: Bool

        public init(spec: String, source: String, sceneScripts: Bool) {
            self.spec = spec
            self.source = source
            self.sceneScripts = sceneScripts
        }
    }

    public struct Program: Sendable {
        /// At most 60 characters; empty when the model gave none.
        public let title: String
        public let usage: [String]
        /// JSON: the values that may be set from outside, `[{name, type, value, description, min, max, step, options}]`.
        public let inputs: String
        /// JSON: the declared ports and the starting state, as a Host mounts the program with.
        public let hostMeta: String
        /// JSON: the model's own description, in its order.
        public let spec: String
        public let source: String
        public let compiled: String
        /// The runtime it was checked against.
        public let runtime: LocalScriptVerdict.Runtime
        /// It draws with three.js: mount it with `sceneScripts` on.
        public let sceneScripts: Bool
    }

    /// There is no program; `message` says why, for the person.
    public struct Failure: LocalizedError, Equatable {
        public let message: String
        public var errorDescription: String? { message }
    }

    private let checker: WebAegisScriptChecker

    public init(checker: WebAegisScriptChecker) { self.checker = checker }

    /// Writes one program. `model` is called once or twice, with a system message, a user message
    /// and the most tokens its answer may have, and returns the whole answer; what it throws ends
    /// the writing. Throws `Failure` when there is no program.
    public func write(
        _ request: Request, model: @Sendable (_ system: String, _ prompt: String, _ maxTokens: Int) async throws -> String
    ) async throws -> Program {
        var step = try await checker.liveStep(.request(request))
        while case let .model(system, prompt, maxTokens, state) = step {
            step = try await checker.liveStep(.answer(try await model(system, prompt, maxTokens), state: state))
            try Task.checkCancellation()
        }
        guard case let .ready(program) = step else { throw Failure(message: "the checker failed") }
        return program
    }
}
