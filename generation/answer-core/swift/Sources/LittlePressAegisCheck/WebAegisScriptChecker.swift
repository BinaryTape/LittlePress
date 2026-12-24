import CryptoKit
import Foundation
import LittlePressLocalAnswers
import WebKit

/// The Aegis UI checker of the LittlePress server, run on the device in a hidden web view.
///
/// It loads the browser build of `generation/aegis-check` (oxc over WASI and QuickJS) from this
/// package, served under the `lp-aegis-check` scheme so nothing is fetched from the network. A
/// program that passes is pinned to the `aegis-quickjs-ui` manifest shipped beside the checker,
/// which must match the runtime the Host installs for its renderer.
///
/// Verdicts are cached by program. A check that takes longer than `timeout` reports `timeout`; the
/// web view keeps running it, and the next check waits behind it. When the web view's content
/// process goes away (a crash, or the system reclaiming its memory), checks in flight report
/// `unavailable` and the next one loads the checker again.
@available(iOS 16.0, macOS 13.0, *)
@MainActor public final class WebAegisScriptChecker: LocalScriptChecker {
    public static let runtimeId = "aegis-quickjs-ui"
    static let scheme = "lp-aegis-check"

    public let timeout: Duration
    private let root: URL
    private(set) var webView: WKWebView?
    private var ready: Task<Bool, Never>?
    private var cache: [String: LocalScriptVerdict] = [:]
    private lazy var watcher = ProcessWatcher { [weak self] view in self?.contentProcessTerminated(view) }

    /// - Parameter timeout: the longest one check may take (the server allows 20 s).
    public init(timeout: Duration = .seconds(20)) {
        self.timeout = timeout
        root = Bundle.module.resourceURL!.appendingPathComponent("aegis-check", isDirectory: true)
    }

    /// Loads the checker now, so the first program does not wait for it. Safe to call repeatedly.
    @discardableResult
    public func prepare() async -> Bool {
        if let ready { return await ready.value }
        // Not a child task, so a caller cancelled while it waits does not cancel the load.
        let task = Task { await load() }
        ready = task
        let loaded = await task.value
        // A process termination may already have dropped this load and another begun.
        if !loaded, ready == task { ready = nil }
        return loaded
    }

    public func check(_ program: String) async -> LocalScriptVerdict {
        if let cached = cache[program] { return cached }
        guard await prepare(), let webView else { return .unavailable("NOT_STARTED") }
        let verdict = await Self.race(timeout: timeout, fallback: LocalScriptVerdict(status: "timeout", code: "TIMEOUT")) { @MainActor in
            do {
                let reply = try await Self.call(
                    "return await globalThis.littlepressAegisCheck(source)", arguments: ["source": program], in: webView
                )
                return self.verdict(from: reply)
            } catch {
                return .unavailable("CHECKER_FAILED")
            }
        }
        if verdict.status != "unavailable" { cache[program] = verdict }
        return verdict
    }

    /// What `checkProgram` found about a program the Host wrote itself.
    public struct ProgramCheck: Sendable, Equatable {
        /// `ok`, `invalid`, `timeout` or `unavailable`.
        public let status: String
        public let code: String
        /// Up to five errors as a model reads them, for one repair; only for `invalid`.
        public let problems: [String]
        /// The compiled program and the runtime it was checked against; only for `ok`.
        public let compiled: String?
        public let runtime: LocalScriptVerdict.Runtime?
        /// The program draws a scene with three.js: mount it with `sceneScripts` on.
        public let sceneScripts: Bool
    }

    /// Checks `source` with the trial run starting from `state` (`{"revision": 0, "inputs": {...}}`),
    /// for a Host that writes programs itself and repairs them with `problems`. Not cached.
    ///
    /// `sceneScripts` lets it draw with three.js (`<ThreeScene>`), for a Host that mounts the program
    /// that way; otherwise such a program is `invalid`.
    public func checkProgram(_ source: String, state: [String: Any]? = nil, sceneScripts: Bool = false) async -> ProgramCheck {
        let failed = { (status: String, code: String) in
            ProgramCheck(status: status, code: code, problems: [], compiled: nil, runtime: nil, sceneScripts: false)
        }
        guard await prepare(), let webView else { return failed("unavailable", "NOT_STARTED") }
        var request: [String: Any] = ["sceneScripts": sceneScripts]
        if let state { request["state"] = state }
        let options = (try? JSONSerialization.data(withJSONObject: request)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return await Self.race(timeout: timeout, fallback: failed("timeout", "TIMEOUT")) { @MainActor in
            do {
                let reply = try await Self.call(
                    "return await globalThis.littlepressAegisCheck(source, JSON.parse(options))",
                    arguments: ["source": source, "options": options], in: webView
                )
                let verdict = self.verdict(from: reply)
                let problems = ((reply as? [String: Any])?["problems"] as? [String]) ?? []
                return ProgramCheck(
                    status: verdict.status,
                    code: verdict.code,
                    problems: problems,
                    compiled: verdict.compiled.map { String(decoding: $0, as: UTF8.self) },
                    runtime: verdict.runtime,
                    sceneScripts: (reply as? [String: Any])?["sceneScripts"] as? Bool ?? false
                )
            } catch {
                return failed("unavailable", "CHECKER_FAILED")
            }
        }
    }

    /// What one step of writing a program starts from.
    enum LiveInput: Sendable {
        case request(AegisProgramWriter.Request)
        /// `state` is the JSON a `LiveStep.model` came with.
        case answer(String, state: String)
    }

    /// What comes next: a question for the model, or the program.
    enum LiveStep: Sendable {
        case model(system: String, prompt: String, maxTokens: Int, state: String)
        case ready(AegisProgramWriter.Program)
    }

    /// One step of writing a program: `littlepressAegisLiveStep` in the page. The JSON a later step
    /// or the Host needs in the model's order travels as text, since a dictionary has none.
    func liveStep(_ input: LiveInput) async throws -> LiveStep {
        guard await prepare(), let webView else {
            throw AegisProgramWriter.Failure(message: "the Aegis checker did not start on this device")
        }
        let start: String, arguments: [String: Any]
        switch input {
        case let .request(request):
            var asked: [String: Any] = [
                "policy": "device", "request": request.request, "words": request.words,
                "language": request.language, "sceneScripts": request.sceneScripts,
            ]
            if let base = request.base {
                asked["base"] = ["spec": base.spec, "source": base.source, "sceneScripts": base.sceneScripts] as [String: Any]
            }
            start = "if (request.base) request.base.spec = JSON.parse(request.base.spec); const input = { request };"
            arguments = ["request": asked]
        case let .answer(answer, state):
            start = "const input = { state: JSON.parse(state), answer };"
            arguments = ["answer": answer, "state": state]
        }
        let body = """
        \(start)
        const next = await globalThis.littlepressAegisLiveStep(input);
        const text = JSON.stringify;
        if (next.kind === "model") return { ...next, state: text(next.state) };
        if (next.kind !== "ready") return next;
        const { inputs, hostMeta, spec, ...program } = next.program;
        return { ...next, program: { ...program, inputs: text(inputs), hostMeta: text(hostMeta), spec: text(spec) } };
        """
        let failed = { (code: String) -> Result<LiveStep, AegisProgramWriter.Failure> in
            .failure(.init(message: "the program did not pass the check: \(code)"))
        }
        return try await Self.race(timeout: timeout, fallback: failed("TIMEOUT")) { @MainActor in
            guard let next = try? await Self.call(body, arguments: arguments, in: webView) as? [String: Any] else {
                return failed("CHECKER_FAILED")
            }
            switch next["kind"] as? String {
            case "model":
                guard let system = next["system"] as? String, let prompt = next["prompt"] as? String,
                      let maxTokens = next["maxTokens"] as? Int, let state = next["state"] as? String else { return failed("CHECKER_FAILED") }
                return .success(.model(system: system, prompt: prompt, maxTokens: maxTokens, state: state))
            case "ready":
                guard let program = next["program"] as? [String: Any], let version = program["runtimeVersion"] as? String,
                      let runtime = self.runtimePin(version) else { return failed("NO_RUNTIME") }
                let text = { (key: String) in program[key] as? String ?? "" }
                return .success(.ready(AegisProgramWriter.Program(
                    title: text("title"), usage: program["usage"] as? [String] ?? [], inputs: text("inputs"), hostMeta: text("hostMeta"),
                    spec: text("spec"), source: text("source"), compiled: text("compiled"), runtime: runtime,
                    sceneScripts: program["sceneScripts"] as? Bool ?? false
                )))
            default:
                return .failure(.init(message: next["reason"] as? String ?? "the checker failed"))
            }
        }.get()
    }

    /// The LP authoring guide for Aegis UI programs, shipped with the checker it matches.
    nonisolated public static var authoringGuide: String? { bundled("guide/authoring-guide.md") }

    /// The same guide for programs that may draw their 3D with three.js (`checkProgram(sceneScripts:)`).
    nonisolated public static var sceneAuthoringGuide: String? { bundled("guide/scene-authoring-guide.md") }

    /// How a program written into a conversation is asked for: a ```json description (title,
    /// usage, inputs) and a ```jsx program reading those inputs with `useHostState()`. The
    /// Playground's Aegis Live sends the guide and these rules as its system prompt.
    nonisolated public static var liveProgramRules: String? { bundled("guide/live-program-rules.md") }

    /// What is said with a request for a new program while it may draw with three.js: when that is wanted.
    nonisolated public static var liveSceneRule: String? { bundled("guide/live-scene-rule.md") }

    nonisolated private static func bundled(_ path: String) -> String? {
        guard let url = Bundle.module.resourceURL?.appendingPathComponent("aegis-check/\(path)") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    /// Runs `body` as an async function in the page and returns its result.
    ///
    /// It calls the Objective-C method. The Swift `callAsyncJavaScript` comes from
    /// `libswiftWebKit.dylib`, which iOS 18 does not have: an app that links it does not start there.
    private static func call(_ body: String, arguments: [String: Any], in webView: WKWebView) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            webView.__callAsyncJavaScript(body, arguments: arguments, inFrame: nil, in: .page) { reply, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: reply) }
            }
        }
    }

    /// `body`, or `fallback` when it takes longer than `timeout` or the caller is cancelled.
    ///
    /// It returns as soon as either happens and cancels the other. A task group would not do: it
    /// waits for every child before returning, so a script call that never answers and
    /// ignores cancellation would hold the check, and the answer waiting for it, forever.
    static func race<T: Sendable>(
        timeout: Duration, fallback: T, _ body: @escaping @MainActor () async -> T
    ) async -> T {
        let once = ResumeOnce<T>()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                once.start(continuation)
                once.add(Task { @MainActor in once.finish(await body()) })
                once.add(Task {
                    try? await Task.sleep(for: timeout)
                    once.finish(fallback)
                })
            }
        } onCancel: {
            once.finish(fallback)
        }
    }

    private func load() async -> Bool {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(BundleSchemeHandler(root: root), forURLScheme: Self.scheme)
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: configuration)
        view.navigationDelegate = watcher
        webView = view
        view.load(URLRequest(url: URL(string: "\(Self.scheme)://checker/index.html")!))
        // The module fetches and instantiates the two oxc binaries before it sets the entry point.
        // Bounded as a whole, since one evaluation that never answers would otherwise hold
        // `ready`, and every later check, forever.
        let loaded = await Self.race(timeout: .seconds(15), fallback: false) { @MainActor [weak self] in
            while !Task.isCancelled {
                // Dropped because its content process went away.
                guard let self, self.webView === view else { return false }
                if (try? await view.evaluateJavaScript("typeof globalThis.littlepressAegisCheck")) as? String == "function" {
                    return self.webView === view
                }
                try? await Task.sleep(for: .milliseconds(100))
            }
            return false
        }
        if !loaded, webView === view { webView = nil }
        return loaded && webView === view
    }

    /// Forgets the checker whose content process is gone, so the next check loads a new one.
    /// Without this the web view stays blank, and every later check reports `CHECKER_FAILED`.
    /// Checks in flight on it fail with an error, which they report as `unavailable`.
    private func contentProcessTerminated(_ view: WKWebView) {
        guard webView === view else { return }
        webView = nil
        ready = nil
    }

    /// The Rust core's `ScriptCheckOutput` for one reply of `littlepressAegisCheck`.
    private func verdict(from reply: Any?) -> LocalScriptVerdict {
        guard let reply = reply as? [String: Any], let status = reply["status"] as? String else {
            return .unavailable("CHECKER_FAILED")
        }
        let code = reply["code"] as? String ?? ""
        guard status == "ok" else {
            return status == "invalid" ? LocalScriptVerdict(status: "invalid", code: code) : .unavailable(code.isEmpty ? "CHECKER_FAILED" : code)
        }
        guard let compiled = reply["compiled"] as? String, !compiled.isEmpty else { return .unavailable("NO_OUTPUT") }
        guard let version = reply["runtimeVersion"] as? String, let runtime = runtimePin(version) else {
            return .unavailable("NO_RUNTIME")
        }
        return LocalScriptVerdict(status: "ok", code: "", compiled: Data(compiled.utf8), runtime: runtime)
    }

    /// The pin of the manifest shipped for `version`, when it names that runtime and version.
    private func runtimePin(_ version: String) -> LocalScriptVerdict.Runtime? {
        guard ["2.0.0", "2.1.0", "2.2.0", "2.3.0"].contains(version),
              let bytes = try? Data(contentsOf: root.appendingPathComponent("runtime/\(version)/manifest.json")),
              let manifest = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              manifest["runtime_id"] as? String == Self.runtimeId,
              manifest["runtime_version"] as? String == version else {
            return nil
        }
        let sha = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        return LocalScriptVerdict.Runtime(id: Self.runtimeId, version: version, manifestSHA256: sha)
    }
}

/// Resumes a continuation once, with whichever value comes first, and then cancels the tasks
/// racing to give one.
private final class ResumeOnce<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Never>?
    private var result: T?
    private var done = false
    private var tasks: [Task<Void, Never>] = []

    func start(_ continuation: CheckedContinuation<T, Never>) {
        lock.lock()
        guard done, let result else {
            self.continuation = continuation
            lock.unlock()
            return
        }
        lock.unlock()
        continuation.resume(returning: result)
    }

    func add(_ task: Task<Void, Never>) {
        lock.lock()
        let finished = done
        if !finished { tasks.append(task) }
        lock.unlock()
        if finished { task.cancel() }
    }

    func finish(_ value: T) {
        lock.lock()
        guard !done else {
            lock.unlock()
            return
        }
        done = true
        result = value
        let continuation = self.continuation
        let tasks = self.tasks
        self.continuation = nil
        self.tasks = []
        lock.unlock()
        tasks.forEach { $0.cancel() }
        continuation?.resume(returning: value)
    }
}

/// Tells the checker when its web view's content process terminates.
@MainActor private final class ProcessWatcher: NSObject, WKNavigationDelegate {
    private let terminated: @MainActor (WKWebView) -> Void

    init(_ terminated: @escaping @MainActor (WKWebView) -> Void) { self.terminated = terminated }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { terminated(webView) }
}

/// Serves the checker's files from this package, and nothing outside its folder.
private final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    private let root: URL

    init(root: URL) { self.root = root.standardizedFileURL }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let path = task.request.url?.path ?? ""
        let file = root.appendingPathComponent(path).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let types = ["html": "text/html", "js": "text/javascript", "wasm": "application/wasm", "json": "application/json"]
        let response = HTTPURLResponse(
            url: task.request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": types[file.pathExtension] ?? "application/octet-stream", "Content-Length": "\(data.count)"]
        )!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
