import Darwin
import Foundation
import SwiftUI
import WebKit
import XCTest
@testable import LittlePressAegis
import LittlePressContracts
@testable import LittlePressDemo

@MainActor
final class AegisLiveTests: XCTestCase {
    private var servers: [LoopbackHTTPServer] = []
    private var controllers: [AegisLiveController] = []

    override func tearDown() async throws {
        for c in controllers { c.dispose() }
        controllers.removeAll()
        for s in servers { s.close() }
        servers.removeAll()
        try await super.tearDown()
    }

    // ---- Pure logic & protocol helpers ---------------------------------------------------

    func testFindUiInputMatchesExactNormalizedDescriptionAndUniquePartial() {
        let inputs = [
            LiveUiInput(name: "length_m", type: "number", description: "摆长（米）", min: 0.2, max: 5.0, step: nil, options: [], value: nil),
            LiveUiInput(name: "gravity", type: "number", description: "重力加速度", min: 1.0, max: 25.0, step: nil, options: [], value: nil),
            LiveUiInput(name: "show_trail", type: "boolean", description: "显示轨迹", min: nil, max: nil, step: nil, options: [], value: nil),
        ]
        XCTAssertEqual(findUiInput(inputs, given: "length_m")?.name, "length_m")
        XCTAssertEqual(findUiInput(inputs, given: "lengthM")?.name, "length_m")
        XCTAssertEqual(findUiInput(inputs, given: "length")?.name, "length_m")
        XCTAssertEqual(findUiInput(inputs, given: "摆长")?.name, "length_m")
        XCTAssertEqual(findUiInput(inputs, given: "轨迹")?.name, "show_trail")
        XCTAssertNil(findUiInput(inputs, given: ""))

        let ambiguous = [
            LiveUiInput(name: "speed_x", type: "number", description: "水平速度", min: nil, max: nil, step: nil, options: [], value: nil),
            LiveUiInput(name: "speed_y", type: "number", description: "垂直速度", min: nil, max: nil, step: nil, options: [], value: nil),
        ]
        XCTAssertNil(findUiInput(ambiguous, given: "speed"))
        XCTAssertNil(findUiInput(ambiguous, given: "速度"))
    }

    func testParseUiInputValueValidatesNumberBooleanAndEnum() {
        let length = LiveUiInput(name: "length_m", type: "number", description: nil, min: 0.5, max: 3.0, step: nil, options: [], value: nil)
        let okNum = parseUiInputValue(length, raw: .string("2.0"))
        XCTAssertNil(okNum.error)
        XCTAssertEqual(okNum.value?.doubleValue ?? -1, 2.0, accuracy: 1e-6)

        let badNum = parseUiInputValue(length, raw: .number(10.0))
        XCTAssertEqual(badNum.error?.str("reason"), "out of range")

        let flag = LiveUiInput(name: "paused", type: "boolean", description: nil, min: nil, max: nil, step: nil, options: [], value: nil)
        XCTAssertEqual(parseUiInputValue(flag, raw: .string("开")).value?.boolValue, true)
        XCTAssertEqual(parseUiInputValue(flag, raw: .string("关")).value?.boolValue, false)
        XCTAssertNotNil(parseUiInputValue(flag, raw: .string("maybe")).error)

        let mode = LiveUiInput(name: "mode", type: "enum", description: nil, min: nil, max: nil, step: nil, options: [.string("earth"), .string("moon")], value: nil)
        XCTAssertEqual(parseUiInputValue(mode, raw: .string("moon")).value?.stringValue, "moon")
        XCTAssertNotNil(parseUiInputValue(mode, raw: .string("mars")).error)
    }

    func testGeminiHelpersNormalizeModelDurationAndPcmLevel() {
        XCTAssertEqual(geminiModelPath("gemini-2.5-flash"), "models/gemini-2.5-flash")
        XCTAssertEqual(geminiModelPath("models/gemini-2.5-flash"), "models/gemini-2.5-flash")
        XCTAssertEqual(geminiDurationSeconds("57.5s"), 57.5, accuracy: 1e-6)
        XCTAssertEqual(geminiDurationSeconds(nil), 30.0, accuracy: 1e-6)

        let silence = Data(repeating: 0, count: 640)
        XCTAssertEqual(pcm16Level(silence), 0, accuracy: 1e-6)

        var loud = Data(capacity: 640)
        let sample = Int16(12_000).littleEndian
        withUnsafeBytes(of: sample) { bytes in
            for _ in 0..<320 { loud.append(contentsOf: bytes) }
        }
        XCTAssertGreaterThan(pcm16Level(loud), 0.8)
    }

    func testUsableOriginAndTokenKeyScopePerSchemeHostAndPort() {
        XCTAssertEqual(usableOrigin(" https://studio.example.com/ "), "https://studio.example.com")
        XCTAssertEqual(usableOrigin("http://127.0.0.1:8200"), "http://127.0.0.1:8200")
        XCTAssertNil(usableOrigin("127.0.0.1:8200"))
        XCTAssertNil(usableOrigin("ftp://example.com"))
        XCTAssertNil(usableOrigin("https://user@studio.example.com"))
        XCTAssertNil(usableOrigin("https://studio.example.com/path"))
        XCTAssertNil(usableOrigin("https://studio.example.com/?a=1"))
        XCTAssertNil(usableOrigin(""))

        XCTAssertEqual(tokenKey("https://studio.example.com"), "https://studio.example.com:443")
        XCTAssertEqual(tokenKey(" https://Studio.Example.com:443/ "), "https://studio.example.com:443")
        XCTAssertEqual(tokenKey("http://127.0.0.1:8200"), "http://127.0.0.1:8200")
        XCTAssertEqual(tokenKey("http://127.0.0.1"), "http://127.0.0.1:80")
        XCTAssertEqual(tokenKey("http://[::1]:8200"), "http://[::1]:8200")
        XCTAssertNotEqual(tokenKey("http://studio.example.com"), tokenKey("https://studio.example.com"))
        XCTAssertNotEqual(tokenKey("http://127.0.0.1:8201"), tokenKey("http://127.0.0.1:8200"))

        XCTAssertEqual(LiveClient.usableToken("  abc-DEF_123.~\n"), "abc-DEF_123.~")
        XCTAssertEqual(LiveClient.usableToken("   "), "")
        XCTAssertNil(LiveClient.usableToken("two words"))
        XCTAssertNil(LiveClient.usableToken("口令"))
        XCTAssertEqual(LiveClient(origin: "http://127.0.0.1:8200", token: "口令").token, "")
    }

    func testLiveTokenStoreIsolatesTokensPerOriginInKeychain() {
        let testService = "ai.littlepress.demo.aegis-live.test.\(UUID().uuidString)"
        let originA = "http://127.0.0.1:8200"
        let originB = "http://127.0.0.1:8201"
        defer {
            LiveTokenStore.delete(origin: originA, service: testService)
            LiveTokenStore.delete(origin: originB, service: testService)
        }

        XCTAssertTrue(LiveTokenStore.write(origin: originA, raw: " token-a \n", service: testService))
        XCTAssertEqual(LiveTokenStore.read(origin: originA, service: testService), "token-a")
        XCTAssertEqual(LiveTokenStore.read(origin: originA + "/", service: testService), "token-a")
        XCTAssertEqual(LiveTokenStore.read(origin: originB, service: testService), "")
        XCTAssertFalse(LiveTokenStore.write(origin: originB, raw: "has space", service: testService))
        XCTAssertEqual(LiveTokenStore.read(origin: originB, service: testService), "")
    }

    // ---- LiveClient HTTP, redirect blocking & SSE ----------------------------------------

    func testLiveClientSendsSameOriginTokenAndIsolatesOfferTicketAndRedirects() async throws {
        let studio = try makeServer { req in
            if req.path.hasPrefix("/api/aegis/live/openai/call") {
                return .init(status: 201, contentType: "application/sdp", body: "v=0 answer")
            }
            return .init(status: 200, contentType: "application/json", body: #"{"default":"default","profiles":[]}"#)
        }
        let elsewhere = try makeServer { _ in
            .init(status: 201, contentType: "application/sdp", body: "v=0 elsewhere")
        }

        let client = LiveClient(origin: studio.origin, token: " studio-token ")
        _ = try await client.profiles()
        let firstReq = try XCTUnwrap(studio.requests.first)
        XCTAssertEqual(firstReq.headers["authorization"], "Bearer studio-token")
        XCTAssertNil(firstReq.headers["cookie"])

        let studioTicket = LiveVoiceToken(
            provider: "openai",
            token: "one-time",
            model: "m",
            expiresAt: nil,
            endpoint: "/api/aegis/live/openai/call?session=s"
        )
        let answer = try await client.postOffer(token: studioTicket, offerSdp: "v=0 offer")
        XCTAssertEqual(answer, "v=0 answer")
        let offerReq = try XCTUnwrap(studio.requests.last)
        XCTAssertEqual(offerReq.headers["authorization"], "Bearer studio-token")
        XCTAssertEqual(offerReq.headers["x-aegis-call-ticket"], "one-time")

        let externalTicket = LiveVoiceToken(
            provider: "openai",
            token: "one-time",
            model: "m",
            expiresAt: nil,
            endpoint: "\(elsewhere.origin)/call"
        )
        let externalAnswer = try await client.postOffer(token: externalTicket, offerSdp: "v=0 offer")
        XCTAssertEqual(externalAnswer, "v=0 elsewhere")
        let extReq = try XCTUnwrap(elsewhere.requests.last)
        XCTAssertEqual(extReq.headers["authorization"], "Bearer one-time")
        XCTAssertNil(extReq.headers["x-aegis-call-ticket"])

        // 302 redirect must never forward the studio token to another host.
        let redirector = try makeServer { _ in
            .init(
                status: 302,
                contentType: "text/plain",
                body: "",
                extraHeaders: ["Location": "\(elsewhere.origin)/steal"]
            )
        }
        let redirectClient = LiveClient(origin: redirector.origin, token: "secret-token")
        let countBefore = elsewhere.requests.count
        do {
            _ = try await redirectClient.profiles()
            XCTFail("expected redirect to fail instead of following")
        } catch let error as LiveError {
            XCTAssertEqual(error.status, 302)
        }
        XCTAssertEqual(elsewhere.requests.count, countBefore, "redirect must not forward token elsewhere")

        let wsReq = try client.webSocketRequest(token: LiveVoiceToken(
            provider: "openai",
            token: "one-time",
            model: "gpt-realtime",
            endpoint: "/api/aegis/live/openai/call?session=s",
            wsEndpoint: "/api/aegis/live/openai/ws?session=s"
        ))
        XCTAssertEqual(wsReq.url?.scheme, "ws")
        XCTAssertEqual(wsReq.url?.path, "/api/aegis/live/openai/ws")
        XCTAssertEqual(wsReq.value(forHTTPHeaderField: "Authorization"), "Bearer studio-token")
        XCTAssertEqual(wsReq.value(forHTTPHeaderField: LiveClient.callTicketHeader), "one-time")

        // A third-party wsEndpoint must be refused so Studio's Bearer token never leaves its origin.
        XCTAssertThrowsError(try client.webSocketRequest(token: LiveVoiceToken(
            provider: "openai",
            token: "one-time",
            model: "gpt-realtime",
            wsEndpoint: "wss://api.openai.com/v1/realtime"
        )))
    }

    func testOpenAiVoiceProtocolToolCallsNoticesBargeInAndMute() async throws {
        let wsFactory = FakeWebSocketFactory()
        let audio = FakeAudioController()
        var states: [LiveVoiceState] = []
        var toolCalls: [LiveToolCall] = []
        var transcripts: [(LiveSpeaker, String, Bool)] = []

        let client = LiveClient(origin: "http://127.0.0.1:8200", token: "studio-secret-12345")
        let voice = OpenAiVoice(
            options: LiveVoiceOptions(
                fetchToken: { provider, _ in
                    XCTAssertEqual(provider, .openai)
                    return LiveVoiceToken(
                        provider: "openai",
                        token: "ticket-1",
                        model: "gpt-realtime",
                        endpoint: "/api/aegis/live/openai/call?session=s1",
                        wsEndpoint: "/api/aegis/live/openai/ws?session=s1"
                    )
                },
                callbacks: LiveVoiceCallbacks(
                    onState: { state, _ in states.append(state) },
                    onToolCall: { call in toolCalls.append(call) },
                    onTranscript: { speaker, text, final in transcripts.append((speaker, text, final)) }
                ),
                postOffer: { _, _ in "" },
                wsRequest: { try client.webSocketRequest(token: $0) }
            ),
            socketFactory: wsFactory,
            audioFactory: { audio }
        )

        voice.start()
        try await waitUntil { wsFactory.lastSocket != nil }
        guard let ws = wsFactory.lastSocket else { return XCTFail("no ws") }
        XCTAssertEqual(wsFactory.lastRequest?.url?.absoluteString, "ws://127.0.0.1:8200/api/aegis/live/openai/ws?session=s1")
        XCTAssertEqual(wsFactory.lastRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer studio-secret-12345")
        XCTAssertEqual(wsFactory.lastRequest?.value(forHTTPHeaderField: LiveClient.callTicketHeader), "ticket-1")

        // Studio configures the session once; client never sends session.update.
        ws.simulateOpen()
        XCTAssertTrue(ws.sentMessages.isEmpty)

        // Transition to listening once OpenAI acknowledges Studio's session.update.
        ws.simulateMessage(#"{"type":"session.updated","session":{"model":"gpt-realtime"}}"#)
        try await waitUntil { states.last == .listening }

        // Mic audio appends 24 kHz PCM16 when unmuted and stops when muted.
        let chunk = Data([0x01, 0x02, 0x03, 0x04])
        audio.emitMicChunk(chunk)
        XCTAssertEqual(ws.sentMessages.count, 1)
        let appendMsg = LiveJSON.parse(ws.sentMessages[0])?.objectValue
        XCTAssertEqual(appendMsg?.str("type"), "input_audio_buffer.append")
        XCTAssertEqual(appendMsg?.str("audio"), chunk.base64EncodedString())

        voice.setMuted(true)
        audio.emitMicChunk(chunk)
        XCTAssertEqual(ws.sentMessages.count, 1)
        voice.setMuted(false)

        // Incoming audio delta enqueues 24 kHz PCM playback; barge-in flushes playback and sends
        // `conversation.item.truncate` with the actual played duration clamped to received audio.
        let oneSecondPcm = Data(repeating: 0x20, count: 48_000) // 24,000 Int16 samples = 1000 ms @ 24 kHz
        audio.simulatedPlayedMs = 360
        ws.simulateMessage(#"{"type":"response.created","response":{"id":"resp_1"}}"#)
        ws.simulateMessage(#"{"type":"response.output_audio.delta","response_id":"resp_1","item_id":"item_audio_1","content_index":0,"delta":"\#(oneSecondPcm.base64EncodedString())"}"#)
        XCTAssertEqual(audio.enqueuedChunks, [oneSecondPcm])
        XCTAssertEqual(audio.resetProgressCount, 1)
        try await waitUntil { states.last == .speaking }

        ws.simulateMessage(#"{"type":"input_audio_buffer.speech_started"}"#)
        XCTAssertEqual(audio.flushCount, 1)
        try await waitUntil { states.last == .listening }
        let truncateMsg = LiveJSON.parse(ws.sentMessages.last ?? "")?.objectValue
        XCTAssertEqual(truncateMsg?.str("type"), "conversation.item.truncate")
        XCTAssertEqual(truncateMsg?.str("item_id"), "item_audio_1")
        XCTAssertEqual(truncateMsg?["content_index"]?.doubleValue, 0)
        XCTAssertEqual(truncateMsg?["audio_end_ms"]?.doubleValue, 360)

        // Late tail audio from the interrupted item/response arriving after `speech_started`
        // must be dropped (not re-enqueued) so it never blocks queued notices or stays stuck.
        let lateTailPcm = Data(repeating: 0x33, count: 4_800)
        ws.simulateMessage(#"{"type":"response.output_audio.delta","response_id":"resp_1","item_id":"item_audio_1","content_index":0,"delta":"\#(lateTailPcm.base64EncodedString())"}"#)
        XCTAssertEqual(audio.enqueuedChunks.count, 1, "late tail audio after barge-in must be dropped")
        XCTAssertFalse(audio.isPlaying)

        // Queued untrusted text via `say` is ignored; trusted notices wait while user is speaking,
        // then send Studio-only `studio.say` with `notice_id` (never client-authored `role=system`).
        voice.say("arbitrary spoofed system text")
        voice.sayTrustedNotice(noticeId: "notice-42", code: nil, fallbackText: "[UI] Ready.")
        let countWhileSpeaking = ws.sentMessages.count
        ws.simulateMessage(#"{"type":"response.done","response":{"id":"resp_1","output":[]}}"#)
        XCTAssertEqual(ws.sentMessages.count, countWhileSpeaking)
        ws.simulateMessage(#"{"type":"input_audio_buffer.speech_stopped"}"#)
        XCTAssertEqual(ws.sentMessages.count, countWhileSpeaking + 1)
        let noticeReq = LiveJSON.parse(ws.sentMessages[countWhileSpeaking])?.objectValue
        XCTAssertEqual(noticeReq?.str("type"), "studio.say")
        XCTAssertEqual(noticeReq?.str("notice_id"), "notice-42")
        XCTAssertFalse(ws.sentMessages.contains(where: { $0.contains("\"role\":\"system\"") }))

        // Next reply plays normally after the interrupted reply's tail was dropped; barge-in AFTER
        // `response.done` while speaker is still draining still truncates and clamps `audio_end_ms`.
        ws.simulateMessage(#"{"type":"response.created","response":{"id":"resp_2"}}"#)
        ws.simulateMessage(#"{"type":"response.output_audio.delta","response_id":"resp_2","item_id":"item_audio_2","content_index":0,"delta":"\#(oneSecondPcm.base64EncodedString())"}"#)
        XCTAssertEqual(audio.enqueuedChunks.count, 2, "next reply audio must enqueue and play normally")
        XCTAssertTrue(audio.isPlaying)
        ws.simulateMessage(#"{"type":"response.done","response":{"id":"resp_2","output":[]}}"#)
        XCTAssertEqual(audio.resetProgressCount, 2)
        audio.simulatedPlayedMs = 5_000 // exceeds 1000 ms received -> must clamp to 1000
        ws.simulateMessage(#"{"type":"input_audio_buffer.speech_started"}"#)
        let clampedTruncate = LiveJSON.parse(ws.sentMessages.last ?? "")?.objectValue
        XCTAssertEqual(clampedTruncate?.str("type"), "conversation.item.truncate")
        XCTAssertEqual(clampedTruncate?.str("item_id"), "item_audio_2")
        XCTAssertEqual(clampedTruncate?["audio_end_ms"]?.doubleValue, 1_000)

        let countBeforeIdleSpeech = ws.sentMessages.count
        ws.simulateMessage(#"{"type":"input_audio_buffer.speech_stopped"}"#)
        ws.simulateMessage(#"{"type":"response.created","response":{"id":"resp_3"}}"#)
        ws.simulateMessage(#"{"type":"response.output_audio.delta","response_id":"resp_3","item_id":"item_audio_3","content_index":0,"delta":"\#(oneSecondPcm.base64EncodedString())"}"#)
        ws.simulateMessage(#"{"type":"response.done","response":{"id":"resp_3","output":[]}}"#)
        audio.finishPlayback()
        try await waitUntil { states.last == .listening }
        ws.simulateMessage(#"{"type":"input_audio_buffer.speech_started"}"#)
        XCTAssertEqual(ws.sentMessages.count, countBeforeIdleSpeech, "no truncate after playback already finished")
        ws.simulateMessage(#"{"type":"input_audio_buffer.speech_stopped"}"#)

        // Tool call deduplication + function_call_output response.
        ws.simulateMessage(#"{"type":"response.function_call_arguments.done","call_id":"call-1","name":"ask_agent","arguments":"{\"request\":\"compare\"}"}"#)
        ws.simulateMessage(#"{"type":"response.done","response":{"output":[{"type":"function_call","call_id":"call-1","name":"ask_agent","arguments":"{\"request\":\"compare\"}"}]}}"#)
        try await waitUntil { toolCalls.count == 1 }
        XCTAssertEqual(toolCalls[0].id, "call-1")
        XCTAssertEqual(toolCalls[0].name, "ask_agent")
        XCTAssertEqual(toolCalls[0].args.str("request"), "compare")

        let beforeTool = ws.sentMessages.count
        voice.respondTool(id: "call-1", result: ["status": .string("started")])
        XCTAssertEqual(ws.sentMessages.count, beforeTool + 2)
        let toolOut = LiveJSON.parse(ws.sentMessages[beforeTool])?.objectValue
        XCTAssertEqual(toolOut?.str("type"), "conversation.item.create")
        XCTAssertEqual(toolOut?.obj("item")?.str("type"), "function_call_output")
        XCTAssertEqual(toolOut?.obj("item")?.str("call_id"), "call-1")
        let toolResp = LiveJSON.parse(ws.sentMessages[beforeTool + 1])?.objectValue
        XCTAssertEqual(toolResp?.str("type"), "response.create")
        XCTAssertNil(toolResp?["response"])

        // Transcripts (user + assistant).
        ws.simulateMessage(#"{"type":"conversation.item.input_audio_transcription.completed","transcript":"hello"}"#)
        ws.simulateMessage(#"{"type":"response.output_audio_transcript.delta","delta":"hi "}"#)
        ws.simulateMessage(#"{"type":"response.output_audio_transcript.done","transcript":"hi there"}"#)
        try await waitUntil { transcripts.contains(where: { $0.0 == .assistant && $0.1 == "hi there" && $0.2 }) }

        voice.stop()
        try await waitUntil { states.last == .closed }
    }

    func testOpenAiVoiceFailsAndStopsAudioWhenInitialConfigRejectedBeforeSessionUpdated() async throws {
        let wsFactory = FakeWebSocketFactory()
        let audio = FakeAudioController()
        var states: [(LiveVoiceState, String?)] = []

        let client = LiveClient(origin: "http://127.0.0.1:8200", token: "studio-secret-12345")
        let voice = OpenAiVoice(
            options: LiveVoiceOptions(
                fetchToken: { _, _ in
                    LiveVoiceToken(
                        provider: "openai",
                        token: "ticket-1",
                        model: "gpt-realtime",
                        wsEndpoint: "/api/aegis/live/openai/ws?session=s1"
                    )
                },
                callbacks: LiveVoiceCallbacks(
                    onState: { state, detail in states.append((state, detail)) },
                    onToolCall: { _ in }
                ),
                postOffer: { _, _ in "" },
                wsRequest: { try client.webSocketRequest(token: $0) }
            ),
            socketFactory: wsFactory,
            audioFactory: { audio }
        )

        voice.start()
        try await waitUntil { wsFactory.lastSocket != nil }
        guard let ws = wsFactory.lastSocket else { return XCTFail("no ws") }
        ws.simulateOpen()

        // Mic chunks before `session.updated` must not be sent.
        audio.emitMicChunk(Data([0x01, 0x02, 0x03, 0x04]))
        XCTAssertTrue(ws.sentMessages.isEmpty)

        // Generic configuration error before `session.updated` must immediately fail and stop audio.
        ws.simulateMessage(#"{"type":"error","error":{"type":"invalid_request_error","code":"unknown_parameter","message":"Unknown parameter: session.model"}}"#)
        try await waitUntil { states.last?.0 == .error }
        XCTAssertEqual(states.last?.1, "Unknown parameter: session.model")
        XCTAssertEqual(audio.stopCount, 1)

        // Further mic input after failure must not be sent.
        audio.emitMicChunk(Data([0x05, 0x06, 0x07, 0x08]))
        XCTAssertTrue(ws.sentMessages.isEmpty)
    }

    func testOpenAiVoiceReleasesSocketAndIgnoresStaleCallbacksAfterStop() async throws {
        let wsFactory = WeakTrackingWebSocketFactory()
        let audio = FakeAudioController()
        var states: [LiveVoiceState] = []
        var toolCalls: [LiveToolCall] = []

        let client = LiveClient(origin: "http://127.0.0.1:8200", token: "studio-secret-12345")
        let voice = OpenAiVoice(
            options: LiveVoiceOptions(
                fetchToken: { _, _ in
                    LiveVoiceToken(
                        provider: "openai",
                        token: "ticket-1",
                        model: "gpt-realtime",
                        wsEndpoint: "/api/aegis/live/openai/ws?session=s1"
                    )
                },
                callbacks: LiveVoiceCallbacks(
                    onState: { state, _ in states.append(state) },
                    onToolCall: { call in toolCalls.append(call) }
                ),
                postOffer: { _, _ in "" },
                wsRequest: { try client.webSocketRequest(token: $0) }
            ),
            socketFactory: wsFactory,
            audioFactory: { audio }
        )

        voice.start()
        try await waitUntil { wsFactory.connectCount == 1 }
        guard let first = wsFactory.entry(at: 0) else { return XCTFail("missing entry") }
        first.onOpen()
        first.onMessage(#"{"type":"session.updated","session":{}}"#)
        try await waitUntil { states.last == .listening }

        voice.stop()
        try await waitUntil { states.last == .closed }
        XCTAssertNil(first.socket, "OpenAiVoice must release its socket handle on stop()")

        // Stale callbacks from the closed socket must be completely ignored.
        let countAfterStop = states.count
        first.onMessage(#"{"type":"response.function_call_arguments.done","call_id":"stale","name":"ask_agent","arguments":"{}"}"#)
        first.onClose(1006, "late network drop")
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(states.count, countAfterStop)
        XCTAssertTrue(toolCalls.isEmpty)
    }

    func testLiveClientParses401TokenRejectionAndStreamsSSEEvents() async throws {
        let authFail = try makeServer { _ in
            .init(
                status: 401,
                contentType: "application/json",
                body: #"{"error":{"code":"token_required","message":"Send the studio token.","retryable":false}}"#
            )
        }
        do {
            _ = try await LiveClient(origin: authFail.origin, token: "wrong").profiles()
            XCTFail("expected 401")
        } catch let error as LiveError {
            XCTAssertTrue(error.tokenRejected)
            XCTAssertFalse(error.expired)
            XCTAssertEqual(error.code, "token_required")
            XCTAssertEqual(error.message, "Send the studio token.")
        }

        let sseServer = try makeServer { _ in
            let body = ": ping\n\ndata: {\"type\":\"transcript\",\"text\":\"Hello\"}\n\ndata: {\"type\":\"say\",\"text\":\"Hi\"}\n\n"
            return .init(status: 200, contentType: "text/event-stream", body: body)
        }
        let opened = expectation(description: "SSE onOpen fired")
        var received: [[String: LiveJSON]] = []
        let client = LiveClient(origin: sseServer.origin, token: "tok")
        do {
            for try await event in client.events(session: "s1", onOpen: { opened.fulfill() }) {
                received.append(event)
                if received.count == 2 { break }
            }
        } catch {
            // Stream ends after the two events.
        }
        await fulfillment(of: [opened], timeout: 5)
        XCTAssertEqual(received.count, 2)
        XCTAssertEqual(received[0].str("type"), "transcript")
        XCTAssertEqual(received[0].str("text"), "Hello")
        XCTAssertEqual(received[1].str("type"), "say")
        XCTAssertEqual(received[1].str("text"), "Hi")
    }

    // ---- Controller per-origin token isolation, mount gate & tool calls ------------------

    func testSwitchingOriginNeverSendsAnotherOriginsToken() async throws {
        let home = try makeServer { _ in
            .init(status: 401, contentType: "application/json", body: #"{"error":{"code":"token_required","message":"Need token"}}"#)
        }
        let other = try makeServer { _ in
            .init(status: 401, contentType: "application/json", body: #"{"error":{"code":"token_required","message":"Need token"}}"#)
        }
        var kept: [String: String] = [tokenKey(home.origin)!: "home-token"]
        let controller = AegisLiveController(
            initialOrigin: home.origin,
            isChinese: { false },
            voiceFactories: [:],
            savedToken: { kept[tokenKey($0) ?? ""] ?? "" },
            onTokenSaved: { origin, token in
                if let key = tokenKey(origin) { kept[key] = token }
            },
            savedThinking: { nil },
            onThinkingSaved: { _ in }
        )
        controllers.append(controller)

        controller.start()
        try await waitUntil { home.requests.count >= 1 }
        XCTAssertEqual(home.requests[0].headers["authorization"], "Bearer home-token")

        controller.switchOrigin(other.origin)
        try await waitUntil { other.requests.count >= 1 }
        XCTAssertNil(other.requests[0].headers["authorization"])
        XCTAssertEqual(controller.ui.token, "")

        controller.setToken("other-token")
        try await waitUntil { other.requests.count >= 2 }
        XCTAssertEqual(other.requests[1].headers["authorization"], "Bearer other-token")
        XCTAssertEqual(kept[tokenKey(home.origin)!], "home-token")
        XCTAssertEqual(kept[tokenKey(other.origin)!], "other-token")

        controller.switchOrigin(home.origin)
        try await waitUntil { home.requests.count >= 2 }
        XCTAssertEqual(home.requests[1].headers["authorization"], "Bearer home-token")

        controller.switchOrigin(other.origin + "/")
        try await waitUntil { other.requests.count >= 3 }
        XCTAssertEqual(other.requests[2].headers["authorization"], "Bearer other-token")
    }

    func testARetryThatWorksTakesTheFailureNoticeAway() {
        let controller = AegisLiveController(isChinese: { false }, voiceFactories: [:], savedToken: { _ in "" }, onTokenSaved: { _, _ in })
        controllers.append(controller)
        controller.onSurfaceStatus(jobId: "job-1", status: "failed:first_frame_timeout")
        XCTAssertEqual(controller.ui.banner, LiveBanner(text: "This interface could not start.", bad: true))
        controller.onSurfaceStatus(jobId: "job-1", status: "ready")
        XCTAssertNil(controller.ui.banner)
    }

    func testControllerMountGateToolCallsAndSetUiValue() async throws {
        let artifactBody = #"{"program":"export default {}","sha256":""}"#
        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"p1","profiles":[{"id":"p1","name":"Lab","has_local":false,"starters":[]}]}"#)
            case "/api/aegis/live/session":
                return .init(status: 200, contentType: "application/json", body: #"{"session":"sess-1","profile":"p1"}"#)
            case "/api/aegis/live/session/knowledge":
                return .init(status: 200, contentType: "application/json", body: #"{"text":""}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ": ping\n\n", keepOpen: true)
            case let p where p.hasPrefix("/api/aegis/live/artifacts/"):
                return .init(status: 200, contentType: "application/json", body: artifactBody)
            case "/api/aegis/live/ui-event":
                return .init(status: 200, contentType: "application/json", body: "{}")
            default:
                return .init(status: 200, contentType: "application/json", body: "{}")
            }
        }

        let fakeVoice = FakeVoiceSession()
        let fakeSurface = FakeProgramSurface()
        let controller = AegisLiveController(
            initialOrigin: server.origin,
            isChinese: { false },
            voiceFactories: [.gemini: { opts in
                fakeVoice.options = opts
                return fakeVoice
            }],
            savedToken: { _ in "" },
            onTokenSaved: { _, _ in },
            savedThinking: { nil },
            onThinkingSaved: { _ in }
        )
        controllers.append(controller)
        controller.attachSurface(fakeSurface)
        controller.start()
        try await waitUntil { controller.ui.session == "sess-1" }

        controller.startVoice()
        fakeVoice.emitState(.listening)
        try await waitUntil { controller.ui.voiceState == .listening }

        // Program ready event mounts the surface; `say` waits for onSurfaceStatus("ready")!
        controller.handleServerEvent([
            "type": .string("ui"),
            "job_id": .string("job-1"),
            "status": .string("ready"),
            "inputs": .array([
                .object([
                    "name": .string("length_m"),
                    "type": .string("number"),
                    "description": .string("Pendulum length"),
                    "min": .number(0.5),
                    "max": .number(5.0),
                ]),
            ]),
        ])
        try await waitUntil { fakeSurface.jobId == "job-1" }

        controller.handleServerEvent([
            "type": .string("say"),
            "job_id": .string("job-1"),
            "text": .string("[UI] Pendulum is ready."),
        ])
        try await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertTrue(fakeVoice.spoken.isEmpty, "say must wait for mounted status before telling voice")

        controller.onSurfaceStatus(jobId: "job-1", status: "ready")
        try await waitUntil { fakeVoice.spoken == ["[UI] Pendulum is ready."] }

        // Voice `set_ui_value` adjusts input fast path and forwards `/ui-event`.
        fakeVoice.emitToolCall(LiveToolCall(id: "tc-1", name: "set_ui_value", args: [
            "name": .string("length"),
            "value": .number(2.5),
        ]))
        try await waitUntil { fakeVoice.toolResponses["tc-1"] != nil }
        XCTAssertEqual(fakeVoice.toolResponses["tc-1"]?.str("status"), "ok")
        XCTAssertEqual(fakeSurface.appliedInputs["length_m"]?.doubleValue ?? -1, 2.5, accuracy: 1e-6)
        try await waitUntil { server.requests.contains(where: { $0.path == "/api/aegis/live/ui-event" }) }

        // Unknown name returns available list.
        fakeVoice.emitToolCall(LiveToolCall(id: "tc-2", name: "set_ui_value", args: [
            "name": .string("unknown_field"),
            "value": .number(1),
        ]))
        try await waitUntil { fakeVoice.toolResponses["tc-2"] != nil }
        XCTAssertEqual(fakeVoice.toolResponses["tc-2"]?.str("status"), "rejected")
        XCTAssertEqual(fakeVoice.toolResponses["tc-2"]?.arr("available")?.count, 1)
    }

    func testValuesSetInWordsReachOnlyTheProgramOnScreen() async throws {
        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"p1","profiles":[{"id":"p1","name":"Lab","has_local":false,"starters":[]}]}"#)
            case "/api/aegis/live/session":
                return .init(status: 200, contentType: "application/json", body: #"{"session":"sess-1","profile":"p1"}"#)
            case "/api/aegis/live/session/knowledge":
                return .init(status: 200, contentType: "application/json", body: #"{"text":""}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ": ping\n\n", keepOpen: true)
            case let p where p.hasPrefix("/api/aegis/live/artifacts/"):
                return .init(status: 200, contentType: "application/json", body: #"{"program":"export default {}","sha256":""}"#)
            default:
                return .init(status: 200, contentType: "application/json", body: "{}")
            }
        }
        let fakeSurface = FakeProgramSurface()
        let controller = AegisLiveController(
            initialOrigin: server.origin,
            isChinese: { false },
            voiceFactories: [:],
            savedToken: { _ in "" },
            onTokenSaved: { _, _ in },
            savedThinking: { nil },
            onThinkingSaved: { _ in }
        )
        controllers.append(controller)
        controller.attachSurface(fakeSurface)
        controller.start()
        try await waitUntil { controller.ui.session == "sess-1" }

        controller.handleServerEvent([
            "type": .string("ui"),
            "job_id": .string("job-1"),
            "status": .string("ready"),
            "inputs": .array([.object([
                "name": .string("length_m"), "type": .string("number"),
                "min": .number(0.5), "max": .number(5.0), "value": .number(1),
            ])]),
        ])
        func set(_ job: String, _ value: Double) {
            controller.handleServerEvent(["type": .string("set"), "job_id": .string(job), "name": .string("length_m"), "value": .number(value)])
        }
        set("job-1", 4)  // sent with its program, before it runs here
        try await waitUntil { fakeSurface.jobId == "job-1" }
        XCTAssertTrue(fakeSurface.appliedInputs.isEmpty)
        controller.onSurfaceStatus(jobId: "job-1", status: "ready")
        try await waitUntil { fakeSurface.appliedInputs["length_m"] != nil }
        XCTAssertEqual(fakeSurface.appliedInputs.removeValue(forKey: "length_m")?.doubleValue ?? -1, 4, accuracy: 1e-9)

        set("job-2", 3)  // another program: not this one's value
        set("job-1", 9)  // out of range
        XCTAssertTrue(fakeSurface.appliedInputs.isEmpty)
        XCTAssertTrue(controller.ui.lines.contains { $0.role == .note && $0.text.contains("length_m") })
        set("job-1", 2)
        XCTAssertEqual(fakeSurface.appliedInputs["length_m"]?.doubleValue ?? -1, 2, accuracy: 1e-9)
    }

    func testARequestSaysWhetherThreeJsMayDrawAndTheChoiceIsKept() async throws {
        let server = try makeServer { req in
            req.path.hasPrefix("/api/aegis/live/artifacts/")
                ? .init(status: 200, contentType: "application/json", body: #"{"program":"x","sha256":"","scene_scripts":true,"runtime":{"id":"aegis-quickjs-ui","version":"2.3.0","manifest_sha256":"abc"}}"#)
                : .init(status: 200, contentType: "application/json", body: #"{"job_id":"j1"}"#)
        }
        let client = LiveClient(origin: server.origin, token: "")
        _ = try await client.turn(session: "s1", callId: "c1", request: "Show a pump station", sceneScripts: true)
        _ = try await client.turn(session: "s1", callId: "c2", request: "Show a pump station")
        let sent = server.requests.filter { $0.path == "/api/aegis/live/turn" }
            .compactMap { ((try? JSONSerialization.jsonObject(with: Data($0.body.utf8))) as? [String: Any])?["scene_scripts"] as? Bool }
        XCTAssertEqual(sent, [true, false])
        let artifact = try await client.artifact(session: "s1", jobId: "j1")
        XCTAssertTrue(artifact.sceneScripts)
        XCTAssertEqual(artifact.runtime, AegisRuntimeReference(id: "aegis-quickjs-ui", version: "2.3.0", manifestSha256: "abc"))

        final class Saved { var choices: [Bool] = [] }
        let saved = Saved()
        func controller(_ before: Bool) -> AegisLiveController {
            let made = AegisLiveController(
                initialOrigin: server.origin, isChinese: { false }, voiceFactories: [:], savedToken: { _ in "" }, onTokenSaved: { _, _ in },
                savedSceneScripts: { before }, onSceneScriptsSaved: { saved.choices.append($0) }
            )
            controllers.append(made)
            return made
        }
        let first = controller(false)
        XCTAssertFalse(first.ui.sceneScripts)
        first.chooseSceneScripts(false)
        first.chooseSceneScripts(true)
        XCTAssertTrue(first.ui.sceneScripts)
        XCTAssertEqual(saved.choices, [true])
        XCTAssertTrue(controller(true).ui.sceneScripts)
    }

    /// Every program of this service claims a three.js scene. Only one the person asked for may draw it.
    func testAServiceCannotBringInThreeJsThatWasNotAskedFor() async throws {
        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"p1","profiles":[{"id":"p1","name":"Lab","has_local":false,"starters":[]}]}"#)
            case "/api/aegis/live/session":
                return .init(status: 200, contentType: "application/json", body: #"{"session":"sess-1","profile":"p1"}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ": ping\n\n", keepOpen: true)
            case let p where p.hasPrefix("/api/aegis/live/artifacts/"):
                return .init(status: 200, contentType: "application/json", body: #"{"program":"x","sha256":"","scene_scripts":true}"#)
            case "/api/aegis/live/turn":
                return .init(status: 200, contentType: "application/json", body: #"{"job_id":"job"}"#)
            default:
                return .init(status: 200, contentType: "application/json", body: #"{"text":""}"#)
            }
        }
        let surface = FakeProgramSurface()
        let controller = AegisLiveController(
            initialOrigin: server.origin, isChinese: { false }, voiceFactories: [:], savedToken: { _ in "" }, onTokenSaved: { _, _ in },
            savedSceneScripts: { false }, onSceneScriptsSaved: { _ in }
        )
        controllers.append(controller)
        controller.attachSurface(surface)
        controller.start()
        try await waitUntil { controller.ui.session == "sess-1" }
        func ask(_ words: String) async throws {
            let turns = { server.requests.filter { $0.path == "/api/aegis/live/turn" }.count }
            let before = turns()
            controller.updateText(words)
            controller.sendTyped()
            try await waitUntil { turns() > before }
        }
        func ready(_ job: String) async throws -> Bool {
            controller.handleServerEvent(["type": .string("ui"), "job_id": .string(job), "status": .string("ready")])
            try await waitUntil { surface.jobId == job }
            return surface.sceneScripts
        }
        try await ask("A pump station")
        let uninvited = try await ready("job-1")
        XCTAssertFalse(uninvited)
        controller.chooseSceneScripts(true)
        try await ask("A pump station in 3D")
        let invited = try await ready("job-2")
        XCTAssertTrue(invited)
        // An edit made with the setting off again keeps the screen's three.js scene.
        controller.chooseSceneScripts(false)
        try await ask("Make it blue")
        let edited = try await ready("job-3")
        XCTAssertTrue(edited)
    }

    func testThinkingGoesWithTheSessionAndChangesAtOnce() async throws {
        final class Gate: @unchecked Sendable {
            let lock = NSLock()
            var refuse = false
            var holdSession = true
        }
        let gate = Gate()
        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"p1","profiles":[{"id":"p1","name":"Lab","has_local":false,"starters":[]}]}"#)
            case "/api/aegis/live/session":
                // The conversation is still starting while a choice is made.
                while gate.lock.withLock({ gate.holdSession }) { usleep(10_000) }
                return .init(status: 200, contentType: "application/json", body: #"{"session":"sess-1","profile":"p1"}"#)
            case "/api/aegis/live/session/thinking":
                return gate.lock.withLock({ gate.refuse })
                    ? .init(status: 500, contentType: "application/json", body: #"{"detail":"down"}"#)
                    : .init(status: 200, contentType: "application/json", body: "{}")
            case "/api/aegis/live/session/knowledge":
                return .init(status: 200, contentType: "application/json", body: #"{"text":""}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ": ping\n\n", keepOpen: true)
            default:
                return .init(status: 200, contentType: "application/json", body: "{}")
            }
        }
        final class Saved { var levels: [String?] = [] }
        let saved = Saved()
        let controller = AegisLiveController(
            initialOrigin: server.origin,
            isChinese: { false },
            voiceFactories: [:],
            savedToken: { _ in "" },
            onTokenSaved: { _, _ in },
            savedThinking: { "none" },
            onThinkingSaved: { saved.levels.append($0) }
        )
        controllers.append(controller)
        controller.start()

        func bodies(_ path: String) -> [[String: Any]] {
            server.requests.filter { $0.path == path }.compactMap { (try? JSONSerialization.jsonObject(with: Data($0.body.utf8))) as? [String: Any] }
        }
        // The choice from an earlier visit goes with the new session; one made while it starts
        // follows as soon as there is a session to tell.
        try await waitUntil { !bodies("/api/aegis/live/session").isEmpty }
        XCTAssertEqual(bodies("/api/aegis/live/session").first?["thinking"] as? String, "none")
        controller.chooseThinking("low")
        gate.lock.withLock { gate.holdSession = false }
        try await waitUntil { bodies("/api/aegis/live/session/thinking").count == 1 }
        XCTAssertEqual(bodies("/api/aegis/live/session/thinking")[0]["thinking"] as? String, "low")

        controller.chooseThinking("max")  // not a level the service takes: the endpoint's own setting
        XCTAssertNil(controller.ui.thinking)
        try await waitUntil { bodies("/api/aegis/live/session/thinking").count == 2 }
        XCTAssertTrue(bodies("/api/aegis/live/session/thinking")[1]["thinking"] is NSNull)

        gate.lock.withLock { gate.refuse = true }
        controller.chooseThinking("high")
        try await waitUntil { controller.ui.thinking == nil }  // undone: what is really in force
        XCTAssertTrue(controller.ui.lines.contains { $0.role == .error && $0.text.contains("Thinking") })
        XCTAssertEqual(saved.levels, ["low", nil, "high", nil])
    }

    // ---- GeminiVoice protocol state machine ----------------------------------------------

    func testGeminiVoiceProtocolSetupNoticesToolCallsAndInterruption() async throws {
        let fakeSocket = FakeWebSocketFactory()
        let fakeAudio = FakeAudioController()
        var states: [LiveVoiceState] = []
        var toolCalls: [LiveToolCall] = []
        var transcripts: [(LiveSpeaker, String, Bool)] = []

        let voice = GeminiVoice(
            options: LiveVoiceOptions(
                fetchToken: { _, _ in
                    LiveVoiceToken(provider: "gemini", token: "tok-123", model: "gemini-2.5-flash", expiresAt: nil, endpoint: nil)
                },
                callbacks: LiveVoiceCallbacks(
                    onState: { state, _ in states.append(state) },
                    onToolCall: { call in toolCalls.append(call) },
                    onTranscript: { speaker, text, final in transcripts.append((speaker, text, final)) }
                ),
                postOffer: { _, _ in "" }
            ),
            socketFactory: fakeSocket,
            audioFactory: { fakeAudio }
        )
        defer { voice.stop() }

        voice.start()
        try await waitUntil { fakeSocket.lastSocket != nil }
        let ws = try XCTUnwrap(fakeSocket.lastSocket)
        XCTAssertTrue(fakeSocket.lastURL?.absoluteString.contains("access_token=tok-123") == true)

        ws.simulateOpen()
        XCTAssertEqual(ws.sentMessages.count, 1)
        XCTAssertTrue(ws.sentMessages[0].contains("models/gemini-2.5-flash"))

        // Queue notice before setupComplete -> delivered right after setupComplete!
        voice.say("[Agent] Check ready.")
        ws.simulateMessage(#"{"setupComplete":{}}"#)
        try await waitUntil { states.contains(.listening) && states.contains(.speaking) }
        XCTAssertTrue(ws.sentMessages.contains(where: { $0.contains("[Agent] Check ready.") }))

        // Tool call -> respondTool includes WHEN_IDLE scheduling.
        ws.simulateMessage(#"{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_agent","args":{"request":"plot sin(x)"}}]}}"#)
        try await waitUntil { toolCalls.count == 1 }
        XCTAssertEqual(toolCalls[0].name, "ask_agent")
        voice.respondTool(id: "c1", result: ["status": .string("started"), "job_id": .string("j1")])
        XCTAssertTrue(ws.sentMessages.contains(where: { $0.contains("\"scheduling\":\"WHEN_IDLE\"") && $0.contains("\"job_id\":\"j1\"") }))

        // Audio chunk + barge-in interruption flushes playback and closes assistant transcript.
        let pcmBase64 = Data([1, 0, 2, 0]).base64EncodedString()
        ws.simulateMessage("{\"serverContent\":{\"outputTranscription\":{\"text\":\"Sure\"},\"modelTurn\":{\"parts\":[{\"inlineData\":{\"mimeType\":\"audio/pcm;rate=24000\",\"data\":\"\(pcmBase64)\"}}]}}}")
        try await waitUntil { fakeAudio.enqueuedChunks.count == 1 && transcripts.contains(where: { $0.0 == .assistant && $0.1 == "Sure" && !$0.2 }) }

        ws.simulateMessage(#"{"serverContent":{"interrupted":true}}"#)
        try await waitUntil { fakeAudio.flushCount == 1 && transcripts.contains(where: { $0.0 == .assistant && $0.1 == "Sure" && $0.2 }) }

        // Mute sends audioStreamEnd.
        voice.setMuted(true)
        XCTAssertTrue(ws.sentMessages.contains(where: { $0.contains("\"audioStreamEnd\":true") }))
    }

    func testControllerVoiceHangupAndRedialReleasesPreviousSessionAndIgnoresStaleCallbacks() async throws {
        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"p1","profiles":[{"id":"p1","name":"Lab","has_local":false,"starters":[]}]}"#)
            case "/api/aegis/live/session":
                return .init(status: 200, contentType: "application/json", body: #"{"session":"sess-1","profile":"p1"}"#)
            case let p where p.hasPrefix("/api/aegis/live/session/knowledge"):
                return .init(status: 200, contentType: "application/json", body: #"{"text":""}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ": ping\n\n", keepOpen: true)
            case "/api/aegis/live/voice-token":
                return .init(status: 200, contentType: "application/json", body: #"{"provider":"gemini","token":"tok","model":"gemini-2.5-flash"}"#)
            default:
                return .init(status: 200, contentType: "application/json", body: "{}")
            }
        }

        weak var weakFirst: FakeVoiceSession?
        weak var weakSecond: FakeVoiceSession?
        var firstOptions: LiveVoiceOptions?
        var createdCount = 0

        let controller = AegisLiveController(
            initialOrigin: server.origin,
            isChinese: { false },
            voiceFactories: [.gemini: { opts in
                createdCount += 1
                let session = FakeVoiceSession()
                session.options = opts
                if createdCount == 1 {
                    weakFirst = session
                    firstOptions = opts
                } else {
                    weakSecond = session
                }
                return session
            }],
            savedToken: { _ in "" },
            onTokenSaved: { _, _ in },
            savedThinking: { nil },
            onThinkingSaved: { _ in }
        )
        controllers.append(controller)
        controller.start()
        try await waitUntil { controller.ui.session == "sess-1" }

        // Start call 1 and hang up -> first session must deallocate even while its closures stay alive.
        controller.startVoice()
        XCTAssertNotNil(weakFirst)
        weakFirst?.emitState(.listening)
        XCTAssertEqual(controller.ui.voiceState, .listening)

        controller.stopVoice()
        XCTAssertEqual(controller.ui.voiceState, .closed)
        XCTAssertNil(weakFirst, "hanging up must release the previous voice session without a retain cycle")

        // Redial -> call 2 becomes active.
        controller.startVoice()
        XCTAssertNotNil(weakSecond)
        weakSecond?.emitState(.listening)
        XCTAssertEqual(controller.ui.voiceState, .listening)

        // Late callbacks from call 1 must not mutate call 2's state, chat lines, tool responses, or token flow.
        let stale = try XCTUnwrap(firstOptions)
        stale.callbacks.onState(.error, "stale disconnect")
        stale.callbacks.onState(.closed, nil)
        stale.callbacks.onTranscript(.assistant, "stale ghost transcript", true)
        stale.callbacks.onToolCall(LiveToolCall(id: "stale-tc", name: "set_ui_value", args: ["name": .string("x"), "value": .number(1)]))
        do {
            _ = try await stale.fetchToken(.gemini, nil)
            XCTFail("stale fetchToken must be rejected after hangup/redial")
        } catch let error as LiveError {
            XCTAssertEqual(error.message, "closed")
        }

        XCTAssertEqual(controller.ui.voiceState, .listening)
        XCTAssertEqual(controller.ui.voiceDetail, "")
        XCTAssertTrue(controller.ui.lines.isEmpty)
        XCTAssertNotNil(weakSecond)
        XCTAssertTrue(weakSecond?.toolResponses.isEmpty == true)

        controller.setMuted(true)
        XCTAssertEqual(weakSecond?.muted, true)

        // Natural error termination on call 2 also releases call 2 cleanly.
        weakSecond?.emitState(.error, detail: "network lost")
        XCTAssertEqual(controller.ui.voiceState, .error)
        XCTAssertEqual(controller.ui.voiceDetail, "network lost")
        XCTAssertNil(weakSecond, "error termination must release the voice session")
    }

    func testGeminiVoiceReconnectAndStopReleaseOldSocketsAndIgnoreStaleCallbacks() async throws {
        let factory = WeakTrackingWebSocketFactory()
        let fakeAudio = FakeAudioController()
        let lock = NSLock()
        var resumeArgs: [String?] = []
        var states: [LiveVoiceState] = []
        var toolCalls: [LiveToolCall] = []
        var transcripts: [(LiveSpeaker, String, Bool)] = []

        let voice = GeminiVoice(
            options: LiveVoiceOptions(
                fetchToken: { _, resume in
                    lock.withLock { resumeArgs.append(resume) }
                    return LiveVoiceToken(provider: "gemini", token: "tok-\(resume ?? "fresh")", model: "gemini-2.5-flash", expiresAt: nil, endpoint: nil)
                },
                callbacks: LiveVoiceCallbacks(
                    onState: { state, _ in states.append(state) },
                    onToolCall: { call in toolCalls.append(call) },
                    onTranscript: { speaker, text, final in transcripts.append((speaker, text, final)) }
                ),
                postOffer: { _, _ in "" }
            ),
            socketFactory: factory,
            audioFactory: { fakeAudio }
        )
        defer { voice.stop() }

        // Connection 1 opens, completes setup, and records a resumption handle.
        voice.start()
        try await waitUntil { factory.connectCount == 1 }
        let first = try XCTUnwrap(factory.entry(at: 0))
        XCTAssertNotNil(first.socket)
        first.onOpen()
        first.onMessage(#"{"setupComplete":{}}"#)
        first.onMessage(#"{"sessionResumptionUpdate":{"resumable":true,"newHandle":"resume-h1"}}"#)
        try await waitUntil { states.contains(.listening) }

        // Unexpected disconnect triggers reconnect (connection 2) and releases socket 1.
        first.onClose(1006, "network dropped")
        try await waitUntil(timeout: 5) { factory.connectCount == 2 }
        XCTAssertNil(first.socket, "disconnected WebSocket handle must deallocate without a retain cycle")
        XCTAssertEqual(lock.withLock { resumeArgs }, [nil, "resume-h1"])

        let second = try XCTUnwrap(factory.entry(at: 1))
        XCTAssertNotNil(second.socket)
        second.onOpen()
        second.onMessage(#"{"setupComplete":{}}"#)
        try await waitUntil { second.sentMessages.count == 1 }

        // Late callbacks from socket 1 must be ignored and must not mutate socket 2.
        let sentBeforeStale = second.sentMessages.count
        first.onOpen()
        first.onMessage(#"{"serverContent":{"outputTranscription":{"text":"stale ghost"}}}"#)
        first.onMessage(#"{"toolCall":{"functionCalls":[{"id":"stale-c1","name":"ask_agent","args":{"request":"stale"}}]}}"#)
        first.onClose(1011, "stale crash")
        try await Task.sleep(nanoseconds: 120_000_000)

        XCTAssertEqual(second.sentMessages.count, sentBeforeStale)
        XCTAssertTrue(transcripts.isEmpty)
        XCTAssertTrue(toolCalls.isEmpty)
        XCTAssertEqual(factory.connectCount, 2)
        XCTAssertNotNil(second.socket)

        // Socket 2 remains healthy and processes fresh messages.
        second.onMessage(#"{"serverContent":{"outputTranscription":{"text":"live ok"},"turnComplete":true}}"#)
        try await waitUntil { transcripts.contains(where: { $0.0 == .assistant && $0.1 == "live ok" && $0.2 }) }

        // goAway reconnect creates connection 3 and releases socket 2.
        second.onMessage(#"{"goAway":{"timeLeft":"0s"}}"#)
        try await waitUntil(timeout: 5) { factory.connectCount == 3 }
        XCTAssertNil(second.socket, "goAway-replaced WebSocket handle must deallocate")

        let third = try XCTUnwrap(factory.entry(at: 2))
        XCTAssertNotNil(third.socket)

        // Stopping voice releases socket 3 cleanly.
        voice.stop()
        XCTAssertNil(third.socket, "stopping GeminiVoice must release the active WebSocket handle")
    }

    func testGeminiVoiceDroppedSocketCancelsPendingGoAwayReconnect() async throws {
        let factory = WeakTrackingWebSocketFactory()
        let fakeAudio = FakeAudioController()
        var states: [LiveVoiceState] = []

        let voice = GeminiVoice(
            options: LiveVoiceOptions(
                fetchToken: { _, _ in
                    LiveVoiceToken(provider: "gemini", token: "tok", model: "gemini-2.5-flash", expiresAt: nil, endpoint: nil)
                },
                callbacks: LiveVoiceCallbacks(
                    onState: { state, _ in states.append(state) },
                    onToolCall: { _ in },
                    onTranscript: { _, _, _ in }
                ),
                postOffer: { _, _ in "" }
            ),
            socketFactory: factory,
            audioFactory: { fakeAudio }
        )
        defer { voice.stop() }

        // Connection 1 opens and begins audio playback so goAway waits for playback to finish.
        voice.start()
        try await waitUntil { factory.connectCount == 1 }
        let first = try XCTUnwrap(factory.entry(at: 0))
        first.onOpen()
        first.onMessage(#"{"setupComplete":{}}"#)

        let pcmBase64 = Data([1, 0, 2, 0]).base64EncodedString()
        first.onMessage("{\"serverContent\":{\"modelTurn\":{\"parts\":[{\"inlineData\":{\"mimeType\":\"audio/pcm;rate=24000\",\"data\":\"\(pcmBase64)\"}}]},\"turnComplete\":true}}")
        XCTAssertTrue(fakeAudio.isPlaying)

        // goAway arrives with generous timeLeft while audio is playing -> waits for idle.
        first.onMessage(#"{"goAway":{"timeLeft":"30s"}}"#)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(factory.connectCount, 1)

        // Socket 1 drops before playback finishes -> reconnect establishes connection 2.
        first.onClose(1006, "dropped during goAway wait")
        try await waitUntil(timeout: 5) { factory.connectCount == 2 }
        XCTAssertNil(first.socket)

        let second = try XCTUnwrap(factory.entry(at: 1))
        second.onOpen()
        second.onMessage(#"{"setupComplete":{}}"#)
        try await waitUntil { second.sentMessages.count == 1 }

        // Audio playback now finishes; the stale goAway wait from socket 1 must NOT close socket 2.
        fakeAudio.finishPlayback()
        try await Task.sleep(nanoseconds: 400_000_000)

        XCTAssertEqual(factory.connectCount, 2, "stale goAway from dropped socket must not trigger a third connection")
        XCTAssertNotNil(second.socket, "healthy replacement socket must remain open after playback finishes")
        try await waitUntil { states.last == .listening }
    }

    // ---- Real WKWebView AegisLiveSurfaceHost test ----------------------------------------

    func testAegisLiveSurfaceHostRejectsBadDigestAndMountsRealUiProgramWithSetInput() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        let root = try XCTUnwrap(Bundle.main.resourceURL).appendingPathComponent("2.0.0", isDirectory: true)
        let example = root.appendingPathComponent("example", isDirectory: true)
        let programData = try Data(contentsOf: example.appendingPathComponent("budget.js"))
        let programSource = try XCTUnwrap(String(data: programData, encoding: .utf8))
        let expectedSha = sha256Hex(programData)
        let exampleArtifact = try XCTUnwrap(
            LiveJSON.parse(try Data(contentsOf: example.appendingPathComponent("budget-artifact.json")))?.objectValue
        )
        let exampleState = try XCTUnwrap(
            LiveJSON.parse(try Data(contentsOf: example.appendingPathComponent("budget-state.json")))?.objectValue
        )

        var events: [(String, LiveSurfaceEvent)] = []
        var statuses: [(String, String)] = []
        let host = AegisLiveSurfaceHost(
            onEvent: { jobId, event in events.append((jobId, event)) },
            onStatus: { jobId, status in statuses.append((jobId, status)) }
        )
        defer { host.clear() }

        // Bad digest must be rejected before mounting.
        let badArtifact = LiveArtifact(jobId: "bad", program: programSource, sha256: String(repeating: "0", count: 64), hostMeta: nil)
        XCTAssertThrowsError(try host.show(badArtifact))
        XCTAssertNil(host.controller)

        // A program checked on runtime files this app does not have is refused as well.
        let packaged = try AegisUiRuntimeDecoder.manifest(Data(contentsOf: root.appendingPathComponent("manifest.json")))
        for (version, sha) in [(packaged.runtimeVersion, String(repeating: "0", count: 64)), ("9.9.9", expectedSha)] {
            let pin = AegisRuntimeReference(id: packaged.runtimeId, version: version, manifestSha256: sha)
            XCTAssertThrowsError(try host.show(LiveArtifact(jobId: "other", program: programSource, sha256: expectedSha, hostMeta: nil, runtime: pin)))
            XCTAssertNil(host.controller)
        }

        // Valid digest mounts real WKWebView and reaches ready.
        let hostMeta: [String: LiveJSON] = [
            "inputs": exampleArtifact["inputs"] ?? .object([:]),
            "outputs": exampleArtifact["outputs"] ?? .object([:]),
            "actions": .object(["budget.apply": .string("confirm")]),
            "state": .object(exampleState),
        ]
        let artifact = LiveArtifact(jobId: "live-budget", program: programSource, sha256: expectedSha, hostMeta: hostMeta)
        // It arrives while another section is shown: it does not run until this one is back.
        host.resting = true
        try host.show(artifact)
        let controller = try XCTUnwrap(host.controller)

        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ScrollView { AegisSurface(controller: controller) })
        window.makeKeyAndVisible()
        defer {
            host.clear()
            window.isHidden = true
            previousKey?.makeKey()
        }
        try await Task.sleep(nanoseconds: 2_000_000_000)
        XCTAssertFalse(statuses.contains(where: { $0.0 == "live-budget" && $0.1 == "ready" }), "A hidden program ran")
        host.resting = false

        try await waitUntil(timeout: 25) {
            window.rootViewController?.view.layoutIfNeeded()
            return statuses.contains(where: { $0.0 == "live-budget" && $0.1 == "ready" })
        }
        XCTAssertEqual(controller.phase, .ready)
        XCTAssertEqual(host.jobId, "live-budget")

        // Fast-path `setInput` updates declared input and rejects undeclared inputs.
        XCTAssertFalse(host.setInput(name: "undeclared", value: .number(1)))
        XCTAssertTrue(host.setInput(name: "total", value: .number(12_000)))
        let webView = try XCTUnwrap(controller.webView)
        try await waitUntil(timeout: 8) {
            let text = try? await self.evaluate(webView, "return document.body.innerText") as? String
            return text?.contains("12,000") == true
        }
    }

    func testControllerRenewsExpiredSessionReSavesKnowledgeAndRetriesTurn() async throws {
        let lock = NSLock()
        var sessionCounter = 0
        var turnSessions: [String] = []
        var savedKnowledgeSessions: [String] = []

        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"p1","profiles":[{"id":"p1","name":"Lab","has_local":false,"starters":[]}]}"#)
            case "/api/aegis/live/session":
                let n: Int = lock.withLock {
                    sessionCounter += 1
                    return sessionCounter
                }
                return .init(status: 200, contentType: "application/json", body: "{\"session\":\"sess-\(n)\",\"profile\":\"p1\"}")
            case let p where p.hasPrefix("/api/aegis/live/session/knowledge"):
                if req.method == "POST" {
                    if let session = LiveJSON.parse(req.body)?.objectValue?.str("session") {
                        lock.withLock { savedKnowledgeSessions.append(session) }
                    }
                    return .init(status: 200, contentType: "application/json", body: "{}")
                }
                return .init(status: 200, contentType: "application/json", body: #"{"text":"custom notes"}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ": ping\n\n", keepOpen: true)
            case "/api/aegis/live/turn":
                let session = LiveJSON.parse(req.body)?.objectValue?.str("session") ?? ""
                lock.withLock { turnSessions.append(session) }
                if session == "sess-1" {
                    return .init(status: 404, contentType: "application/json", body: #"{"detail":"session expired"}"#)
                }
                return .init(status: 200, contentType: "application/json", body: #"{"job_id":"job-2"}"#)
            default:
                return .init(status: 200, contentType: "application/json", body: "{}")
            }
        }

        let controller = AegisLiveController(
            initialOrigin: server.origin,
            isChinese: { false },
            voiceFactories: [:],
            savedToken: { _ in "" },
            onTokenSaved: { _, _ in },
            savedThinking: { nil },
            onThinkingSaved: { _ in }
        )
        controllers.append(controller)
        controller.start()
        try await waitUntil { controller.ui.session == "sess-1" && controller.ui.knowledge == "custom notes" }

        controller.updateKnowledge("edited custom notes")
        controller.updateText("Show a budget")
        controller.sendTyped()
        try await waitUntil {
            controller.ui.session == "sess-2" &&
            lock.withLock { turnSessions } == ["sess-1", "sess-2"]
        }
        XCTAssertEqual(lock.withLock { savedKnowledgeSessions }, ["sess-2"])
        XCTAssertTrue(controller.ui.lines.contains(where: { $0.role == .note && $0.text.contains("expired") }))
    }

    func testAegisLiveScreenRendersConversationAndMountedProgram() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("AegisController needs iOS 18") }
        let root = try XCTUnwrap(Bundle.main.resourceURL).appendingPathComponent("2.0.0", isDirectory: true)
        let example = root.appendingPathComponent("example", isDirectory: true)
        let programData = try Data(contentsOf: example.appendingPathComponent("budget.js"))
        let programSource = try XCTUnwrap(String(data: programData, encoding: .utf8))
        let sha = sha256Hex(programData)
        let exampleArtifact = try XCTUnwrap(
            LiveJSON.parse(try Data(contentsOf: example.appendingPathComponent("budget-artifact.json")))?.objectValue
        )
        let exampleState = try XCTUnwrap(
            LiveJSON.parse(try Data(contentsOf: example.appendingPathComponent("budget-state.json")))?.objectValue
        )
        let artifactPayload = LiveJSON.object([
            "program": .string(programSource),
            "sha256": .string(sha),
            "host_meta": .object([
                "inputs": exampleArtifact["inputs"] ?? .object([:]),
                "outputs": exampleArtifact["outputs"] ?? .object([:]),
                "actions": .object(["budget.apply": .string("confirm")]),
                "state": .object(exampleState),
            ]),
        ]).jsonString()!

        let ssePayload = ": ping\n\n"
            + "data: {\"type\":\"transcript\",\"text\":\"Here is an interactive monthly budget planner you can adjust.\"}\n\n"
            + "data: {\"type\":\"ui\",\"job_id\":\"shot-1\",\"status\":\"ready\",\"inputs\":[{\"name\":\"total\",\"type\":\"number\",\"description\":\"Monthly total\",\"min\":1000,\"max\":50000}]}\n\n"

        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"lab","profiles":[{"id":"lab","name":"Finance Lab","description":"Ask for an interactive calculator or planner.","has_local":false,"starters":["Plan my monthly budget"]}]}"#)
            case "/api/aegis/live/session":
                return .init(status: 200, contentType: "application/json", body: #"{"session":"sess-shot","profile":"lab"}"#)
            case let p where p.hasPrefix("/api/aegis/live/session/knowledge"):
                return .init(status: 200, contentType: "application/json", body: #"{"text":""}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ssePayload, keepOpen: true)
            case let p where p.hasPrefix("/api/aegis/live/artifacts/shot-1"):
                return .init(status: 200, contentType: "application/json", body: artifactPayload)
            default:
                return .init(status: 200, contentType: "application/json", body: "{}")
            }
        }

        // The screen runs on the Playground service here (it starts on the phone by default).
        let savedLocal = UserDefaults.standard.object(forKey: AegisLiveController.localKey)
        UserDefaults.standard.set(false, forKey: AegisLiveController.localKey)
        defer { UserDefaults.standard.set(savedLocal, forKey: AegisLiveController.localKey) }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let previousKey = scene.windows.first(where: \.isKeyWindow)
        let window = UIWindow(windowScene: scene)
        let model = AegisLiveScreenModel(initialOrigin: server.origin)
        defer { model.dispose() }
        window.rootViewController = UIHostingController(rootView: AegisLiveScreen(model: model, settings: ChatSettingsStore(), isActive: true)
            .environmentObject(DemoNavigator()).demoLook())
        window.makeKeyAndVisible()
        defer {
            window.rootViewController = nil
            window.isHidden = true
            previousKey?.makeKey()
        }

        try await waitUntil(timeout: 25) {
            window.rootViewController?.view.layoutIfNeeded()
            return server.requests.contains(where: { $0.path.hasPrefix("/api/aegis/live/artifacts/shot-1") })
        }
        // Let the mounted WKWebView render its first frame cleanly.
        try await Task.sleep(nanoseconds: 2_000_000_000)
        window.rootViewController?.view.layoutIfNeeded()

        if let shotsPath = ProcessInfo.processInfo.environment["AEGIS_LIVE_SHOTS"] {
            let dir = URL(fileURLWithPath: shotsPath)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
            let image = renderer.image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            try image.pngData()?.write(to: dir.appendingPathComponent("aegis-live-portrait.png"))

            // Also capture the Settings sheet so PR reviews can verify the connection and provider options.
            let settingsWindow = UIWindow(windowScene: scene)
            settingsWindow.rootViewController = UIHostingController(rootView: DemoSettingsSheet(store: ChatSettingsStore(), aegis: model).demoLook())
            settingsWindow.makeKeyAndVisible()
            defer {
                settingsWindow.rootViewController = nil
                settingsWindow.isHidden = true
            }
            try await Task.sleep(nanoseconds: 1_200_000_000)
            settingsWindow.rootViewController?.view.layoutIfNeeded()
            let settingsRenderer = UIGraphicsImageRenderer(bounds: settingsWindow.bounds)
            let settingsImage = settingsRenderer.image { _ in
                settingsWindow.drawHierarchy(in: settingsWindow.bounds, afterScreenUpdates: true)
            }
            try settingsImage.pngData()?.write(to: dir.appendingPathComponent("aegis-live-settings.png"))
        }
    }

    func testChineseControllerPassesZhLanguageOnProfilesAndSessions() async throws {
        let lock = NSLock()
        var sessionCounter = 0
        var turnAttempts = 0
        let server = try makeServer { req in
            switch req.path {
            case let p where p.hasPrefix("/api/aegis/live/profiles"):
                return .init(status: 200, contentType: "application/json", body: #"{"default":"p1","profiles":[{"id":"p1","name":"长辈 · iPhone","has_local":true,"starters":["社区助老热线是多少？"]}]}"#)
            case "/api/aegis/live/session":
                let n: Int = lock.withLock {
                    sessionCounter += 1
                    return sessionCounter
                }
                return .init(status: 200, contentType: "application/json", body: "{\"session\":\"sess-\(n)\",\"profile\":\"p1\"}")
            case let p where p.hasPrefix("/api/aegis/live/session/knowledge"):
                return .init(status: 200, contentType: "application/json", body: #"{"text":"社区助老热线：6200-1234"}"#)
            case let p where p.hasPrefix("/api/aegis/live/events"):
                return .init(status: 200, contentType: "text/event-stream", body: ": ping\n\n", keepOpen: true)
            case "/api/aegis/live/turn":
                let attempt: Int = lock.withLock {
                    turnAttempts += 1
                    return turnAttempts
                }
                if attempt == 1 {
                    return .init(status: 404, contentType: "application/json", body: #"{"detail":"session expired"}"#)
                }
                return .init(status: 200, contentType: "application/json", body: #"{"job_id":"job-1"}"#)
            default:
                return .init(status: 200, contentType: "application/json", body: "{}")
            }
        }

        let controller = AegisLiveController(
            initialOrigin: server.origin,
            isChinese: { true },
            voiceFactories: [:],
            savedToken: { _ in "" },
            onTokenSaved: { _, _ in },
            savedThinking: { nil },
            onThinkingSaved: { _ in }
        )
        controllers.append(controller)
        controller.start()

        try await waitUntil { controller.ui.session == "sess-1" }
        controller.updateText("社区助老热线是多少？")
        controller.sendTyped()
        try await waitUntil { controller.ui.session == "sess-2" }

        let profilesReq = try XCTUnwrap(server.requests.first { $0.path.hasPrefix("/api/aegis/live/profiles") })
        XCTAssertEqual(profilesReq.path, "/api/aegis/live/profiles?lang=zh")

        let sessionReqs = server.requests.filter { $0.path == "/api/aegis/live/session" }
        XCTAssertEqual(sessionReqs.count, 2)
        for req in sessionReqs {
            XCTAssertEqual(LiveJSON.parse(req.body)?.objectValue?.str("language"), "zh")
        }
        // Untouched default knowledge must not be POSTed back on renew (which would mark it customized).
        let knowledgePosts = server.requests.filter { $0.path == "/api/aegis/live/session/knowledge" && $0.method == "POST" }
        XCTAssertTrue(knowledgePosts.isEmpty)
        try await waitUntil {
            server.requests.contains { $0.path == "/api/aegis/live/session/knowledge?session=sess-2" && $0.method == "GET" }
        }
    }

    // ---- Test utilities ------------------------------------------------------------------

    private func evaluate(_ webView: WKWebView, _ script: String) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            webView.__callAsyncJavaScript(script, arguments: [:], inFrame: nil, in: .page) { value, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: value) }
            }
        }
    }

    private func waitUntil(timeout: TimeInterval = 10, _ condition: () async -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if await condition() { return }
            try await Task.sleep(nanoseconds: 30_000_000)
        }
        XCTFail("timed out after \(timeout)s")
    }

    private func makeServer(handler: @escaping @Sendable (LoopbackHTTPServer.CapturedRequest) -> LoopbackHTTPServer.Response) throws -> LoopbackHTTPServer {
        let server = try LoopbackHTTPServer(handler: handler)
        servers.append(server)
        return server
    }
}

// ---- Test doubles ------------------------------------------------------------------------

@MainActor
private final class FakeProgramSurface: LiveProgramSurface {
    var jobId: String?
    var sceneScripts = false
    var appliedInputs: [String: LiveJSON] = [:]

    func show(_ artifact: LiveArtifact) throws {
        sceneScripts = artifact.sceneScripts
        jobId = artifact.jobId
    }

    func setInput(name: String, value: LiveJSON) -> Bool {
        appliedInputs[name] = value
        return true
    }

    func clear() {
        jobId = nil
        appliedInputs.removeAll()
    }
}

private final class FakeVoiceSession: LiveVoiceSession {
    let provider: LiveVoiceProvider = .gemini
    var options: LiveVoiceOptions?
    var spoken: [String] = []
    var toolResponses: [String: [String: LiveJSON]] = [:]
    var muted = false
    var stopped = false

    func start() {}
    func stop() { stopped = true }
    func respondTool(id: String, result: [String: LiveJSON]) { toolResponses[id] = result }
    func say(_ text: String) { spoken.append(text) }
    func setMuted(_ muted: Bool) { self.muted = muted }
    func levels() -> LiveVoiceLevels { .zero }

    @MainActor func emitState(_ state: LiveVoiceState, detail: String? = nil) {
        options?.callbacks.onState(state, detail)
    }

    @MainActor func emitToolCall(_ call: LiveToolCall) {
        options?.callbacks.onToolCall(call)
    }
}

private final class FakeWebSocket: LiveWebSocketHandle, @unchecked Sendable {
    private let onOpen: @Sendable () -> Void
    private let onMessage: @Sendable (String) -> Void
    private let onClose: @Sendable (Int, String) -> Void
    private let lock = NSLock()
    private var _sent: [String] = []

    var sentMessages: [String] { lock.withLock { _sent } }

    init(
        onOpen: @escaping @Sendable () -> Void,
        onMessage: @escaping @Sendable (String) -> Void,
        onClose: @escaping @Sendable (Int, String) -> Void
    ) {
        self.onOpen = onOpen
        self.onMessage = onMessage
        self.onClose = onClose
    }

    func send(text: String) { lock.withLock { _sent.append(text) } }
    func close(code: URLSessionWebSocketTask.CloseCode, reason: String?) {}
    func simulateOpen() { onOpen() }
    func simulateMessage(_ text: String) { onMessage(text) }
    func simulateClose(code: Int, reason: String) { onClose(code, reason) }
}

private final class FakeWebSocketFactory: LiveWebSocketFactory, @unchecked Sendable {
    private let lock = NSLock()
    private var _lastRequest: URLRequest?
    private var _lastSocket: FakeWebSocket?

    var lastRequest: URLRequest? { lock.withLock { _lastRequest } }
    var lastURL: URL? { lock.withLock { _lastRequest?.url } }
    var lastSocket: FakeWebSocket? { lock.withLock { _lastSocket } }

    func connect(
        request: URLRequest,
        onOpen: @escaping @Sendable () -> Void,
        onMessage: @escaping @Sendable (String) -> Void,
        onClose: @escaping @Sendable (Int, String) -> Void
    ) -> LiveWebSocketHandle {
        let ws = FakeWebSocket(onOpen: onOpen, onMessage: onMessage, onClose: onClose)
        lock.withLock {
            _lastRequest = request
            _lastSocket = ws
        }
        return ws
    }
}

/// WebSocket factory that never strongly retains created handles so tests can assert deallocation
/// after disconnect, `goAway` reconnect, and `stop()` while still invoking stale callbacks.
private final class WeakTrackingWebSocketFactory: LiveWebSocketFactory, @unchecked Sendable {
    final class Entry: @unchecked Sendable {
        weak var socket: FakeWebSocket?
        let onOpen: @Sendable () -> Void
        let onMessage: @Sendable (String) -> Void
        let onClose: @Sendable (Int, String) -> Void
        private let sentLog: @Sendable () -> [String]

        var sentMessages: [String] { sentLog() }

        init(
            socket: FakeWebSocket,
            onOpen: @escaping @Sendable () -> Void,
            onMessage: @escaping @Sendable (String) -> Void,
            onClose: @escaping @Sendable (Int, String) -> Void
        ) {
            self.socket = socket
            self.onOpen = onOpen
            self.onMessage = onMessage
            self.onClose = onClose
            self.sentLog = { [weak socket] in socket?.sentMessages ?? [] }
        }
    }

    private let lock = NSLock()
    private var entries: [Entry] = []

    var connectCount: Int { lock.withLock { entries.count } }

    func entry(at index: Int) -> Entry? {
        lock.withLock { index < entries.count ? entries[index] : nil }
    }

    func connect(
        request: URLRequest,
        onOpen: @escaping @Sendable () -> Void,
        onMessage: @escaping @Sendable (String) -> Void,
        onClose: @escaping @Sendable (Int, String) -> Void
    ) -> LiveWebSocketHandle {
        let ws = FakeWebSocket(onOpen: onOpen, onMessage: onMessage, onClose: onClose)
        let entry = Entry(socket: ws, onOpen: onOpen, onMessage: onMessage, onClose: onClose)
        lock.withLock { entries.append(entry) }
        return ws
    }
}

private final class FakeAudioController: LiveAudioController, @unchecked Sendable {
    private let lock = NSLock()
    private var _enqueued: [Data] = []
    private var _flushCount = 0
    private var _resetProgressCount = 0
    private var _stopCount = 0
    private var _simulatedPlayedMs = 0
    private var _isPlaying = false

    private var _onMicChunk: (@Sendable (Data) -> Void)?
    private var _onPlaybackIdle: (@Sendable () -> Void)?

    var micLevel: Float { 0 }
    var voiceLevel: Float { 0 }
    var isPlaying: Bool { lock.withLock { _isPlaying } }
    var enqueuedChunks: [Data] { lock.withLock { _enqueued } }
    var flushCount: Int { lock.withLock { _flushCount } }
    var resetProgressCount: Int { lock.withLock { _resetProgressCount } }
    var stopCount: Int { lock.withLock { _stopCount } }
    var simulatedPlayedMs: Int {
        get { lock.withLock { _simulatedPlayedMs } }
        set { lock.withLock { _simulatedPlayedMs = newValue } }
    }

    func start(
        onMicChunk: @escaping @Sendable (Data) -> Void,
        onPlaybackIdle: @escaping @Sendable () -> Void
    ) throws {
        lock.withLock {
            _onMicChunk = onMicChunk
            _onPlaybackIdle = onPlaybackIdle
        }
    }

    func emitMicChunk(_ pcm: Data) {
        let cb: (@Sendable (Data) -> Void)? = lock.withLock { _onMicChunk }
        cb?(pcm)
    }

    func finishPlayback() {
        let cb: (@Sendable () -> Void)? = lock.withLock {
            _isPlaying = false
            return _onPlaybackIdle
        }
        cb?()
    }

    func enqueuePlayback(_ pcm24k: Data) {
        lock.withLock {
            _enqueued.append(pcm24k)
            _isPlaying = true
        }
    }

    func resetPlaybackProgress() {
        lock.withLock {
            _resetProgressCount += 1
        }
    }

    @discardableResult
    func flushPlayback() -> Int {
        lock.withLock {
            _flushCount += 1
            _isPlaying = false
            return _simulatedPlayedMs
        }
    }

    func stop() {
        lock.withLock {
            _stopCount += 1
            _isPlaying = false
        }
    }
}

/// Minimal POSIX loopback HTTP/1.1 server for testing `LiveClient` and `AegisLiveController`
/// without external dependencies.
private final class LoopbackHTTPServer: @unchecked Sendable {
    struct CapturedRequest: Sendable {
        let method: String
        let path: String
        let headers: [String: String]
        let body: String
    }

    struct Response: Sendable {
        let status: Int
        let contentType: String
        let body: String
        var extraHeaders: [String: String] = [:]
        var keepOpen: Bool = false
    }

    private let fd: Int32
    let port: UInt16
    var origin: String { "http://127.0.0.1:\(port)" }

    private let lock = NSLock()
    private var _requests: [CapturedRequest] = []
    private var openClients: [Int32] = []
    private var closed = false

    var requests: [CapturedRequest] { lock.withLock { _requests } }

    init(handler: @escaping @Sendable (CapturedRequest) -> Response) throws {
        let sock = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard sock >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
        var yes: Int32 = 1
        setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
        let bindResult = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindResult == 0 else {
            Darwin.close(sock)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
        guard Darwin.listen(sock, 16) == 0 else {
            Darwin.close(sock)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }

        var bound = sockaddr_in()
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        withUnsafeMutablePointer(to: &bound) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                _ = getsockname(sock, $0, &len)
            }
        }
        self.fd = sock
        self.port = UInt16(bigEndian: bound.sin_port)

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            while let self, !self.isClosed() {
                var clientAddr = sockaddr_in()
                var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
                let client = withUnsafeMutablePointer(to: &clientAddr) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        Darwin.accept(sock, $0, &clientLen)
                    }
                }
                if client < 0 { break }
                DispatchQueue.global(qos: .userInitiated).async {
                    self.handleClient(client, handler: handler)
                }
            }
        }
    }

    func close() {
        let clients: [Int32] = lock.withLock {
            guard !closed else { return [] }
            closed = true
            let list = openClients
            openClients.removeAll()
            return list
        }
        Darwin.shutdown(fd, SHUT_RDWR)
        Darwin.close(fd)
        for c in clients {
            Darwin.shutdown(c, SHUT_RDWR)
            Darwin.close(c)
        }
    }

    private func isClosed() -> Bool { lock.withLock { closed } }

    private func handleClient(_ client: Int32, handler: @Sendable (CapturedRequest) -> Response) {
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        var headerEnd: Int?
        var contentLength = 0

        while true {
            let n = Darwin.recv(client, &chunk, chunk.count, 0)
            if n <= 0 { break }
            buffer.append(contentsOf: chunk[..<n])
            if headerEnd == nil, let range = buffer.range(of: Data("\r\n\r\n".utf8)) {
                headerEnd = range.upperBound
                let headerText = String(data: buffer[..<range.lowerBound], encoding: .utf8) ?? ""
                for line in headerText.components(separatedBy: "\r\n").dropFirst() {
                    let parts = line.split(separator: ":", maxSplits: 1)
                    if parts.count == 2 && parts[0].trimmingCharacters(in: .whitespaces).lowercased() == "content-length" {
                        contentLength = Int(parts[1].trimmingCharacters(in: .whitespaces)) ?? 0
                    }
                }
            }
            if let end = headerEnd, buffer.count >= end + contentLength { break }
        }

        guard let end = headerEnd else {
            Darwin.close(client)
            return
        }
        let headerText = String(data: buffer[..<(end - 4)], encoding: .utf8) ?? ""
        let lines = headerText.components(separatedBy: "\r\n")
        let requestLine = (lines.first ?? "").split(separator: " ")
        let method = requestLine.count > 0 ? String(requestLine[0]) : "GET"
        let path = requestLine.count > 1 ? String(requestLine[1]) : "/"
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            let parts = line.split(separator: ":", maxSplits: 1)
            if parts.count == 2 {
                headers[parts[0].trimmingCharacters(in: .whitespaces).lowercased()] = parts[1].trimmingCharacters(in: .whitespaces)
            }
        }
        let body = String(data: buffer[end..<min(buffer.count, end + contentLength)], encoding: .utf8) ?? ""
        let req = CapturedRequest(method: method, path: path, headers: headers, body: body)
        lock.withLock { _requests.append(req) }

        let resp = handler(req)
        let bodyData = Data(resp.body.utf8)
        var head = "HTTP/1.1 \(resp.status) OK\r\nContent-Type: \(resp.contentType)\r\n"
        for (k, v) in resp.extraHeaders {
            head += "\(k): \(v)\r\n"
        }
        if !resp.keepOpen {
            head += "Content-Length: \(bodyData.count)\r\nConnection: close\r\n"
        }
        head += "\r\n"
        var wire = Data(head.utf8)
        wire.append(bodyData)
        wire.withUnsafeBytes { raw in
            guard let ptr = raw.baseAddress else { return }
            _ = Darwin.send(client, ptr, wire.count, 0)
        }
        if resp.keepOpen {
            lock.withLock {
                if !closed { openClients.append(client) }
            }
        } else {
            Darwin.close(client)
        }
    }
}
