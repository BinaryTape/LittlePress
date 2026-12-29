import AVFoundation
import CryptoKit
import Foundation
import LittlePressAegisCheck
import LittlePressContracts
import Speech

/// Aegis Live with no Playground service: what the service does for a conversation, done on the
/// phone with the model set up in Chat settings.
///
/// - The front desk is that model with the realtime voice models' two tools, `ask_agent` and
///   `set_ui_value`; the iOS voice session (`DeepSeekVoice` with `.device`) reaches it through
///   `/reply`. With `.device` it hears through iOS speech recognition (`/hear`) and speaks with
///   iOS speech synthesis (`/speech`); with `.deepseek` through DeepSeek's speech recognition and
///   synthesis, called with the DeepSeek key saved in Chat settings.
/// - `ask_agent` builds a screen: the model is asked with the Aegis UI authoring guide and the
///   rules for a program in a conversation (`WebAegisScriptChecker.authoringGuide`,
///   `liveProgramRules`, the files the Playground sends), the program is checked on the phone
///   with its starting values, and a program that fails gets one repair with the checker's
///   problems. The events the controller receives are the service's: `ui` started, ready or
///   failed, `transcript` and `say`.
///
/// Limits: no knowledge base and no web search; a change to the screen is written as a whole new
/// version of the program, not as edits; one screen is built at a time.
@available(iOS 18.0, *)
final class LocalLiveBackend: LiveBackend, @unchecked Sendable {
    let origin = "local"
    let token = ""
    static let deskTools: LiveJSON = .array([
        tool("ask_agent",
             "Hand the user's request to the builder behind you: it makes or changes an interactive screen. Returns 'started' at once; the result comes back later as a note.",
             ["request": "What the user wants, as one complete sentence in the user's language"], required: ["request"]),
        tool("set_ui_value",
             "Change one adjustable value on the current screen directly (names and ranges are in the latest [UI] note). Takes effect at once.",
             ["name": "Name of the adjustable value", "value": "The new value as text, e.g. 45 or true"], required: ["name", "value"]),
    ])

    private let endpoint: @Sendable () -> ChatEndpoint?
    private let deepseekKey: @Sendable () -> String
    private let writer: LocalProgramWriter
    private let lock = NSLock()
    private var streams: [String: (id: UUID, continuation: AsyncThrowingStream<[String: LiveJSON], Error>.Continuation)] = [:]
    private var artifacts: [String: LiveArtifact] = [:]
    private var onScreen: LocalProgram?
    /// The screen being built and the session it is for; a new session cancels it.
    private var building: Building?
    private struct Building {
        let jobId: String
        var task: Task<Void, Never>?
    }
    private var current = ""
    private var desk: [LiveJSON] = []
    private var language = "en"
    private var sessions = 0

    init(
        checker: WebAegisScriptChecker,
        endpoint: @escaping @Sendable () -> ChatEndpoint? = { ChatEndpoint.saved() },
        deepseekKey: @escaping @Sendable () -> String = { DeepSeekSpeech.savedKey() }
    ) {
        self.endpoint = endpoint
        self.deepseekKey = deepseekKey
        self.writer = LocalProgramWriter(checker: checker)
    }

    private var chinese: Bool { lock.withLock { language == "zh" } }
    private func t(_ en: String, _ zh: String) -> String { chinese ? zh : en }

    // ---- The service's calls --------------------------------------------------------------

    func profiles(language: String?) async throws -> LiveProfiles {
        if let language { lock.withLock { self.language = language } }
        let profile = LiveProfile(
            id: "local",
            name: t("On this iPhone", "本机"),
            description: nil,
            starters: chinese
                ? ["画一个可以调摆长的单摆", "做一个番茄钟", "比较等额本息和等额本金"]
                : ["Show a pendulum I can change the length of", "Make a pomodoro timer", "Compare equal payments with equal principal"],
            hasLocal: false
        )
        return LiveProfiles(defaultProfile: "local", profiles: [profile])
    }

    func startSession(profile: String?, local: Bool, web: Bool, language: String?, thinking: String?) async throws -> LiveSession {
        guard endpoint() != nil else {
            throw LiveError(status: 0, message: t("Set up a model in Chat settings first.", "请先在「对话」的设置里配置模型。"), code: "no_model")
        }
        let (id, stale): (String, Task<Void, Never>?) = lock.withLock {
            if let language { self.language = language }
            sessions += 1
            desk = []
            onScreen = nil
            artifacts = [:]
            current = "local-\(sessions)"
            defer { building = nil }
            return (current, building?.task)
        }
        // A screen still being written for the last conversation is not this one's.
        stale?.cancel()
        return LiveSession(id: id, profile: "local")
    }

    func setThinking(session: String, thinking: String?) async throws {}
    func setSources(session: String, local: Bool, web: Bool) async throws {}
    func readKnowledge(session: String) async throws -> String { "" }
    func saveKnowledge(session: String, text: String) async throws {}
    func uiEvent(session: String, jobId: String, kind: String, name: String, data: LiveJSON?) async throws {}

    func voiceToken(session: String, provider: LiveVoiceProvider, resume: String?) async throws -> LiveVoiceToken {
        if provider == .deepseek, deepseekKey().isEmpty {
            throw LiveError(status: 0, message: t(
                "DeepSeek voice needs a DeepSeek key: add one in Chat settings (provider DeepSeek).",
                "DeepSeek 语音需要 DeepSeek 的 key：在「对话」设置里选 DeepSeek 并填入 key。"
            ), code: "no_voice_key")
        }
        return LiveVoiceToken(provider: provider.wire, token: session, model: endpoint()?.model ?? "", endpoint: "local")
    }

    func webSocketRequest(token voiceToken: LiveVoiceToken) throws -> URLRequest {
        throw LiveError(status: 0, message: "this voice model needs the Playground service")
    }

    func postOffer(token voiceToken: LiveVoiceToken, offerSdp: String) async throws -> String {
        throw LiveError(status: 0, message: "this voice model needs the Playground service")
    }

    func artifact(session: String, jobId: String) async throws -> LiveArtifact {
        guard let artifact = lock.withLock({ artifacts[jobId] }) else {
            throw LiveError(status: 0, message: "no such screen")
        }
        return artifact
    }

    func events(session: String, onOpen: @escaping @Sendable () -> Void) -> AsyncThrowingStream<[String: LiveJSON], Error> {
        AsyncThrowingStream { continuation in
            let id = UUID()
            lock.withLock { streams[session] = (id, continuation) }
            continuation.onTermination = { [weak self] _ in
                // A stream reopened for the same session has taken this one's place: keep it.
                guard let self else { return }
                self.lock.withLock { if self.streams[session]?.id == id { self.streams.removeValue(forKey: session) } }
            }
            onOpen()
        }
    }

    func turn(session: String, callId: String, request: String, transcript: String?, sceneScripts: Bool = false) async throws -> String {
        let jobId = "local-" + UUID().uuidString.prefix(8).lowercased()
        let reserved: Bool = lock.withLock {
            guard building == nil else { return false }
            building = Building(jobId: jobId)
            return true
        }
        guard reserved else {
            throw LiveError(status: 0, message: t("Still building the last screen; ask again once it is shown.", "上一个界面还在做，等它出来再说。"))
        }
        let words = transcript ?? ""
        let task = Task<Void, Never> { [weak self] in
            await self?.build(session: session, jobId: jobId, request: request, words: words, sceneScripts: sceneScripts)
        }
        // A new session in between has dropped the reservation: this screen is not wanted.
        let kept: Bool = lock.withLock {
            guard building?.jobId == jobId else { return false }
            building?.task = task
            return true
        }
        if !kept { task.cancel() }
        return jobId
    }

    private func emit(_ session: String, _ event: [String: LiveJSON]) {
        let stream = lock.withLock { streams[session]?.continuation }
        stream?.yield(event)
    }

    private func build(session: String, jobId: String, request: String, words: String, sceneScripts: Bool) async {
        defer { lock.withLock { if building?.jobId == jobId { building = nil } } }
        emit(session, ["type": .string("ui"), "job_id": .string(jobId), "status": .string("started"), "request": .string(request)])
        let reply = chinese ? "Chinese" : "English"
        do {
            guard let endpoint = endpoint() else {
                throw LiveError(status: 0, message: t("no model is set up in Chat settings", "「对话」的设置里还没有配置模型"))
            }
            let (base, language) = lock.withLock { (onScreen, self.language) }
            let program = try await writer.write(request: request, words: words, language: language, base: base, endpoint: endpoint, sceneScripts: sceneScripts)
            let sha = SHA256.hash(data: Data(program.compiled.utf8)).map { String(format: "%02x", $0) }.joined()
            let kept: Bool = lock.withLock {
                guard current == session, !Task.isCancelled else { return false }
                artifacts[jobId] = LiveArtifact(jobId: jobId, program: program.compiled, sha256: sha, hostMeta: program.hostMeta, runtime: program.runtime, sceneScripts: program.sceneScripts)
                onScreen = program
                return true
            }
            guard kept else { return }
            emit(session, [
                "type": .string("ui"), "job_id": .string(jobId), "status": .string("ready"),
                "title": .string(program.title), "usage": .array(program.usage.map(LiveJSON.string)), "inputs": .array(program.inputs),
            ])
            let usage = program.usage.joined(separator: " ")
            emit(session, ["type": .string("transcript"), "role": .string("agent"), "text": .string([program.title, usage].filter { !$0.isEmpty }.joined(separator: "\n"))])
            let adjustable = program.inputs.compactMap { $0.objectValue?.str("name") }.joined(separator: ", ")
            let note = "[UI] \"\(program.title)\" is on screen. How to use it: \(usage) Adjustable: \(adjustable.isEmpty ? "none" : adjustable)"
            emit(session, ["type": .string("say"), "text": .string("\(note) (Reply in \(reply).)"), "job_id": .string(jobId)])
        } catch {
            guard lock.withLock({ current == session }), !Task.isCancelled else { return }
            let reason = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            emit(session, ["type": .string("ui"), "job_id": .string(jobId), "status": .string("failed"), "reason": .string(reason)])
            emit(session, ["type": .string("transcript"), "role": .string("agent"), "text": .string(t("This screen could not be made: \(reason)", "这个界面没做出来：\(reason)"))])
            emit(session, ["type": .string("say"), "text": .string("[Agent] The screen could not be built: \(reason). Tell the user briefly. (Reply in \(reply).)")])
        }
    }

    // ---- The front desk (DeepSeekVoice's /hear, /reply and /speech) ---------------------------

    private static let maxToolRounds = 4
    private static let maxToolCalls = 8
    private static let maxDeskMessages = 40

    private func deskReply(user: String?, notice: String?, results: [LiveJSON]?) async throws -> LiveJSON {
        let text = (user ?? notice ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let nothing: LiveJSON = .object(["say": .string(""), "calls": .array([])])
        if results == nil && text.isEmpty { return nothing }
        guard let endpoint = endpoint() else {
            throw LiveError(status: 403, message: t("Set up a model in Chat settings first.", "请先在「对话」的设置里配置模型。"))
        }
        var history = lock.withLock { desk }
        var before = history
        if let results {
            var open = Self.openCalls(history)
            for result in results {
                guard let object = result.objectValue, let id = object.str("id"), open.contains(id) else { continue }
                let output = (object["output"] ?? .object([:])).jsonString() ?? "{}"
                history.append(.object(["role": .string("tool"), "tool_call_id": .string(id), "content": .string(String(output.prefix(2000)))]))
                open.removeAll { $0 == id }
            }
            if !open.isEmpty || history.count == before.count {
                lock.withLock { desk = history }
                return nothing
            }
            before = history
        } else {
            for id in Self.openCalls(history) {
                history.append(.object(["role": .string("tool"), "tool_call_id": .string(id), "content": .string(#"{"status":"cancelled"}"#)]))
            }
            history.append(.object(["role": .string("user"), "content": .string(String(text.prefix(2000)))]))
        }
        Self.trim(&history)
        let tools = notice == nil && Self.toolRounds(history) < Self.maxToolRounds
        let system: LiveJSON = .object(["role": .string("system"), "content": .string(deskInstructions)])
        let message: [String: LiveJSON]
        do {
            message = try await LocalChat.complete(endpoint, messages: [system] + history, tools: tools ? Self.deskTools : nil)
        } catch {
            lock.withLock { desk = before }
            throw error
        }
        let calls = tools ? Array(Self.calls(of: message).prefix(Self.maxToolCalls)) : []
        let say = Self.speakable(message.str("content") ?? "")
        var kept: [String: LiveJSON] = ["role": .string("assistant"), "content": .string(say)]
        if !calls.isEmpty {
            kept["tool_calls"] = .array(calls.map { call in
                .object([
                    "id": call["id"] ?? .null, "type": .string("function"),
                    "function": .object(["name": call["name"] ?? .null, "arguments": .string((call["args"] ?? .object([:])).jsonString() ?? "{}")]),
                ])
            })
        }
        history.append(.object(kept))
        lock.withLock { desk = history }
        return .object(["say": .string(say), "calls": .array(calls.map(LiveJSON.object))])
    }

    private var deskInstructions: String {
        """
        You are the voice of an assistant on the user's phone. You listen and talk; a builder behind you makes interactive screens, shown next to you.

        Language: mirror the user. If the user speaks Chinese, answer in Chinese and write ask_agent's `request` in Chinese; if English, in English. If they switch, switch with them.

        Rules:
        - Show, do not just tell: for every real question or request (how something works, why, facts, numbers, steps, comparisons, plans, and anything to show, make, practise or play), call ask_agent right away with one complete sentence of what the user wants, including details from earlier in the conversation, in the user's language. When a screen is on display and the user wants it changed, say in the request that it is a change to that screen. Right after the call, say one very short line such as "Sure, one moment". Do not explain the answer yourself before the builder's note arrives, and never make up the result.
        - When the user wants to change a value on the screen that a "[UI]" note listed as adjustable (for example "make the angle 45 degrees"), call set_ui_value instead of ask_agent.
        - When the user asks for words only, or for small talk, greetings, thanks and confirmations: just answer, no tool.
        - Notes that start with "[UI]" or "[Agent]" come from the builder: tell the user in one or two natural sentences what is on the screen and how to use it. Do not read the note word for word.
        - Keep it short and spoken: at most two sentences, no lists, no markdown.
        """
    }

    /// The calls of the last assistant message that no tool message has answered yet.
    private static func openCalls(_ history: [LiveJSON]) -> [String] {
        var open: [String] = []
        for message in history {
            guard let object = message.objectValue else { continue }
            if object.str("role") == "assistant", let calls = object.arr("tool_calls") {
                open = calls.compactMap { $0.objectValue?.str("id") }
            } else if object.str("role") == "tool", let id = object.str("tool_call_id") {
                open.removeAll { $0 == id }
            }
        }
        return open
    }

    /// Rounds of tool calls since the user last spoke.
    private static func toolRounds(_ history: [LiveJSON]) -> Int {
        var rounds = 0
        for message in history.reversed() {
            guard let object = message.objectValue else { continue }
            if object.str("role") == "user" { break }
            if object.str("role") == "assistant", object.arr("tool_calls")?.isEmpty == false { rounds += 1 }
        }
        return rounds
    }

    /// Drops the oldest turns past `maxDeskMessages`, starting again at a user message.
    private static func trim(_ history: inout [LiveJSON]) {
        guard history.count > maxDeskMessages else { return }
        history.removeFirst(history.count - maxDeskMessages)
        while let first = history.first, first.objectValue?.str("role") != "user" { history.removeFirst() }
    }

    private static func calls(of message: [String: LiveJSON]) -> [[String: LiveJSON]] {
        (message.arr("tool_calls") ?? []).compactMap { item in
            guard let call = item.objectValue, let id = call.str("id"),
                  let function = call.obj("function"), let name = function.str("name") else { return nil }
            let args = function.str("arguments").flatMap(LiveJSON.parse)?.objectValue ?? [:]
            return ["id": .string(id), "name": .string(name), "args": .object(args)]
        }
    }

    /// What one spoken answer may be: cut at its last full sentence within 800 characters.
    static func speakable(_ text: String, limit: Int = 800) -> String {
        let plain = text.replacingOccurrences(of: "**", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard plain.count > limit else { return plain }
        let head = String(plain.prefix(limit))
        guard let end = head.lastIndex(where: { "。！？；.!?;\n".contains($0) }) else { return head }
        return String(head[...end])
    }

    private static func tool(_ name: String, _ description: String, _ properties: [String: String], required: [String]) -> LiveJSON {
        .object([
            "type": .string("function"),
            "function": .object([
                "name": .string(name),
                "description": .string(description),
                "parameters": .object([
                    "type": .string("object"),
                    "properties": .object(properties.mapValues { .object(["type": .string("string"), "description": .string($0)]) }),
                    "required": .array(required.map(LiveJSON.string)),
                ]),
            ]),
        ])
    }
}

@available(iOS 18.0, *)
extension LocalLiveBackend {
    func deskPost(token: LiveVoiceToken, path: String, body: Data, contentType: String) async throws -> Data {
        switch path {
        case "/hear":
            let text = token.provider == LiveVoiceProvider.deepseek.wire
                ? try await DeepSeekSpeech.transcribe(wav: body, key: deepseekKey())
                : try await LocalSpeech.transcribe(wav: body, chinese: chinese)
            return try LiveJSON.object(["text": .string(text)]).jsonData()
        case "/reply":
            let request = LiveJSON.parse(body)?.objectValue ?? [:]
            let answer = try await deskReply(user: request.str("user"), notice: request.str("notice"), results: request.arr("results"))
            return try answer.jsonData()
        default:
            throw LiveError(status: 0, message: "no \(path) on this iPhone")
        }
    }

    func deskStream(token: LiveVoiceToken, path: String, body: Data, contentType: String, onChunk: (Data) -> Void) async throws {
        guard path == "/speech", let text = LiveJSON.parse(body)?.objectValue?.str("text") else {
            throw LiveError(status: 0, message: "no \(path) on this iPhone")
        }
        if token.provider == LiveVoiceProvider.deepseek.wire {
            try await DeepSeekSpeech.speak(Self.speakable(text), key: deepseekKey(), onChunk: onChunk)
        } else {
            try await LocalSpeech.speak(text, chinese: chinese, onChunk: onChunk)
        }
    }
}

// ---- Writing a program ----------------------------------------------------------------------

/// A program written and checked on the phone, as the service's generator hands it over.
struct LocalProgram: Sendable {
    let title: String
    let usage: [String]
    /// What the `ui` ready event lists: `{name, type, value, description, min, max, step, options}`.
    let inputs: [LiveJSON]
    let compiled: String
    let hostMeta: [String: LiveJSON]
    let spec: LiveJSON
    let source: String
    /// The runtime files it was checked on.
    let runtime: AegisRuntimeReference?
    /// It draws a scene with three.js.
    let sceneScripts: Bool
}

struct LocalBuildError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@available(iOS 18.0, *)
struct LocalProgramWriter: Sendable {
    let checker: WebAegisScriptChecker
    static let maxInputs = 6

    func write(request: String, words: String, language: String, base: LocalProgram?, endpoint: ChatEndpoint,
               sceneScripts: Bool = false) async throws -> LocalProgram {
        // A changed screen keeps the kind of 3D it has: each guide says nothing of the other kind.
        let scenes = base.flatMap { $0.sceneScripts || $0.source.contains("Scene3D") ? $0.sceneScripts : nil } ?? sceneScripts
        guard let guide = scenes ? WebAegisScriptChecker.sceneAuthoringGuide : WebAegisScriptChecker.authoringGuide,
              let rules = WebAegisScriptChecker.liveProgramRules else {
            throw LocalBuildError(message: "the authoring guide is missing from the app")
        }
        let system = guide + "\n\n" + rules.trimmingCharacters(in: .newlines)
        var prompt = request
        if let base {
            prompt = """
            \(request)

            The program on screen now is below. If the request is about it (a change, a fix, something to add), write its new version: keep everything the request does not mention as it is, including the title and the names and meaning of the inputs. Otherwise write a new program.
            ```json
            \(base.spec.jsonString() ?? "{}")
            ```
            ```jsx
            \(base.source)
            ```
            """
        }
        prompt += "\n\nThe person's language: \(language == "zh" ? "Chinese" : "English")."
        let own = words.trimmingCharacters(in: .whitespacesAndNewlines)
        if !own.isEmpty && own != request { prompt += " Their own words: \"\(own)\"" }
        if scenes, base == nil, let rule = WebAegisScriptChecker.liveSceneRule {
            prompt += "\n\n" + rule.trimmingCharacters(in: .newlines)
        }
        prompt += "\n\nAnswer with both blocks. The ```json block must list in `inputs` the values a person may want to change by voice (at least one), named with English ASCII identifiers such as length_m, and the program must read them with useHostState() under those names."

        var draft = try Self.parse(try await LocalChat.text(endpoint, system: system, prompt: prompt))
        var inputs = Self.cleanInputs(draft.spec)
        var check = await checker.checkProgram(draft.source, state: Self.state(inputs), sceneScripts: scenes)
        if check.status == "invalid" {
            let problems = check.problems.isEmpty ? [check.code] : check.problems
            let repair = """
            \(prompt)

            Your last program did not pass the check:
            \(problems.map { "- \($0)" }.joined(separator: "\n"))

            Your last answer:
            ```json
            \(draft.spec.jsonString() ?? "{}")
            ```
            ```jsx
            \(draft.source)
            ```

            Fix it and answer again with both blocks.
            """
            draft = try Self.parse(try await LocalChat.text(endpoint, system: system, prompt: repair))
            inputs = Self.cleanInputs(draft.spec)
            check = await checker.checkProgram(draft.source, state: Self.state(inputs), sceneScripts: scenes)
        }
        guard check.status == "ok", let compiled = check.compiled else {
            let detail = check.problems.first ?? (check.code.isEmpty ? check.status : check.code)
            throw LocalBuildError(message: "the program did not pass the check: \(detail)")
        }
        let spec = draft.spec.objectValue ?? [:]
        let title = String((spec.str("title") ?? "").prefix(60))
        let usage: [String]
        if let line = spec.str("usage") {
            usage = [String(line.prefix(120))]
        } else {
            usage = (spec.arr("usage") ?? []).compactMap(\.stringValue).prefix(3).map { String($0.prefix(120)) }
        }
        return LocalProgram(
            title: title.isEmpty ? "Screen" : title,
            usage: usage,
            inputs: inputs.map(LiveJSON.object),
            compiled: compiled,
            hostMeta: Self.hostMeta(inputs),
            spec: draft.spec,
            source: draft.source,
            runtime: check.runtime.map { AegisRuntimeReference(id: $0.id, version: $0.version, manifestSha256: $0.manifestSHA256) },
            sceneScripts: check.sceneScripts
        )
    }

    /// The description and the program in a model answer, as the service's `parse_answer` reads them.
    static func parse(_ text: String) throws -> (spec: LiveJSON, source: String) {
        var spec: LiveJSON?
        var programs: [String] = []
        let fence = #/```[ \t]*([A-Za-z0-9_+-]*)[^\n]*\n(.*?)(?:\n```|$)/#.dotMatchesNewlines()
        for match in text.matches(of: fence) {
            let language = match.1.lowercased()
            let body = match.2.trimmingCharacters(in: .whitespacesAndNewlines)
            if spec == nil, ["json", "json5", "jsonc"].contains(language) || body.hasPrefix("{"),
               let parsed = LiveJSON.parse(body), let object = parsed.objectValue,
               object["inputs"] != nil || object["title"] != nil {
                spec = parsed
                continue
            }
            if ["", "jsx", "tsx", "js", "javascript", "react"].contains(language), !body.isEmpty { programs.append(body) }
        }
        guard let source = programs.max(by: { $0.count < $1.count }) else {
            throw LocalBuildError(message: "the model wrote no program")
        }
        return (spec ?? .object([:]), source)
    }

    /// The declared inputs, typed and bounded, as the service's `clean_inputs` keeps them.
    static func cleanInputs(_ spec: LiveJSON) -> [[String: LiveJSON]] {
        guard let raw = spec.objectValue?.obj("inputs") else { return [] }
        var cleaned: [[String: LiveJSON]] = []
        for name in raw.keys.sorted() {
            guard cleaned.count < maxInputs, name.wholeMatch(of: #/[A-Za-z][A-Za-z0-9_]{0,39}/#) != nil,
                  let port = raw[name]?.objectValue, let kind = port.str("type"), let value = port["value"] else { continue }
            switch (kind, value) {
            case ("number", .number), ("string", .string), ("boolean", .bool): break
            default: continue
            }
            var item: [String: LiveJSON] = [
                "name": .string(name), "type": .string(kind), "value": value,
                "description": .string(String((port.str("description") ?? "").prefix(80))),
            ]
            if kind == "number" {
                for key in ["min", "max", "step"] { if case .number = port[key] { item[key] = port[key] } }
            }
            if kind == "string", let options = port.arr("options")?.compactMap(\.stringValue), !options.isEmpty {
                item["type"] = .string("enum")
                item["options"] = .array(options.prefix(12).map(LiveJSON.string))
            }
            cleaned.append(item)
        }
        return cleaned
    }

    static func state(_ inputs: [[String: LiveJSON]]) -> [String: Any] {
        var values: [String: Any] = [:]
        for item in inputs { if let name = item["name"]?.stringValue { values[name] = item["value"]?.anyValue } }
        return ["revision": 0, "inputs": values]
    }

    /// The program's declared ports and starting state (enum travels as string), as `host_meta`.
    static func hostMeta(_ inputs: [[String: LiveJSON]]) -> [String: LiveJSON] {
        var ports: [String: LiveJSON] = [:]
        var values: [String: LiveJSON] = [:]
        for item in inputs {
            guard let name = item["name"]?.stringValue, let kind = item["type"]?.stringValue else { continue }
            ports[name] = .object(["type": .string(kind == "enum" ? "string" : kind), "nullable": .bool(false)])
            values[name] = item["value"] ?? .null
        }
        return [
            "inputs": .object(ports), "outputs": .object([:]), "actions": .object([:]),
            "state": .object(["revision": .number(0), "inputs": .object(values)]),
        ]
    }
}

// ---- The model ----------------------------------------------------------------------------

@available(iOS 18.0, *)
enum LocalChat {
    /// As the service's `MAX_TOKENS`. Without one a model stops at its default, which a three.js board can pass (DeepSeek: 8,192).
    static let maxTokens = 32000

    /// The whole streamed answer to one system and user message.
    static func text(_ endpoint: ChatEndpoint, system: String, prompt: String) async throws -> String {
        func write(_ maxTokens: Int?) async throws -> String {
            var text = ""
            for try await delta in ChatCompletionsClient.stream(endpoint, messages: [
                ["role": "system", "content": system], ["role": "user", "content": prompt],
            ], maxTokens: maxTokens, whole: true) { text += delta }
            return text
        }
        do { return try await write(maxTokens) } catch let error as ChatCompletionsError
            where error.status == 400 && error.message.range(of: "max_(completion_)?tokens", options: .regularExpression) != nil {
            // A model whose own limit is lower refuses this one; it then writes with its own.
            return try await write(nil)
        }
    }

    /// `choices[0].message` of one call with tools, not streamed.
    static func complete(_ endpoint: ChatEndpoint, messages: [LiveJSON], tools: LiveJSON?) async throws -> [String: LiveJSON] {
        var request = URLRequest(url: endpoint.baseURL.appendingPathComponent("chat/completions"))
        request.httpMethod = "POST"
        request.timeoutInterval = 75
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !endpoint.apiKey.isEmpty { request.setValue("Bearer \(endpoint.apiKey)", forHTTPHeaderField: "Authorization") }
        var body: [String: LiveJSON] = ["model": .string(endpoint.model), "messages": .array(messages), "stream": .bool(false)]
        if let tools { body["tools"] = tools }
        request.httpBody = try LiveJSON.object(body).jsonData()
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let answer = LiveJSON.parse(data)?.objectValue
        guard (200..<300).contains(status) else {
            let message = answer?.obj("error")?.str("message") ?? String(decoding: data.prefix(300), as: UTF8.self)
            // A refused key ends the call (DeepSeekVoice ends it on 403 and 429).
            throw LiveError(status: status == 401 ? 403 : status, message: "\(endpoint.model): \(message)")
        }
        guard let message = answer?.arr("choices")?.first?.objectValue?.obj("message") else {
            throw LiveError(status: 0, message: "\(endpoint.model) sent no message")
        }
        return message
    }
}

// ---- DeepSeek speech ------------------------------------------------------------------------

/// DeepSeek's speech recognition and synthesis, as the service's `deepseek_voice.py` calls them,
/// with the DeepSeek key saved in Chat settings.
enum DeepSeekSpeech {
    static let baseURL = "https://api.deepseek.com/v1"
    static let voice = "stella"

    static func savedKey() -> String {
        ChatSettings.readSecret(.modelKey, origin: baseURL)
    }

    /// What was said in one WAV utterance; empty when nothing was.
    static func transcribe(wav: Data, key: String) async throws -> String {
        let boundary = "lp-\(UUID().uuidString)"
        var body = Data()
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n".utf8))
        body.append(wav)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var request = request("tools/asr", key: key, timeout: 30)
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        let (data, response) = try await URLSession.shared.data(for: request)
        try check(response, data, what: "speech recognition")
        return (LiveJSON.parse(data)?.objectValue?.str("text") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// `text` read aloud: 24 kHz 16-bit mono PCM, handed over as it arrives.
    static func speak(_ text: String, key: String, onChunk: (Data) -> Void) async throws {
        var request = request("tools/tts", key: key, timeout: 60)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try LiveJSON.object([
            "text": .string(text), "voice_id": .string(voice), "format": .string("pcm"), "filter_markdown": .bool(true),
        ]).jsonData()
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else {
            var data = Data()
            for try await byte in bytes.prefix(300) { data.append(byte) }
            try check(response, data, what: "speech synthesis")
            return
        }
        var chunk = Data()
        chunk.reserveCapacity(4800)
        for try await byte in bytes {
            chunk.append(byte)
            if chunk.count >= 4800 {
                onChunk(chunk)
                chunk.removeAll(keepingCapacity: true)
            }
        }
        if !chunk.isEmpty { onChunk(chunk) }
    }

    private static func request(_ path: String, key: String, timeout: TimeInterval) -> URLRequest {
        var request = URLRequest(url: URL(string: "\(baseURL)/\(path)")!)
        request.httpMethod = "POST"
        request.timeoutInterval = timeout
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        return request
    }

    /// A refused key or an exhausted balance ends the call (DeepSeekVoice ends it on 403 and 429).
    private static func check(_ response: URLResponse, _ data: Data, what: String) throws {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard !(200..<300).contains(status) else { return }
        let detail = LiveJSON.parse(data)?.objectValue?.obj("error")?.str("message") ?? "HTTP \(status)"
        let ends = status == 401 || status == 402 || status == 403 || status == 429
        throw LiveError(status: ends ? 403 : status, message: "DeepSeek \(what): \(detail)")
    }
}

// ---- Speech on the phone --------------------------------------------------------------------

/// The iPhone's own voice in front of the Playground service's front desk: `/hear` and `/speech`
/// run on the phone, `/reply` goes to the service.
struct PhoneSpeechDesk: LiveDeskTransport {
    let inner: LiveDeskTransport
    let chinese: Bool

    func deskPost(token: LiveVoiceToken, path: String, body: Data, contentType: String) async throws -> Data {
        guard path == "/hear" else {
            return try await inner.deskPost(token: token, path: path, body: body, contentType: contentType)
        }
        let text = try await LocalSpeech.transcribe(wav: body, chinese: chinese)
        return try LiveJSON.object(["text": .string(text)]).jsonData()
    }

    func deskStream(token: LiveVoiceToken, path: String, body: Data, contentType: String, onChunk: (Data) -> Void) async throws {
        guard path == "/speech", let text = LiveJSON.parse(body)?.objectValue?.str("text") else {
            return try await inner.deskStream(token: token, path: path, body: body, contentType: contentType, onChunk: onChunk)
        }
        try await LocalSpeech.speak(text, chinese: chinese, onChunk: onChunk)
    }
}


enum LocalSpeech {
    /// The words in one utterance (16 kHz mono WAV), recognized on the device when it can.
    static func transcribe(wav: Data, chinese: Bool) async throws -> String {
        let status = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard status == .authorized else {
            throw LiveError(status: 403, message: chinese ? "请在“设置”里允许语音识别。" : "Allow speech recognition in Settings.")
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: chinese ? "zh-CN" : "en-US")), recognizer.isAvailable else {
            throw LiveError(status: 403, message: chinese ? "语音识别暂时不可用。" : "Speech recognition is not available right now.")
        }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("utterance-\(UUID().uuidString).wav")
        try wav.write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let request = SFSpeechURLRecognitionRequest(url: file)
        request.shouldReportPartialResults = false
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        let once = ResumeOnce<String>()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                once.set(continuation)
                once.task = recognizer.recognitionTask(with: request) { result, error in
                    if let result, result.isFinal {
                        once.resume(.success(result.bestTranscription.formattedString))
                    } else if let error {
                        // Nothing was said (kAFAssistantErrorDomain 1110): an empty utterance.
                        let silent = (error as NSError).code == 1110
                        once.resume(silent ? .success("") : .failure(LiveError(status: 0, message: error.localizedDescription)))
                    }
                }
            }
        } onCancel: {
            once.resume(.failure(CancellationError()))
        }
    }

    /// `text` read by iOS speech synthesis, handed over as 24 kHz mono PCM16 while it is made.
    static func speak(_ text: String, chinese: Bool, onChunk: (Data) -> Void) async throws {
        let synthesizer = AVSpeechSynthesizer()
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: chinese ? "zh-CN" : "en-US")
        let (chunks, continuation) = AsyncStream<Data>.makeStream()
        let resampler = Resampler()
        let finisher = SpeechFinisher { continuation.finish() }
        synthesizer.delegate = finisher
        synthesizer.write(utterance) { buffer in
            guard let pcm = buffer as? AVAudioPCMBuffer else { return }
            if pcm.frameLength == 0 {
                continuation.finish()
            } else if let data = resampler.convert(pcm) {
                continuation.yield(data)
            }
        }
        await withTaskCancellationHandler {
            for await chunk in chunks {
                if Task.isCancelled { break }
                onChunk(chunk)
            }
        } onCancel: {
            continuation.finish()
        }
        synthesizer.stopSpeaking(at: .immediate)
        withExtendedLifetime((synthesizer, finisher)) {}
        try Task.checkCancellation()
    }
}

/// Resumes a continuation once, whichever of the recognizer's callbacks or a cancel comes first.
private final class ResumeOnce<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Error>?
    private var early: Result<T, Error>?
    var task: SFSpeechRecognitionTask?

    func set(_ continuation: CheckedContinuation<T, Error>) {
        let done: Result<T, Error>? = lock.withLock {
            if let early { return early }
            self.continuation = continuation
            return nil
        }
        if let done { continuation.resume(with: done) }
    }

    func resume(_ result: Result<T, Error>) {
        let waiting: CheckedContinuation<T, Error>? = lock.withLock {
            guard early == nil else { return nil }
            early = result
            defer { continuation = nil }
            return continuation
        }
        waiting?.resume(with: result)
        if case .failure = result { task?.cancel() }
    }
}

/// Ends the stream of synthesized audio when the synthesizer is done, in case its last buffer
/// does not come empty.
private final class SpeechFinisher: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
    private let finish: @Sendable () -> Void
    init(_ finish: @escaping @Sendable () -> Void) { self.finish = finish }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { finish() }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { finish() }
}

/// Converts the synthesizer's buffers (often 22.05 kHz float) to 24 kHz mono PCM16.
private final class Resampler: @unchecked Sendable {
    private let lock = NSLock()
    private var converter: AVAudioConverter?
    private let output = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!

    func convert(_ input: AVAudioPCMBuffer) -> Data? {
        lock.withLock {
            if converter?.inputFormat != input.format {
                converter = AVAudioConverter(from: input.format, to: output)
            }
            guard let converter else { return nil }
            let capacity = AVAudioFrameCount(Double(input.frameLength) * output.sampleRate / input.format.sampleRate) + 64
            guard let out = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity) else { return nil }
            var given = false
            var error: NSError?
            converter.convert(to: out, error: &error) { _, status in
                if given {
                    status.pointee = .noDataNow
                    return nil
                }
                given = true
                status.pointee = .haveData
                return input
            }
            guard error == nil, out.frameLength > 0, let samples = out.int16ChannelData?[0] else { return nil }
            return Data(bytes: samples, count: Int(out.frameLength) * 2)
        }
    }
}
