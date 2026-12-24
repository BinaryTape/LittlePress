package ai.littlepress.demo.live

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

enum class ChatRole { USER, ASSISTANT, AGENT, NOTE, ERROR }

data class ChatLine(
    val id: Long,
    val role: ChatRole,
    val text: String,
    val open: Boolean = false,
)

data class LiveBanner(val text: String, val bad: Boolean)

data class LiveSources(val local: Boolean = false, val web: Boolean = true)

data class UiInput(
    val name: String,
    val type: String,
    val description: String? = null,
    val min: Double? = null,
    val max: Double? = null,
    val step: Double? = null,
    val options: List<JsonElement> = emptyList(),
    var value: JsonElement? = null,
)

data class AegisLiveUiState(
    val origin: String = LiveClient.EMULATOR_DEV_ORIGIN,
    /** The studio token in use (`LITTLEPRESS_TOKEN` on the computer running the service). */
    val token: String = "",
    /** The service answered 401: the token is missing or wrong. */
    val tokenRejected: Boolean = false,
    /** Why the token typed in could not be used (the current one stays). */
    val tokenError: String? = null,
    /** Why the address typed in could not be used (the current one stays). */
    val originError: String? = null,
    val profiles: List<LiveProfile> = emptyList(),
    val profileId: String? = null,
    val session: String = "",
    val problem: String? = null,
    val lines: List<ChatLine> = emptyList(),
    val text: String = "",
    val waiting: Int = 0,
    val banner: LiveBanner? = null,
    /** A request is with the agent and nothing about its interface has come back yet. */
    val handedOff: Boolean = false,
    val hasProgram: Boolean = false,
    /**
     * The turns (how many times the person had spoken) in which the program on screen was opened or
     * changed, oldest first. The last one is where it stands in the conversation.
     */
    val programTurns: List<Int> = emptyList(),
    val sources: LiveSources = LiveSources(),
    /** How much the model thinks before writing a screen: `none`, `low`, `high`, or null for the endpoint's own setting. */
    val thinking: String? = null,
    /** Screens asked for from now on may draw their 3D with three.js. */
    val sceneScripts: Boolean = false,
    val knowledge: String = "",
    val knowledgeNote: String = "",
    val renewing: Boolean = false,
    /** True while conversations run on the phone ([LocalLiveBackend]) instead of the service. */
    val local: Boolean = false,
    /** Whether this app can run conversations on the phone at all. */
    val canRunLocally: Boolean = false,
    val provider: VoiceProvider = VoiceProvider.GEMINI,
    val availableProviders: List<VoiceProvider> = listOf(VoiceProvider.GEMINI),
    /** Every voice this app has, in settings order; [availableProviders] are those usable where conversations run. */
    val voices: List<VoiceProvider> = emptyList(),
    val voiceState: VoiceState = VoiceState.IDLE,
    val voiceDetail: String = "",
    val muted: Boolean = false,
) {
    /** This state with the program opened or changed in the turn the conversation is in. */
    internal fun withProgramChanged(): AegisLiveUiState {
        val turn = lines.count { it.role == ChatRole.USER }
        return copy(hasProgram = true, programTurns = programTurns - turn + turn)
    }

    val activeProfile: LiveProfile? get() = profiles.firstOrNull { it.id == profileId }
    val voiceLive: Boolean
        get() = voiceState == VoiceState.CONNECTING || voiceState == VoiceState.LISTENING || voiceState == VoiceState.SPEAKING
}

internal enum class Mounted { MOUNTED, FAILED, REPLACED }

/** The thinking levels the service takes, besides null for the endpoint's own setting. */
internal val THINKING_LEVELS = listOf("none", "low", "high")

/** Thin abstraction over [AegisLiveSurfaceHost] so [AegisLiveController] can be unit-tested on JVM. */
interface LiveProgramSurface {
    val jobId: String?
    fun show(artifact: LiveArtifact)
    fun setInput(name: String, value: JsonElement): Boolean
    fun clear()
}

/**
 * State holder and orchestrator for the Aegis Live screen, mirroring `AegisLive.tsx`:
 * conversation lifecycle, SSE reconnection + 404 session renewal, program ordering & mount gate,
 * throttled `/ui-event` forwarding, and voice tool handling (`ask_agent` / `set_ui_value`).
 */
class AegisLiveController(
    initialOrigin: String = LiveClient.EMULATOR_DEV_ORIGIN,
    private val isChinese: () -> Boolean,
    private val voiceFactories: Map<VoiceProvider, (VoiceOptions) -> VoiceSession>,
    private val clientFactory: (origin: String, token: String) -> LiveBackend = ::LiveClient,
    /** Conversations on the phone; null when this app cannot run them. */
    private val localBackend: (() -> LiveBackend)? = null,
    /** Whether the last visit ran on the phone, and where a new choice is kept. */
    private val savedLocal: () -> Boolean = { false },
    private val onLocalSaved: (Boolean) -> Unit = {},
    /** The voice chosen on an earlier visit, one choice for the phone and the service, and where a new one is kept. */
    private val savedProvider: () -> VoiceProvider? = { null },
    private val onProviderSaved: (VoiceProvider) -> Unit = {},
    /** [VoiceProvider.DEVICE] with the service: hears and speaks on the phone around the service's desk. */
    private val phoneDesk: ((DeskTransport) -> DeskTransport)? = null,
    /**
     * The token kept for exactly this service address ([tokenKey]), or "" when none is. It is the
     * only token ever sent there: one kept for another address, typed in or passed at launch, never is.
     */
    private val savedToken: (origin: String) -> String = { "" },
    /** Hears a token the user entered for [origin], so the app can keep it for that address. */
    private val onTokenSaved: (origin: String, token: String) -> Unit = { _, _ -> },
    /** The thinking chosen on an earlier visit, and where a new choice is kept. */
    private val savedThinking: () -> String? = { null },
    private val onThinkingSaved: (String?) -> Unit = {},
    /** Whether an earlier visit let screens draw with three.js, and where a new choice is kept. */
    private val savedSceneScripts: () -> Boolean = { false },
    private val onSceneScriptsSaved: (Boolean) -> Unit = {},
    private val micKeepAlive: MicKeepAlive = NoOpMicKeepAlive,
    /** Where the reason a program failed goes, for whoever is debugging (logcat in the app). */
    private val logWarning: (String) -> Unit = {},
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
) {
    /** The Playground service; [client] is it, or [localClient] while conversations run on the phone. */
    private var service: LiveBackend = (usableOrigin(initialOrigin) ?: LiveClient.EMULATOR_DEV_ORIGIN)
        .let { origin -> clientFactory(origin, savedToken(origin)) }
    private val localClient: LiveBackend? by lazy { localBackend?.invoke() }
    private var client: LiveBackend = if (localBackend != null && savedLocal()) localClient!! else service
    private var surface: LiveProgramSurface? = null
    private var chosenProvider: VoiceProvider? = savedProvider()

    private val _ui = MutableStateFlow(
        AegisLiveUiState(
            origin = service.origin,
            token = service.token,
            thinking = savedThinking()?.takeIf { it in THINKING_LEVELS },
            sceneScripts = savedSceneScripts(),
            local = client !== service,
            canRunLocally = localBackend != null,
        )
    )
    val ui: StateFlow<AegisLiveUiState> = _ui.asStateFlow()

    init {
        applyVoices()
    }

    private var conversation = 0L
    /** The last conversation in which this app asked for three.js. A service cannot bring it in by itself. */
    private var scenesAskedIn = -1L
    private var nextLineId = 1L
    private var currentSession = ""
    private var currentInputs: List<UiInput> = emptyList()
    private var voice: VoiceSession? = null
    private var voiceState: VoiceState = VoiceState.IDLE
    private var lastUserTranscript = ""
    private var heardAtMs = 0L
    private var chosenLocal = false
    private var chosenWeb = false
    private var knowledgeTouched = false

    private val drawn = LinkedHashMap<String, CompletableDeferred<Mounted>>()
    // One Thinking choice at a time, so a quick Off then High cannot arrive High then Off.
    private val thinkingLock = Mutex()
    private val orderJobs = ArrayList<String>()
    private var shownIndex = -1

    private var streamJob: Job? = null
    private var streamSession = ""
    private var streamOpenSignal: CompletableDeferred<Unit> = CompletableDeferred()
    private var streamIsOpen = false
    private var streamLost = false
    private var lastEventAtMs = 0L
    private var silenceJob: Job? = null

    private var renewingSession: String? = null
    private var renewingDone: CompletableDeferred<Unit>? = null

    private val unsentJobs = HashSet<String>()
    private val quietSlots = HashMap<String, QuietSlot>()

    private class QuietSlot(var job: Job, var latest: (() -> Unit)? = null)

    fun attachSurface(target: LiveProgramSurface?) {
        surface = target
    }

    fun start() {
        loadProfilesAndBegin(preferredProfile = null)
    }

    fun onHostForegrounded() {
        micKeepAlive.setForeground(true)
    }

    fun onHostBackgrounded() {
        micKeepAlive.setForeground(false)
    }

    fun dispose() {
        // Close keep-alive first so tearing down an active call never spins up a standby recorder.
        micKeepAlive.close()
        closeVoiceSession(voice)
        voice = null
        streamJob?.cancel()
        silenceJob?.cancel()
        quietSlots.values.forEach { it.job.cancel() }
        quietSlots.clear()
        surface?.clear()
        scope.cancel()
    }

    fun updateText(value: String) {
        _ui.update { it.copy(text = value.take(2000)) }
    }

    /** One choice for both places: a voice the phone cannot run keeps its place for the service. */
    fun selectProvider(next: VoiceProvider) {
        if (_ui.value.voiceLive || next !in _ui.value.availableProviders) return
        chosenProvider = next
        onProviderSaved(next)
        _ui.update { it.copy(provider = next) }
    }

    /** The voices where conversations run now, and the chosen one, or the first, among them. */
    private fun applyVoices() {
        val local = _ui.value.local
        val available = VOICE_ORDER.filter { it in voiceFactories && (!local || runsOnPhone(it)) }
        val pick = chosenProvider?.takeIf { it in available } ?: available.firstOrNull() ?: VoiceProvider.GEMINI
        _ui.update { it.copy(availableProviders = available, voices = VOICE_ORDER.filter { v -> v in voiceFactories }, provider = pick) }
    }

    /** Runs conversations on the phone from now on; starts one when none is running. */
    fun useLocal() {
        val local = localClient ?: return
        if (_ui.value.local) {
            if (currentSession.isBlank()) loadProfilesAndBegin(preferredProfile = null)
            return
        }
        endConversation()
        client = local
        _ui.update { it.copy(local = true, problem = null) }
        onLocalSaved(true)
        applyVoices()
        loadProfilesAndBegin(preferredProfile = null)
    }

    /**
     * Runs conversations on the service at [origin] from now on, with [token] (blank: the one kept
     * for that address). Nothing restarts when that is already where they run.
     */
    fun useService(origin: String, token: String) {
        val cleaned = usableOrigin(origin)
        if (cleaned == null) {
            _ui.update { it.copy(originError = t("Enter an address such as http://10.0.2.2:8200 or https://playground.example.com.", "请填写完整地址，例如 http://10.0.2.2:8200 或 https://playground.example.com。")) }
            return
        }
        val typed = token.trim()
        val nextToken = if (typed.isEmpty()) savedToken(cleaned) else LiveClient.usableToken(typed).orEmpty()
        if (typed.isNotEmpty() && nextToken.isEmpty()) {
            _ui.update { it.copy(tokenError = t("A token has no spaces or non-ASCII characters.", "口令里不能有空格或中文等字符。")) }
            return
        }
        if (typed.isNotEmpty()) onTokenSaved(cleaned, nextToken)
        val same = cleaned == service.origin && nextToken == service.token && !_ui.value.tokenRejected
        if (!_ui.value.local && same) return
        connect(cleaned, nextToken)
    }

    /** Applies to screens started from now on; a session started later is told when it starts. */
    fun chooseThinking(level: String?) {
        val next = level?.takeIf { it in THINKING_LEVELS }
        val before = _ui.value.thinking
        if (next == before) return
        keepThinking(next)
        val activeSession = currentSession
        if (activeSession.isNotBlank()) sendThinking(activeSession, next, before)
    }

    /** Goes with every request, so it applies to screens asked for from now on. */
    fun chooseSceneScripts(on: Boolean) {
        if (on == _ui.value.sceneScripts) return
        _ui.update { it.copy(sceneScripts = on) }
        onSceneScriptsSaved(on)
    }

    private fun keepThinking(level: String?) {
        _ui.update { it.copy(thinking = level) }
        onThinkingSaved(level)
    }

    /** Tells [session] the choice, one at a time; if it is refused, shows again what is in force. */
    private fun sendThinking(session: String, level: String?, before: String?) {
        val mine = conversation
        val activeClient = client
        scope.launch {
            thinkingLock.withLock {
                try {
                    activeClient.setThinking(session, level)
                } catch (error: Throwable) {
                    // An expired session tells nothing: the renewed one is started with the choice.
                    if (error is LiveError && error.expired) return@withLock
                    if (mine != conversation || client !== activeClient || currentSession != session || _ui.value.thinking != level) return@withLock
                    keepThinking(before)
                    say(ChatRole.ERROR, t("Thinking could not be changed: ${explain(error)}", "思考设置没能改：${explain(error)}"))
                }
            }
        }
    }

    /** Starts over in the same scenario: a new conversation without a program. */
    fun newConversation() {
        _ui.value.profileId?.let(::chooseProfile)
    }

    fun chooseProfile(id: String) {
        if (_ui.value.voiceLive) return
        _ui.update { it.copy(profileId = id) }
        scope.launch { begin(id) }
    }

    fun switchOrigin(newOrigin: String) {
        val cleaned = usableOrigin(newOrigin)
        if (cleaned == null) {
            // Said where it was typed; the service and conversation in use stay as they are.
            _ui.update { it.copy(originError = t("Enter an address such as http://10.0.2.2:8200 or https://playground.example.com.", "请填写完整地址，例如 http://10.0.2.2:8200 或 https://playground.example.com。")) }
            return
        }
        // The token in use stays with its own address: the new one gets only what was kept for it,
        // and the user enters it there when nothing was.
        connect(cleaned, savedToken(cleaned))
    }

    /** Uses [raw] as the studio token of the current address from now on, and keeps it for that address. */
    fun setToken(raw: String) {
        val cleaned = LiveClient.usableToken(raw)
        if (cleaned.isNullOrEmpty()) {
            _ui.update { it.copy(tokenError = t("A token has no spaces or non-ASCII characters.", "口令里不能有空格或中文等字符。")) }
            return
        }
        onTokenSaved(service.origin, cleaned)
        connect(service.origin, cleaned)
    }

    private fun connect(origin: String, token: String) {
        // The call, the event stream and the conversation belong to the old service or token: end
        // them now and drop their late answers.
        endConversation()
        service = clientFactory(origin, token)
        client = service
        if (_ui.value.local) onLocalSaved(false)
        _ui.update {
            it.copy(origin = service.origin, token = service.token, local = false, tokenRejected = false, tokenError = null, originError = null)
        }
        applyVoices()
        loadProfilesAndBegin(preferredProfile = _ui.value.profileId)
    }

    fun switchSource(local: Boolean? = null, web: Boolean? = null) {
        if (renewingSession != null) return
        val before = _ui.value.sources
        val next = LiveSources(local = local ?: before.local, web = web ?: before.web)
        if (local != null) chosenLocal = true
        if (web != null) chosenWeb = true
        _ui.update { it.copy(sources = next) }
        val activeSession = currentSession
        if (activeSession.isBlank()) return
        val mine = conversation
        val activeClient = client
        scope.launch {
            try {
                activeClient.setSources(activeSession, next.local, next.web)
            } catch (error: Throwable) {
                if (mine != conversation || client !== activeClient || currentSession != activeSession) return@launch
                _ui.update {
                    it.copy(
                        sources = LiveSources(
                            local = if (local != null) before.local else it.sources.local,
                            web = if (web != null) before.web else it.sources.web,
                        )
                    )
                }
                say(
                    ChatRole.ERROR,
                    t(
                        "The knowledge sources could not be changed: ${explain(error)}",
                        "知识来源没能切换：${explain(error)}",
                    ),
                )
            }
        }
    }

    fun updateKnowledge(value: String) {
        if (renewingSession != null) return
        knowledgeTouched = true
        _ui.update {
            it.copy(
                knowledge = value.take(50_000),
                knowledgeNote = t("Not saved yet", "还没保存"),
            )
        }
    }

    fun saveKnowledge() {
        val activeSession = currentSession
        if (activeSession.isBlank() || renewingSession != null) return
        val mine = conversation
        val activeClient = client
        val content = _ui.value.knowledge
        _ui.update { it.copy(knowledgeNote = t("Saving…", "正在保存……")) }
        scope.launch {
            try {
                activeClient.saveKnowledge(activeSession, content)
                if (mine == conversation && client === activeClient && currentSession == activeSession) {
                    _ui.update {
                        it.copy(
                            knowledgeNote = t(
                                "Saved (${content.length} characters)",
                                "已保存（${content.length} 字）",
                            )
                        )
                    }
                }
            } catch (error: Throwable) {
                if (mine == conversation && client === activeClient && currentSession == activeSession) {
                    _ui.update {
                        it.copy(knowledgeNote = t("Not saved: ${explain(error)}", "没存上：${explain(error)}"))
                    }
                }
            }
        }
    }

    fun sendTyped() {
        val words = _ui.value.text.trim()
        if (words.isEmpty() || currentSession.isBlank()) return
        _ui.update { it.copy(text = "") }
        say(ChatRole.USER, words)
        scope.launch {
            try {
                ask(words, "typed-${System.currentTimeMillis()}", transcript = null)
            } catch (error: Throwable) {
                if (unsentCode(error) == "replaced") return@launch
                val keepInput = isBusy(error) || unsentCode(error) == "offline"
                say(if (keepInput) ChatRole.NOTE else ChatRole.ERROR, explain(error))
                if (keepInput) {
                    _ui.update { if (it.text.isEmpty()) it.copy(text = words) else it }
                }
            }
        }
    }

    fun startVoice() {
        if (voice != null || currentSession.isBlank()) return
        val selected = _ui.value.provider
        val factory = voiceFactories[selected] ?: return
        // The phone's speech with the service: the service's DeepSeek desk replies, the phone hears and speaks.
        val phoneSpeechOnService = selected == VoiceProvider.DEVICE && !_ui.value.local
        val desk: DeskTransport = if (phoneSpeechOnService) phoneDesk?.invoke(client) ?: return else client
        fun asked(which: VoiceProvider) = if (phoneSpeechOnService && which == VoiceProvider.DEVICE) VoiceProvider.DEEPSEEK else which
        lateinit var created: VoiceSession
        created = factory(
            VoiceOptions(
                fetchToken = FetchToken { which, resume ->
                    val id = currentSession
                    try {
                        client.voiceToken(id, asked(which), resume)
                    } catch (error: Throwable) {
                        if (!isExpired(error) || voice !== created) throw error
                        if (currentSession == id || renewingSession == id) renew(id)
                        if (voice !== created) throw error
                        client.voiceToken(currentSession, asked(which), null)
                    }
                },
                callbacks = object : VoiceCallbacks {
                    override fun onState(state: VoiceState, detail: String?) {
                        voiceState = state
                        _ui.update {
                            it.copy(
                                voiceState = state,
                                voiceDetail = if (state == VoiceState.ERROR) detail.orEmpty() else "",
                            )
                        }
                        if (state == VoiceState.CLOSED || state == VoiceState.ERROR || state == VoiceState.IDLE) {
                            if (voice === created) voice = null
                            lastUserTranscript = ""
                        }
                    }

                    override fun onToolCall(call: ToolCall) {
                        handleToolCall(created, call)
                    }

                    override fun onTranscript(role: Speaker, text: String, final: Boolean) {
                        if (role == Speaker.USER && text.isNotBlank()) {
                            lastUserTranscript = text.trim()
                            heardAtMs = System.currentTimeMillis()
                        } else if (role == Speaker.ASSISTANT && final) {
                            lastUserTranscript = ""
                        }
                        say(if (role == Speaker.USER) ChatRole.USER else ChatRole.ASSISTANT, text, final)
                    }
                },
                postOffer = client::postOffer,
                desk = desk,
            )
        )
        voice = created
        _ui.update { it.copy(muted = false) }
        created.start()
    }

    fun stopVoice() {
        closeVoiceSession(voice)
    }

    private fun closeVoiceSession(target: VoiceSession?) {
        when (target) {
            is OpenAiVoice -> target.close()
            else -> target?.stop()
        }
    }

    fun toggleVoice() {
        if (voice != null) stopVoice() else startVoice()
    }

    fun setMuted(muted: Boolean) {
        voice?.setMuted(muted)
        _ui.update { it.copy(muted = muted) }
    }

    fun voiceLevels(): VoiceLevels? = voice?.levels()

    // ---- Surface callbacks ------------------------------------------------------------------

    fun onSurfaceEvent(jobId: String, event: SurfaceEvent) {
        forward(jobId, event.kind, event.name, event.data)
    }

    fun onSurfaceStatus(jobId: String, status: String) {
        when {
            status == "ready" -> {
                drawn[jobId]?.complete(Mounted.MOUNTED)
                // The program's own Retry button may start what had failed.
                _ui.update { if (it.banner == couldNotStart()) it.copy(banner = null) else it }
            }
            status == "failed" || status.startsWith("failed:") || status == "fallback" -> {
                // The banner stays short; the reason goes to the log for whoever is debugging.
                logWarning("program $jobId: $status")
                drawn[jobId]?.complete(Mounted.FAILED)
                _ui.update { it.copy(banner = couldNotStart()) }
            }
            status == "disposed" -> drawn[jobId]?.complete(Mounted.REPLACED)
        }
    }

    private fun couldNotStart() = LiveBanner(t("This interface could not start.", "这个界面没能跑起来。"), bad = true)

    // ---- Internals --------------------------------------------------------------------------

    private fun loadProfilesAndBegin(preferredProfile: String?) {
        // The answer belongs to the service and conversation it was asked for: after a switch of
        // address (or a newer request), a late one, success or failure, changes nothing.
        val askedClient = client
        val askedConversation = conversation
        fun stillCurrent() = client === askedClient && conversation == askedConversation
        scope.launch {
            var listed = emptyList<LiveProfile>()
            var preferred = "default"
            try {
                val found = askedClient.profiles(language = languageCode())
                listed = found.profiles
                if (!found.default.isNullOrBlank()) preferred = found.default
            } catch (error: Throwable) {
                if (!stillCurrent()) return@launch
                if (error is LiveError && error.status != 404) {
                    _ui.update { it.copy(problem = explain(error), session = "", tokenRejected = error.tokenRejected) }
                    return@launch
                }
            }
            if (!stillCurrent()) return@launch
            val first = listed.firstOrNull { it.id == preferredProfile }
                ?: listed.firstOrNull { it.id == preferred }
                ?: listed.firstOrNull()
            _ui.update { it.copy(profiles = listed, profileId = first?.id) }
            begin(first?.id)
        }
    }

    /** Ends the conversation on screen: its call, event stream, programs and lines. Late answers to it are dropped. */
    private fun endConversation() {
        ++conversation
        closeVoiceSession(voice)
        voice = null
        currentSession = ""
        currentInputs = emptyList()
        lastUserTranscript = ""
        unsentJobs.clear()
        quietSlots.values.forEach { it.job.cancel() }
        quietSlots.clear()
        drawn.values.forEach { it.complete(Mounted.REPLACED) }
        drawn.clear()
        orderJobs.clear()
        shownIndex = -1
        surface?.clear()
        knowledgeTouched = false
        stopStream()
        _ui.update {
            it.copy(
                session = "",
                lines = emptyList(),
                banner = null,
                handedOff = false,
                hasProgram = false,
                programTurns = emptyList(),
                waiting = 0,
                problem = null,
                knowledge = "",
                knowledgeNote = "",
                renewing = false,
            )
        }
    }

    private suspend fun begin(wantedProfile: String?) {
        endConversation()
        val mine = conversation
        try {
            val nowSources = _ui.value.sources
            val profileHasLocal = _ui.value.profiles.firstOrNull { it.id == wantedProfile }?.hasLocal == true
            val effectiveLocal = if (chosenLocal) nowSources.local else profileHasLocal
            val effectiveWeb = if (chosenWeb) nowSources.web else true
            val sentThinking = _ui.value.thinking
            val started = client.startSession(
                profile = wantedProfile,
                local = effectiveLocal,
                web = effectiveWeb,
                language = languageCode(),
                thinking = sentThinking,
            )
            if (mine != conversation) return
            currentSession = started.id
            // Chosen while the conversation was starting, when there was no session to tell.
            if (_ui.value.thinking != sentThinking) sendThinking(started.id, _ui.value.thinking, sentThinking)
            _ui.update {
                it.copy(
                    session = started.id,
                    sources = LiveSources(local = effectiveLocal, web = effectiveWeb),
                )
            }
            startStream(started.id)
            scope.launch {
                val doc = runCatching { client.readKnowledge(started.id) }.getOrNull() ?: return@launch
                if (mine == conversation && !knowledgeTouched) {
                    _ui.update { it.copy(knowledge = doc) }
                }
            }
        } catch (error: Throwable) {
            if (mine == conversation) {
                _ui.update { it.copy(problem = explain(error), tokenRejected = (error as? LiveError)?.tokenRejected == true) }
            }
        }
    }

    private fun startStream(sessionId: String) {
        stopStream()
        streamSession = sessionId
        streamOpenSignal = CompletableDeferred()
        streamIsOpen = false
        streamLost = false
        streamJob = scope.launch {
            var failures = 0
            while (currentSession == sessionId) {
                try {
                    client.events(sessionId, onOpen = {
                        scope.launch {
                            if (streamSession == sessionId) {
                                failures = 0
                                streamLost = false
                                streamIsOpen = true
                                streamOpenSignal.complete(Unit)
                            }
                        }
                    }).collect { event ->
                        if (currentSession != sessionId) return@collect
                        lastEventAtMs = System.currentTimeMillis()
                        handleServerEvent(event)
                    }
                } catch (error: Throwable) {
                    if (currentSession != sessionId) return@launch
                    streamIsOpen = false
                    streamOpenSignal = CompletableDeferred()
                    if (isExpired(error)) {
                        streamLost = true
                        return@launch
                    }
                    if (failures < REOPEN_AFTER_MS.size) {
                        delay(REOPEN_AFTER_MS[failures++])
                        continue
                    }
                    streamLost = true
                    // An interface being built is not heard of again either, also after its request's answer.
                    endBuilding()
                    if (_ui.value.waiting > 0) {
                        _ui.update { it.copy(waiting = 0) }
                        say(
                            ChatRole.NOTE,
                            t(
                                "The connection to the assistant was lost, so the answer to your last request cannot arrive. Ask again to reconnect.",
                                "和助手的连接断了，上一句的回答收不到了。再问一次会重新连接。",
                            ),
                        )
                    }
                    return@launch
                }
            }
        }
    }

    private fun stopStream() {
        streamJob?.cancel()
        streamJob = null
        streamSession = ""
        streamIsOpen = false
        streamOpenSignal = CompletableDeferred()
    }

    private suspend fun waitForStreamOpen(sessionId: String) {
        if (streamSession != sessionId) startStream(sessionId)
        if (!streamIsOpen) {
            withTimeoutOrNull(3_000L) { streamOpenSignal.await() }
        }
    }

    private suspend fun renew(expiredSessionId: String) {
        if (renewingSession == expiredSessionId && renewingDone != null) {
            renewingDone?.await()
            return
        }
        if (currentSession != expiredSessionId) {
            throw LiveError(0, "the conversation was replaced", "replaced")
        }
        val deferred = CompletableDeferred<Unit>()
        renewingSession = expiredSessionId
        renewingDone = deferred
        _ui.update { it.copy(renewing = true) }
        try {
            val mine = conversation
            val activeClient = client
            val initial = _ui.value
            val requestedSources = initial.sources
            val started = activeClient.startSession(
                profile = initial.profileId,
                local = requestedSources.local,
                web = requestedSources.web,
                language = languageCode(),
                thinking = initial.thinking,
            )
            if (mine != conversation || client !== activeClient || currentSession != expiredSessionId) {
                throw LiveError(0, "the conversation was replaced", "replaced")
            }
            currentSession = started.id
            currentInputs = emptyList()
            _ui.update { it.copy(session = started.id) }
            if (_ui.value.thinking != initial.thinking) sendThinking(started.id, _ui.value.thinking, initial.thinking)
            startStream(started.id)
            // Re-read live switches and local knowledge after `startSession` resolves so any change
            // made while renewal was in flight lands on the renewed session.
            val liveSources = _ui.value.sources
            if (liveSources != requestedSources) {
                runCatching { activeClient.setSources(started.id, liveSources.local, liveSources.web) }
                if (mine != conversation || client !== activeClient || currentSession != started.id) {
                    throw LiveError(0, "the conversation was replaced", "replaced")
                }
            }
            val touched = knowledgeTouched
            val freshKnowledge = _ui.value.knowledge
            if (touched) {
                var sent = freshKnowledge
                while (true) {
                    runCatching { activeClient.saveKnowledge(started.id, sent) }
                    if (mine != conversation || client !== activeClient || currentSession != started.id) {
                        throw LiveError(0, "the conversation was replaced", "replaced")
                    }
                    val latest = _ui.value.knowledge
                    if (!knowledgeTouched || latest == sent) break
                    sent = latest
                }
            } else {
                scope.launch {
                    val doc = runCatching { activeClient.readKnowledge(started.id) }.getOrNull() ?: return@launch
                    if (mine == conversation && client === activeClient && currentSession == started.id && !knowledgeTouched) {
                        _ui.update { it.copy(knowledge = doc) }
                    }
                }
            }
            if (mine != conversation || client !== activeClient || currentSession != started.id) {
                throw LiveError(0, "the conversation was replaced", "replaced")
            }
            say(
                ChatRole.NOTE,
                t(
                    "The earlier conversation had expired, so this continues in a new one. The assistant does not remember what was said before.",
                    "之前的对话已经过期，现在接着开了一个新的。助手不记得之前说过的内容。",
                ),
            )
            deferred.complete(Unit)
        } catch (error: Throwable) {
            deferred.completeExceptionally(error)
            throw error
        } finally {
            if (renewingSession == expiredSessionId) {
                renewingSession = null
                renewingDone = null
                _ui.update { it.copy(renewing = false) }
            }
        }
    }

    private suspend fun ask(request: String, callId: String, transcript: String?): String {
        val words = request.trim()
        if (words.isEmpty() || currentSession.isBlank()) throw IllegalArgumentException("empty")
        val heard = transcript?.trim()?.takeIf { it.isNotEmpty() && it != words }
        val mine = conversation

        suspend fun sendOnce(sessionId: String): String {
            if (streamLost) {
                streamLost = false
                startStream(sessionId)
            }
            waitForStreamOpen(sessionId)
            if (mine != conversation) throw LiveError(0, "the conversation was replaced", "replaced")
            if (!streamIsOpen) {
                try {
                    client.readKnowledge(sessionId)
                } catch (error: Throwable) {
                    if (isExpired(error)) throw error
                }
                throw LiveError(0, "the event stream is down", "offline")
            }
            lastEventAtMs = System.currentTimeMillis()
            val scenes = _ui.value.sceneScripts
            if (scenes) scenesAskedIn = conversation
            return client.turn(sessionId, callId, words, heard, scenes)
        }

        incrementWaiting()
        // A failure of an earlier request no longer applies to this one.
        _ui.update { it.copy(handedOff = true, banner = it.banner?.takeUnless { banner -> banner.bad }) }
        return try {
            val id = currentSession
            try {
                sendOnce(id)
            } catch (error: Throwable) {
                if (!isExpired(error)) throw error
                if (currentSession == id || renewingSession == id) renew(id)
                sendOnce(currentSession)
            }
        } catch (error: Throwable) {
            if (mine != conversation) throw LiveError(0, "the conversation was replaced", "replaced")
            decrementWaiting()
            _ui.update { it.copy(handedOff = false) }
            throw error
        }
    }

    internal fun handleServerEvent(event: JsonObject) {
        val type = event.str("type") ?: return
        when (type) {
            "say" -> {
                val text = event.str("text") ?: return
                val jobId = event.str("job_id")
                val pending = jobId?.let { drawn[it] }
                if (pending == null) {
                    tellVoice(text)
                    return
                }
                val mine = conversation
                scope.launch {
                    val result = pending.await()
                    if (mine != conversation) return@launch
                    when (result) {
                        Mounted.MOUNTED -> if (surface?.jobId == jobId) tellVoice(text)
                        Mounted.FAILED -> tellVoice(NOT_SHOWN_VOICE_NOTICE)
                        Mounted.REPLACED -> Unit
                    }
                }
            }

            "set" -> {
                // The agent set an adjustable input in words: checked and applied like a value the
                // voice model set, and only on the program it was meant for.
                val jobId = event.str("job_id") ?: return
                val args = buildJsonObject {
                    event["name"]?.let { put("name", it) }
                    event["value"]?.let { put("value", it) }
                }
                val apply = {
                    val result = applySetUiValue(args)
                    if (result.str("status") != "ok") {
                        val name = args.str("name").orEmpty()
                        val reason = result.str("reason").orEmpty()
                        say(ChatRole.NOTE, t("$name was not changed: $reason", "$name 没有改：$reason"))
                    }
                }
                val pending = drawn[jobId]
                if (pending == null) {
                    if (surface?.jobId == jobId) apply()
                    return
                }
                // A surface can expose the job ID before it is ready to accept input.
                // Wait for the mount result and make sure this program is still on screen.
                val mine = conversation
                scope.launch {
                    if (pending.await() == Mounted.MOUNTED && mine == conversation && surface?.jobId == jobId) apply()
                }
            }

            "transcript" -> {
                // A follow-up to something done on a screen is not the answer to a request in flight.
                val followUp = (event["follow_up"] as? JsonPrimitive)?.booleanOrNull == true
                if (!followUp) {
                    decrementWaiting()
                    _ui.update { it.copy(handedOff = false) }
                }
                val text = event.str("text") ?: return
                say(ChatRole.AGENT, text)
            }

            "ui" -> {
                val jobId = event.str("job_id") ?: return
                when (event.str("status")) {
                    "started" -> {
                        placeOf(jobId)
                        _ui.update { it.copy(handedOff = false) }
                        val title = event.str("title")
                        _ui.update {
                            it.copy(
                                banner = LiveBanner(
                                    text = if (!title.isNullOrBlank()) t("Building: $title…", "正在做：$title……")
                                    else t("Building the interface…", "正在做界面……"),
                                    bad = false,
                                )
                            )
                        }
                        // After the banner: started by a button on a screen, nothing else keeps the watch.
                        ensureSilenceWatchdog()
                    }

                    "ready" -> {
                        _ui.update { it.copy(handedOff = false) }
                        val at = placeOf(jobId)
                        if (at < shownIndex) {
                            drawn[jobId] = CompletableDeferred(Mounted.REPLACED)
                            return
                        }
                        shownIndex = at
                        drawn.values.forEach { it.complete(Mounted.REPLACED) }
                        val mounted = CompletableDeferred<Mounted>()
                        drawn[jobId] = mounted
                        scope.launch {
                            delay(MOUNT_LIMIT_MS)
                            mounted.complete(Mounted.FAILED)
                        }
                        val nextInputs = parseInputs(event["inputs"] as? JsonArray)
                        val mine = conversation
                        val activeSession = currentSession
                        scope.launch {
                            try {
                                val artifact = client.artifact(activeSession, jobId)
                                if (mine != conversation || placeOf(jobId) < shownIndex) {
                                    mounted.complete(Mounted.REPLACED)
                                    return@launch
                                }
                                surface?.show(artifact.copy(sceneScripts = artifact.sceneScripts && scenesAskedIn == mine))
                                currentInputs = nextInputs
                                _ui.update { it.withProgramChanged().copy(banner = null) }
                            } catch (error: Throwable) {
                                mounted.complete(Mounted.FAILED)
                                if (mine == conversation) {
                                    _ui.update {
                                        it.copy(
                                            banner = LiveBanner(
                                                t(
                                                    "This interface could not be opened: ${explain(error)}",
                                                    "这个界面没能打开：${explain(error)}",
                                                ),
                                                bad = true,
                                            )
                                        )
                                    }
                                }
                            }
                        }
                    }

                    "failed" -> {
                        _ui.update { it.copy(handedOff = false) }
                        if (placeOf(jobId) < shownIndex) return
                        val reason = event.str("reason")
                        _ui.update {
                            it.copy(
                                banner = LiveBanner(
                                    text = if (!reason.isNullOrBlank()) t("This interface was not built: $reason", "这个界面没做出来：$reason")
                                    else t("This interface was not built.", "这个界面没做出来。"),
                                    bad = true,
                                )
                            )
                        }
                    }
                }
            }
        }
    }

    internal fun handleToolCall(session: VoiceSession, call: ToolCall) {
        when (call.name) {
            "ask_agent" -> {
                val request = call.args.str("request").orEmpty()
                // The turn's words when the session hands them with the call (DeepSeek, whose calls
                // may come a minute after the words); otherwise words heard in the last 10 s.
                val heard = call.transcript ?: if (System.currentTimeMillis() - heardAtMs < 10_000L) lastUserTranscript else ""
                lastUserTranscript = ""
                scope.launch {
                    try {
                        val jobId = ask(request, call.id, heard)
                        session.respondTool(call.id, buildJsonObject {
                            put("status", "started")
                            put("job_id", jobId)
                        })
                    } catch (error: Throwable) {
                        session.respondTool(call.id, buildJsonObject {
                            put("status", "failed")
                            put("reason", explain(error))
                        })
                    }
                }
            }

            "set_ui_value" -> {
                val result = applySetUiValue(call.args)
                session.respondTool(call.id, result)
            }

            else -> {
                session.respondTool(call.id, buildJsonObject {
                    put("status", "rejected")
                    put("reason", "unknown tool ${call.name}")
                })
            }
        }
    }

    internal fun applySetUiValue(args: JsonObject): JsonObject {
        val jobId = surface?.jobId
        val givenName = args.str("name").orEmpty()
        val input = findUiInput(currentInputs, givenName)
        if (input == null || jobId == null) {
            return buildJsonObject {
                put("status", "rejected")
                put(
                    "reason",
                    if (currentInputs.isNotEmpty()) {
                        "no adjustable value with that name; call again with one of the names in `available`"
                    } else {
                        "the current screen has no adjustable values"
                    },
                )
                put("available", buildJsonArray {
                    for (item in currentInputs) {
                        add(buildJsonObject {
                            put("name", item.name)
                            put("description", item.description.orEmpty())
                        })
                    }
                })
            }
        }

        val parsed = parseUiInputValue(input, args["value"])
        if (parsed.error != null) return parsed.error
        val nextValue = parsed.value!!
        if (surface?.setInput(input.name, nextValue) != true) {
            return buildJsonObject {
                put("status", "rejected")
                put("reason", "the program does not take this value from outside")
            }
        }
        input.value = nextValue
        _ui.update { it.withProgramChanged() }
        forward(jobId, "set", input.name, nextValue)
        return buildJsonObject {
            put("status", "ok")
            put("name", input.name)
            put("value", nextValue)
        }
    }

    private fun forward(jobId: String, kind: String, name: String, data: JsonElement?) {
        fun stopped() = jobId in unsentJobs
        if (stopped()) return
        val key = "$kind:$name"
        val sendNow: () -> Unit = {
            if (!stopped()) {
                val activeSession = currentSession
                if (activeSession.isNotBlank()) {
                    scope.launch {
                        try {
                            client.uiEvent(activeSession, jobId, kind, name, data)
                        } catch (error: Throwable) {
                            if (isExpired(error)) unsentJobs += jobId
                        }
                    }
                }
            }
        }

        val existing = quietSlots[key]
        if (existing != null) {
            existing.latest = sendNow
            return
        }
        sendNow()
        lateinit var slot: QuietSlot
        val timer = scope.launch {
            delay(400)
            quietSlots.remove(key)
            slot.latest?.invoke()
        }
        slot = QuietSlot(timer)
        quietSlots[key] = slot
    }

    private fun tellVoice(text: String) {
        val active = voice ?: return
        if (voiceState != VoiceState.CLOSED && voiceState != VoiceState.ERROR && voiceState != VoiceState.IDLE) {
            active.say(text)
        }
    }

    private fun placeOf(jobId: String): Int {
        val index = orderJobs.indexOf(jobId)
        if (index >= 0) return index
        orderJobs.add(jobId)
        return orderJobs.lastIndex
    }

    private fun say(role: ChatRole, words: String, final: Boolean = true) {
        _ui.update { state ->
            val before = state.lines
            for (index in before.indices.reversed()) {
                val line = before[index]
                if (line.open && line.role == role) {
                    val updated = before.toMutableList()
                    updated[index] = line.copy(text = words, open = !final)
                    return@update state.copy(lines = updated)
                }
            }
            state.copy(lines = before + ChatLine(nextLineId++, role, words, open = !final))
        }
    }

    private fun incrementWaiting() {
        _ui.update { it.copy(waiting = it.waiting + 1) }
        ensureSilenceWatchdog()
    }

    private fun decrementWaiting() {
        var remaining = 0
        _ui.update {
            remaining = maxOf(0, it.waiting - 1)
            it.copy(waiting = remaining)
        }
        // The answer is in, but an interface it started may still be on its way: the watch then goes
        // on (it stops by itself once nothing is).
        if (remaining == 0 && !building()) {
            silenceJob?.cancel()
            silenceJob = null
        }
    }

    /** Something is on its way: an answer, or an interface said to be in the making. */
    private fun building(): Boolean = _ui.value.let { it.waiting > 0 || it.handedOff || it.banner?.bad == false }

    /** Nothing more will be heard about the requests in flight: the stage stops saying an interface is on its way. */
    private fun endBuilding() {
        _ui.update { it.copy(handedOff = false, banner = it.banner?.takeIf { banner -> banner.bad }) }
    }

    private fun ensureSilenceWatchdog() {
        if (silenceJob?.isActive == true) return
        silenceJob = scope.launch {
            while (building()) {
                delay(1_000)
                if (System.currentTimeMillis() - lastEventAtMs >= SILENCE_LIMIT_MS && building()) {
                    endBuilding()
                    if (_ui.value.waiting == 0) return@launch
                    _ui.update { it.copy(waiting = 0) }
                    say(
                        ChatRole.NOTE,
                        t(
                            "No answer has arrived for two minutes, so the page stopped waiting. Ask again.",
                            "两分钟没有等到回答，页面不再等了。可以再问一次。",
                        ),
                    )
                    return@launch
                }
            }
        }
    }

    private fun explain(error: Throwable): String = when {
        isBusy(error) -> t(
            "The assistant is still working on what you asked before, so this was not sent. Send it again when it has answered.",
            "上一句还在处理，这一句没有发出去。等助手答完再发一次。",
        )
        unsentCode(error) == "offline" -> t(
            "The connection to the assistant is down, so this was not sent. Try again in a moment.",
            "和助手的连接还没恢复，这一句没有发出去。过一会儿再试。",
        )
        error is LiveError && error.tokenRejected -> t(
            "The service did not accept the token. Enter it in Settings.",
            "服务没有接受这个口令，请在设置里填写。",
        )
        else -> error.message ?: error.javaClass.simpleName
    }

    private fun languageCode(): String = if (isChinese()) "zh" else "en"

    private fun t(en: String, zh: String): String = if (isChinese()) zh else en

    companion object {
        private val REOPEN_AFTER_MS = longArrayOf(1_000, 2_000, 5_000, 10_000)
        private const val SILENCE_LIMIT_MS = 120_000L
        private const val MOUNT_LIMIT_MS = 20_000L
        private const val NOT_SHOWN_VOICE_NOTICE =
            "[UI] The interface could not be shown on this device. Tell the user briefly; they can ask again."
    }
}

/** The voices in the order settings list them. */
internal val VOICE_ORDER = listOf(VoiceProvider.DEVICE, VoiceProvider.DEEPSEEK, VoiceProvider.OPENAI, VoiceProvider.GEMINI)

/** Whether a voice works with no service: the phone's speech, and DeepSeek's called from the phone. */
internal fun runsOnPhone(provider: VoiceProvider): Boolean = provider == VoiceProvider.DEVICE || provider == VoiceProvider.DEEPSEEK

private fun isExpired(error: Throwable): Boolean = error is LiveError && error.expired
private fun isBusy(error: Throwable): Boolean = error is LiveError && error.busy
private fun unsentCode(error: Throwable): String? = (error as? LiveError)?.takeIf { it.status == 0 }?.code
private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

internal fun parseInputs(array: JsonArray?): List<UiInput> {
    if (array == null) return emptyList()
    return array.mapNotNull { item ->
        val obj = item as? JsonObject ?: return@mapNotNull null
        val name = obj.str("name") ?: return@mapNotNull null
        UiInput(
            name = name,
            type = obj.str("type") ?: "string",
            description = obj.str("description"),
            min = (obj["min"] as? JsonPrimitive)?.doubleOrNull,
            max = (obj["max"] as? JsonPrimitive)?.doubleOrNull,
            step = (obj["step"] as? JsonPrimitive)?.doubleOrNull,
            options = (obj["options"] as? JsonArray)?.toList().orEmpty(),
            value = obj["value"],
        )
    }
}

/**
 * Matches the voice model's spoken/shortened input name against the program's declared inputs,
 * mirroring `findInput()` in `AegisLive.tsx`.
 */
internal fun findUiInput(inputs: List<UiInput>, given: String): UiInput? {
    fun plain(text: String): String = text.lowercase().replace(Regex("[\\s_\\-()（）]"), "")
    val want = plain(given)
    if (want.isEmpty()) return null
    fun only(predicate: (UiInput) -> Boolean): UiInput? {
        val found = inputs.filter(predicate)
        return if (found.size == 1) found[0] else null
    }
    return inputs.firstOrNull { it.name == given }
        ?: only { plain(it.name) == want }
        ?: only { plain(it.description.orEmpty()) == want }
        ?: only { plain(it.name).contains(want) || want.contains(plain(it.name)) }
        ?: only {
            val about = plain(it.description.orEmpty())
            about.isNotEmpty() && (about.contains(want) || want.contains(about))
        }
}

internal data class ParsedInputValue(val value: JsonElement? = null, val error: JsonObject? = null)

internal fun parseUiInputValue(input: UiInput, raw: JsonElement?): ParsedInputValue {
    val primitive = raw as? JsonPrimitive
    val rawText = primitive?.contentOrNull ?: raw?.toString().orEmpty()
    return when (input.type) {
        "number" -> {
            val number = primitive?.doubleOrNull ?: rawText.toDoubleOrNull()
            if (number == null || !number.isFinite() ||
                (input.min != null && number < input.min) ||
                (input.max != null && number > input.max)
            ) {
                ParsedInputValue(
                    error = buildJsonObject {
                        put("status", "rejected")
                        put("reason", "out of range")
                        if (input.min != null) put("min", input.min)
                        if (input.max != null) put("max", input.max)
                    }
                )
            } else {
                ParsedInputValue(value = JsonPrimitive(number))
            }
        }

        "boolean" -> {
            val bool = primitive?.booleanOrNull
            if (bool != null) {
                ParsedInputValue(value = JsonPrimitive(bool))
            } else {
                when (rawText.trim().lowercase()) {
                    "true", "on", "开", "1" -> ParsedInputValue(value = JsonPrimitive(true))
                    "false", "off", "关", "0" -> ParsedInputValue(value = JsonPrimitive(false))
                    else -> ParsedInputValue(
                        error = buildJsonObject {
                            put("status", "rejected")
                            put("reason", "expected true or false")
                        }
                    )
                }
            }
        }

        "enum" -> {
            val match = input.options.firstOrNull { option ->
                val optionText = (option as? JsonPrimitive)?.contentOrNull ?: option.toString()
                optionText == rawText
            }
            if (match == null) {
                ParsedInputValue(
                    error = buildJsonObject {
                        put("status", "rejected")
                        put("reason", "not one of the options")
                        put("options", JsonArray(input.options))
                    }
                )
            } else {
                ParsedInputValue(value = match)
            }
        }

        else -> ParsedInputValue(value = if (raw == null || raw is JsonNull) JsonPrimitive("") else JsonPrimitive(rawText))
    }
}

/**
 * [raw] as a service address (`http(s)://host[:port]`, without a trailing slash), or null when it
 * is not one: a missing scheme, another scheme, or no host.
 */
internal fun usableOrigin(raw: String): String? {
    val cleaned = raw.trim().trimEnd('/')
    val url = cleaned.toHttpUrlOrNull() ?: return null
    if (url.host.isBlank() || !(cleaned.startsWith("http://") || cleaned.startsWith("https://"))) return null
    return cleaned
}
