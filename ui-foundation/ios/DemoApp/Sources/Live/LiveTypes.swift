import Foundation
import LittlePressContracts

/// Voice model providers supported by the Aegis Live service protocol.
enum LiveVoiceProvider: String, CaseIterable, Identifiable, Equatable, Hashable, Sendable {
    case openai
    case gemini
    case deepseek
    /// iOS speech recognition and synthesis around the model of Chat settings, with no service.
    case device

    var id: String { rawValue }
    var wire: String { rawValue }

    var label: String {
        switch self {
        case .openai: return "OpenAI Realtime"
        case .gemini: return "Gemini Live"
        case .deepseek: return "DeepSeek"
        case .device: return cityWalkText("iPhone voice", "iPhone 语音")
        }
    }
}

enum LiveVoiceState: Equatable, Sendable {
    case idle
    case connecting
    case listening
    case speaking
    case closed
    case error
}

/// What `POST /voice-token` returns. For OpenAI, `token` is a one-time ticket for `endpoint`
/// (WebRTC) or `wsEndpoint` (Studio WebSocket relay).
struct LiveVoiceToken: Equatable, Sendable {
    let provider: String
    let token: String
    let model: String
    let expiresAt: String?
    let endpoint: String?
    let wsEndpoint: String?

    init(
        provider: String,
        token: String,
        model: String,
        expiresAt: String? = nil,
        endpoint: String? = nil,
        wsEndpoint: String? = nil
    ) {
        self.provider = provider
        self.token = token
        self.model = model
        self.expiresAt = expiresAt
        self.endpoint = endpoint
        self.wsEndpoint = wsEndpoint
    }
}

/// Sendable JSON value used across the Aegis Live client, voice adapters, and surface bridge.
enum LiveJSON: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([LiveJSON])
    case object([String: LiveJSON])

    init(any value: Any?) {
        switch value {
        case nil, is NSNull:
            self = .null
        case let str as String:
            self = .string(str)
        case let num as NSNumber:
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                self = .bool(num.boolValue)
            } else {
                self = .number(num.doubleValue)
            }
        case let bool as Bool:
            self = .bool(bool)
        case let dbl as Double:
            self = .number(dbl)
        case let int as Int:
            self = .number(Double(int))
        case let list as [Any]:
            self = .array(list.map { LiveJSON(any: $0) })
        case let dict as [String: Any]:
            var out: [String: LiveJSON] = [:]
            out.reserveCapacity(dict.count)
            for (k, v) in dict { out[k] = LiveJSON(any: v) }
            self = .object(out)
        default:
            self = .string(String(describing: value!))
        }
    }

    static func parse(_ data: Data) -> LiveJSON? {
        guard let raw = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            return nil
        }
        return LiveJSON(any: raw)
    }

    static func parse(_ text: String) -> LiveJSON? {
        parse(Data(text.utf8))
    }

    var anyValue: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let v): return v
        case .number(let v): return v
        case .string(let v): return v
        case .array(let items): return items.map(\.anyValue)
        case .object(let dict): return dict.mapValues(\.anyValue)
        }
    }

    var stringValue: String? {
        if case .string(let v) = self { return v }
        return nil
    }

    var boolValue: Bool? {
        if case .bool(let v) = self { return v }
        return nil
    }

    var doubleValue: Double? {
        if case .number(let v) = self { return v }
        return nil
    }

    var intValue: Int? {
        guard case .number(let v) = self, v.isFinite else { return nil }
        return Int(v)
    }

    var arrayValue: [LiveJSON]? {
        if case .array(let v) = self { return v }
        return nil
    }

    var objectValue: [String: LiveJSON]? {
        if case .object(let v) = self { return v }
        return nil
    }

    var rawText: String {
        switch self {
        case .null: return "null"
        case .bool(let v): return v ? "true" : "false"
        case .number(let v):
            if v.rounded() == v && v.isFinite && abs(v) < 1e15 {
                return String(Int64(v))
            }
            return String(v)
        case .string(let v): return v
        case .array, .object:
            guard let data = try? JSONSerialization.data(withJSONObject: anyValue, options: [.sortedKeys]),
                  let str = String(data: data, encoding: .utf8) else { return "" }
            return str
        }
    }

    func jsonData() throws -> Data {
        try JSONSerialization.data(withJSONObject: anyValue, options: [.fragmentsAllowed, .withoutEscapingSlashes])
    }

    func jsonString() -> String? {
        guard let data = try? jsonData() else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

extension Dictionary where Key == String, Value == LiveJSON {
    func str(_ key: String) -> String? { self[key]?.stringValue }
    func bool(_ key: String) -> Bool? { self[key]?.boolValue }
    func obj(_ key: String) -> [String: LiveJSON]? { self[key]?.objectValue }
    func arr(_ key: String) -> [LiveJSON]? { self[key]?.arrayValue }
}

struct LiveToolCall: Equatable, Sendable {
    let id: String
    let name: String
    let args: [String: LiveJSON]
    /// The words of the turn that produced the call, when the adapter knows them (DeepSeek, whose
    /// calls may come up to a minute after the words were heard). Nil for the realtime providers,
    /// whose calls follow the words at once.
    var transcript: String? = nil
}

enum LiveSpeaker: Equatable, Sendable {
    case user
    case assistant
}

struct LiveVoiceLevels: Equatable, Sendable {
    let mic: Float
    let voice: Float

    static let zero = LiveVoiceLevels(mic: 0, voice: 0)
}

/// Callbacks delivered on the main actor from a voice adapter to the controller.
struct LiveVoiceCallbacks {
    let onState: @MainActor (LiveVoiceState, String?) -> Void
    let onToolCall: @MainActor (LiveToolCall) -> Void
    let onToolCallCancelled: @MainActor ([String]) -> Void
    let onTranscript: @MainActor (LiveSpeaker, String, Bool) -> Void

    init(
        onState: @escaping @MainActor (LiveVoiceState, String?) -> Void,
        onToolCall: @escaping @MainActor (LiveToolCall) -> Void,
        onToolCallCancelled: @escaping @MainActor ([String]) -> Void = { _ in },
        onTranscript: @escaping @MainActor (LiveSpeaker, String, Bool) -> Void = { _, _, _ in }
    ) {
        self.onState = onState
        self.onToolCall = onToolCall
        self.onToolCallCancelled = onToolCallCancelled
        self.onTranscript = onTranscript
    }
}

struct LiveVoiceOptions {
    let fetchToken: (LiveVoiceProvider, String?) async throws -> LiveVoiceToken
    let callbacks: LiveVoiceCallbacks
    let postOffer: (LiveVoiceToken, String) async throws -> String
    let wsRequest: (LiveVoiceToken) throws -> URLRequest
    /// DeepSeek: requests to `LiveVoiceToken.endpoint`.
    let desk: LiveDeskTransport?

    init(
        fetchToken: @escaping (LiveVoiceProvider, String?) async throws -> LiveVoiceToken,
        callbacks: LiveVoiceCallbacks,
        postOffer: @escaping (LiveVoiceToken, String) async throws -> String,
        wsRequest: @escaping (LiveVoiceToken) throws -> URLRequest = { _ in
            throw LiveError(status: 0, message: "no WebSocket endpoint configured")
        },
        desk: LiveDeskTransport? = nil
    ) {
        self.fetchToken = fetchToken
        self.callbacks = callbacks
        self.postOffer = postOffer
        self.wsRequest = wsRequest
        self.desk = desk
    }
}

/// The single voice interface `AegisLiveController` talks to, mirroring Web and Android.
protocol LiveVoiceSession: AnyObject {
    var provider: LiveVoiceProvider { get }
    func start()
    func stop()
    func respondTool(id: String, result: [String: LiveJSON])
    func say(_ text: String)
    func sayTrustedNotice(noticeId: String?, code: String?, fallbackText: String)
    func setMuted(_ muted: Bool)
    func levels() -> LiveVoiceLevels
}

extension LiveVoiceSession {
    func sayTrustedNotice(noticeId: String?, code: String?, fallbackText: String) {
        say(fallbackText)
    }
}

struct LiveProfile: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let description: String?
    let starters: [String]
    let hasLocal: Bool
}

struct LiveProfiles: Equatable, Sendable {
    let defaultProfile: String?
    let profiles: [LiveProfile]
}

struct LiveSession: Equatable, Sendable {
    let id: String
    let profile: String?
}

struct LiveArtifact: Equatable, Sendable {
    let jobId: String
    let program: String
    let sha256: String
    let hostMeta: [String: LiveJSON]?
    /// The runtime files the program was checked on; nil from a service that does not say.
    var runtime: AegisRuntimeReference?
    /// The program draws a scene with three.js. The controller lets it, in a conversation that asked for it.
    var sceneScripts = false
}

/// A refused call or transport failure.
struct LiveError: Error, LocalizedError, Equatable, Sendable {
    let status: Int
    let message: String
    let code: String?

    init(status: Int, message: String, code: String? = nil) {
        self.status = status
        self.message = message
        self.code = code
    }

    var expired: Bool { status == 404 }
    var busy: Bool { status == 429 && code == "busy" }
    var tokenRejected: Bool { status == 401 }

    var errorDescription: String? { message }
}

/// Returns `raw` normalized as `http(s)://host[:port]` (without trailing slash), or `nil`
/// when it is not a bare HTTP(S) origin (missing scheme/host, credentials, query, fragment, or path).
func usableOrigin(_ raw: String) -> String? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleaned = trimmed.hasSuffix("/") ? String(trimmed.dropLast()) : trimmed
    guard !cleaned.isEmpty,
          let parts = URLComponents(string: cleaned),
          let scheme = parts.scheme?.lowercased(),
          scheme == "http" || scheme == "https",
          let host = parts.host, !host.isEmpty,
          parts.user == nil, parts.password == nil,
          parts.query == nil, parts.fragment == nil,
          parts.path.isEmpty || parts.path == "/" else {
        return nil
    }
    let loweredSchemePrefix = cleaned.prefix(while: { $0 != ":" }).lowercased()
    guard loweredSchemePrefix == "http" || loweredSchemePrefix == "https" else { return nil }
    // Reject extra trailing slashes such as "https://example.com//".
    if cleaned.hasSuffix("/") { return nil }
    return cleaned
}

/// Canonical `scheme://host:port` key used to scope saved tokens and same-origin checks.
func tokenKey(_ origin: String) -> String? {
    guard let normalized = usableOrigin(origin),
          let parts = URLComponents(string: normalized),
          let scheme = parts.scheme?.lowercased(),
          let rawHost = parts.host?.lowercased(), !rawHost.isEmpty else {
        return nil
    }
    let port = parts.port ?? (scheme == "https" ? 443 : 80)
    let host = (rawHost.contains(":") && !rawHost.hasPrefix("[")) ? "[\(rawHost)]" : rawHost
    return "\(scheme)://\(host):\(port)"
}
