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
        let verdict = await race(timeout: LocalScriptVerdict(status: "timeout", code: "TIMEOUT")) { @MainActor in
            do {
                let reply = try await webView.callAsyncJavaScript(
                    "return await globalThis.littlepressAegisCheck(source)",
                    arguments: ["source": program], contentWorld: .page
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
    }

    /// Checks `source` with the trial run starting from `state` (`{"revision": 0, "inputs": {...}}`),
    /// for a Host that writes programs itself and repairs them with `problems`. Not cached.
    public func checkProgram(_ source: String, state: [String: Any]? = nil) async -> ProgramCheck {
        let failed = { (status: String, code: String) in
            ProgramCheck(status: status, code: code, problems: [], compiled: nil, runtime: nil)
        }
        guard await prepare(), let webView else { return failed("unavailable", "NOT_STARTED") }
        let options: String
        if let state, let data = try? JSONSerialization.data(withJSONObject: ["state": state]) {
            options = String(decoding: data, as: UTF8.self)
        } else {
            options = "{}"
        }
        return await race(timeout: failed("timeout", "TIMEOUT")) { @MainActor in
            do {
                let reply = try await webView.callAsyncJavaScript(
                    "return await globalThis.littlepressAegisCheck(source, JSON.parse(options))",
                    arguments: ["source": source, "options": options], contentWorld: .page
                )
                let verdict = self.verdict(from: reply)
                let problems = ((reply as? [String: Any])?["problems"] as? [String]) ?? []
                return ProgramCheck(
                    status: verdict.status,
                    code: verdict.code,
                    problems: problems,
                    compiled: verdict.compiled.map { String(decoding: $0, as: UTF8.self) },
                    runtime: verdict.runtime
                )
            } catch {
                return failed("unavailable", "CHECKER_FAILED")
            }
        }
    }

    /// The LP authoring guide for Aegis UI programs, shipped with the checker it matches.
    nonisolated public static var authoringGuide: String? { bundled("guide/authoring-guide.md") }

    /// How a program written into a conversation is asked for: a ```json description (title,
    /// usage, inputs) and a ```jsx program reading those inputs with `useHostState()`. The
    /// Playground's Aegis Live sends the guide and these rules as its system prompt.
    nonisolated public static var liveProgramRules: String? { bundled("guide/live-program-rules.md") }

    nonisolated private static func bundled(_ path: String) -> String? {
        guard let url = Bundle.module.resourceURL?.appendingPathComponent("aegis-check/\(path)") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    /// `body`, or `timeout` when it takes longer than `self.timeout`.
    private func race<T: Sendable>(timeout fallback: T, _ body: @escaping @MainActor () async -> T) async -> T {
        await withTaskGroup(of: T.self) { group in
            group.addTask { @MainActor in await body() }
            group.addTask { [timeout] in
                try? await Task.sleep(for: timeout)
                return fallback
            }
            let first = await group.next() ?? fallback
            group.cancelAll()
            return first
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
        for _ in 0..<150 {
            // Dropped because its content process went away.
            guard webView === view else { return false }
            if (try? await view.evaluateJavaScript("typeof globalThis.littlepressAegisCheck")) as? String == "function" {
                return webView === view
            }
            try? await Task.sleep(for: .milliseconds(100))
        }
        if webView === view { webView = nil }
        return false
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
        guard ["2.0.0", "2.1.0", "2.2.0"].contains(version),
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
