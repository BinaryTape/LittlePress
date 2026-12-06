import Foundation
import XCTest
@testable import LittlePressDemo

/// DeepSeek voice on iOS, mirroring the Android `DeepSeekVoiceTest`: the utterance detector, the
/// WAV it sends, and one whole call against a fake service and fake audio.
@MainActor
final class DeepSeekVoiceTests: XCTestCase {
    private func pcm(_ samples: [Int16]) -> Data {
        var data = Data(capacity: samples.count * 2)
        for sample in samples { withUnsafeBytes(of: sample.littleEndian) { data.append(contentsOf: $0) } }
        return data
    }

    private func chunk(_ amplitude: Int16) -> Data { pcm(Array(repeating: amplitude, count: 640)) }

    private func sample(_ data: Data, _ index: Int) -> Int16 {
        Int16(bitPattern: UInt16(data[data.startIndex + index * 2]) | (UInt16(data[data.startIndex + index * 2 + 1]) << 8))
    }

    func testAnUtteranceKeepsTheLeadInAndEndsAfterTheQuiet() throws {
        let detector = UtteranceDetector(endChunks: 2, minSpeechChunks: 3)
        for _ in 0..<5 { XCTAssertNil(detector.push(chunk(10))) }
        for _ in 0..<3 { XCTAssertNil(detector.push(chunk(8000))) }
        XCTAssertNil(detector.push(chunk(10)))
        let utterance = try XCTUnwrap(detector.push(chunk(10)))
        // Five quiet lead-in chunks, three voiced, two quiet: 10 chunks, all kept.
        XCTAssertEqual(utterance.count / 2, 640 * 10)
        XCTAssertEqual(sample(utterance, 640 * 5 - 1), 10)
        XCTAssertEqual(sample(utterance, 640 * 5), 8000)
    }

    func testAShortNoiseIsNotAnUtterance() {
        let detector = UtteranceDetector(endChunks: 3)
        for _ in 0..<3 { XCTAssertNil(detector.push(chunk(8000))) }
        for _ in 0..<3 { XCTAssertNil(detector.push(chunk(10))) }
    }

    func testQuietSpeechCountsAndSteadyHissDoesNot() {
        let detector = UtteranceDetector()
        let hiss = chunk(60)
        for _ in 0..<200 { XCTAssertNil(detector.push(hiss)) }
        for _ in 0..<20 { XCTAssertNil(detector.push(chunk(330))) }
        var utterance: Data?
        for _ in 0..<20 where utterance == nil { utterance = detector.push(hiss) }
        XCTAssertNotNil(utterance)
    }

    func testTheWavHeaderDescribes16kMono16Bit() {
        let wav = wavFromPcm(pcm([-1, 2]), rate: 16_000)
        XCTAssertEqual(wav.count, 48)
        XCTAssertEqual(String(decoding: wav[0..<4], as: UTF8.self), "RIFF")
        XCTAssertEqual(String(decoding: wav[8..<12], as: UTF8.self), "WAVE")
        func u16(_ at: Int) -> Int { Int(wav[at]) | Int(wav[at + 1]) << 8 }
        func u32(_ at: Int) -> Int { u16(at) | u16(at + 2) << 16 }
        XCTAssertEqual(u16(22), 1)
        XCTAssertEqual(u32(24), 16_000)
        XCTAssertEqual(u16(34), 16)
        XCTAssertEqual(u32(40), 4)
        XCTAssertEqual(sample(wav.subdata(in: 44..<48), 0), -1)
    }

    func testTheLevelMathReadsFullScaleAsOne() {
        XCTAssertEqual(pcm16Rms(pcm([Int16.min, Int16.min])), 1, accuracy: 1e-9)
        XCTAssertEqual(pcm16Rms(Data()), 0)
    }

    func testReplyCallsKeepTheirIdNameAndArguments() {
        let answer = LiveJSON.parse(Data(#"{"calls":[{"id":"c1","name":"ask_agent","args":{"request":"画一个单摆"}},{"id":"c2","name":"set_ui_value"},{"name":"no id"}]}"#.utf8))
        let calls = deskCalls(answer?.objectValue?.arr("calls"))
        XCTAssertEqual(calls.map(\.id), ["c1", "c2"])
        XCTAssertEqual(calls[0].args.str("request"), "画一个单摆")
        XCTAssertTrue(calls[1].args.isEmpty)
    }

    /// Speech in, a tool call with the turn's words, the answer read back with a chunk that splits
    /// a sample, then the tool result sent in one `/reply`.
    func testOneTurnHearsRepliesCallsAToolAndSpeaks() async throws {
        let desk = FakeDesk()
        desk.answers["/hear"] = Data(#"{"text":" 画一个单摆 "}"#.utf8)
        desk.answers["/reply"] = Data(#"{"say":"好的，马上画。","calls":[{"id":"c1","name":"ask_agent","args":{"request":"pendulum"}}]}"#.utf8)
        desk.speech = [Data([1, 2, 3]), Data([4, 5, 6, 7, 8])]
        let audio = FakeDeskAudio()
        let recorder = Recorder()
        let voice = DeepSeekVoice(options: recorder.options(desk: desk), audioFactory: { audio })

        voice.start()
        try await waitUntil { recorder.states.last == .listening }
        for _ in 0..<5 { audio.mic(chunk(10)) }
        for _ in 0..<10 { audio.mic(chunk(8000)) }
        for _ in 0..<20 { audio.mic(chunk(10)) }

        try await waitUntil { recorder.calls.count == 1 && audio.played.count == 2 }
        XCTAssertEqual(desk.requests.map(\.path), ["/hear", "/reply", "/speech"])
        XCTAssertEqual(desk.requests[0].contentType, "audio/wav")
        XCTAssertEqual(desk.requests[1].body, #"{"user":"画一个单摆"}"#)
        XCTAssertEqual(recorder.calls[0].transcript, "画一个单摆")
        XCTAssertEqual(recorder.calls[0].args.str("request"), "pendulum")
        XCTAssertEqual(recorder.lines.map(\.1), ["画一个单摆", "好的，马上画。"])
        // Even-length PCM only: the odd byte waits for the next chunk.
        XCTAssertEqual(audio.played, [Data([1, 2]), Data([3, 4, 5, 6, 7, 8])])
        // Busy while the tool call is open: the microphone is ignored.
        XCTAssertEqual(recorder.states.last, .speaking)

        desk.answers["/reply"] = Data(#"{"say":""}"#.utf8)
        audio.finish()
        voice.respondTool(id: "c1", result: ["status": .string("accepted")])
        try await waitUntil { recorder.states.last == .listening }
        XCTAssertEqual(desk.requests.last?.path, "/reply")
        // Key order is not fixed: compare the parsed body.
        XCTAssertEqual(
            LiveJSON.parse(Data((desk.requests.last?.body ?? "").utf8)),
            LiveJSON.parse(Data(#"{"results":[{"id":"c1","output":{"status":"accepted"}}]}"#.utf8))
        )

        voice.stop()
        try await waitUntil { recorder.states.last == .closed }
        XCTAssertEqual(audio.stops, 1)
    }

    func testANoticeWhileConnectingWaitsAndUsesThisCallsTicket() async throws {
        let desk = FakeDesk()
        desk.answers["/reply"] = Data(#"{"say":""}"#.utf8)
        let audio = FakeDeskAudio()
        let recorder = Recorder()
        let gate = TokenGate()
        let voice = DeepSeekVoice(options: recorder.options(desk: desk, fetch: { try await gate.wait() }), audioFactory: { audio })

        voice.start()
        voice.say("[UI] Pendulum ready")
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertTrue(desk.requests.isEmpty)
        XCTAssertEqual(recorder.states.last, .connecting)

        gate.open(LiveVoiceToken(provider: "deepseek", token: "new", model: "deepseek-chat", endpoint: "/desk"))
        try await waitUntil { recorder.states.last == .listening }
        XCTAssertEqual(desk.requests.map { [$0.ticket, $0.path, $0.body] }, [["new", "/reply", #"{"notice":"[UI] Pendulum ready"}"#]])
        voice.stop()
    }

    func testARefusedRequestEndsTheCall() async throws {
        let desk = FakeDesk()
        desk.failure = LiveError(status: 403, message: "ticket refused")
        let audio = FakeDeskAudio()
        let recorder = Recorder()
        let voice = DeepSeekVoice(options: recorder.options(desk: desk), audioFactory: { audio })
        voice.start()
        try await waitUntil { recorder.states.last == .listening }
        voice.say("[UI] ready")
        try await waitUntil { recorder.states.last == .error }
        XCTAssertEqual(recorder.details.last, "ticket refused")
        XCTAssertEqual(audio.stops, 1)
    }

    private func waitUntil(timeout: TimeInterval = 5, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { XCTFail("timed out"); return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }
}

@MainActor
private final class Recorder {
    var states: [LiveVoiceState] = []
    var details: [String?] = []
    var calls: [LiveToolCall] = []
    var lines: [(LiveSpeaker, String)] = []

    func options(
        desk: LiveDeskTransport,
        fetch: @escaping () async throws -> LiveVoiceToken = {
            LiveVoiceToken(provider: "deepseek", token: "ticket", model: "deepseek-chat", endpoint: "/desk")
        }
    ) -> LiveVoiceOptions {
        LiveVoiceOptions(
            fetchToken: { _, _ in try await fetch() },
            callbacks: LiveVoiceCallbacks(
                onState: { [weak self] state, detail in
                    self?.states.append(state)
                    self?.details.append(detail)
                },
                onToolCall: { [weak self] in self?.calls.append($0) },
                onTranscript: { [weak self] speaker, text, _ in self?.lines.append((speaker, text)) }
            ),
            postOffer: { _, _ in "" },
            desk: desk
        )
    }
}

private final class TokenGate: @unchecked Sendable {
    private let lock = NSLock()
    private var waiting: CheckedContinuation<LiveVoiceToken, Error>?
    private var ready: LiveVoiceToken?

    func wait() async throws -> LiveVoiceToken {
        try await withCheckedThrowingContinuation { continuation in
            let now: LiveVoiceToken? = lock.withLock {
                if let ready { return ready }
                waiting = continuation
                return nil
            }
            if let now { continuation.resume(returning: now) }
        }
    }

    func open(_ token: LiveVoiceToken) {
        let waiter = lock.withLock { () -> CheckedContinuation<LiveVoiceToken, Error>? in
            ready = token
            defer { waiting = nil }
            return waiting
        }
        waiter?.resume(returning: token)
    }
}

private final class FakeDesk: LiveDeskTransport, @unchecked Sendable {
    struct Request { let ticket: String; let path: String; let body: String; let contentType: String }
    private let lock = NSLock()
    private var _requests: [Request] = []
    private var _answers: [String: Data] = [:]
    private var _speech: [Data] = []
    private var _failure: LiveError?

    var requests: [Request] { lock.withLock { _requests } }
    var answers: [String: Data] {
        get { lock.withLock { _answers } }
        set { lock.withLock { _answers = newValue } }
    }
    var speech: [Data] {
        get { lock.withLock { _speech } }
        set { lock.withLock { _speech = newValue } }
    }
    var failure: LiveError? {
        get { lock.withLock { _failure } }
        set { lock.withLock { _failure = newValue } }
    }

    private func record(_ token: LiveVoiceToken, _ path: String, _ body: Data, _ type: String) throws {
        let text = type == "audio/wav" ? "<\(body.count) bytes>" : String(decoding: body, as: UTF8.self)
        try lock.withLock {
            _requests.append(Request(ticket: token.token, path: path, body: text, contentType: type))
            if let _failure { throw _failure }
        }
    }

    func deskPost(token: LiveVoiceToken, path: String, body: Data, contentType: String) async throws -> Data {
        try record(token, path, body, contentType)
        return answers[path] ?? Data("{}".utf8)
    }

    func deskStream(token: LiveVoiceToken, path: String, body: Data, contentType: String, onChunk: (Data) -> Void) async throws {
        try record(token, path, body, contentType)
        speech.forEach(onChunk)
    }
}

private final class FakeDeskAudio: LiveAudioController, @unchecked Sendable {
    private let lock = NSLock()
    private var onMic: (@Sendable (Data) -> Void)?
    private var onIdle: (@Sendable () -> Void)?
    private var _played: [Data] = []
    private var _playing = false
    private var _stops = 0

    var micLevel: Float { 0 }
    var voiceLevel: Float { 0 }
    var isPlaying: Bool { lock.withLock { _playing } }
    var played: [Data] { lock.withLock { _played } }
    var stops: Int { lock.withLock { _stops } }

    func start(onMicChunk: @escaping @Sendable (Data) -> Void, onPlaybackIdle: @escaping @Sendable () -> Void) throws {
        lock.withLock {
            onMic = onMicChunk
            onIdle = onPlaybackIdle
        }
    }

    func mic(_ pcm: Data) { lock.withLock { onMic }?(pcm) }

    func finish() {
        let idle = lock.withLock { () -> (@Sendable () -> Void)? in
            _playing = false
            return onIdle
        }
        idle?()
    }

    func enqueuePlayback(_ pcm24k: Data) {
        lock.withLock {
            _played.append(pcm24k)
            _playing = true
        }
    }

    func resetPlaybackProgress() {}
    func flushPlayback() -> Int { 0 }
    func stop() { lock.withLock { _stops += 1 } }
}
