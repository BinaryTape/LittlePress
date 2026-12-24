import Foundation
import os
import SwiftUI
import UIKit
import XCTest
@testable import LittlePressDemo

/// On-device Aegis: the front desk and the program writer against a stubbed model endpoint, and
/// the real on-device checker.
@MainActor
final class LocalLiveBackendTests: XCTestCase {
    private let endpoint = ChatEndpoint(baseURL: "https://model.test/v1", model: "stub-chat", apiKey: "k")!

    override func setUp() {
        super.setUp()
        URLProtocol.registerClass(StubModel.self)
        StubModel.reset()
    }

    override func tearDown() {
        URLProtocol.unregisterClass(StubModel.self)
        super.tearDown()
    }

    func testAnAnswerIsReadIntoItsDescriptionAndProgram() throws {
        let answer = """
        Here it is.
        ```json
        {"title": "单摆", "usage": ["拖动滑块改摆长"], "inputs": {"length_m": {"type": "number", "value": 1, "min": 0.2, "max": 3, "description": "摆长"}, "bad name": {"type": "number", "value": 1}, "mode": {"type": "string", "value": "slow", "options": ["slow", "fast"]}}}
        ```
        ```jsx
        function App() { return <p>hi</p>; }
        ```
        """
        let (spec, source) = try LocalProgramWriter.parse(answer)
        XCTAssertEqual(source, "function App() { return <p>hi</p>; }")
        let inputs = LocalProgramWriter.cleanInputs(spec)
        XCTAssertEqual(inputs.compactMap { $0["name"]?.stringValue }, ["length_m", "mode"])
        XCTAssertEqual(inputs[0]["max"], .number(3))
        XCTAssertEqual(inputs[1]["type"], .string("enum"))
        let meta = LocalProgramWriter.hostMeta(inputs)
        XCTAssertEqual(meta["inputs"]?.objectValue?["mode"]?.objectValue?["type"], .string("string"))
        XCTAssertEqual(meta["state"]?.objectValue?["inputs"]?.objectValue?["length_m"], .number(1))
        XCTAssertThrowsError(try LocalProgramWriter.parse("no code here"))
    }

    func testTheDeskHandsOutACallAndAnswersItsResult() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint })
        let token = LiveVoiceToken(provider: "device", token: "local-1", model: "stub-chat", endpoint: "local")
        StubModel.replies = [
            #"{"choices":[{"message":{"role":"assistant","content":"好的，稍等。","tool_calls":[{"id":"c1","type":"function","function":{"name":"ask_agent","arguments":"{\"request\":\"画一个单摆\"}"}}]}}]}"#,
            #"{"choices":[{"message":{"role":"assistant","content":"在做了。"}}]}"#,
        ]
        let first = try await backend.deskPost(token: token, path: "/reply", body: Data(#"{"user":"画个单摆"}"#.utf8), contentType: "application/json")
        let answer = try XCTUnwrap(LiveJSON.parse(first)?.objectValue)
        XCTAssertEqual(answer.str("say"), "好的，稍等。")
        let call = try XCTUnwrap(answer.arr("calls")?.first?.objectValue)
        XCTAssertEqual(call.str("name"), "ask_agent")
        XCTAssertEqual(call.obj("args")?.str("request"), "画一个单摆")
        // The model was offered both tools.
        XCTAssertEqual(StubModel.bodies[0].arr("tools")?.count, 2)

        let second = try await backend.deskPost(token: token, path: "/reply", body: Data(#"{"results":[{"id":"c1","output":{"status":"started"}}]}"#.utf8), contentType: "application/json")
        XCTAssertEqual(LiveJSON.parse(second)?.objectValue?.str("say"), "在做了。")
        // The tool's answer follows the call in the history sent back.
        let messages = try XCTUnwrap(StubModel.bodies[1].arr("messages"))
        XCTAssertEqual(messages.last?.objectValue?.str("role"), "tool")
        XCTAssertEqual(messages.last?.objectValue?.str("tool_call_id"), "c1")
    }

    func testATurnBuildsACheckedScreenAndAnnouncesIt() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint })
        let program = """
        ```json
        {"title": "Angle", "usage": ["Ask for another angle."], "inputs": {"angle_deg": {"type": "number", "value": 30, "min": 0, "max": 90, "description": "angle"}}}
        ```
        ```jsx
        function App() {
          const { angle_deg } = useHostState();
          return <h2>Angle: {angle_deg}°</h2>;
        }
        ```
        """
        StubModel.streamed = [program]
        _ = try await backend.profiles(language: "en")
        let session = try await backend.startSession(profile: "local", local: false, web: false, language: "en", thinking: nil)
        var events: [[String: LiveJSON]] = []
        let stream = backend.events(session: session.id, onOpen: {})
        let jobId = try await backend.turn(session: session.id, callId: "c1", request: "Show an angle", transcript: nil)
        for try await event in stream {
            events.append(event)
            if event.str("type") == "say" { break }
        }
        XCTAssertEqual(events.map { "\($0.str("type") ?? "")/\($0.str("status") ?? "")" }, ["ui/started", "ui/ready", "transcript/", "say/"])
        XCTAssertEqual(events[1].str("title"), "Angle")
        XCTAssertEqual(events[1].arr("inputs")?.first?.objectValue?.str("name"), "angle_deg")
        XCTAssertTrue(events[3].str("text")?.hasPrefix("[UI] \"Angle\" is on screen.") ?? false)
        let artifact = try await backend.artifact(session: session.id, jobId: jobId)
        XCTAssertFalse(artifact.program.isEmpty)
        XCTAssertEqual(artifact.hostMeta?["state"]?.objectValue?["inputs"]?.objectValue?["angle_deg"], .number(30))
        // The guide and the conversation rules were the system prompt.
        let system = StubModel.bodies.first?.arr("messages")?.first?.objectValue?.str("content") ?? ""
        XCTAssertTrue(system.contains("## In this conversation"))
    }

    /// With three.js allowed the model gets the other guide, the checker lets the scene through, and the
    /// screen names the runtime it needs. A change to that screen stays one, whatever the switch says then.
    func testAThreeJsScreenIsAskedForCheckedAndStaysOne() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint })
        let program = """
        ```json
        {"title": "Pump", "inputs": {"speed": {"type": "number", "value": 40}}}
        ```
        ```jsx
        function scene({ values }) {
          const stage = createStage({ mood: 'studio' });
          const pump = part(stage, shape.box(1, 1, 1), 'metal');
          stage.tick(delta => { pump.rotation.y += delta * values.speed * 0.01; });
          stage.frame(pump); stage.start();
        }
        function App() {
          const { speed } = useHostState();
          return <Column><ThreeScene draw={scene} values={{ speed }} label="A pump" /><p>{speed} Hz</p></Column>;
        }
        ```
        """
        StubModel.streamed = [program, program, program, program]
        let session = try await backend.startSession(profile: "local", local: false, web: false, language: "en", thinking: nil)
        func build(_ call: String, sceneScripts: Bool) async throws -> (status: String, job: String) {
            let stream = backend.events(session: session.id, onOpen: {})
            let job = try await backend.turn(session: session.id, callId: call, request: "Show a pump", transcript: nil, sceneScripts: sceneScripts)
            var status = ""
            for try await event in stream {
                if event.str("type") == "ui" { status = event.str("status") ?? "" }
                if event.str("type") == "say" { break }
            }
            // The builder is free again a moment after its last event.
            try await Task.sleep(nanoseconds: 50_000_000)
            return (status, job)
        }
        func system(_ index: Int) -> String { StubModel.bodies[index].arr("messages")?.first?.objectValue?.str("content") ?? "" }

        // Not allowed: the checker refuses the scene, twice.
        let refused = try await build("c1", sceneScripts: false)
        XCTAssertEqual(refused.status, "failed")
        XCTAssertFalse(system(0).contains("createStage"))

        let allowed = try await build("c2", sceneScripts: true)
        XCTAssertEqual(allowed.status, "ready")
        XCTAssertTrue(system(2).contains("createStage"))
        XCTAssertTrue(system(2).contains("## In this conversation"))
        // The shared rule about when 3D is wanted (`live-scene-rule.md`) goes with the request.
        func prompt(_ index: Int) -> String { StubModel.bodies[index].arr("messages")?.last?.objectValue?.str("content") ?? "" }
        XCTAssertFalse(prompt(0).contains("The person wants 3D drawn with three.js."))
        XCTAssertTrue(prompt(2).contains("The person wants 3D drawn with three.js."))
        let artifact = try await backend.artifact(session: session.id, jobId: allowed.job)
        XCTAssertTrue(artifact.sceneScripts)
        XCTAssertEqual(artifact.runtime?.version, "2.3.0")
        XCTAssertEqual(artifact.runtime?.manifestSha256.count, 64)

        let changed = try await build("c3", sceneScripts: false)
        XCTAssertEqual(changed.status, "ready")
        let next = try await backend.artifact(session: session.id, jobId: changed.job)
        XCTAssertTrue(next.sceneScripts)
        // What the phone checked is what the app mounts.
        let host = AegisLiveSurfaceHost(onEvent: { _, _ in }, onStatus: { _, _ in })
        defer { host.clear() }
        XCTAssertNoThrow(try host.show(next))
    }

    func testAProgramThatFailsTheCheckIsRepairedOnce() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint })
        StubModel.streamed = [
            "```json\n{\"title\": \"Net\", \"inputs\": {}}\n```\n```jsx\nfunction App() { fetch('https://example.com'); return <p>x</p>; }\n```",
            "```json\n{\"title\": \"Net\", \"inputs\": {}}\n```\n```jsx\nfunction App() { return <p>fixed</p>; }\n```",
        ]
        let session = try await backend.startSession(profile: "local", local: false, web: false, language: "en", thinking: nil)
        let stream = backend.events(session: session.id, onOpen: {})
        _ = try await backend.turn(session: session.id, callId: "c1", request: "Show something", transcript: nil)
        var statuses: [String] = []
        for try await event in stream where event.str("type") == "ui" {
            statuses.append(event.str("status") ?? "")
            if statuses.last != "started" { break }
        }
        XCTAssertEqual(statuses, ["started", "ready"])
        XCTAssertEqual(StubModel.bodies.count, 2)
        let repair = StubModel.bodies[1].arr("messages")?.last?.objectValue?.str("content") ?? ""
        XCTAssertTrue(repair.contains("did not pass the check"))
    }

    func testAProgramMayBeAsLongAsTheServiceLetsIt() async throws {
        StubModel.streamed = ["whole", "whole"]
        let text = try await LocalChat.text(endpoint, system: "s", prompt: "p")
        XCTAssertEqual(text, "whole")
        XCTAssertEqual(StubModel.bodies.last?["max_tokens"], .number(32000))
        // A model whose own limit is lower writes with its own.
        StubModel.refusesLimit = true
        let again = try await LocalChat.text(endpoint, system: "s", prompt: "p")
        XCTAssertEqual(again, "whole")
        XCTAssertEqual(StubModel.bodies.count, 3)
        XCTAssertNil(StubModel.bodies.last?["max_tokens"])
    }

    func testAnAnswerThatWasCutOffIsNotTakenForAProgram() async throws {
        StubModel.streamed = ["half"]
        StubModel.finish = "length"
        do {
            _ = try await LocalChat.text(endpoint, system: "s", prompt: "p")
            XCTFail("a cut-off answer was returned")
        } catch {
            XCTAssertTrue(error.localizedDescription.contains("cut off"), error.localizedDescription)
        }
        XCTAssertEqual(StubModel.bodies.count, 1)
    }

    func testANewConversationDoesNotWaitForOrInheritTheLastOnesScreen() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint })
        let program = "```json\n{\"title\": \"Old\", \"inputs\": {}}\n```\n```jsx\nfunction App() { return <p>old</p>; }\n```"
        StubModel.delay = 0.5
        StubModel.streamed = [program, program.replacingOccurrences(of: "Old", with: "New")]
        let first = try await backend.startSession(profile: "local", local: false, web: false, language: "en", thinking: nil)
        _ = try await backend.turn(session: first.id, callId: "c1", request: "Show the old one", transcript: nil)
        let second = try await backend.startSession(profile: "local", local: false, web: false, language: "en", thinking: nil)
        let stream = backend.events(session: second.id, onOpen: {})
        // Not refused as "still building": the last conversation's screen was dropped.
        _ = try await backend.turn(session: second.id, callId: "c2", request: "Show something", transcript: nil)
        for try await event in stream where event.str("type") == "ui" && event.str("status") != "started" {
            XCTAssertEqual(event.str("status"), "ready")
            break
        }
        // The two builds may reach the model in either order.
        let prompts = StubModel.bodies.compactMap { $0.arr("messages")?.last?.objectValue?.str("content") }
        let prompt = try XCTUnwrap(prompts.first { $0.hasPrefix("Show something") })
        XCTAssertFalse(prompt.contains("The program on screen now"))
    }

    func testAStreamReopenedForTheSameSessionKeepsGettingEvents() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint })
        StubModel.streamed = ["```json\n{\"title\": \"T\", \"inputs\": {}}\n```\n```jsx\nfunction App() { return <p>t</p>; }\n```"]
        let session = try await backend.startSession(profile: "local", local: false, web: false, language: "en", thinking: nil)
        let old = backend.events(session: session.id, onOpen: {})
        let reader = Task { for try await _ in old {} }
        let reopened = backend.events(session: session.id, onOpen: {})
        // The old stream ends after the new one took its place.
        reader.cancel()
        _ = await reader.result
        _ = try await backend.turn(session: session.id, callId: "c1", request: "Show it", transcript: nil)
        var types: [String] = []
        for try await event in reopened {
            types.append(event.str("type") ?? "")
            if types.last == "say" { break }
        }
        XCTAssertEqual(types, ["ui", "ui", "transcript", "say"])
    }

    func testDeepSeekVoiceOnThePhoneHearsWithTheSavedDeepSeekKey() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint }, deepseekKey: { "ds-key" })
        let token = try await backend.voiceToken(session: "local-1", provider: .deepseek, resume: nil)
        XCTAssertEqual(token.provider, "deepseek")
        let heard = try await backend.deskPost(token: token, path: "/hear", body: wavFromPcm(Data(count: 3200), rate: 16_000), contentType: "audio/wav")
        XCTAssertEqual(LiveJSON.parse(heard)?.objectValue?.str("text"), "你好")
        let sent = try XCTUnwrap(StubModel.requests.last)
        XCTAssertEqual(sent.url?.absoluteString, "https://api.deepseek.com/v1/tools/asr")
        XCTAssertEqual(sent.value(forHTTPHeaderField: "Authorization"), "Bearer ds-key")
        XCTAssertTrue(sent.value(forHTTPHeaderField: "Content-Type")?.hasPrefix("multipart/form-data; boundary=") ?? false)
    }

    func testDeepSeekVoiceWithoutAKeySaysWhereToAddOne() async throws {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { [endpoint] in endpoint }, deepseekKey: { "" })
        do {
            _ = try await backend.voiceToken(session: "local-1", provider: .deepseek, resume: nil)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual((error as? LiveError)?.code, "no_voice_key")
        }
        // The iPhone's own voice needs no key.
        _ = try await backend.voiceToken(session: "local-1", provider: .device, resume: nil)
    }

    func testOneVoiceChoiceServesBothPlacesAndFallsBackWhereItCannotRun() {
        let saved = SavedValues()
        saved.voice = "openai"
        func controller(local: Bool) -> AegisLiveController {
            AegisLiveController(
                initialOrigin: "http://127.0.0.1:8200",
                isChinese: { false },
                voiceFactories: [
                    .device: { DeepSeekVoice(options: $0, provider: .device) },
                    .deepseek: { DeepSeekVoice(options: $0) },
                    .openai: { DeepSeekVoice(options: $0) },
                    .gemini: { DeepSeekVoice(options: $0) },
                ],
                savedToken: { _ in "" },
                onTokenSaved: { _, _ in },
                savedThinking: { nil },
                onThinkingSaved: { _ in },
                savedProvider: { saved.voice },
                onProviderSaved: { saved.voice = $0 },
                localFactory: { LocalLiveBackend(checker: ChatModel.checker, endpoint: { nil }) },
                savedLocal: { local }
            )
        }
        // OpenAI Realtime needs the service: on the phone the iPhone's voice stands in, and the
        // choice is kept for when the service is used again.
        let phone = controller(local: true)
        XCTAssertEqual(phone.ui.availableProviders, [.device, .deepseek])
        XCTAssertEqual(phone.ui.provider, .device)
        XCTAssertEqual(saved.voice, "openai")
        phone.selectProvider(.gemini)
        XCTAssertEqual(phone.ui.provider, .device)
        phone.selectProvider(.deepseek)
        XCTAssertEqual(saved.voice, "deepseek")
        // The same choice on the service, where every voice runs, the iPhone's too.
        let service = controller(local: false)
        XCTAssertEqual(service.ui.availableProviders, [.device, .deepseek, .openai, .gemini])
        XCTAssertEqual(service.ui.provider, .deepseek)
    }

    func testTheIPhoneVoiceWithTheServiceSendsOnlyTheReplyThere() async throws {
        let service = RecordingDesk()
        let desk = PhoneSpeechDesk(inner: service, chinese: false)
        let token = LiveVoiceToken(provider: "deepseek", token: "ticket", model: "stella", endpoint: "/aegis-live/deepseek")
        let reply = try await desk.deskPost(token: token, path: "/reply", body: Data(#"{"user":"hi"}"#.utf8), contentType: "application/json")
        XCTAssertEqual(String(decoding: reply, as: UTF8.self), "answer")
        XCTAssertEqual(service.paths, ["/reply"])
    }

    /// With `AEGIS_LIVE_SHOTS` set, saves the Aegis screen and its settings on the phone and on the service.
    func testLocalScreenAndSettingsShots() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("The demo's screens need iOS 18") }
        guard let shots = ProcessInfo.processInfo.environment["AEGIS_LIVE_SHOTS"] else { throw XCTSkip("AEGIS_LIVE_SHOTS not set") }
        let saved = UserDefaults.standard.object(forKey: AegisLiveController.localKey)
        defer { UserDefaults.standard.set(saved, forKey: AegisLiveController.localKey) }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        try FileManager.default.createDirectory(atPath: shots, withIntermediateDirectories: true)
        for (name, settings, local) in [("aegis-local", false, true), ("aegis-local-settings", true, true), ("aegis-service-settings", true, false)] {
            UserDefaults.standard.set(local, forKey: AegisLiveController.localKey)
            let window = UIWindow(windowScene: scene)
            let model = AegisLiveScreenModel()
            window.rootViewController = settings
                ? UIHostingController(rootView: DemoSettingsSheet(store: ChatSettingsStore(), aegis: model).demoLook())
                : UIHostingController(rootView: AegisLiveScreen(model: model, settings: ChatSettingsStore(), isActive: true)
                    .environmentObject(DemoNavigator()).demoLook())
            window.makeKeyAndVisible()
            try await Task.sleep(nanoseconds: 2_000_000_000)
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            try image.pngData()?.write(to: URL(fileURLWithPath: shots).appendingPathComponent("\(name).png"))
            window.rootViewController = nil
            window.isHidden = true
        }
    }

    func testWithoutAModelTheSessionSaysWhereToSetOneUp() async {
        let backend = LocalLiveBackend(checker: ChatModel.checker, endpoint: { nil })
        do {
            _ = try await backend.startSession(profile: nil, local: false, web: false, language: "zh", thinking: nil)
            XCTFail("expected an error")
        } catch {
            XCTAssertEqual((error as? LiveError)?.code, "no_model")
        }
    }
}

private final class SavedValues {
    var voice: String?
}

/// The service's desk, answering every request with "answer" and noting its path.
private final class RecordingDesk: LiveDeskTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [String] = []
    var paths: [String] { lock.withLock { seen } }

    func deskPost(token: LiveVoiceToken, path: String, body: Data, contentType: String) async throws -> Data {
        lock.withLock { seen.append(path) }
        return Data("answer".utf8)
    }

    func deskStream(token: LiveVoiceToken, path: String, body: Data, contentType: String, onChunk: (Data) -> Void) async throws {
        lock.withLock { seen.append(path) }
    }
}

/// Answers DeepSeek's `/tools/asr` with "你好" and `POST /chat/completions`: streamed requests from `streamed`, the others from `replies`.
private final class StubModel: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var replies: [String] = []
    nonisolated(unsafe) static var streamed: [String] = []
    nonisolated(unsafe) static var bodies: [[String: LiveJSON]] = []
    nonisolated(unsafe) static var requests: [URLRequest] = []
    /// Seconds each answer waits, as a slow model would.
    nonisolated(unsafe) static var delay: TimeInterval = 0
    /// Answers a request that has `max_tokens` with HTTP 400, as a model with a lower limit does.
    nonisolated(unsafe) static var refusesLimit = false
    /// Why a streamed answer ended.
    nonisolated(unsafe) static var finish = "stop"
    private static let lock = NSLock()

    static func reset() {
        lock.withLock {
            replies = []
            streamed = []
            bodies = []
            requests = []
            delay = 0
            refusesLimit = false
            finish = "stop"
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { ["model.test", "api.deepseek.com"].contains(request.url?.host) }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let body = Self.body(of: request)
        let json = LiveJSON.parse(body)?.objectValue ?? [:]
        let stream = json["stream"] == .bool(true)
        let asr = request.url?.path.hasSuffix("/tools/asr") == true
        let refused = stream && json["max_tokens"] != nil && Self.lock.withLock { Self.refusesLimit }
        let answer: String = Self.lock.withLock {
            Self.requests.append(request)
            if asr { return #"{"text": " 你好 "}"# }
            Self.bodies.append(json)
            if refused { return #"{"error":{"message":"max_tokens is too large"}}"# }
            if stream {
                let text = Self.streamed.isEmpty ? "" : Self.streamed.removeFirst()
                let delta = LiveJSON.object(["choices": .array([.object(["delta": .object(["content": .string(text)])])])]).jsonString() ?? "{}"
                return "data: \(delta)\n\ndata: {\"choices\":[{\"delta\":{},\"finish_reason\":\"\(Self.finish)\"}]}\n\ndata: [DONE]\n\n"
            }
            return Self.replies.isEmpty ? #"{"choices":[{"message":{"content":""}}]}"# : Self.replies.removeFirst()
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: refused ? 400 : 200, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": stream ? "text/event-stream" : "application/json"])!
        let answerNow = { [self] in
            guard !stopped.withLock({ $0 }) else { return }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(answer.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        let wait = Self.lock.withLock { Self.delay }
        if wait > 0 { DispatchQueue.global().asyncAfter(deadline: .now() + wait, execute: answerNow) } else { answerNow() }
    }

    private let stopped = OSAllocatedUnfairLock(initialState: false)
    override func stopLoading() { stopped.withLock { $0 = true } }

    private static func body(of request: URLRequest) -> Data {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }
}
