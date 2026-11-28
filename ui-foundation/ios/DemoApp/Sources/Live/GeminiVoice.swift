import Foundation

/// Gemini Live over native `URLSessionWebSocketTask` + `AVAudioEngine` with hardware voice
/// processing (AEC/NS), mirroring Web `gemini.ts` and Android `GeminiVoice.kt`.
final class GeminiVoice: LiveVoiceSession, @unchecked Sendable {
    let provider: LiveVoiceProvider = .gemini

    private static let host = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage"
    private static let method = "v1alpha.GenerativeService.BidiGenerateContentConstrained"
    private static let inputRate = 16_000
    private static let outputRate = 24_000
    private static let reconnectLimit = 4

    private let options: LiveVoiceOptions
    private let socketFactory: LiveWebSocketFactory
    private let audioFactory: () -> LiveAudioController

    private let lock = NSLock()
    private var socket: LiveWebSocketHandle?
    private var socketGeneration: UInt64 = 0
    private var audio: LiveAudioController?
    private var token: LiveVoiceToken?
    private var handle: String?
    private var ready = false
    private var generating = false
    private var stopped = true
    private var muted = false
    private var state: LiveVoiceState = .idle
    private var attempts = 0
    private var connectTask: Task<Void, Never>?
    private var leaveTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var notices: [String] = []
    private var calls: [String: String] = [:]
    private var heardUser = ""
    private var heardAssistant = ""

    init(
        options: LiveVoiceOptions,
        socketFactory: LiveWebSocketFactory = URLSessionLiveWebSocketFactory(),
        audioFactory: @escaping () -> LiveAudioController = { NativeLiveAudioIO(inputRate: 16_000, outputRate: 24_000) }
    ) {
        self.options = options
        self.socketFactory = socketFactory
        self.audioFactory = audioFactory
    }

    func start() {
        let shouldStart: Bool = lock.withLock {
            guard stopped else { return false }
            stopped = false
            attempts = 0
            handle = nil
            token = nil
            ready = false
            generating = false
            notices.removeAll()
            calls.removeAll()
            heardUser = ""
            heardAssistant = ""
            return true
        }
        guard shouldStart else { return }
        setState(.connecting)

        let audioIO = audioFactory()
        do {
            try audioIO.start(
                onMicChunk: { [weak self] pcm in
                    self?.sendAudioChunk(pcm)
                },
                onPlaybackIdle: { [weak self] in
                    self?.handlePlaybackIdle()
                }
            )
        } catch {
            audioIO.stop()
            fail("audio failed: \(error.localizedDescription)")
            return
        }

        let startGeneration: UInt64? = lock.withLock {
            if stopped { return nil }
            audio = audioIO
            socketGeneration &+= 1
            return socketGeneration
        }
        guard let startGeneration else {
            audioIO.stop()
            return
        }

        let task: Task<Void, Never> = Task { [weak self] in
            guard let self else { return }
            await self.connect(expectedGeneration: startGeneration)
        }
        lock.withLock {
            if !stopped && socketGeneration == startGeneration {
                connectTask = task
            } else {
                task.cancel()
            }
        }
    }

    func stop() {
        let (shouldNotify, released): (Bool, (LiveWebSocketHandle?, LiveAudioController?)) = lock.withLock {
            guard !stopped else { return (false, (nil, nil)) }
            stopped = true
            return (true, releaseLocked())
        }
        released.0?.close(code: .normalClosure, reason: "stopped")
        released.1?.stop()
        if shouldNotify {
            setState(.closed)
        }
    }

    func respondTool(id: String, result: [String: LiveJSON]) {
        lock.withLock {
            guard let name = calls.removeValue(forKey: id) else { return }
            let extendedThinking = token?.model.contains("extended-thinking") == true
            var fnResponse: [String: LiveJSON] = [
                "id": .string(id),
                "name": .string(name),
                "response": .object(result),
            ]
            if !extendedThinking {
                fnResponse["scheduling"] = .string("WHEN_IDLE")
            }
            sendLocked([
                "toolResponse": .object([
                    "functionResponses": .array([.object(fnResponse)]),
                ]),
            ])
        }
    }

    func say(_ text: String) {
        lock.withLock {
            guard !stopped else { return }
            notices.append(text)
            settleLocked()
        }
    }

    func setMuted(_ nextMuted: Bool) {
        lock.withLock {
            guard muted != nextMuted else { return }
            muted = nextMuted
            if nextMuted && ready {
                sendLocked([
                    "realtimeInput": .object([
                        "audioStreamEnd": .bool(true),
                    ]),
                ])
            }
        }
    }

    func levels() -> LiveVoiceLevels {
        lock.withLock {
            LiveVoiceLevels(
                mic: muted ? 0 : (audio?.micLevel ?? 0),
                voice: audio?.voiceLevel ?? 0
            )
        }
    }

    // ---- Connection & protocol -----------------------------------------------------------

    private func connect(expectedGeneration: UInt64) async {
        let currentHandle: String?? = lock.withLock {
            guard !stopped, socketGeneration == expectedGeneration else { return nil }
            leaveTask?.cancel()
            leaveTask = nil
            ready = false
            generating = false
            return .some(handle)
        }
        guard let currentHandle else { return }
        setState(.connecting)

        let fetched: LiveVoiceToken
        do {
            fetched = try await options.fetchToken(.gemini, currentHandle)
        } catch {
            let shouldFail: Bool = lock.withLock { !stopped && socketGeneration == expectedGeneration }
            if shouldFail {
                fail(error.localizedDescription)
            }
            return
        }

        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+&=?/")
        let encodedToken = fetched.token.addingPercentEncoding(withAllowedCharacters: allowed) ?? fetched.token
        guard let url = URL(string: "\(Self.host).\(Self.method)?access_token=\(encodedToken)") else {
            let shouldFail: Bool = lock.withLock { !stopped && socketGeneration == expectedGeneration }
            if shouldFail {
                fail("invalid Gemini WebSocket URL")
            }
            return
        }

        let oldSocket: LiveWebSocketHandle? = lock.withLock {
            guard !stopped, !Task.isCancelled, socketGeneration == expectedGeneration else { return nil }
            let previous = socket
            socket = nil
            leaveTask?.cancel()
            leaveTask = nil
            socketGeneration &+= 1
            let generation = socketGeneration
            token = fetched
            let ws = socketFactory.connect(
                url: url,
                onOpen: { [weak self] in
                    self?.handleOpen(generation: generation, model: fetched.model)
                },
                onMessage: { [weak self] text in
                    self?.onRawMessage(generation: generation, text: text)
                },
                onClose: { [weak self] code, reason in
                    self?.handleClose(generation: generation, code: code, reason: reason)
                }
            )
            socket = ws
            return previous
        }
        oldSocket?.close(code: .normalClosure, reason: "replaced")
    }

    private func handleOpen(generation: UInt64, model: String) {
        lock.withLock {
            guard socketGeneration == generation, socket != nil, !stopped else { return }
            sendLocked([
                "setup": .object([
                    "model": .string(geminiModelPath(model)),
                ]),
            ])
        }
    }

    private func onRawMessage(generation: UInt64, text: String) {
        guard let message = LiveJSON.parse(text)?.objectValue else { return }
        lock.withLock {
            guard socketGeneration == generation, socket != nil, !stopped else { return }
            handleMessageLocked(message, generation: generation)
        }
    }

    private func handleMessageLocked(_ message: [String: LiveJSON], generation: UInt64) {
        if message["setupComplete"] != nil {
            ready = true
            attempts = 0
            settleLocked()
            return
        }

        if let update = message.obj("sessionResumptionUpdate") {
            let resumable = update.bool("resumable") == true
            if resumable, let newHandle = update.str("newHandle"), !newHandle.isEmpty {
                handle = newHandle
            }
        }

        if let goAway = message.obj("goAway") {
            let seconds = geminiDurationSeconds(goAway.str("timeLeft"))
            let waitSec = max(0.0, seconds - 5.0)
            let deadline = Date().addingTimeInterval(waitSec)
            leaveTask?.cancel()
            leaveTask = Task { [weak self] in
                while let self, !Task.isCancelled {
                    let decision: (stillCurrent: Bool, shouldLeave: Bool) = self.lock.withLock {
                        guard !self.stopped, self.socketGeneration == generation, self.socket != nil else {
                            return (false, false)
                        }
                        return (true, !self.busyLocked() || Date() >= deadline)
                    }
                    if !decision.stillCurrent { return }
                    if decision.shouldLeave {
                        self.reconnect(for: generation)
                        return
                    }
                    try? await Task.sleep(nanoseconds: 250_000_000)
                }
            }
        }

        if let functionCalls = message.obj("toolCall")?.arr("functionCalls") {
            for item in functionCalls {
                guard let obj = item.objectValue, let name = obj.str("name") else { continue }
                let id = obj.str("id") ?? "\(name)-\(Int64(Date().timeIntervalSince1970 * 1000))"
                let args = obj.obj("args") ?? [:]
                calls[id] = name
                let call = LiveToolCall(id: id, name: name, args: args)
                let callbacks = options.callbacks
                Task { @MainActor in callbacks.onToolCall(call) }
            }
        }

        if let cancelledArray = message.obj("toolCallCancellation")?.arr("ids") {
            let ids = cancelledArray.compactMap(\.stringValue)
            for id in ids { calls.removeValue(forKey: id) }
            if !ids.isEmpty {
                let callbacks = options.callbacks
                Task { @MainActor in callbacks.onToolCallCancelled(ids) }
            }
        }

        guard let content = message.obj("serverContent") else { return }

        if let inputText = content.obj("inputTranscription")?.str("text"), !inputText.isEmpty {
            heardUser += inputText
            let line = heardUser
            let callbacks = options.callbacks
            Task { @MainActor in callbacks.onTranscript(.user, line, false) }
        }

        if let outputText = content.obj("outputTranscription")?.str("text"), !outputText.isEmpty {
            closeLineLocked(.user)
            heardAssistant += outputText
            let line = heardAssistant
            let callbacks = options.callbacks
            Task { @MainActor in callbacks.onTranscript(.assistant, line, false) }
        }

        if content.bool("interrupted") == true {
            audio?.flushPlayback()
            generating = false
            closeLineLocked(.assistant)
        }

        if let parts = content.obj("modelTurn")?.arr("parts") {
            for part in parts {
                guard let inline = part.objectValue?.obj("inlineData"),
                      let mime = inline.str("mimeType"), mime.hasPrefix("audio/pcm"),
                      let b64 = inline.str("data"),
                      let pcm = Data(base64Encoded: b64) else { continue }
                closeLineLocked(.user)
                generating = true
                audio?.enqueuePlayback(pcm)
            }
        }

        let turnComplete = content.bool("turnComplete") == true
        let generationComplete = content.bool("generationComplete") == true
        if turnComplete || generationComplete {
            generating = false
            if turnComplete { closeLineLocked(.assistant) }
        }

        settleLocked()
    }

    private func handleClose(generation: UInt64, code: Int, reason: String) {
        let (schedule, released): ((delayMs: UInt64, reconnectGen: UInt64)?, (LiveWebSocketHandle?, LiveAudioController?)) = lock.withLock {
            guard socketGeneration == generation, socket != nil else { return (nil, (nil, nil)) }
            leaveTask?.cancel()
            leaveTask = nil
            connectTask?.cancel()
            connectTask = nil
            reconnectTask?.cancel()
            reconnectTask = nil
            socketGeneration &+= 1
            let reconnectGen = socketGeneration
            socket = nil
            ready = false
            if stopped { return (nil, (nil, nil)) }
            attempts += 1
            if attempts > Self.reconnectLimit {
                let suffix = reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : " \(reason)"
                stopped = true
                let r = releaseLocked()
                setStateLocked(.error, detail: "connection closed (\(code)\(suffix))")
                return (nil, r)
            }
            return ((min(4_000, UInt64(300) << UInt64(attempts - 1)), reconnectGen), (nil, nil))
        }
        released.0?.close(code: .normalClosure, reason: "stopped")
        released.1?.stop()
        guard let schedule else { return }
        let task = Task { [weak self] in
            try? await Task.sleep(nanoseconds: schedule.delayMs * 1_000_000)
            guard let self, !Task.isCancelled else { return }
            await self.connect(expectedGeneration: schedule.reconnectGen)
        }
        lock.withLock {
            if !stopped && socketGeneration == schedule.reconnectGen {
                reconnectTask = task
            } else {
                task.cancel()
            }
        }
    }

    private func reconnect(for expectedGeneration: UInt64) {
        let (reconnectGen, oldSocket): (UInt64?, LiveWebSocketHandle?) = lock.withLock {
            guard !stopped, socketGeneration == expectedGeneration, socket != nil else { return (nil, nil) }
            leaveTask?.cancel()
            leaveTask = nil
            reconnectTask?.cancel()
            reconnectTask = nil
            connectTask?.cancel()
            connectTask = nil
            socketGeneration &+= 1
            let nextGen = socketGeneration
            let old = socket
            socket = nil
            ready = false
            return (nextGen, old)
        }
        guard let reconnectGen else { return }
        oldSocket?.close(code: .normalClosure, reason: "goAway")
        let task: Task<Void, Never> = Task { [weak self] in
            guard let self else { return }
            await self.connect(expectedGeneration: reconnectGen)
        }
        lock.withLock {
            if !stopped && socketGeneration == reconnectGen {
                connectTask = task
            } else {
                task.cancel()
            }
        }
    }

    private func sendAudioChunk(_ pcm: Data) {
        let encoded = pcm.base64EncodedString()
        lock.withLock {
            guard !stopped, ready, !muted else { return }
            sendLocked([
                "realtimeInput": .object([
                    "audio": .object([
                        "data": .string(encoded),
                        "mimeType": .string("audio/pcm;rate=\(Self.inputRate)"),
                    ]),
                ]),
            ])
        }
    }

    private func handlePlaybackIdle() {
        lock.withLock { settleLocked() }
    }

    private func sendLocked(_ payload: [String: LiveJSON]) {
        guard let text = LiveJSON.object(payload).jsonString() else { return }
        socket?.send(text: text)
    }

    private func busyLocked() -> Bool {
        generating || (audio?.isPlaying == true)
    }

    private func settleLocked() {
        guard !stopped, ready else { return }
        if busyLocked() {
            setStateLocked(.speaking)
            return
        }
        setStateLocked(.listening)
        guard !notices.isEmpty else { return }
        let notice = notices.removeFirst()
        generating = true
        sendLocked([
            "realtimeInput": .object([
                "text": .string(notice),
            ]),
        ])
        setStateLocked(.speaking)
    }

    private func closeLineLocked(_ speaker: LiveSpeaker) {
        let text: String
        if speaker == .user {
            guard !heardUser.isEmpty else { return }
            text = heardUser
            heardUser = ""
        } else {
            guard !heardAssistant.isEmpty else { return }
            text = heardAssistant
            heardAssistant = ""
        }
        let callbacks = options.callbacks
        Task { @MainActor in callbacks.onTranscript(speaker, text, true) }
    }

    private func fail(_ detail: String) {
        let released: (LiveWebSocketHandle?, LiveAudioController?) = lock.withLock {
            if stopped && state == .error { return (nil, nil) }
            stopped = true
            let r = releaseLocked()
            setStateLocked(.error, detail: detail)
            return r
        }
        released.0?.close(code: .normalClosure, reason: "stopped")
        released.1?.stop()
    }

    private func releaseLocked() -> (LiveWebSocketHandle?, LiveAudioController?) {
        socketGeneration &+= 1
        connectTask?.cancel()
        connectTask = nil
        leaveTask?.cancel()
        leaveTask = nil
        reconnectTask?.cancel()
        reconnectTask = nil
        let oldSocket = socket
        socket = nil
        let oldAudio = audio
        audio = nil
        ready = false
        generating = false
        notices.removeAll()
        calls.removeAll()
        return (oldSocket, oldAudio)
    }

    private func isStopped() -> Bool {
        lock.withLock { stopped }
    }

    private func setState(_ next: LiveVoiceState, detail: String? = nil) {
        lock.withLock { setStateLocked(next, detail: detail) }
    }

    private func setStateLocked(_ next: LiveVoiceState, detail: String? = nil) {
        guard next != state || detail != nil else { return }
        state = next
        let callbacks = options.callbacks
        Task { @MainActor in callbacks.onState(next, detail) }
    }
}

// ---- Protocol helpers --------------------------------------------------------------------

func geminiModelPath(_ model: String) -> String {
    model.hasPrefix("models/") ? model : "models/\(model)"
}

/// Parses a protobuf Duration string such as `"57s"` or `"57.5s"`.
func geminiDurationSeconds(_ duration: String?) -> Double {
    guard let duration else { return 30.0 }
    var cleaned = duration.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.hasSuffix("s") { cleaned.removeLast() }
    guard let parsed = Double(cleaned), parsed.isFinite, parsed >= 0 else { return 30.0 }
    return parsed
}
