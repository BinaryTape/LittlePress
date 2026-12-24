package ai.littlepress.demo.live

import ai.littlepress.demo.ProgramLook
import android.content.Context
import android.util.Log
import kotlinx.serialization.json.JsonElement

/**
 * The Aegis conversation with the program it has running. It belongs to the app and not to the
 * Aegis screen, so going to Chat and back finds both as they were left. [AegisLiveScreen] ends a
 * call and gives the microphone back when it leaves.
 */
internal class AegisSession(context: Context, initialOrigin: String, look: ProgramLook) {
    private val appContext = context.applicationContext
    private val settings = appContext.getSharedPreferences("aegis_live_settings", Context.MODE_PRIVATE)
    private val microphone = LiveMicKeepAlive(appContext)
    private val phoneSpeech = AndroidPhoneSpeech(appContext)
    private fun chinese() = appContext.resources.configuration.locales[0].language == "zh"

    /** What the program draws with; a new one redraws the running program in place. */
    var look: ProgramLook = look
        set(value) {
            if (field === value) return
            field = value
            surface.updateEnvironment()
        }

    val controller = AegisLiveController(
        initialOrigin = initialOrigin,
        localBackend = { localLiveBackend(appContext, phoneSpeech) },
        savedLocal = { settings.getBoolean("local", true) },
        onLocalSaved = { settings.edit().putBoolean("local", it).apply() },
        savedProvider = { settings.getString("provider", null)?.let { wire -> VoiceProvider.entries.firstOrNull { it.wire == wire } } },
        onProviderSaved = { settings.edit().putString("provider", it.wire).apply() },
        phoneDesk = { inner -> PhoneSpeechDesk(inner, phoneSpeech, chinese()) },
        savedToken = { origin -> LiveTokenStore.read(appContext, origin) },
        onTokenSaved = { origin, token -> LiveTokenStore.write(appContext, origin, token) },
        savedThinking = { settings.getString("thinking", null) },
        onThinkingSaved = { settings.edit().putString("thinking", it).apply() },
        savedSceneScripts = { settings.getBoolean("sceneScripts", false) },
        onSceneScriptsSaved = { settings.edit().putBoolean("sceneScripts", it).apply() },
        isChinese = ::chinese,
        micKeepAlive = microphone,
        logWarning = { Log.w("AegisLive", it) },
        voiceFactories = mapOf(
            VoiceProvider.OPENAI to { options -> OpenAiVoice(appContext, options, microphone) },
            VoiceProvider.GEMINI to { options -> GeminiVoice(options, micKeepAlive = microphone) },
            VoiceProvider.DEEPSEEK to { options -> DeepSeekVoice(options, microphone) },
            VoiceProvider.DEVICE to { options -> DeepSeekVoice(options, microphone, VoiceProvider.DEVICE) },
        ),
    )

    val surface = AegisLiveSurfaceHost(
        context = context,
        environmentProvider = { this.look.environment(if (chinese()) "zh-CN" else "en") },
        onEvent = controller::onSurfaceEvent,
        onStatus = controller::onSurfaceStatus,
        logWarning = { Log.w("AegisLive", it) },
    )

    init {
        controller.attachSurface(object : LiveProgramSurface {
            override val jobId: String? get() = surface.jobId
            override fun show(artifact: LiveArtifact) = surface.show(artifact)
            override fun setInput(name: String, value: JsonElement): Boolean = surface.setInput(name, value)
            override fun clear() = surface.clear()
        })
        controller.start()
    }

    fun dispose() {
        // dispose() first: it releases the program still on the surface, which detaching would skip.
        controller.dispose()
        controller.attachSurface(null)
    }
}
