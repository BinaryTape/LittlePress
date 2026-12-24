import Foundation

enum LiveChatRole: Equatable, Sendable {
    case user
    case assistant
    case agent
    case note
    case error
}

struct LiveChatLine: Identifiable, Equatable, Sendable {
    let id: Int64
    let role: LiveChatRole
    var text: String
    var open: Bool = false
}

struct LiveBanner: Equatable, Sendable {
    let text: String
    let bad: Bool
}

struct LiveSources: Equatable, Sendable {
    var local: Bool = false
    var web: Bool = true
}

struct LiveUiInput: Equatable, Sendable {
    let name: String
    let type: String
    let description: String?
    let min: Double?
    let max: Double?
    let step: Double?
    let options: [LiveJSON]
    var value: LiveJSON?
}

struct AegisLiveUiState: Equatable {
    /// Runs on the phone with the model of Chat settings, not on the Playground service.
    var local: Bool = false
    var origin: String = LiveClient.localDevOrigin
    var token: String = ""
    var tokenRejected: Bool = false
    var tokenError: String? = nil
    var originError: String? = nil
    var profiles: [LiveProfile] = []
    var profileId: String? = nil
    var session: String = ""
    var problem: String? = nil
    var lines: [LiveChatLine] = []
    var text: String = ""
    var waiting: Int = 0
    var banner: LiveBanner? = nil
    var handedOff: Bool = false
    var hasProgram: Bool = false
    /// The turns (how many times the person had spoken) in which the program on screen was opened or
    /// changed, oldest first. The last one is where it stands in the conversation.
    var programTurns: [Int] = []
    var sources: LiveSources = LiveSources()
    /// How much the model thinks before writing a screen: `none`, `low`, `high`, or nil for the endpoint's own setting.
    var thinking: String?
    /// Screens asked for from now on may draw their 3D with three.js.
    var sceneScripts = false
    var knowledge: String = ""
    var knowledgeNote: String = ""
    var renewing: Bool = false
    var provider: LiveVoiceProvider = .openai
    var availableProviders: [LiveVoiceProvider] = [.openai, .gemini]
    var voiceState: LiveVoiceState = .idle
    var voiceDetail: String = ""
    var muted: Bool = false

    /// The program was opened or changed in the turn the conversation is in.
    mutating func programChanged() {
        let turn = lines.count { $0.role == .user }
        hasProgram = true
        programTurns.removeAll { $0 == turn }
        programTurns.append(turn)
    }

    var activeProfile: LiveProfile? {
        profiles.first { $0.id == profileId }
    }

    var voiceLive: Bool {
        voiceState == .connecting || voiceState == .listening || voiceState == .speaking
    }
}

enum LiveMounted: Equatable, Sendable {
    case mounted
    case failed
    case replaced
}

/// One-shot async waiter used for SSE stream-open, session-renewal coalescing, and mount gating.
@MainActor
private final class AsyncLatch<Value: Sendable> {
    private var result: Result<Value, Error>?
    private var waiters: [CheckedContinuation<Value, Error>] = []

    var isCompleted: Bool { result != nil }

    init(completed value: Value? = nil) {
        if let value { self.result = .success(value) }
    }

    func complete(_ value: Value) {
        guard result == nil else { return }
        result = .success(value)
        let pending = waiters
        waiters.removeAll()
        for waiter in pending { waiter.resume(returning: value) }
    }

    func fail(_ error: Error) {
        guard result == nil else { return }
        result = .failure(error)
        let pending = waiters
        waiters.removeAll()
        for waiter in pending { waiter.resume(throwing: error) }
    }

    func wait() async throws -> Value {
        if let result {
            return try result.get()
        }
        return try await withCheckedThrowingContinuation { continuation in
            waiters.append(continuation)
        }
    }
}

/// State holder and orchestrator for the iOS Aegis Live screen, mirroring Web `AegisLive.tsx`
/// and Android `AegisLiveController.kt`:
/// - conversation lifecycle, per-origin studio token isolation, SSE reconnection + 404 renewal;
/// - ordered program mount gate (`mounted` / `failed` / `replaced`), throttled `/ui-event`;
/// - voice tool calls (`ask_agent` / `set_ui_value`) and 2-minute silence watchdog.
@MainActor @available(iOS 18.0, *)
final class AegisLiveController: ObservableObject {
    private static let reopenAfterMs: [UInt64] = [1_000, 2_000, 5_000, 10_000]
    private static let silenceLimitSec: TimeInterval = 120
    private static let mountLimitNs: UInt64 = 20_000_000_000
    private static let uiEventQuietNs: UInt64 = 400_000_000
    private static let notShownVoiceNotice =
        "[UI] The interface could not be shown on this device. Tell the user briefly; they can ask again."

    @Published private(set) var ui: AegisLiveUiState

    private let isChinese: () -> Bool
    private let voiceFactories: [LiveVoiceProvider: (LiveVoiceOptions) -> LiveVoiceSession]
    private let clientFactory: (String, String) -> LiveClient
    private let savedToken: (String) -> String
    private let onTokenSaved: (String, String) -> Void

    private var client: LiveBackend
    private let localFactory: @MainActor () -> LiveBackend
    private let onLocalSaved: (Bool) -> Void
    private weak var surface: LiveProgramSurface?

    private var conversation: Int64 = 0
    /// The last conversation in which this app asked for three.js. A service cannot bring it in by itself.
    private var scenesAskedIn: Int64 = -1
    private var nextLineId: Int64 = 1
    private var currentSession = ""
    private var currentInputs: [LiveUiInput] = []
    private var voice: LiveVoiceSession?
    private var voiceGeneration: UInt64 = 0
    private var voiceState: LiveVoiceState = .idle
    private var lastUserTranscript = ""
    private var heardAt: Date = .distantPast
    private var chosenLocal = false
    private var chosenWeb = false
    private var knowledgeTouched = false

    private var drawn: [String: AsyncLatch<LiveMounted>] = [:]
    private var orderJobs: [String] = []
    private var shownIndex = -1

    private var streamTask: Task<Void, Never>?
    private var streamSession = ""
    private var streamOpenLatch = AsyncLatch<Void>()
    private var streamIsOpen = false
    private var streamLost = false
    private var lastEventAt: Date = .distantPast
    private var silenceTask: Task<Void, Never>?

    private var renewingSession: String?
    private var renewingLatch: AsyncLatch<Void>?

    private var unsentJobs = Set<String>()
    private var quietSlots: [String: QuietSlot] = [:]
    private var nextTaskId: UInt64 = 0
    private var activeTasks: [UInt64: Task<Void, Never>] = [:]

    private final class QuietSlot {
        var task: Task<Void, Never>?
        var latest: (@MainActor () -> Void)?
    }

    init(
        initialOrigin: String = LiveClient.localDevOrigin,
        isChinese: @escaping () -> Bool = { Locale.current.language.languageCode?.identifier == "zh" },
        voiceFactories: [LiveVoiceProvider: (LiveVoiceOptions) -> LiveVoiceSession] = [
            .openai: { OpenAiVoice(options: $0) },
            .gemini: { GeminiVoice(options: $0) },
            .deepseek: { DeepSeekVoice(options: $0) },
            .device: { DeepSeekVoice(options: $0, provider: .device) },
        ],
        clientFactory: @escaping (String, String) -> LiveClient = { LiveClient(origin: $0, token: $1) },
        savedToken: @escaping (String) -> String = { LiveTokenStore.read(origin: $0) },
        onTokenSaved: @escaping (String, String) -> Void = { LiveTokenStore.write(origin: $0, raw: $1) },
        savedThinking: @escaping () -> String? = { UserDefaults.standard.string(forKey: AegisLiveController.thinkingKey) },
        onThinkingSaved: @escaping (String?) -> Void = { UserDefaults.standard.set($0, forKey: AegisLiveController.thinkingKey) },
        savedSceneScripts: () -> Bool = { UserDefaults.standard.bool(forKey: AegisLiveController.sceneScriptsKey) },
        onSceneScriptsSaved: @escaping (Bool) -> Void = { UserDefaults.standard.set($0, forKey: AegisLiveController.sceneScriptsKey) },
        savedProvider: @escaping () -> String? = { UserDefaults.standard.string(forKey: AegisLiveController.providerKey) },
        onProviderSaved: @escaping (String) -> Void = { UserDefaults.standard.set($0, forKey: AegisLiveController.providerKey) },
        localFactory: @escaping @MainActor () -> LiveBackend = { LocalLiveBackend(checker: ChatModel.checker) },
        savedLocal: () -> Bool = { false },
        onLocalSaved: @escaping (Bool) -> Void = { _ in }
    ) {
        self.localFactory = localFactory
        self.onLocalSaved = onLocalSaved
        self.onProviderSaved = onProviderSaved
        self.onThinkingSaved = onThinkingSaved
        self.onSceneScriptsSaved = onSceneScriptsSaved
        self.isChinese = isChinese
        self.voiceFactories = voiceFactories
        self.clientFactory = clientFactory
        self.savedToken = savedToken
        self.onTokenSaved = onTokenSaved

        let initial = usableOrigin(initialOrigin) ?? LiveClient.localDevOrigin
        let built = clientFactory(initial, savedToken(initial))
        let local = savedLocal() && voiceFactories[.device] != nil
        self.client = local ? localFactory() : built

        let offered = Self.voiceOrder.filter { voiceFactories[$0] != nil }
        // The voice chosen last, when this build still offers it; the same in both places.
        let saved = savedProvider().flatMap(LiveVoiceProvider.init(rawValue:)).flatMap { offered.contains($0) ? $0 : nil }
        self.chosenProvider = saved ?? offered.first ?? .gemini
        self.ui = AegisLiveUiState(
            local: local,
            origin: built.origin,
            token: built.token
        )
        applyVoices()
        self.ui.thinking = savedThinking().flatMap { Self.thinkingLevels.contains($0) ? $0 : nil }
        self.ui.sceneScripts = savedSceneScripts()
    }

    nonisolated static let sceneScriptsKey = "littlepress.aegisLive.sceneScripts"
    private let onSceneScriptsSaved: (Bool) -> Void

    /// Goes with every request, so it applies to screens asked for from now on.
    func chooseSceneScripts(_ on: Bool) {
        guard on != ui.sceneScripts else { return }
        ui.sceneScripts = on
        onSceneScriptsSaved(on)
    }

    /// The thinking levels the service takes, besides nil for the endpoint's own setting.
    nonisolated static let thinkingLevels = ["none", "low", "high"]
    nonisolated static let thinkingKey = "littlepress.aegisLive.thinking"
    private let onThinkingSaved: (String?) -> Void
    nonisolated static let providerKey = "littlepress.aegisLive.provider"
    private let onProviderSaved: (String) -> Void
    private var thinkingTask: Task<Void, Never>?
    nonisolated static let localKey = "littlepress.aegisLive.local"
    /// The voices, in the order Settings lists them. One choice serves both places Aegis runs.
    nonisolated static let voiceOrder: [LiveVoiceProvider] = [.device, .deepseek, .openai, .gemini]
    /// Whether `provider` works without the Playground service: OpenAI Realtime and Gemini Live
    /// are set up by the service (instructions, tools and a short-lived key).
    nonisolated static func runsOnPhone(_ provider: LiveVoiceProvider) -> Bool {
        provider == .device || provider == .deepseek
    }
    /// The voice the user chose; where it cannot run, the first one that can is used.
    private var chosenProvider: LiveVoiceProvider

    private func applyVoices() {
        let offered = Self.voiceOrder.filter { voiceFactories[$0] != nil }
        ui.availableProviders = ui.local ? offered.filter(Self.runsOnPhone) : offered
        ui.provider = ui.availableProviders.contains(chosenProvider) ? chosenProvider : ui.availableProviders.first ?? chosenProvider
    }

    /// Moves the conversation to the phone: the model of Chat settings writes the screens and
    /// iOS speech listens and talks. Nothing on the service is touched.
    func useLocal() {
        guard !ui.voiceLive, voiceFactories[.device] != nil else { return }
        if ui.local {
            // Already on the phone: a conversation that could not start (no model then) starts now.
            if ui.session.isEmpty {
                ui.problem = nil
                loadProfilesAndBegin(preferredProfile: nil)
            }
            return
        }
        endConversation()
        client = localFactory()
        ui.local = true
        applyVoices()
        ui.tokenRejected = false
        ui.problem = nil
        onLocalSaved(true)
        loadProfilesAndBegin(preferredProfile: nil)
    }

    /// Applies to screens started from now on; a session started later is told when it starts.
    func chooseThinking(_ level: String?) {
        let next = level.flatMap { Self.thinkingLevels.contains($0) ? $0 : nil }
        let before = ui.thinking
        guard next != before else { return }
        keepThinking(next)
        let activeSession = currentSession
        guard !activeSession.isEmpty else { return }
        sendThinking(session: activeSession, level: next, before: before)
    }

    private func keepThinking(_ level: String?) {
        ui.thinking = level
        onThinkingSaved(level)
    }

    /// Tells `session` the choice, one at a time (so a quick Off then High cannot arrive High then
    /// Off); if it is refused, shows again what is in force.
    private func sendThinking(session: String, level: String?, before: String?) {
        let mine = conversation
        let activeClient = client
        let previous = thinkingTask
        thinkingTask = Task { @MainActor [weak self] in
            await previous?.value
            do {
                try await activeClient.setThinking(session: session, thinking: level)
            } catch {
                // An expired session tells nothing: the renewed one is started with the choice.
                if let refused = error as? LiveError, refused.status == 404 { return }
                guard let self, mine == self.conversation, self.client === activeClient, self.currentSession == session, self.ui.thinking == level else { return }
                self.keepThinking(before)
                self.say(.error, self.t("Thinking could not be changed: \(self.explain(error))", "思考设置没能改：\(self.explain(error))"))
            }
        }
    }

    func attachSurface(_ target: LiveProgramSurface?) {
        surface = target
    }

    func start() {
        loadProfilesAndBegin(preferredProfile: nil)
    }

    func dispose() {
        stopActiveVoice(updateUiState: false)
        streamTask?.cancel()
        streamTask = nil
        silenceTask?.cancel()
        silenceTask = nil
        for slot in quietSlots.values { slot.task?.cancel() }
        quietSlots.removeAll()
        for task in activeTasks.values { task.cancel() }
        activeTasks.removeAll()
        for latch in drawn.values { latch.complete(.replaced) }
        drawn.removeAll()
        surface?.clear()
    }

    func updateText(_ value: String) {
        ui.text = String(value.prefix(2000))
    }

    func selectProvider(_ next: LiveVoiceProvider) {
        guard !ui.voiceLive, voiceFactories[next] != nil, ui.availableProviders.contains(next) else { return }
        ui.provider = next
        chosenProvider = next
        onProviderSaved(next.rawValue)
    }

    func chooseProfile(_ id: String) {
        guard !ui.voiceLive else { return }
        ui.profileId = id
        trackTask { await self.begin(wantedProfile: id) }
    }

    /// Starts over in the same scenario: a new conversation without a program.
    func newConversation() {
        if let id = ui.profileId { chooseProfile(id) }
    }

    func switchOrigin(_ newOrigin: String) {
        guard let cleaned = usableOrigin(newOrigin) else {
            ui.originError = t(
                "Enter an address such as http://127.0.0.1:8200 or https://playground.example.com.",
                "请填写完整地址，例如 http://127.0.0.1:8200 或 https://playground.example.com。"
            )
            return
        }
        connect(origin: cleaned, token: savedToken(cleaned))
    }

    func setToken(_ raw: String) {
        guard let cleaned = LiveClient.usableToken(raw), !cleaned.isEmpty else {
            ui.tokenError = t(
                "A token has no spaces or non-ASCII characters.",
                "口令里不能有空格或中文等字符。"
            )
            return
        }
        onTokenSaved(client.origin, cleaned)
        connect(origin: client.origin, token: cleaned)
    }

    /// Settings' one Connect button: the address and, when given, its token, applied together.
    /// A blank token keeps the one saved for that address.
    func applyConnection(origin newOrigin: String, token raw: String) {
        guard let cleaned = usableOrigin(newOrigin) else {
            ui.originError = t(
                "Enter an address such as http://127.0.0.1:8200 or https://playground.example.com.",
                "请填写完整地址，例如 http://127.0.0.1:8200 或 https://playground.example.com。"
            )
            return
        }
        let typed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else {
            connect(origin: cleaned, token: savedToken(cleaned))
            return
        }
        guard let token = LiveClient.usableToken(typed) else {
            ui.tokenError = t(
                "A token has no spaces or non-ASCII characters.",
                "口令里不能有空格或中文等字符。"
            )
            return
        }
        onTokenSaved(cleaned, token)
        connect(origin: cleaned, token: token)
    }

    private func connect(origin: String, token: String) {
        endConversation()
        client = clientFactory(origin, token)
        if ui.local {
            ui.local = false
            applyVoices()
            onLocalSaved(false)
        }
        ui.origin = client.origin
        ui.token = client.token
        ui.tokenRejected = false
        ui.tokenError = nil
        ui.originError = nil
        loadProfilesAndBegin(preferredProfile: ui.profileId)
    }

    func switchSource(local: Bool? = nil, web: Bool? = nil) {
        guard renewingSession == nil else { return }
        let before = ui.sources
        let next = LiveSources(local: local ?? before.local, web: web ?? before.web)
        if local != nil { chosenLocal = true }
        if web != nil { chosenWeb = true }
        ui.sources = next
        let activeSession = currentSession
        guard !activeSession.isEmpty else { return }
        let mine = conversation
        let activeClient = client
        trackTask {
            do {
                try await activeClient.setSources(session: activeSession, local: next.local, web: next.web)
            } catch {
                guard mine == self.conversation, self.client === activeClient, self.currentSession == activeSession else { return }
                self.ui.sources = LiveSources(
                    local: local != nil ? before.local : self.ui.sources.local,
                    web: web != nil ? before.web : self.ui.sources.web
                )
                self.say(
                    .error,
                    self.t(
                        "The knowledge sources could not be changed: \(self.explain(error))",
                        "知识来源没能切换：\(self.explain(error))"
                    )
                )
            }
        }
    }

    func updateKnowledge(_ value: String) {
        guard renewingSession == nil else { return }
        knowledgeTouched = true
        ui.knowledge = String(value.prefix(50_000))
        ui.knowledgeNote = t("Not saved yet", "还没保存")
    }

    func saveKnowledge() {
        let activeSession = currentSession
        guard !activeSession.isEmpty, renewingSession == nil else { return }
        let mine = conversation
        let content = ui.knowledge
        let activeClient = client
        ui.knowledgeNote = t("Saving…", "正在保存……")
        trackTask {
            do {
                try await activeClient.saveKnowledge(session: activeSession, text: content)
                guard mine == self.conversation, self.client === activeClient, self.currentSession == activeSession else { return }
                self.ui.knowledgeNote = self.t(
                    "Saved (\(content.count) characters)",
                    "已保存（\(content.count) 字）"
                )
            } catch {
                guard mine == self.conversation, self.client === activeClient, self.currentSession == activeSession else { return }
                self.ui.knowledgeNote = self.t(
                    "Not saved: \(self.explain(error))",
                    "没存上：\(self.explain(error))"
                )
            }
        }
    }

    func sendTyped() {
        let words = ui.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, !currentSession.isEmpty else { return }
        ui.text = ""
        say(.user, words)
        let callId = "typed-\(Int64(Date().timeIntervalSince1970 * 1000))"
        trackTask {
            do {
                _ = try await self.ask(request: words, callId: callId, transcript: nil)
            } catch {
                if unsentCode(error) == "replaced" { return }
                let keepInput = isBusy(error) || unsentCode(error) == "offline"
                self.say(keepInput ? .note : .error, self.explain(error))
                if keepInput && self.ui.text.isEmpty {
                    self.ui.text = words
                }
            }
        }
    }

    func startVoice() {
        guard voice == nil, !currentSession.isEmpty else { return }
        guard let factory = voiceFactories[ui.provider] else { return }
        voiceGeneration &+= 1
        let generation = voiceGeneration
        let activeClientForWs = client
        let options = LiveVoiceOptions(
            fetchToken: { [weak self] which, resume in
                guard let self else { throw LiveError(status: 0, message: "closed") }
                return try await self.fetchVoiceToken(for: generation, provider: which, resume: resume)
            },
            callbacks: LiveVoiceCallbacks(
                onState: { [weak self] state, detail in
                    guard let self, self.voiceGeneration == generation, self.voice != nil else { return }
                    self.voiceState = state
                    self.ui.voiceState = state
                    self.ui.voiceDetail = (state == .error) ? (detail ?? "") : ""
                    if state == .closed || state == .error || state == .idle {
                        self.voiceGeneration &+= 1
                        self.voice = nil
                        self.lastUserTranscript = ""
                    }
                },
                onToolCall: { [weak self] call in
                    guard let self, self.voiceGeneration == generation, let active = self.voice else { return }
                    self.handleToolCall(session: active, generation: generation, call: call)
                },
                onTranscript: { [weak self] speaker, text, final in
                    guard let self, self.voiceGeneration == generation, self.voice != nil else { return }
                    if speaker == .user && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        self.lastUserTranscript = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        self.heardAt = Date()
                    } else if speaker == .assistant && final {
                        self.lastUserTranscript = ""
                    }
                    self.say(speaker == .user ? .user : .assistant, text, final: final)
                }
            ),
            postOffer: { [weak self] token, sdp in
                guard let self else { throw LiveError(status: 0, message: "closed") }
                let activeClient = try await MainActor.run {
                    guard self.voiceGeneration == generation, self.voice != nil else {
                        throw LiveError(status: 0, message: "closed")
                    }
                    return self.client
                }
                return try await activeClient.postOffer(token: token, offerSdp: sdp)
            },
            wsRequest: { [weak self] token in
                guard let self else { throw LiveError(status: 0, message: "closed") }
                // Build synchronously from the current client captured on MainActor at call start.
                return try activeClientForWs.webSocketRequest(token: token)
            },
            // The iPhone's voice with the service: the phone hears and speaks, the service replies.
            desk: ui.provider == .device && !ui.local ? PhoneSpeechDesk(inner: activeClientForWs, chinese: isChinese()) : activeClientForWs
        )
        let created = factory(options)
        voice = created
        ui.muted = false
        created.start()
    }

    private func fetchVoiceToken(
        for expectedGeneration: UInt64,
        provider: LiveVoiceProvider,
        resume: String?
    ) async throws -> LiveVoiceToken {
        // The service knows the iPhone's voice by its desk, DeepSeek's: it replies, the phone hears and speaks.
        let provider: LiveVoiceProvider = provider == .device && !ui.local ? .deepseek : provider
        guard voiceGeneration == expectedGeneration, voice != nil else {
            throw LiveError(status: 0, message: "closed")
        }
        let id = currentSession
        let activeClient = client
        do {
            return try await activeClient.voiceToken(session: id, provider: provider, resume: resume)
        } catch {
            guard isExpired(error), voiceGeneration == expectedGeneration, voice != nil else { throw error }
            if currentSession == id || renewingSession == id {
                try await renew(expiredSessionId: id)
            }
            guard voiceGeneration == expectedGeneration, voice != nil else {
                throw LiveError(status: 0, message: "closed")
            }
            return try await client.voiceToken(session: currentSession, provider: provider, resume: nil)
        }
    }

    func stopVoice() {
        stopActiveVoice(updateUiState: true)
    }

    private func stopActiveVoice(updateUiState: Bool) {
        let active = voice
        voiceGeneration &+= 1
        voice = nil
        lastUserTranscript = ""
        if active != nil {
            voiceState = .closed
            if updateUiState {
                ui.voiceState = .closed
                ui.voiceDetail = ""
            }
            active?.stop()
        }
    }

    func toggleVoice() {
        if voice != nil { stopVoice() } else { startVoice() }
    }

    func setMuted(_ muted: Bool) {
        voice?.setMuted(muted)
        ui.muted = muted
    }

    func voiceLevels() -> LiveVoiceLevels? {
        voice?.levels()
    }

    func reportVoiceError(_ detail: String) {
        voiceState = .error
        ui.voiceState = .error
        ui.voiceDetail = detail
    }

    // ---- Surface callbacks ---------------------------------------------------------------

    func onSurfaceEvent(jobId: String, event: LiveSurfaceEvent) {
        forward(jobId: jobId, kind: event.kind, name: event.name, data: event.data)
    }

    func onSurfaceStatus(jobId: String, status: String) {
        if status == "ready" {
            drawn[jobId]?.complete(.mounted)
            // The program's own Retry button may start what had failed.
            if ui.banner == couldNotStart { ui.banner = nil }
        } else if status == "failed" || status.hasPrefix("failed:") || status == "fallback" {
            drawn[jobId]?.complete(.failed)
            ui.banner = couldNotStart
        } else if status == "disposed" {
            drawn[jobId]?.complete(.replaced)
        }
    }

    private var couldNotStart: LiveBanner {
        LiveBanner(text: t("This interface could not start.", "这个界面没能跑起来。"), bad: true)
    }

    // ---- Internals -----------------------------------------------------------------------

    private func loadProfilesAndBegin(preferredProfile: String?) {
        let askedClient = client
        let askedConversation = conversation
        func stillCurrent() -> Bool { client === askedClient && conversation == askedConversation }

        trackTask {
            var listed: [LiveProfile] = []
            var preferred = "default"
            do {
                let found = try await askedClient.profiles(language: self.languageCode)
                listed = found.profiles
                if let def = found.defaultProfile, !def.isEmpty { preferred = def }
            } catch {
                guard stillCurrent() else { return }
                if let liveErr = error as? LiveError, liveErr.status != 404 {
                    self.ui.problem = self.explain(error)
                    self.ui.session = ""
                    self.ui.tokenRejected = liveErr.tokenRejected
                    return
                }
            }
            guard stillCurrent() else { return }
            let first = listed.first { $0.id == preferredProfile }
                ?? listed.first { $0.id == preferred }
                ?? listed.first
            self.ui.profiles = listed
            self.ui.profileId = first?.id
            await self.begin(wantedProfile: first?.id)
        }
    }

    private func endConversation() {
        conversation += 1
        stopActiveVoice(updateUiState: true)
        currentSession = ""
        currentInputs = []
        unsentJobs.removeAll()
        for slot in quietSlots.values { slot.task?.cancel() }
        quietSlots.removeAll()
        for latch in drawn.values { latch.complete(.replaced) }
        drawn.removeAll()
        orderJobs.removeAll()
        shownIndex = -1
        surface?.clear()
        knowledgeTouched = false
        stopStream()
        silenceTask?.cancel()
        silenceTask = nil
        ui.session = ""
        ui.lines = []
        ui.banner = nil
        ui.handedOff = false
        ui.hasProgram = false
        ui.programTurns = []
        ui.waiting = 0
        ui.problem = nil
        ui.knowledge = ""
        ui.knowledgeNote = ""
        ui.renewing = false
    }

    private func begin(wantedProfile: String?) async {
        endConversation()
        let mine = conversation
        let activeClient = client
        do {
            let nowSources = ui.sources
            let profileHasLocal = ui.profiles.first { $0.id == wantedProfile }?.hasLocal == true
            let effectiveLocal = chosenLocal ? nowSources.local : profileHasLocal
            let effectiveWeb = chosenWeb ? nowSources.web : true
            let sentThinking = ui.thinking
            let started = try await activeClient.startSession(
                profile: wantedProfile,
                local: effectiveLocal,
                web: effectiveWeb,
                language: languageCode,
                thinking: sentThinking
            )
            guard mine == conversation else { return }
            currentSession = started.id
            ui.session = started.id
            // Chosen while the conversation was starting, when there was no session to tell.
            if ui.thinking != sentThinking { sendThinking(session: started.id, level: ui.thinking, before: sentThinking) }
            ui.sources = LiveSources(local: effectiveLocal, web: effectiveWeb)
            startStream(sessionId: started.id)
            trackTask {
                if let doc = try? await activeClient.readKnowledge(session: started.id),
                   mine == self.conversation, !self.knowledgeTouched {
                    self.ui.knowledge = doc
                }
            }
        } catch {
            guard mine == conversation else { return }
            ui.problem = explain(error)
            ui.tokenRejected = (error as? LiveError)?.tokenRejected == true
        }
    }

    private func startStream(sessionId: String) {
        stopStream()
        streamSession = sessionId
        streamOpenLatch = AsyncLatch<Void>()
        streamIsOpen = false
        streamLost = false
        let activeClient = client

        streamTask = Task { [weak self] in
            var failures = 0
            while let self, !Task.isCancelled, self.currentSession == sessionId {
                do {
                    let stream = activeClient.events(session: sessionId) {
                        Task { @MainActor [weak self] in
                            guard let self, self.streamSession == sessionId else { return }
                            failures = 0
                            self.streamLost = false
                            self.streamIsOpen = true
                            self.streamOpenLatch.complete(())
                        }
                    }
                    for try await event in stream {
                        guard self.currentSession == sessionId else { return }
                        self.lastEventAt = Date()
                        self.handleServerEvent(event)
                    }
                    throw LiveError(status: 0, message: "the event stream ended")
                } catch is CancellationError {
                    return
                } catch {
                    guard self.currentSession == sessionId else { return }
                    self.streamIsOpen = false
                    self.streamOpenLatch = AsyncLatch<Void>()
                    if isExpired(error) {
                        self.streamLost = true
                        return
                    }
                    if failures < Self.reopenAfterMs.count {
                        let waitMs = Self.reopenAfterMs[failures]
                        failures += 1
                        try? await Task.sleep(nanoseconds: waitMs * 1_000_000)
                        continue
                    }
                    self.streamLost = true
                    self.endBuilding()
                    if self.ui.waiting > 0 {
                        self.ui.waiting = 0
                        self.say(
                            .note,
                            self.t(
                                "The connection to the assistant was lost, so the answer to your last request cannot arrive. Ask again to reconnect.",
                                "和助手的连接断了，上一句的回答收不到了。再问一次会重新连接。"
                            )
                        )
                    }
                    return
                }
            }
        }
    }

    private func stopStream() {
        streamTask?.cancel()
        streamTask = nil
        streamSession = ""
        streamIsOpen = false
        streamOpenLatch = AsyncLatch<Void>()
    }

    private func waitForStreamOpen(sessionId: String) async {
        if streamSession != sessionId {
            startStream(sessionId: sessionId)
        }
        guard !streamIsOpen else { return }
        let latch = streamOpenLatch
        let timeout = Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            latch.fail(LiveError(status: 0, message: "stream open timeout", code: "offline"))
        }
        _ = try? await latch.wait()
        timeout.cancel()
    }

    private func renew(expiredSessionId: String) async throws {
        if renewingSession == expiredSessionId, let latch = renewingLatch {
            try await latch.wait()
            return
        }
        guard currentSession == expiredSessionId else {
            throw LiveError(status: 0, message: "the conversation was replaced", code: "replaced")
        }
        let latch = AsyncLatch<Void>()
        renewingSession = expiredSessionId
        renewingLatch = latch
        ui.renewing = true
        defer {
            if renewingSession == expiredSessionId {
                renewingSession = nil
                renewingLatch = nil
                ui.renewing = false
            }
        }
        do {
            let mine = conversation
            let initial = ui
            let requestedSources = initial.sources
            let activeClient = client
            let started = try await activeClient.startSession(
                profile: initial.profileId,
                local: requestedSources.local,
                web: requestedSources.web,
                language: languageCode,
                thinking: initial.thinking
            )
            guard mine == conversation, client === activeClient, currentSession == expiredSessionId else {
                throw LiveError(status: 0, message: "the conversation was replaced", code: "replaced")
            }
            currentSession = started.id
            currentInputs = []
            ui.session = started.id
            if ui.thinking != initial.thinking { sendThinking(session: started.id, level: ui.thinking, before: initial.thinking) }
            startStream(sessionId: started.id)
            // Re-read live switches and local knowledge after `startSession` resolves so any change
            // made while renewal was in flight lands on the renewed session.
            let liveSources = ui.sources
            if liveSources != requestedSources {
                _ = try? await activeClient.setSources(session: started.id, local: liveSources.local, web: liveSources.web)
                guard mine == conversation, client === activeClient, currentSession == started.id else {
                    throw LiveError(status: 0, message: "the conversation was replaced", code: "replaced")
                }
            }
            let touched = knowledgeTouched
            let freshKnowledge = ui.knowledge
            if touched {
                var sent = freshKnowledge
                while true {
                    _ = try? await activeClient.saveKnowledge(session: started.id, text: sent)
                    guard mine == conversation, client === activeClient, currentSession == started.id else {
                        throw LiveError(status: 0, message: "the conversation was replaced", code: "replaced")
                    }
                    let latest = ui.knowledge
                    if !knowledgeTouched || latest == sent { break }
                    sent = latest
                }
            } else {
                trackTask {
                    if let doc = try? await activeClient.readKnowledge(session: started.id),
                       mine == self.conversation, self.client === activeClient, self.currentSession == started.id,
                       !self.knowledgeTouched {
                        self.ui.knowledge = doc
                    }
                }
            }
            guard mine == conversation, client === activeClient, currentSession == started.id else {
                throw LiveError(status: 0, message: "the conversation was replaced", code: "replaced")
            }
            say(
                .note,
                t(
                    "The earlier conversation had expired, so this continues in a new one. The assistant does not remember what was said before.",
                    "之前的对话已经过期，现在接着开了一个新的。助手不记得之前说过的内容。"
                )
            )
            latch.complete(())
        } catch {
            latch.fail(error)
            throw error
        }
    }

    private func ask(request: String, callId: String, transcript: String?) async throws -> String {
        let words = request.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, !currentSession.isEmpty else {
            throw LiveError(status: 0, message: "empty")
        }
        let trimmedTranscript = transcript?.trimmingCharacters(in: .whitespacesAndNewlines)
        let heard = (trimmedTranscript?.isEmpty == false && trimmedTranscript != words) ? trimmedTranscript : nil
        let mine = conversation

        func sendOnce(sessionId: String) async throws -> String {
            if streamLost {
                streamLost = false
                startStream(sessionId: sessionId)
            }
            await waitForStreamOpen(sessionId: sessionId)
            guard mine == conversation else {
                throw LiveError(status: 0, message: "the conversation was replaced", code: "replaced")
            }
            if !streamIsOpen {
                do {
                    _ = try await client.readKnowledge(session: sessionId)
                } catch {
                    if isExpired(error) { throw error }
                }
                throw LiveError(status: 0, message: "the event stream is down", code: "offline")
            }
            lastEventAt = Date()
            let scenes = ui.sceneScripts
            if scenes { scenesAskedIn = conversation }
            return try await client.turn(session: sessionId, callId: callId, request: words, transcript: heard, sceneScripts: scenes)
        }

        incrementWaiting()
        ui.handedOff = true
        if ui.banner?.bad == true { ui.banner = nil }
        do {
            let id = currentSession
            do {
                return try await sendOnce(sessionId: id)
            } catch {
                guard isExpired(error) else { throw error }
                if currentSession == id || renewingSession == id {
                    try await renew(expiredSessionId: id)
                }
                return try await sendOnce(sessionId: currentSession)
            }
        } catch {
            guard mine == conversation else {
                throw LiveError(status: 0, message: "the conversation was replaced", code: "replaced")
            }
            decrementWaiting()
            ui.handedOff = false
            throw error
        }
    }

    func handleServerEvent(_ event: [String: LiveJSON]) {
        guard let type = event.str("type") else { return }
        switch type {
        case "say":
            guard let text = event.str("text") else { return }
            let noticeId = event.str("notice_id")
            let jobId = event.str("job_id")
            guard let jobId, let pending = drawn[jobId] else {
                tellVoice(text, noticeId: noticeId)
                return
            }
            let mine = conversation
            trackTask {
                guard let result = try? await pending.wait(), mine == self.conversation else { return }
                switch result {
                case .mounted:
                    if self.surface?.jobId == jobId { self.tellVoice(text, noticeId: noticeId) }
                case .failed:
                    self.tellVoice(Self.notShownVoiceNotice, code: "ui_not_shown")
                case .replaced:
                    break
                }
            }

        case "set":
            // The agent set an adjustable input in words: checked and applied like a value the
            // voice model set, and only on the program it was meant for.
            guard let jobId = event.str("job_id") else { return }
            var args: [String: LiveJSON] = [:]
            args["name"] = event["name"]
            args["value"] = event["value"]
            let apply = { [weak self] in
                guard let self else { return }
                let result = self.applySetUiValue(args)
                if result.str("status") != "ok" {
                    let name = args.str("name") ?? "", reason = result.str("reason") ?? ""
                    self.say(.note, self.t("\(name) was not changed: \(reason)", "\(name) 没有改：\(reason)"))
                }
            }
            if surface?.jobId == jobId {
                apply()
                return
            }
            // Sent right after its program was made, before it runs here: set it once it does, if
            // it is still the program on screen in this conversation.
            guard let pending = drawn[jobId] else { return }
            let mine = conversation
            trackTask {
                guard let result = try? await pending.wait(), result == .mounted, mine == self.conversation, self.surface?.jobId == jobId else { return }
                apply()
            }

        case "transcript":
            let followUp = event.bool("follow_up") == true
            if !followUp {
                decrementWaiting()
                ui.handedOff = false
            }
            guard let text = event.str("text") else { return }
            say(.agent, text)

        case "ui":
            guard let jobId = event.str("job_id") else { return }
            switch event.str("status") {
            case "started":
                _ = placeOf(jobId)
                ui.handedOff = false
                let title = event.str("title")
                let text = (title?.isEmpty == false)
                    ? t("Building: \(title!)…", "正在做：\(title!)……")
                    : t("Building the interface…", "正在做界面……")
                ui.banner = LiveBanner(text: text, bad: false)
                ensureSilenceWatchdog()

            case "ready":
                ui.handedOff = false
                let at = placeOf(jobId)
                if at < shownIndex {
                    drawn[jobId] = AsyncLatch(completed: .replaced)
                    return
                }
                shownIndex = at
                for latch in drawn.values { latch.complete(.replaced) }
                let mounted = AsyncLatch<LiveMounted>()
                drawn[jobId] = mounted
                trackTask {
                    try? await Task.sleep(nanoseconds: Self.mountLimitNs)
                    mounted.complete(.failed)
                }
                let nextInputs = parseInputs(event.arr("inputs"))
                let mine = conversation
                let activeSession = currentSession
                let activeClient = client
                trackTask {
                    do {
                        var artifact = try await activeClient.artifact(session: activeSession, jobId: jobId)
                        guard mine == self.conversation, self.placeOf(jobId) >= self.shownIndex else {
                            mounted.complete(.replaced)
                            return
                        }
                        artifact.sceneScripts = artifact.sceneScripts && self.scenesAskedIn == mine
                        try self.surface?.show(artifact)
                        self.currentInputs = nextInputs
                        self.ui.programChanged()
                        self.ui.banner = nil
                    } catch {
                        mounted.complete(.failed)
                        guard mine == self.conversation else { return }
                        self.ui.banner = LiveBanner(
                            text: self.t(
                                "This interface could not be opened: \(self.explain(error))",
                                "这个界面没能打开：\(self.explain(error))"
                            ),
                            bad: true
                        )
                    }
                }

            case "failed":
                ui.handedOff = false
                guard placeOf(jobId) >= shownIndex else { return }
                let reason = event.str("reason")
                let text = (reason?.isEmpty == false)
                    ? t("This interface was not built: \(reason!)", "这个界面没做出来：\(reason!)")
                    : t("This interface was not built.", "这个界面没做出来。")
                ui.banner = LiveBanner(text: text, bad: true)

            default:
                break
            }

        default:
            break
        }
    }

    func handleToolCall(session: LiveVoiceSession, generation: UInt64, call: LiveToolCall) {
        switch call.name {
        case "ask_agent":
            let request = call.args.str("request") ?? ""
            // DeepSeek hands the turn's words with the call, which may come long after they were heard.
            let heard = call.transcript ?? (Date().timeIntervalSince(heardAt) < 10.0 ? lastUserTranscript : "")
            lastUserTranscript = ""
            trackTask { [weak self] in
                guard let self else { return }
                do {
                    let jobId = try await self.ask(request: request, callId: call.id, transcript: heard)
                    guard self.voiceGeneration == generation, let active = self.voice else { return }
                    active.respondTool(id: call.id, result: [
                        "status": .string("started"),
                        "job_id": .string(jobId),
                    ])
                } catch {
                    guard self.voiceGeneration == generation, let active = self.voice else { return }
                    active.respondTool(id: call.id, result: [
                        "status": .string("failed"),
                        "reason": .string(self.explain(error)),
                    ])
                }
            }

        case "set_ui_value":
            let result = applySetUiValue(call.args)
            session.respondTool(id: call.id, result: result)

        default:
            session.respondTool(id: call.id, result: [
                "status": .string("rejected"),
                "reason": .string("unknown tool \(call.name)"),
            ])
        }
    }

    func applySetUiValue(_ args: [String: LiveJSON]) -> [String: LiveJSON] {
        let jobId = surface?.jobId
        let givenName = args.str("name") ?? ""
        guard let matchedIndex = findUiInputIndex(currentInputs, given: givenName), let jobId else {
            let reason = currentInputs.isEmpty
                ? "the current screen has no adjustable values"
                : "no adjustable value with that name; call again with one of the names in `available`"
            let available: [LiveJSON] = currentInputs.map { item in
                .object([
                    "name": .string(item.name),
                    "description": .string(item.description ?? ""),
                ])
            }
            return [
                "status": .string("rejected"),
                "reason": .string(reason),
                "available": .array(available),
            ]
        }

        let input = currentInputs[matchedIndex]
        let parsed = parseUiInputValue(input, raw: args["value"])
        if let error = parsed.error { return error }
        guard let nextValue = parsed.value else {
            return ["status": .string("rejected"), "reason": .string("invalid value")]
        }
        guard surface?.setInput(name: input.name, value: nextValue) == true else {
            return [
                "status": .string("rejected"),
                "reason": .string("the program does not take this value from outside"),
            ]
        }
        currentInputs[matchedIndex].value = nextValue
        ui.programChanged()
        forward(jobId: jobId, kind: "set", name: input.name, data: nextValue)
        return [
            "status": .string("ok"),
            "name": .string(input.name),
            "value": nextValue,
        ]
    }

    private func forward(jobId: String, kind: String, name: String, data: LiveJSON?) {
        guard !unsentJobs.contains(jobId) else { return }
        let key = "\(kind):\(name)"
        let sendNow: @MainActor () -> Void = { [weak self] in
            guard let self, !self.unsentJobs.contains(jobId) else { return }
            let activeSession = self.currentSession
            guard !activeSession.isEmpty else { return }
            let activeClient = self.client
            self.trackTask {
                do {
                    try await activeClient.uiEvent(
                        session: activeSession,
                        jobId: jobId,
                        kind: kind,
                        name: name,
                        data: data
                    )
                } catch {
                    if isExpired(error) { self.unsentJobs.insert(jobId) }
                }
            }
        }

        if let existing = quietSlots[key] {
            existing.latest = sendNow
            return
        }
        sendNow()
        let slot = QuietSlot()
        quietSlots[key] = slot
        slot.task = Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.uiEventQuietNs)
            guard let self, !Task.isCancelled else { return }
            self.quietSlots.removeValue(forKey: key)
            slot.latest?()
        }
    }

    private func tellVoice(_ text: String, noticeId: String? = nil, code: String? = nil) {
        guard let active = voice else { return }
        if voiceState != .closed && voiceState != .error && voiceState != .idle {
            active.sayTrustedNotice(noticeId: noticeId, code: code, fallbackText: text)
        }
    }

    private func placeOf(_ jobId: String) -> Int {
        if let idx = orderJobs.firstIndex(of: jobId) { return idx }
        orderJobs.append(jobId)
        return orderJobs.count - 1
    }

    private func say(_ role: LiveChatRole, _ words: String, final: Bool = true) {
        if let idx = ui.lines.lastIndex(where: { $0.open && $0.role == role }) {
            ui.lines[idx].text = words
            ui.lines[idx].open = !final
            return
        }
        let id = nextLineId
        nextLineId += 1
        ui.lines.append(LiveChatLine(id: id, role: role, text: words, open: !final))
    }

    private func incrementWaiting() {
        ui.waiting += 1
        ensureSilenceWatchdog()
    }

    private func decrementWaiting() {
        ui.waiting = max(0, ui.waiting - 1)
        if ui.waiting == 0 && !building() {
            silenceTask?.cancel()
            silenceTask = nil
        }
    }

    private func building() -> Bool {
        ui.waiting > 0 || ui.handedOff || ui.banner?.bad == false
    }

    private func endBuilding() {
        ui.handedOff = false
        if ui.banner?.bad == false { ui.banner = nil }
    }

    private func ensureSilenceWatchdog() {
        if let existing = silenceTask, !existing.isCancelled { return }
        silenceTask = Task { [weak self] in
            while let self, !Task.isCancelled, self.building() {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled else { return }
                if Date().timeIntervalSince(self.lastEventAt) >= Self.silenceLimitSec && self.building() {
                    self.endBuilding()
                    guard self.ui.waiting > 0 else { return }
                    self.ui.waiting = 0
                    self.say(
                        .note,
                        self.t(
                            "No answer has arrived for two minutes, so the page stopped waiting. Ask again.",
                            "两分钟没有等到回答，页面不再等了。可以再问一次。"
                        )
                    )
                    return
                }
            }
            self?.silenceTask = nil
        }
    }

    private func explain(_ error: Error) -> String {
        if isBusy(error) {
            return t(
                "The assistant is still working on what you asked before, so this was not sent. Send it again when it has answered.",
                "上一句还在处理，这一句没有发出去。等助手答完再发一次。"
            )
        }
        if unsentCode(error) == "offline" {
            return t(
                "The connection to the assistant is down, so this was not sent. Try again in a moment.",
                "和助手的连接还没恢复，这一句没有发出去。过一会儿再试。"
            )
        }
        if let liveErr = error as? LiveError, liveErr.tokenRejected {
            return t(
                "The service did not accept the token. Enter it in Settings.",
                "服务没有接受这个口令，请在设置里填写。"
            )
        }
        return error.localizedDescription
    }

    private var languageCode: String {
        isChinese() ? "zh" : "en"
    }

    private func t(_ en: String, _ zh: String) -> String {
        isChinese() ? zh : en
    }

    private func trackTask(_ operation: @escaping @MainActor () async -> Void) {
        nextTaskId &+= 1
        let id = nextTaskId
        let task = Task { @MainActor [weak self] in
            defer { self?.activeTasks.removeValue(forKey: id) }
            await operation()
        }
        activeTasks[id] = task
    }
}

private func isExpired(_ error: Error) -> Bool {
    (error as? LiveError)?.expired == true
}

private func isBusy(_ error: Error) -> Bool {
    (error as? LiveError)?.busy == true
}

private func unsentCode(_ error: Error) -> String? {
    guard let liveErr = error as? LiveError, liveErr.status == 0 else { return nil }
    return liveErr.code
}

// ---- Input matching & validation ---------------------------------------------------------

func parseInputs(_ array: [LiveJSON]?) -> [LiveUiInput] {
    guard let array else { return [] }
    return array.compactMap { item in
        guard let obj = item.objectValue, let name = obj.str("name") else { return nil }
        return LiveUiInput(
            name: name,
            type: obj.str("type") ?? "string",
            description: obj.str("description"),
            min: obj["min"]?.doubleValue,
            max: obj["max"]?.doubleValue,
            step: obj["step"]?.doubleValue,
            options: obj.arr("options") ?? [],
            value: obj["value"]
        )
    }
}

private func normalizeInputName(_ text: String) -> String {
    let stripped = text.lowercased().filter { ch in
        !(ch.isWhitespace || ch == "_" || ch == "-" || ch == "(" || ch == ")" || ch == "（" || ch == "）")
    }
    return stripped
}

func findUiInput(_ inputs: [LiveUiInput], given: String) -> LiveUiInput? {
    guard let idx = findUiInputIndex(inputs, given: given) else { return nil }
    return inputs[idx]
}

private func findUiInputIndex(_ inputs: [LiveUiInput], given: String) -> Int? {
    let want = normalizeInputName(given)
    guard !want.isEmpty else { return nil }
    func only(_ predicate: (LiveUiInput) -> Bool) -> Int? {
        var found: Int?
        for (i, item) in inputs.enumerated() where predicate(item) {
            if found != nil { return nil }
            found = i
        }
        return found
    }
    return inputs.firstIndex(where: { $0.name == given })
        ?? only { normalizeInputName($0.name) == want }
        ?? only { normalizeInputName($0.description ?? "") == want }
        ?? only {
            let name = normalizeInputName($0.name)
            return name.contains(want) || want.contains(name)
        }
        ?? only {
            let about = normalizeInputName($0.description ?? "")
            return !about.isEmpty && (about.contains(want) || want.contains(about))
        }
}

struct ParsedLiveInputValue: Equatable {
    let value: LiveJSON?
    let error: [String: LiveJSON]?
}

func parseUiInputValue(_ input: LiveUiInput, raw: LiveJSON?) -> ParsedLiveInputValue {
    let rawText = raw?.rawText ?? ""
    switch input.type {
    case "number":
        let number = raw?.doubleValue ?? Double(rawText)
        let outOfRange: Bool
        if let number, number.isFinite {
            let belowMin = input.min.map { number < $0 } ?? false
            let aboveMax = input.max.map { number > $0 } ?? false
            outOfRange = belowMin || aboveMax
        } else {
            outOfRange = true
        }
        if outOfRange || number == nil {
            var err: [String: LiveJSON] = [
                "status": .string("rejected"),
                "reason": .string("out of range"),
            ]
            if let min = input.min { err["min"] = .number(min) }
            if let max = input.max { err["max"] = .number(max) }
            return ParsedLiveInputValue(value: nil, error: err)
        }
        return ParsedLiveInputValue(value: .number(number!), error: nil)

    case "boolean":
        if let bool = raw?.boolValue {
            return ParsedLiveInputValue(value: .bool(bool), error: nil)
        }
        switch rawText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "true", "on", "开", "1":
            return ParsedLiveInputValue(value: .bool(true), error: nil)
        case "false", "off", "关", "0":
            return ParsedLiveInputValue(value: .bool(false), error: nil)
        default:
            return ParsedLiveInputValue(
                value: nil,
                error: [
                    "status": .string("rejected"),
                    "reason": .string("expected true or false"),
                ]
            )
        }

    case "enum":
        if let match = input.options.first(where: { $0.rawText == rawText }) {
            return ParsedLiveInputValue(value: match, error: nil)
        }
        return ParsedLiveInputValue(
            value: nil,
            error: [
                "status": .string("rejected"),
                "reason": .string("not one of the options"),
                "options": .array(input.options),
            ]
        )

    default:
        let value: LiveJSON = (raw == nil || raw == .null) ? .string("") : .string(rawText)
        return ParsedLiveInputValue(value: value, error: nil)
    }
}
