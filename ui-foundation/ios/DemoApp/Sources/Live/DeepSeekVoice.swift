import Foundation
import os

/// DeepSeek's requests to the Playground service, with the call's ticket: `deskPost` returns the
/// body (throws `LiveError` when refused), `deskStream` hands the body over chunk by chunk as it
/// arrives, in order, before it returns.
protocol LiveDeskTransport: Sendable {
    func deskPost(token: LiveVoiceToken, path: String, body: Data, contentType: String) async throws -> Data
    func deskStream(
        token: LiveVoiceToken,
        path: String,
        body: Data,
        contentType: String,
        onChunk: (Data) -> Void
    ) async throws
}

/// DeepSeek voice, mirroring `playground/web/src/playground/aegis/live/voice/deepseek.ts` and the
/// Android `DeepSeekVoice.kt`. DeepSeek has no realtime voice model, so a call is three requests
/// to our service, which holds the key: when the user stops talking (about 0.8 s of quiet) the
/// utterance goes to `/hear` as WAV, the text to `/reply` (a chat model with the realtime models'
/// instructions and tools), and the words come back from `/speech` as 24 kHz PCM, played while
/// they arrive.
///
/// While the desk thinks or talks the microphone is not listened to, so it cannot hear itself; the
/// user cannot cut in. Notices wait until it is quiet, as with the other providers; one that comes
/// while the call is still connecting waits until the microphone is open.
///
/// The service limits how many rounds of tool calls one thing the user says may take, so every
/// call it hands out is run here. Each call carries the words of the turn that produced it. A call
/// the app has not answered within `toolSeconds` is answered as failed, so a stuck handler cannot
/// keep the microphone ignored.
final class DeepSeekVoice: LiveVoiceSession, @unchecked Sendable {
    let provider: LiveVoiceProvider

    static let inputRate = 16_000
    static let outputRate = 24_000
    /// How long a tool call may stay unanswered (an `ask_agent` call waits for /turn to accept it).
    static let toolSeconds: Double = 20
    static let sessionGone = "This conversation has ended on the service; start a new one."
    private static let json = "application/json"
    private static let log = Logger(subsystem: "ai.littlepress.demo", category: "DeepSeekVoice")

    private typealias Step = @Sendable () async throws -> Void

    private let options: LiveVoiceOptions
    private let desk: LiveDeskTransport?
    private let audioFactory: () -> LiveAudioController
    private let toolTimeout: Double

    private let lock = NSLock()
    private let detectorLock = NSLock()
    private let detector = UtteranceDetector()
    private var steps: AsyncStream<Step>.Continuation?
    private var worker: Task<Void, Never>?
    private var connectTask: Task<Void, Never>?
    private var timeouts: [Task<Void, Never>] = []
    private var token: LiveVoiceToken?
    private var audio: LiveAudioController?
    private var stopped = true
    /// This call's ticket and audio are in place; until then notices wait.
    private var live = false
    /// Which call this is: work begun for an earlier call checks it before touching this one.
    private var call: UInt64 = 0
    private var muted = false
    private var thinking = false
    private var downloading = false
    private var queued = 0
    /// What the user said in the turn under way.
    private var turnWords = ""
    private var state: LiveVoiceState = .idle
    private var notices: [String] = []
    private var open: Set<String> = []
    private var results: [(String, [String: LiveJSON])] = []

    init(
        options: LiveVoiceOptions,
        provider: LiveVoiceProvider = .deepseek,
        audioFactory: @escaping () -> LiveAudioController = {
            NativeLiveAudioIO(inputRate: Double(DeepSeekVoice.inputRate), outputRate: Double(DeepSeekVoice.outputRate))
        },
        toolTimeout: Double = DeepSeekVoice.toolSeconds
    ) {
        self.options = options
        self.provider = provider
        self.desk = options.desk
        self.audioFactory = audioFactory
        self.toolTimeout = toolTimeout
    }

    func start() {
        guard let mine: UInt64 = lock.withLock({
            guard stopped else { return nil }
            stopped = false
            call &+= 1
            let (stream, continuation) = AsyncStream<Step>.makeStream()
            steps = continuation
            // One step at a time, in order: a tool answer must not start a new reply while the
            // last one is still being spoken.
            worker = Task { for await step in stream { try? await step() } }
            return call
        }) else { return }
        setState(.connecting)
        guard desk != nil else {
            fail("this voice needs a desk: the Playground service or the phone", call: mine)
            return
        }

        let io = audioFactory()
        do {
            try io.start(
                onMicChunk: { [weak self] pcm in self?.onMicChunk(pcm) },
                onPlaybackIdle: { [weak self] in self?.settle() }
            )
        } catch {
            io.stop()
            fail("audio failed: \(error.localizedDescription)", call: mine)
            return
        }
        let kept: Bool = lock.withLock {
            guard !stopped, call == mine else { return false }
            audio = io
            return true
        }
        guard kept else {
            // Hung up while the audio was opening: it was never handed over.
            io.stop()
            return
        }
        let task = Task { [weak self, options] in
            do {
                let fetched = try await options.fetchToken(self?.provider ?? .deepseek, nil)
                guard let self else { return }
                let opened: Bool = self.lock.withLock {
                    guard !self.stopped, self.call == mine else { return false }
                    self.token = fetched
                    self.live = true
                    return true
                }
                // Listens, or first answers the notices that came while connecting.
                if opened { self.settle() }
            } catch is CancellationError {
            } catch {
                self?.fail(Self.describe(error), call: mine)
            }
        }
        lock.withLock { if call == mine && !stopped { connectTask = task } else { task.cancel() } }
    }

    func stop() {
        guard let release: () -> Void = lock.withLock({
            guard !stopped else { return nil }
            stopped = true
            return releaseLocked()
        }) else { return }
        release()
        setState(.closed)
    }

    func respondTool(id: String, result: [String: LiveJSON]) {
        guard let answered: [(String, [String: LiveJSON])] = lock.withLock({
            guard open.remove(id) != nil else { return nil }
            results.append((id, result))
            guard open.isEmpty else { return nil }
            defer { results.removeAll() }
            return results
        }) else { return }
        let list: [LiveJSON] = answered.map { .object(["id": .string($0.0), "output": .object($0.1)]) }
        enqueue { [weak self] in try await self?.reply(["results": .array(list)]) }
    }

    func say(_ text: String) {
        let accepted: Bool = lock.withLock {
            guard !stopped else { return false }
            notices.append(text)
            return true
        }
        if accepted { settle() }
    }

    func setMuted(_ muted: Bool) {
        lock.withLock { self.muted = muted }
        if muted { detectorLock.withLock { detector.reset() } }
    }

    func levels() -> LiveVoiceLevels {
        let (io, quiet): (LiveAudioController?, Bool) = lock.withLock { (audio, muted || busyLocked()) }
        return LiveVoiceLevels(mic: quiet ? 0 : io?.micLevel ?? 0, voice: io?.voiceLevel ?? 0)
    }

    // ---- Steps -------------------------------------------------------------------------------

    private func onMicChunk(_ pcm: Data) {
        let listening: Bool = lock.withLock { !muted && !stopped && live && !busyLocked() }
        guard listening, let utterance = detectorLock.withLock({ detector.push(pcm) }) else { return }
        enqueue { [weak self] in try await self?.heard(utterance) }
    }

    private func heard(_ pcm: Data) async throws {
        guard let desk, let ticket = lock.withLock({ token }) else { return }
        let body = try await desk.deskPost(
            token: ticket, path: "/hear", body: wavFromPcm(pcm, rate: Self.inputRate), contentType: "audio/wav"
        )
        let text = (LiveJSON.parse(body)?.objectValue?.str("text") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let kept: Bool = lock.withLock {
            guard !stopped else { return false }
            turnWords = text
            return true
        }
        guard kept else { return }
        let callbacks = options.callbacks
        Task { @MainActor in callbacks.onTranscript(.user, text, true) }
        try await reply(["user": .string(text)])
    }

    private func reply(_ body: [String: LiveJSON]) async throws {
        guard let desk, let ticket = lock.withLock({ token }) else { return }
        let data = try await desk.deskPost(
            token: ticket, path: "/reply", body: try LiveJSON.object(body).jsonData(), contentType: Self.json
        )
        let answer = LiveJSON.parse(data)?.objectValue ?? [:]
        let calls = deskCalls(answer.arr("calls"))
        let say = (answer.str("say") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let handed: [LiveToolCall] = lock.withLock({
            guard !stopped else { return nil }
            // Calls first, so the agent starts while the desk is still talking.
            if !calls.isEmpty {
                results.removeAll()
                calls.forEach { open.insert($0.id) }
                let seconds = toolTimeout
                let ids = calls.map(\.id)
                timeouts.append(Task { [weak self] in
                    try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                    guard !Task.isCancelled else { return }
                    let failed: [String: LiveJSON] = [
                        "status": .string("failed"),
                        "reason": .string("no answer within \(seconds) s"),
                    ]
                    ids.forEach { self?.respondTool(id: $0, result: failed) }
                })
            }
            return calls.map { LiveToolCall(id: $0.id, name: $0.name, args: $0.args, transcript: turnWords) }
        }) else { return }
        let callbacks = options.callbacks
        if !handed.isEmpty {
            Task { @MainActor in handed.forEach(callbacks.onToolCall) }
        }
        if !say.isEmpty {
            Task { @MainActor in callbacks.onTranscript(.assistant, say, true) }
            try await speak(ticket, say)
        }
    }

    private func speak(_ ticket: LiveVoiceToken, _ text: String) async throws {
        guard let desk else { return }
        // This call's player, taken once: a stream still arriving after a hang-up and a new call
        // must not play into the new call's player or clear its flag.
        guard let (mine, target): (UInt64, LiveAudioController?) = lock.withLock({
            guard !stopped else { return nil }
            downloading = true
            return (call, audio)
        }) else { return }
        defer { lock.withLock { if call == mine { downloading = false } } }
        var spare: UInt8?
        try await desk.deskStream(
            token: ticket,
            path: "/speech",
            body: try LiveJSON.object(["text": .string(text)]).jsonData(),
            contentType: Self.json
        ) { chunk in
            // A chunk may end in the middle of a sample.
            var bytes = chunk
            if let first = spare {
                bytes.insert(first, at: bytes.startIndex)
                spare = nil
            }
            if bytes.count % 2 == 1 { spare = bytes.removeLast() }
            if !bytes.isEmpty { target?.enqueuePlayback(bytes) }
        }
    }

    private func enqueue(_ step: @escaping Step) {
        lock.withLock { enqueueLocked(step) }
    }

    /// Queues `step` for this call. Under `lock`, so a caller that has just taken work off the
    /// call (a notice) hands it over before anyone else can see the call idle.
    private func enqueueLocked(_ step: @escaping Step) {
        guard !stopped, let steps else { return }
        queued += 1
        let mine = call
        setStateLocked(.speaking)
        steps.yield { [weak self] in await self?.run(step, call: mine) }
    }

    private func run(_ step: Step, call mine: UInt64) async {
        let go: Bool = lock.withLock {
            guard !stopped, call == mine else { return false }
            queued = max(0, queued - 1)
            thinking = true
            return true
        }
        guard go else { return }
        var failure: Error?
        do { try await step() } catch { failure = error }
        let current: Bool = lock.withLock {
            if call == mine { thinking = false }
            return !stopped && call == mine
        }
        // After a hang-up the error belongs to a call that is over: nothing to report.
        guard current else { return }
        if let failure, !(failure is CancellationError) {
            // A refused call (ticket gone, past its time) ends it; anything else is logged and
            // the desk listens again.
            if let error = failure as? LiveError, error.status == 403 || error.status == 429 {
                fail(error.message, call: mine)
                return
            }
            // The service no longer knows the conversation (restarted or forgot it): no retry helps.
            if let error = failure as? LiveError, error.expired {
                fail(Self.sessionGone, call: mine)
                return
            }
            Self.log.warning("step failed: \(Self.describe(failure), privacy: .public)")
        }
        settle()
    }

    private func busyLocked() -> Bool {
        thinking || queued > 0 || downloading || !open.isEmpty || audio?.isPlaying == true
    }

    private func settle() {
        let listening: Bool = lock.withLock {
            // Until the call is live, notices wait for it and the state stays connecting.
            guard !stopped, live else { return false }
            if busyLocked() {
                setStateLocked(.speaking)
                return false
            }
            if !notices.isEmpty {
                let notice = notices.removeFirst()
                // Queued before the lock is let go: the call is busy from the moment the notice
                // leaves the queue, so no microphone chunk or other settle sees it idle.
                enqueueLocked { [weak self] in try await self?.reply(["notice": .string(notice)]) }
                return false
            }
            turnWords = ""
            setStateLocked(.listening)
            return true
        }
        if listening { detectorLock.withLock { detector.reset() } }
    }

    /// Ends call `which` with an error; nothing when that call is already over (hung up or failed).
    private func fail(_ detail: String, call which: UInt64) {
        guard let release: () -> Void = lock.withLock({
            guard !stopped, call == which else { return nil }
            stopped = true
            setStateLocked(.error, detail: detail)
            return releaseLocked()
        }) else { return }
        release()
    }

    /// Ends the call's state and hands back what stops its audio. Call that outside `lock`:
    /// stopping waits for the audio threads, which may be waiting for `lock` themselves.
    private func releaseLocked() -> () -> Void {
        steps?.finish()
        steps = nil
        worker?.cancel()
        worker = nil
        connectTask?.cancel()
        connectTask = nil
        timeouts.forEach { $0.cancel() }
        timeouts.removeAll()
        let closing = audio
        audio = nil
        live = false
        token = nil
        notices.removeAll()
        open.removeAll()
        results.removeAll()
        turnWords = ""
        thinking = false
        downloading = false
        queued = 0
        return { [weak self] in
            self?.detectorLock.withLock { self?.detector.reset() }
            closing?.stop()
        }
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

    private static func describe(_ error: Error) -> String {
        (error as? LiveError)?.message ?? error.localizedDescription
    }
}

/// The tool calls in a `/reply` answer.
func deskCalls(_ array: [LiveJSON]?) -> [LiveToolCall] {
    (array ?? []).compactMap { item in
        guard let call = item.objectValue, let id = call.str("id"), let name = call.str("name") else { return nil }
        return LiveToolCall(id: id, name: name, args: call.obj("args") ?? [:])
    }
}

/// 16-bit mono little-endian PCM in a WAV file, as DeepSeek speech recognition takes it.
func wavFromPcm(_ pcm: Data, rate: Int) -> Data {
    var out = Data(capacity: 44 + pcm.count)
    func u32(_ value: Int) { withUnsafeBytes(of: UInt32(value).littleEndian) { out.append(contentsOf: $0) } }
    func u16(_ value: Int) { withUnsafeBytes(of: UInt16(value).littleEndian) { out.append(contentsOf: $0) } }
    out.append(contentsOf: Array("RIFF".utf8)); u32(36 + pcm.count); out.append(contentsOf: Array("WAVE".utf8))
    out.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
    out.append(contentsOf: Array("data".utf8)); u32(pcm.count)
    out.append(pcm)
    return out
}

/// Root mean square of 16-bit little-endian PCM in 0...1.
func pcm16Rms(_ pcm: Data) -> Double {
    let count = pcm.count / 2
    guard count > 0 else { return 0 }
    var sum = 0.0
    pcm.withUnsafeBytes { raw in
        for i in 0..<count {
            let sample = Double(Int16(bitPattern: UInt16(raw[i * 2]) | (UInt16(raw[i * 2 + 1]) << 8))) / 32768.0
            sum += sample * sample
        }
    }
    return (sum / Double(count)).squareRoot()
}

/// Finds utterances in 40 ms chunks by loudness against the room's own noise floor, as the Web
/// page and Android do: speech starts after `startChunks` of voice and ends after `endChunks` of
/// quiet; the `preRollChunks` before it are kept so the first syllable is not cut, and fewer than
/// `minSpeechChunks` of voice (a cough) is dropped.
///
/// The floor follows quiet chunks, and rises to the quietest chunk of the last
/// `floorWindowChunks` (3 s) when that is louder: after a sudden rise in steady noise no chunk is
/// quiet any more, but speech has quieter moments between words within that time and steady
/// noise does not, so the floor settles on the noise and the utterance it started ends after
/// `endChunks` instead of running to `maxChunks` and sending noise to recognition.
final class UtteranceDetector {
    private let startChunks: Int
    private let endChunks: Int
    private let preRollChunks: Int
    private let minSpeechChunks: Int
    private let maxChunks: Int
    private let floorWindowChunks: Int

    private var floor = 0.002
    /// The levels of the latest chunks, kept across utterances (a ring of `floorWindowChunks`).
    private var recent: [Double]
    private var seen = 0
    private var run = 0
    private var quiet = 0
    private var voiced = 0
    private var speaking = false
    private var before: [Data] = []
    private var chunks: [Data] = []

    init(
        startChunks: Int = 3,
        endChunks: Int = 20,
        preRollChunks: Int = 8,
        minSpeechChunks: Int = 8,
        maxChunks: Int = 750,
        floorWindowChunks: Int = 75
    ) {
        self.startChunks = startChunks
        self.endChunks = endChunks
        self.preRollChunks = preRollChunks
        self.minSpeechChunks = minSpeechChunks
        self.maxChunks = maxChunks
        self.floorWindowChunks = floorWindowChunks
        self.recent = Array(repeating: 0, count: floorWindowChunks)
    }

    /// Takes the next chunk of little-endian 16-bit PCM; returns a whole utterance when the user
    /// has just stopped talking.
    func push(_ pcm: Data) -> Data? {
        let level = pcm16Rms(pcm)
        recent[seen % floorWindowChunks] = level
        seen += 1
        if seen >= floorWindowChunks { floor = max(floor, recent.min() ?? floor) }
        // Quiet speech through a noise-suppressed microphone is near 0.01 RMS; see the Web detector.
        let voice = level > max(0.006, floor * 3)
        if !speaking {
            before.append(pcm)
            if before.count > preRollChunks + startChunks { before.removeFirst() }
            if !voice {
                run = 0
                floor = floor * 0.95 + level * 0.05
                return nil
            }
            run += 1
            guard run >= startChunks else { return nil }
            speaking = true
            chunks = before
            before = []
            voiced = run
            quiet = 0
            return nil
        }
        chunks.append(pcm)
        if voice {
            voiced += 1
            quiet = 0
        } else {
            quiet += 1
        }
        guard quiet >= endChunks || chunks.count >= maxChunks else { return nil }
        let done: Data? = voiced >= minSpeechChunks
            ? chunks.reduce(into: Data()) { $0.append($1.prefix($1.count - $1.count % 2)) }
            : nil
        reset()
        return done
    }

    func reset() {
        run = 0
        quiet = 0
        voiced = 0
        speaking = false
        before = []
        chunks = []
    }
}
