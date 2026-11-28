import Foundation

/// OpenAI Realtime over Studio's WebSocket relay (`/api/aegis/live/openai/ws`) using native
/// `URLSessionWebSocketTask` + shared `NativeLiveAudioIO` (24 kHz mono PCM16 + hardware AEC).
///
/// The app never holds an OpenAI API key or ephemeral `client_secret`: it exchanges a one-time
/// ticket with Studio, Studio configures the OpenAI session once and enforces a strict client
/// event allowlist while relaying audio, transcripts, tool calls, and notices.
final class OpenAiVoice: LiveVoiceSession, @unchecked Sendable {
    let provider: LiveVoiceProvider = .openai

    private let options: LiveVoiceOptions
    private let socketFactory: LiveWebSocketFactory
    private let audioFactory: () -> LiveAudioController

    private let lock = NSLock()
    private var socket: LiveWebSocketHandle?
    private var socketGeneration: UInt64 = 0
    private var audio: LiveAudioController?
    private var connectTask: Task<Void, Never>?

    private var stopped = true
    private var ready = false
    private var muted = false
    private var generating = false
    private var audioPlaying = false
    private var userSpeaking = false
    private var pendingToolReply = false
    private var state: LiveVoiceState = .idle

    private enum TrustedNotice {
        case noticeId(String)
        case code(String)
    }

    private var notices: [TrustedNotice] = []
    private var openCalls = Set<String>()
    private var seenCalls = Set<String>()
    private var heardUser = ""
    private var heardAssistant = ""
    private var activeAudioItemId: String?
    private var activeAudioContentIndex = 0
    private var activeAudioReceivedSamples = 0
    private var activeResponseId: String?
    private var discardedItemIds = Set<String>()
    private var discardedResponseIds = Set<String>()
    private var dropUntaggedAudioUntilNextResponse = false

    init(
        options: LiveVoiceOptions,
        socketFactory: LiveWebSocketFactory = URLSessionLiveWebSocketFactory(),
        audioFactory: @escaping () -> LiveAudioController = { NativeLiveAudioIO(inputRate: 24_000, outputRate: 24_000) }
    ) {
        self.options = options
        self.socketFactory = socketFactory
        self.audioFactory = audioFactory
    }

    func start() {
        let shouldStart: Bool = lock.withLock {
            guard stopped else { return false }
            stopped = false
            ready = false
            generating = false
            audioPlaying = false
            userSpeaking = false
            pendingToolReply = false
            notices.removeAll()
            openCalls.removeAll()
            seenCalls.removeAll()
            heardUser = ""
            heardAssistant = ""
            activeAudioItemId = nil
            activeAudioContentIndex = 0
            activeAudioReceivedSamples = 0
            activeResponseId = nil
            discardedItemIds.removeAll()
            discardedResponseIds.removeAll()
            dropUntaggedAudioUntilNextResponse = false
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
            guard !stopped, ready, openCalls.remove(id) != nil else { return }
            let outputText = LiveJSON.object(result).jsonString() ?? "{}"
            guard sendLocked([
                "type": .string("conversation.item.create"),
                "item": .object([
                    "type": .string("function_call_output"),
                    "call_id": .string(id),
                    "output": .string(outputText),
                ]),
            ]) else { return }
            pendingToolReply = true
            settleLocked()
        }
    }

    func say(_ text: String) {
        // Studio authors all OpenAI `role=system` notices; raw text is never forwarded as system.
        if text.hasPrefix("[UI] The interface could not be shown on this device.") {
            sayTrustedNotice(noticeId: nil, code: "ui_not_shown", fallbackText: text)
        }
    }

    func sayTrustedNotice(noticeId: String?, code: String?, fallbackText: String) {
        lock.withLock {
            guard !stopped else { return }
            if let noticeId, !noticeId.isEmpty {
                notices.append(.noticeId(noticeId))
            } else if let code, !code.isEmpty {
                notices.append(.code(code))
            } else {
                return
            }
            settleLocked()
        }
    }

    func setMuted(_ nextMuted: Bool) {
        lock.withLock {
            muted = nextMuted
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
        let fetched: LiveVoiceToken
        let request: URLRequest
        do {
            fetched = try await options.fetchToken(.openai, nil)
            request = try options.wsRequest(fetched)
        } catch {
            let shouldFail: Bool = lock.withLock { !stopped && socketGeneration == expectedGeneration }
            if shouldFail {
                fail(error.localizedDescription)
            }
            return
        }

        let oldSocket: LiveWebSocketHandle? = lock.withLock {
            guard !stopped, !Task.isCancelled, socketGeneration == expectedGeneration else { return nil }
            let previous = socket
            socket = nil
            socketGeneration &+= 1
            let generation = socketGeneration
            let ws = socketFactory.connect(
                request: request,
                onOpen: { [weak self] in
                    self?.handleOpen(generation: generation)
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

    private func handleOpen(generation: UInt64) {
        // Studio sends `session.update` on connect; we transition to `.listening` once OpenAI
        // acknowledges with `session.updated`.
        _ = lock.withLock { socketGeneration == generation && socket != nil && !stopped }
    }

    private func onRawMessage(generation: UInt64, text: String) {
        guard let event = LiveJSON.parse(text)?.objectValue else { return }
        var playbackAudio: Data?
        var shouldResetPlaybackProgress = false
        var shouldFlushAudio = false
        var truncateTarget: (itemId: String, contentIndex: Int, receivedMs: Int)?
        var failDetail: String?
        var toolCalls: [LiveToolCall] = []
        var transcripts: [(LiveSpeaker, String, Bool)] = []
        var stateUpdate: (LiveVoiceState, String?)?

        lock.withLock {
            guard socketGeneration == generation, socket != nil, !stopped else { return }
            handleEventLocked(
                event,
                playbackAudio: &playbackAudio,
                shouldResetPlaybackProgress: &shouldResetPlaybackProgress,
                shouldFlushAudio: &shouldFlushAudio,
                truncateTarget: &truncateTarget,
                failDetail: &failDetail,
                toolCalls: &toolCalls,
                transcripts: &transcripts,
                stateUpdate: &stateUpdate
            )
        }

        if let failDetail {
            fail(failDetail)
            return
        }
        var flushedPlayedMs = 0
        if shouldFlushAudio {
            let activeAudio = lock.withLock { stopped ? nil : audio }
            flushedPlayedMs = activeAudio?.flushPlayback() ?? 0
        }
        if let target = truncateTarget {
            let audioEndMs = min(max(0, flushedPlayedMs), target.receivedMs)
            lock.withLock {
                guard socketGeneration == generation, socket != nil, !stopped, ready else { return }
                let payload: [String: Any] = [
                    "type": "conversation.item.truncate",
                    "item_id": target.itemId,
                    "content_index": target.contentIndex,
                    "audio_end_ms": audioEndMs,
                ]
                if let data = try? JSONSerialization.data(withJSONObject: payload),
                   let jsonText = String(data: data, encoding: .utf8) {
                    socket?.send(text: jsonText)
                }
            }
        }
        if shouldResetPlaybackProgress {
            let activeAudio = lock.withLock { stopped ? nil : audio }
            activeAudio?.resetPlaybackProgress()
        }
        if let playbackAudio {
            let activeAudio = lock.withLock { stopped ? nil : audio }
            activeAudio?.enqueuePlayback(playbackAudio)
        }
        for (speaker, line, final) in transcripts {
            emitTranscript(speaker, line, final: final)
        }
        for call in toolCalls {
            emitToolCall(call)
        }
        if let (nextState, detail) = stateUpdate {
            emitState(nextState, detail: detail)
        }
    }

    private func handleEventLocked(
        _ event: [String: LiveJSON],
        playbackAudio: inout Data?,
        shouldResetPlaybackProgress: inout Bool,
        shouldFlushAudio: inout Bool,
        truncateTarget: inout (itemId: String, contentIndex: Int, receivedMs: Int)?,
        failDetail: inout String?,
        toolCalls: inout [LiveToolCall],
        transcripts: inout [(LiveSpeaker, String, Bool)],
        stateUpdate: inout (LiveVoiceState, String?)?
    ) {
        guard let type = event.str("type"), !type.isEmpty else { return }

        switch type {
        case "session.updated":
            ready = true
            stateUpdate = settleLockedState()

        case "response.created":
            generating = true
            dropUntaggedAudioUntilNextResponse = false
            if let respId = event.obj("response")?.str("id"), !respId.isEmpty {
                activeResponseId = respId
                discardedResponseIds.remove(respId)
            } else {
                activeResponseId = nil
            }
            stateUpdate = settleLockedState()

        case "response.done":
            let doneResponseId = event.obj("response")?.str("id").flatMap { $0.isEmpty ? nil : $0 }
            if doneResponseId == nil || activeResponseId == nil || doneResponseId == activeResponseId {
                generating = false
                activeResponseId = nil
            }
            if !audioPlaying && (audio?.isPlaying != true) {
                activeAudioItemId = nil
                activeAudioContentIndex = 0
                activeAudioReceivedSamples = 0
            }
            if let outputs = event.obj("response")?.arr("output") {
                for item in outputs {
                    guard let obj = item.objectValue, obj.str("type") == "function_call" else { continue }
                    if let call = collectToolCallLocked(
                        id: obj.str("call_id"),
                        name: obj.str("name"),
                        rawArgs: obj["arguments"]
                    ) {
                        toolCalls.append(call)
                    }
                }
            }
            if !heardAssistant.isEmpty {
                closeLineLocked(.assistant, finalText: nil, into: &transcripts)
            }
            stateUpdate = settleLockedState()

        case "response.output_audio.delta", "response.audio.delta":
            let deltaItemId = event.str("item_id").flatMap { $0.isEmpty ? nil : $0 }
            let deltaResponseId = event.str("response_id").flatMap { $0.isEmpty ? nil : $0 }
            if let deltaItemId, discardedItemIds.contains(deltaItemId) {
                break
            }
            if let deltaResponseId, discardedResponseIds.contains(deltaResponseId) {
                break
            }
            if deltaItemId == nil && deltaResponseId == nil && dropUntaggedAudioUntilNextResponse {
                break
            }
            if let deltaResponseId, activeResponseId == nil {
                activeResponseId = deltaResponseId
            }
            if let b64 = event.str("delta"), let pcm = Data(base64Encoded: b64), !pcm.isEmpty {
                if let itemId = deltaItemId {
                    let contentIndex = max(0, Int(event["content_index"]?.doubleValue ?? 0))
                    if activeAudioItemId != itemId {
                        activeAudioItemId = itemId
                        activeAudioContentIndex = contentIndex
                        activeAudioReceivedSamples = 0
                        shouldResetPlaybackProgress = true
                    }
                    activeAudioReceivedSamples += pcm.count / 2
                }
                audioPlaying = true
                playbackAudio = pcm
                stateUpdate = settleLockedState()
            }

        case "output_audio_buffer.started":
            let startedItemId = event.str("item_id").flatMap { $0.isEmpty ? nil : $0 }
            let startedRespId = event.str("response_id").flatMap { $0.isEmpty ? nil : $0 }
            if let startedItemId, discardedItemIds.contains(startedItemId) { break }
            if let startedRespId, discardedResponseIds.contains(startedRespId) { break }
            audioPlaying = true
            stateUpdate = settleLockedState()

        case "output_audio_buffer.stopped":
            audioPlaying = false
            if !generating && (audio?.isPlaying != true) {
                activeAudioItemId = nil
                activeAudioContentIndex = 0
                activeAudioReceivedSamples = 0
            }
            stateUpdate = settleLockedState()

        case "output_audio_buffer.cleared":
            if let itemId = activeAudioItemId { recordDiscardedItemLocked(itemId) }
            if let respId = activeResponseId { recordDiscardedResponseLocked(respId) }
            dropUntaggedAudioUntilNextResponse = true
            audioPlaying = false
            activeAudioItemId = nil
            activeAudioContentIndex = 0
            activeAudioReceivedSamples = 0
            shouldFlushAudio = true
            if !heardAssistant.isEmpty {
                closeLineLocked(.assistant, finalText: nil, into: &transcripts)
            }
            stateUpdate = settleLockedState()

        case "input_audio_buffer.speech_started":
            userSpeaking = true
            let wasPlaying = audioPlaying || generating || (audio?.isPlaying == true)
            if wasPlaying, let itemId = activeAudioItemId {
                let receivedMs = (activeAudioReceivedSamples * 1000) / 24_000
                truncateTarget = (itemId: itemId, contentIndex: activeAudioContentIndex, receivedMs: receivedMs)
            }
            if let itemId = activeAudioItemId { recordDiscardedItemLocked(itemId) }
            if let respId = activeResponseId { recordDiscardedResponseLocked(respId) }
            if wasPlaying {
                dropUntaggedAudioUntilNextResponse = true
            }
            activeAudioItemId = nil
            activeAudioContentIndex = 0
            activeAudioReceivedSamples = 0
            audioPlaying = false
            shouldFlushAudio = true
            if !heardAssistant.isEmpty {
                closeLineLocked(.assistant, finalText: nil, into: &transcripts)
            }
            stateUpdate = transitionLocked(.listening, detail: nil)

        case "input_audio_buffer.speech_stopped":
            userSpeaking = false
            stateUpdate = settleLockedState()

        case "response.function_call_arguments.done":
            if let call = collectToolCallLocked(
                id: event.str("call_id"),
                name: event.str("name"),
                rawArgs: event["arguments"]
            ) {
                toolCalls.append(call)
            }

        case "response.output_item.done":
            if let item = event.obj("item"), item.str("type") == "function_call" {
                if let call = collectToolCallLocked(
                    id: item.str("call_id"),
                    name: item.str("name"),
                    rawArgs: item["arguments"]
                ) {
                    toolCalls.append(call)
                }
            }

        case "conversation.item.input_audio_transcription.delta":
            if let delta = event.str("delta"), !delta.isEmpty {
                heardUser += delta
                transcripts.append((.user, heardUser, false))
            }

        case "conversation.item.input_audio_transcription.completed":
            closeLineLocked(.user, finalText: event.str("transcript"), into: &transcripts)

        case "response.output_audio_transcript.delta", "response.audio_transcript.delta":
            if isDiscardedEventLocked(event) { break }
            if let delta = event.str("delta"), !delta.isEmpty {
                closeLineLocked(.user, finalText: nil, into: &transcripts)
                heardAssistant += delta
                transcripts.append((.assistant, heardAssistant, false))
            }

        case "response.output_audio_transcript.done", "response.audio_transcript.done":
            if isDiscardedEventLocked(event) { break }
            closeLineLocked(.user, finalText: nil, into: &transcripts)
            closeLineLocked(.assistant, finalText: event.str("transcript"), into: &transcripts)

        case "error":
            let errObj = event.obj("error")
            let code = errObj?.str("code") ?? ""
            let message = errObj?.str("message") ?? "OpenAI Realtime error"
            if !ready {
                failDetail = message
            } else {
                switch code {
                case "conversation_already_has_active_response":
                    generating = true
                case "session_expired", "invalid_api_key", "authentication_error":
                    failDetail = message
                default:
                    break
                }
            }

        default:
            break
        }
    }

    private func handleClose(generation: UInt64, code: Int, reason: String) {
        let outcome: (notifyClosed: Bool, failDetail: String?, releasedAudio: LiveAudioController?) = lock.withLock {
            guard socketGeneration == generation, socket != nil, !stopped else {
                return (false, nil, nil)
            }
            stopped = true
            let released = releaseLocked()
            if code == 1000 {
                return (true, nil, released.1)
            }
            let detail = reason.isEmpty ? "OpenAI Realtime closed (code \(code))" : reason
            return (false, detail, released.1)
        }
        outcome.releasedAudio?.stop()
        if outcome.notifyClosed {
            setState(.closed)
        } else if let failDetail = outcome.failDetail {
            setState(.error, detail: failDetail)
        }
    }

    private func handlePlaybackIdle() {
        let update: (LiveVoiceState, String?)? = lock.withLock {
            guard !stopped else { return nil }
            audioPlaying = false
            if !generating {
                activeAudioItemId = nil
                activeAudioContentIndex = 0
                activeAudioReceivedSamples = 0
            }
            return settleLockedState()
        }
        if let (nextState, detail) = update {
            emitState(nextState, detail: detail)
        }
    }

    private func sendAudioChunk(_ pcm24k: Data) {
        lock.withLock {
            guard !stopped, ready, !muted else { return }
            _ = sendLocked([
                "type": .string("input_audio_buffer.append"),
                "audio": .string(pcm24k.base64EncodedString()),
            ])
        }
    }

    private func collectToolCallLocked(id: String?, name: String?, rawArgs: LiveJSON?) -> LiveToolCall? {
        guard let id, !id.isEmpty, let name, !name.isEmpty, seenCalls.insert(id).inserted else {
            return nil
        }
        openCalls.insert(id)
        let args: [String: LiveJSON]
        switch rawArgs {
        case .object(let dict):
            args = dict
        case .string(let text):
            args = LiveJSON.parse(text)?.objectValue ?? [:]
        default:
            args = [:]
        }
        return LiveToolCall(id: id, name: name, args: args)
    }

    private func closeLineLocked(
        _ speaker: LiveSpeaker,
        finalText: String?,
        into transcripts: inout [(LiveSpeaker, String, Bool)]
    ) {
        let current = speaker == .user ? heardUser : heardAssistant
        let text = (finalText ?? current).trimmingCharacters(in: .whitespacesAndNewlines)
        if speaker == .user {
            heardUser = ""
        } else {
            heardAssistant = ""
        }
        if !text.isEmpty {
            transcripts.append((speaker, text, true))
        }
    }

    private func settleLocked() {
        if let (nextState, detail) = settleLockedState() {
            emitState(nextState, detail: detail)
        }
    }

    private func settleLockedState() -> (LiveVoiceState, String?)? {
        guard !stopped, ready else { return nil }

        // 1. Trigger a model reply for finished tool outputs as soon as no response is active.
        if pendingToolReply && !generating {
            pendingToolReply = false
            generating = true
            _ = sendLocked(["type": .string("response.create")])
            return transitionLocked(.speaking, detail: nil)
        }

        if generating || audioPlaying || (audio?.isPlaying == true) {
            return transitionLocked(.speaking, detail: nil)
        }

        let listeningUpdate = transitionLocked(.listening, detail: nil)

        // 2. Ask Studio to deliver queued trusted notices only while fully idle and user is quiet.
        if userSpeaking || notices.isEmpty {
            return listeningUpdate
        }
        let notice = notices.removeFirst()
        let payload: [String: LiveJSON]
        switch notice {
        case .noticeId(let id):
            payload = ["type": .string("studio.say"), "notice_id": .string(id)]
        case .code(let code):
            payload = ["type": .string("studio.say"), "code": .string(code)]
        }
        let sent = sendLocked(payload)
        if !sent {
            notices.insert(notice, at: 0)
            return listeningUpdate
        }
        generating = true
        return transitionLocked(.speaking, detail: nil)
    }

    @discardableResult
    private func sendLocked(_ payload: [String: LiveJSON]) -> Bool {
        guard let socket, let text = LiveJSON.object(payload).jsonString() else { return false }
        socket.send(text: text)
        return true
    }

    private func recordDiscardedItemLocked(_ itemId: String) {
        if discardedItemIds.count >= 128 { discardedItemIds.removeAll() }
        discardedItemIds.insert(itemId)
    }

    private func recordDiscardedResponseLocked(_ responseId: String) {
        if discardedResponseIds.count >= 128 { discardedResponseIds.removeAll() }
        discardedResponseIds.insert(responseId)
    }

    private func isDiscardedEventLocked(_ event: [String: LiveJSON]) -> Bool {
        if let itemId = event.str("item_id"), !itemId.isEmpty, discardedItemIds.contains(itemId) {
            return true
        }
        if let respId = event.str("response_id"), !respId.isEmpty, discardedResponseIds.contains(respId) {
            return true
        }
        return false
    }

    private func releaseLocked() -> (LiveWebSocketHandle?, LiveAudioController?) {
        socketGeneration &+= 1
        connectTask?.cancel()
        connectTask = nil
        ready = false
        generating = false
        audioPlaying = false
        userSpeaking = false
        pendingToolReply = false
        notices.removeAll()
        openCalls.removeAll()
        seenCalls.removeAll()
        heardUser = ""
        heardAssistant = ""
        activeAudioItemId = nil
        activeAudioContentIndex = 0
        activeAudioReceivedSamples = 0
        activeResponseId = nil
        discardedItemIds.removeAll()
        discardedResponseIds.removeAll()
        dropUntaggedAudioUntilNextResponse = false
        let ws = socket
        let au = audio
        socket = nil
        audio = nil
        return (ws, au)
    }

    private func fail(_ detail: String) {
        let released: (LiveWebSocketHandle?, LiveAudioController?) = lock.withLock {
            stopped = true
            return releaseLocked()
        }
        released.0?.close(code: .normalClosure, reason: "failed")
        released.1?.stop()
        setState(.error, detail: detail)
    }

    private func transitionLocked(_ next: LiveVoiceState, detail: String?) -> (LiveVoiceState, String?)? {
        if next != state || detail != nil {
            state = next
            return (next, detail)
        }
        return nil
    }

    private func setState(_ next: LiveVoiceState, detail: String? = nil) {
        let update: (LiveVoiceState, String?)? = lock.withLock {
            transitionLocked(next, detail: detail)
        }
        if let (resolved, resolvedDetail) = update {
            emitState(resolved, detail: resolvedDetail)
        }
    }

    private func emitState(_ next: LiveVoiceState, detail: String?) {
        let cb = options.callbacks.onState
        Task { @MainActor in cb(next, detail) }
    }

    private func emitToolCall(_ call: LiveToolCall) {
        let cb = options.callbacks.onToolCall
        Task { @MainActor in cb(call) }
    }

    private func emitTranscript(_ speaker: LiveSpeaker, _ text: String, final: Bool) {
        let cb = options.callbacks.onTranscript
        Task { @MainActor in cb(speaker, text, final) }
    }
}
