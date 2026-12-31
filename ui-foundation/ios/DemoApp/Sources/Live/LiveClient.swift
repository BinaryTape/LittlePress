import Foundation
import LittlePressContracts

/// What `AegisLiveController` talks to: the Playground service (`LiveClient`) or the phone itself
/// (`LocalLiveBackend`). The calls and events are the service's; see `playground/README.md`.
protocol LiveBackend: AnyObject, LiveDeskTransport {
    var origin: String { get }
    var token: String { get }
    func profiles(language: String?) async throws -> LiveProfiles
    func startSession(profile: String?, local: Bool, web: Bool, language: String?, thinking: String?) async throws -> LiveSession
    func setThinking(session: String, thinking: String?) async throws
    func setSources(session: String, local: Bool, web: Bool) async throws
    func readKnowledge(session: String) async throws -> String
    func saveKnowledge(session: String, text: String) async throws
    func turn(session: String, callId: String, request: String, transcript: String?, sceneScripts: Bool) async throws -> String
    func uiEvent(session: String, jobId: String, kind: String, name: String, data: LiveJSON?) async throws
    func voiceToken(session: String, provider: LiveVoiceProvider, resume: String?) async throws -> LiveVoiceToken
    func webSocketRequest(token voiceToken: LiveVoiceToken) throws -> URLRequest
    func postOffer(token voiceToken: LiveVoiceToken, offerSdp: String) async throws -> String
    func artifact(session: String, jobId: String) async throws -> LiveArtifact
    func events(session: String, onOpen: @escaping @Sendable () -> Void) -> AsyncThrowingStream<[String: LiveJSON], Error>
}

/// Client for the Aegis Live service (`/api/aegis/live`), mirroring Web `liveApi.ts` and
/// Android `LiveClient.kt`.
///
/// The studio token (`LITTLEPRESS_TOKEN`) is sent as `Authorization: Bearer` only to requests
/// matching `origin`'s `(scheme, host, port)` and never across HTTP redirects.
final class LiveClient: @unchecked Sendable {
    static let liveBase = "/api/aegis/live"
    /// Default local Studio address when running on iOS Simulator against this Mac.
    static let localDevOrigin = "http://127.0.0.1:8200"
    /// Header carrying the one-time OpenAI call ticket when posting to Studio's own endpoint.
    static let callTicketHeader = "X-Aegis-Call-Ticket"

    let origin: String
    /// Blank when the input token contains characters an HTTP header cannot carry.
    let token: String

    private let baseURL: URL
    private let baseKey: String
    private let redirectBlocker = LiveNoRedirectDelegate()
    private let httpSession: URLSession
    private let deskSession: URLSession
    static let deskReadSeconds: TimeInterval = 75

    init(origin: String, token: String = "") {
        let cleaned = usableOrigin(origin) ?? Self.localDevOrigin
        self.origin = cleaned
        self.token = Self.usableToken(token) ?? ""
        self.baseURL = URL(string: cleaned + Self.liveBase)!
        self.baseKey = tokenKey(cleaned) ?? cleaned

        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60
        self.httpSession = URLSession(configuration: config, delegate: redirectBlocker, delegateQueue: nil)
        // DeepSeek voice: `/reply` may try two chat models in turn, and `/speech` streams a whole answer.
        let deskConfig = config.copy() as! URLSessionConfiguration
        deskConfig.timeoutIntervalForRequest = Self.deskReadSeconds
        deskConfig.timeoutIntervalForResource = Self.deskReadSeconds * 2
        self.deskSession = URLSession(configuration: deskConfig, delegate: redirectBlocker, delegateQueue: nil)
    }

    deinit {
        httpSession.invalidateAndCancel()
        deskSession.invalidateAndCancel()
    }

    /// Returns `raw` trimmed of surrounding whitespace, or `nil` when it contains spaces or
    /// non-ASCII characters an HTTP header token cannot carry.
    static func usableToken(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.unicodeScalars.allSatisfy({ $0.value >= 0x21 && $0.value <= 0x7E }) else {
            return nil
        }
        return trimmed
    }

    // ---- REST endpoints ------------------------------------------------------------------

    func profiles(language: String? = nil) async throws -> LiveProfiles {
        let query = language.map { [("lang", $0)] } ?? []
        let body = try await get("profiles", query: query)
        let list: [LiveProfile] = (body.arr("profiles") ?? []).compactMap { item in
            guard let obj = item.objectValue else { return nil }
            let starters = (obj.arr("starters") ?? []).compactMap(\.stringValue)
            return LiveProfile(
                id: obj.str("id") ?? "",
                name: obj.str("name") ?? "",
                description: obj.str("description"),
                starters: starters,
                hasLocal: obj.bool("has_local") ?? (obj.str("has_local") == "true")
            )
        }
        return LiveProfiles(defaultProfile: body.str("default"), profiles: list)
    }

    func startSession(profile: String?, local: Bool, web: Bool, language: String? = nil, thinking: String? = nil) async throws -> LiveSession {
        var payload: [String: LiveJSON] = [
            "local": .bool(local),
            "search": .bool(web),
        ]
        if let profile { payload["profile"] = .string(profile) }
        if let language { payload["language"] = .string(language) }
        if let thinking { payload["thinking"] = .string(thinking) }
        let body = try await post("session", payload: payload)
        guard let id = body.str("session"), !id.isEmpty else {
            throw LiveError(status: 0, message: "no session in the answer")
        }
        return LiveSession(id: id, profile: body.str("profile"))
    }

    /// How much the model thinks before writing a screen (`none`, `low`, `high`); nil: the endpoint's own setting.
    func setThinking(session: String, thinking: String?) async throws {
        _ = try await post("session/thinking", payload: [
            "session": .string(session),
            "thinking": thinking.map { .string($0) } ?? .null,
        ])
    }

    func setSources(session: String, local: Bool, web: Bool) async throws {
        _ = try await post("session/sources", payload: [
            "session": .string(session),
            "local": .bool(local),
            "web": .bool(web),
        ])
    }

    func readKnowledge(session: String) async throws -> String {
        let body = try await get("session/knowledge", query: [("session", session)])
        return body.str("text") ?? ""
    }

    func saveKnowledge(session: String, text: String) async throws {
        _ = try await post("session/knowledge", payload: [
            "session": .string(session),
            "text": .string(text),
        ])
    }

    /// `sceneScripts`: the program may draw its 3D with three.js; `LiveArtifact.sceneScripts` says if it does.
    func turn(session: String, callId: String, request: String, transcript: String? = nil, sceneScripts: Bool = false) async throws -> String {
        var payload: [String: LiveJSON] = [
            "session": .string(session),
            "call_id": .string(callId),
            "request": .string(request),
            "scene_scripts": .bool(sceneScripts),
        ]
        if let transcript, !transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["transcript"] = .string(transcript)
        }
        let body = try await post("turn", payload: payload)
        return body.str("job_id") ?? ""
    }

    func uiEvent(session: String, jobId: String, kind: String, name: String, data: LiveJSON?) async throws {
        _ = try await post("ui-event", payload: [
            "session": .string(session),
            "job_id": .string(jobId),
            "kind": .string(kind),
            "name": .string(name),
            "data": data ?? .null,
        ])
    }

    func voiceToken(session: String, provider: LiveVoiceProvider, resume: String? = nil) async throws -> LiveVoiceToken {
        var payload: [String: LiveJSON] = [
            "session": .string(session),
            "provider": .string(provider.wire),
        ]
        if let resume { payload["resume"] = .string(resume) }
        let body = try await post("voice-token", payload: payload)
        guard let tok = body.str("token"), !tok.isEmpty else {
            throw LiveError(status: 0, message: "no token in the answer")
        }
        return LiveVoiceToken(
            provider: body.str("provider") ?? provider.wire,
            token: tok,
            model: body.str("model") ?? "",
            expiresAt: body.str("expires_at"),
            endpoint: body.str("endpoint"),
            wsEndpoint: body.str("ws_endpoint")
        )
    }

    /// Builds the WebSocket upgrade request for Studio's OpenAI relay (`token.wsEndpoint`).
    /// Only sends the Studio token and one-time ticket when the endpoint matches this Studio's
    /// exact `(scheme, host, port)`.
    func webSocketRequest(token voiceToken: LiveVoiceToken) throws -> URLRequest {
        guard let rawEndpoint = voiceToken.wsEndpoint, !rawEndpoint.isEmpty else {
            throw LiveError(status: 0, message: "no WebSocket endpoint for OpenAI voice")
        }
        let resolvedString: String
        if rawEndpoint.hasPrefix("http://") || rawEndpoint.hasPrefix("https://")
            || rawEndpoint.hasPrefix("ws://") || rawEndpoint.hasPrefix("wss://") {
            resolvedString = rawEndpoint
        } else {
            resolvedString = origin + (rawEndpoint.hasPrefix("/") ? rawEndpoint : "/" + rawEndpoint)
        }
        guard var components = URLComponents(string: resolvedString),
              let rawScheme = components.scheme?.lowercased() else {
            throw LiveError(status: 0, message: "invalid OpenAI WebSocket endpoint")
        }
        let httpScheme: String
        let wsScheme: String
        switch rawScheme {
        case "http", "ws":
            httpScheme = "http"
            wsScheme = "ws"
        case "https", "wss":
            httpScheme = "https"
            wsScheme = "wss"
        default:
            throw LiveError(status: 0, message: "invalid OpenAI WebSocket scheme")
        }
        components.scheme = httpScheme
        guard let httpURL = components.url, sameService(httpURL) else {
            throw LiveError(status: 0, message: "OpenAI WebSocket endpoint must match the Playground origin")
        }
        components.scheme = wsScheme
        guard let wsURL = components.url else {
            throw LiveError(status: 0, message: "invalid OpenAI WebSocket URL")
        }
        var request = URLRequest(url: wsURL)
        if !self.token.isEmpty {
            request.setValue("Bearer \(self.token)", forHTTPHeaderField: "Authorization")
        }
        request.setValue(voiceToken.token, forHTTPHeaderField: Self.callTicketHeader)
        return request
    }

    /// Sends a WebRTC SDP offer to `token.endpoint`: carries `X-Aegis-Call-Ticket` plus the
    /// studio token for Studio's own origin, or `Authorization: Bearer <ticket>` only elsewhere.
    func postOffer(token voiceToken: LiveVoiceToken, offerSdp: String) async throws -> String {
        guard let endpoint = voiceToken.endpoint, !endpoint.isEmpty else {
            throw LiveError(status: 0, message: "no endpoint for the offer")
        }
        let urlString = endpoint.hasPrefix("http://") || endpoint.hasPrefix("https://")
            ? endpoint
            : origin + (endpoint.hasPrefix("/") ? endpoint : "/" + endpoint)
        guard let url = URL(string: urlString) else {
            throw LiveError(status: 0, message: "invalid offer endpoint")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/sdp", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(offerSdp.utf8)
        if sameService(url) {
            if !self.token.isEmpty {
                request.setValue("Bearer \(self.token)", forHTTPHeaderField: "Authorization")
            }
            request.setValue(voiceToken.token, forHTTPHeaderField: Self.callTicketHeader)
        } else {
            request.setValue("Bearer \(voiceToken.token)", forHTTPHeaderField: "Authorization")
        }
        let (data, http) = try await perform(request)
        let text = String(data: data, encoding: .utf8) ?? ""
        guard (200..<300).contains(http.statusCode) else {
            throw parseError(status: http.statusCode, text: text)
        }
        return text
    }

    func artifact(session: String, jobId: String) async throws -> LiveArtifact {
        let encodedJob = jobId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? jobId
        let body = try await get("artifacts/\(encodedJob)", query: [("session", session)])
        guard let program = body.str("program") else {
            throw LiveError(status: 0, message: "no program in the answer")
        }
        return LiveArtifact(
            jobId: jobId,
            program: program,
            sha256: body.str("sha256") ?? "",
            hostMeta: body.obj("host_meta"),
            runtime: body.obj("runtime").map {
                AegisRuntimeReference(id: $0.str("id") ?? "", version: $0.str("version") ?? "", manifestSha256: $0.str("manifest_sha256") ?? "")
            },
            sceneScripts: body["scene_scripts"] == .bool(true)
        )
    }

    /// Server-Sent Events stream for one conversation. `onOpen` runs as soon as the HTTP 200
    /// response headers arrive, before the first event is emitted.
    func events(session: String, onOpen: @escaping @Sendable () -> Void = {}) -> AsyncThrowingStream<[String: LiveJSON], Error> {
        var components = URLComponents(url: baseURL.appendingPathComponent("events"), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "session", value: session)]
        var request = URLRequest(url: components.url!)
        request.httpMethod = "GET"
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        applySameOriginToken(&request)

        return AsyncThrowingStream { continuation in
            let delegate = LiveSSEDelegate(
                onOpen: onOpen,
                onEvent: { event in continuation.yield(event) },
                onFinish: { error in
                    if let error {
                        continuation.finish(throwing: error)
                    } else {
                        continuation.finish(throwing: LiveError(status: 0, message: "the event stream ended"))
                    }
                },
                parseError: { [weak self] status, text in
                    self?.parseError(status: status, text: text) ?? LiveError(status: status, message: "HTTP \(status)")
                }
            )
            let config = URLSessionConfiguration.ephemeral
            config.httpCookieStorage = nil
            config.httpShouldSetCookies = false
            config.urlCredentialStorage = nil
            config.urlCache = nil
            config.timeoutIntervalForRequest = 60 * 60 * 24
            config.timeoutIntervalForResource = 60 * 60 * 24
            let streamSession = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
            let task = streamSession.dataTask(with: request)
            continuation.onTermination = { _ in
                delegate.markCancelled()
                task.cancel()
                streamSession.invalidateAndCancel()
            }
            delegate.attach(session: streamSession)
            task.resume()
        }
    }

    // ---- DeepSeek voice ------------------------------------------------------------------

    /// One request of a DeepSeek call to `token.endpoint` + `path`, with the call's ticket; only to
    /// this Playground service.
    private func deskRequest(token voiceToken: LiveVoiceToken, path: String, body: Data, contentType: String) throws -> URLRequest {
        guard let endpoint = voiceToken.endpoint, !endpoint.isEmpty else {
            throw LiveError(status: 0, message: "no endpoint for the voice call")
        }
        let raw = endpoint.hasPrefix("http") ? endpoint + path : origin + endpoint + path
        guard let url = URL(string: raw), sameService(url) else {
            throw LiveError(status: 0, message: "the voice call's endpoint is not on the Playground service")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        request.setValue(voiceToken.token, forHTTPHeaderField: Self.callTicketHeader)
        request.httpBody = body
        applySameOriginToken(&request)
        return request
    }

    // ---- HTTP helpers --------------------------------------------------------------------

    private func sameService(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(),
              let rawHost = url.host?.lowercased(), !rawHost.isEmpty else { return false }
        let port = url.port ?? (scheme == "https" ? 443 : 80)
        let host = (rawHost.contains(":") && !rawHost.hasPrefix("[")) ? "[\(rawHost)]" : rawHost
        return "\(scheme)://\(host):\(port)" == baseKey
    }

    fileprivate func applySameOriginToken(_ request: inout URLRequest) {
        guard !token.isEmpty, let url = request.url, sameService(url) else { return }
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }

    private func get(_ path: String, query: [(String, String)] = []) async throws -> [String: LiveJSON] {
        var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty {
            components.queryItems = query.map { URLQueryItem(name: $0.0, value: $0.1) }
        }
        var request = URLRequest(url: components.url!)
        request.httpMethod = "GET"
        applySameOriginToken(&request)
        return try await sendJSON(request)
    }

    private func post(_ path: String, payload: [String: LiveJSON]) async throws -> [String: LiveJSON] {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try LiveJSON.object(payload).jsonData()
        applySameOriginToken(&request)
        return try await sendJSON(request)
    }

    private func sendJSON(_ request: URLRequest) async throws -> [String: LiveJSON] {
        let (data, http) = try await perform(request)
        let text = String(data: data, encoding: .utf8) ?? ""
        guard (200..<300).contains(http.statusCode) else {
            throw parseError(status: http.statusCode, text: text)
        }
        if http.statusCode == 204 || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return [:]
        }
        return LiveJSON.parse(data)?.objectValue ?? [:]
    }

    fileprivate func perform(_ request: URLRequest, on session: URLSession? = nil) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await (session ?? httpSession).data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw LiveError(status: 0, message: "network: invalid response")
            }
            return (data, http)
        } catch let error as LiveError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw LiveError(status: 0, message: "network: \(error.localizedDescription)")
        }
    }

    fileprivate func parseError(status: Int, text: String) -> LiveError {
        let body = LiveJSON.parse(text)?.objectValue
        let detail = body?["detail"]
        let failure = body?.obj("error")
        let message = detail?.stringValue
            ?? detail?.objectValue?.str("message")
            ?? failure?.str("message")
            ?? "HTTP \(status)"
        let code = detail?.objectValue?.str("code")
            ?? failure?.str("code")
            ?? body?.str("code")
        return LiveError(status: status, message: message, code: code)
    }
}

/// Never follows redirects so the studio token cannot be forwarded to another origin.
private final class LiveNoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/// Byte-accurate SSE parser using `URLSessionDataDelegate` so `onOpen` runs on HTTP 200
/// headers and blank-line event separators are never dropped.
private final class LiveSSEDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private let onOpen: @Sendable () -> Void
    private let onEvent: @Sendable ([String: LiveJSON]) -> Void
    private let onFinish: @Sendable (Error?) -> Void
    private let parseError: @Sendable (Int, String) -> LiveError

    private weak var ownedSession: URLSession?
    private var statusCode: Int = 0
    private var errorBody = Data()
    private var lineBuffer = Data()
    private var eventDataLines: [String] = []
    private var cancelled = false
    private var finished = false

    init(
        onOpen: @escaping @Sendable () -> Void,
        onEvent: @escaping @Sendable ([String: LiveJSON]) -> Void,
        onFinish: @escaping @Sendable (Error?) -> Void,
        parseError: @escaping @Sendable (Int, String) -> LiveError
    ) {
        self.onOpen = onOpen
        self.onEvent = onEvent
        self.onFinish = onFinish
        self.parseError = parseError
    }

    func attach(session: URLSession) {
        lock.withLock { ownedSession = session }
    }

    func markCancelled() {
        lock.withLock { cancelled = true }
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        let opened: Bool = lock.withLock {
            statusCode = code
            return (200..<300).contains(code) && !cancelled
        }
        completionHandler(.allow)
        if opened {
            onOpen()
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        var eventsToEmit: [[String: LiveJSON]] = []
        lock.withLock {
            guard !cancelled && !finished else { return }
            if !(200..<300).contains(statusCode) {
                errorBody.append(data)
                return
            }
            lineBuffer.append(data)
            while let newlineIndex = lineBuffer.firstIndex(of: 0x0A) {
                var lineData = lineBuffer[..<newlineIndex]
                lineBuffer.removeSubrange(...newlineIndex)
                if lineData.last == 0x0D {
                    lineData = lineData.dropLast()
                }
                let line = String(data: lineData, encoding: .utf8) ?? ""
                if line.isEmpty {
                    if !eventDataLines.isEmpty {
                        let joined = eventDataLines.joined(separator: "\n")
                        eventDataLines.removeAll(keepingCapacity: true)
                        if let obj = LiveJSON.parse(joined)?.objectValue {
                            eventsToEmit.append(obj)
                        }
                    }
                } else if line.hasPrefix("data:") {
                    var value = String(line.dropFirst(5))
                    if value.hasPrefix(" ") { value.removeFirst() }
                    eventDataLines.append(value)
                }
            }
        }
        for event in eventsToEmit {
            onEvent(event)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let outcome: (shouldFinish: Bool, err: Error?) = lock.withLock {
            guard !finished else { return (false, nil) }
            finished = true
            if cancelled { return (false, nil) }
            if statusCode != 0 && !(200..<300).contains(statusCode) {
                let text = String(data: errorBody, encoding: .utf8) ?? ""
                return (true, parseError(statusCode, text))
            }
            if let error {
                return (true, LiveError(status: 0, message: "the event stream dropped: \(error.localizedDescription)"))
            }
            return (true, nil)
        }
        ownedSession?.finishTasksAndInvalidate()
        if outcome.shouldFinish {
            onFinish(outcome.err)
        }
    }
}

extension LiveClient: LiveBackend {
    func deskPost(token: LiveVoiceToken, path: String, body: Data, contentType: String) async throws -> Data {
        let request = try deskRequest(token: token, path: path, body: body, contentType: contentType)
        let (data, http) = try await perform(request, on: deskSession)
        guard (200..<300).contains(http.statusCode) else {
            throw parseError(status: http.statusCode, text: String(data: data, encoding: .utf8) ?? "")
        }
        return data
    }

    /// The spoken answer, handed over while it arrives. Cancelling the caller cancels the request,
    /// so a hung-up call does not keep the service synthesizing speech nobody hears.
    func deskStream(
        token: LiveVoiceToken,
        path: String,
        body: Data,
        contentType: String,
        onChunk: (Data) -> Void
    ) async throws {
        let request = try deskRequest(token: token, path: path, body: body, contentType: contentType)
        let bytes: URLSession.AsyncBytes
        let response: URLResponse
        do {
            (bytes, response) = try await deskSession.bytes(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw LiveError(status: 0, message: "network: \(error.localizedDescription)")
        }
        guard let http = response as? HTTPURLResponse else {
            throw LiveError(status: 0, message: "network: invalid response")
        }
        guard (200..<300).contains(http.statusCode) else {
            var text = Data()
            for try await byte in bytes { text.append(byte) }
            throw parseError(status: http.statusCode, text: String(data: text, encoding: .utf8) ?? "")
        }
        // 100 ms of 24 kHz PCM16 per chunk.
        var buffer = Data()
        buffer.reserveCapacity(4_800)
        do {
            for try await byte in bytes {
                buffer.append(byte)
                if buffer.count >= 4_800 {
                    onChunk(buffer)
                    buffer.removeAll(keepingCapacity: true)
                }
            }
        } catch {
            try Task.checkCancellation()
            throw LiveError(status: 0, message: "network: \(error.localizedDescription)")
        }
        if !buffer.isEmpty { onChunk(buffer) }
    }
}
