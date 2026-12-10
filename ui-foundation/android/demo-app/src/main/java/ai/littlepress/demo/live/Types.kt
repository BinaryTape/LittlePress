package ai.littlepress.demo.live

import kotlinx.serialization.json.JsonObject

/**
 * The one interface the Aegis Live screen knows about a voice model, as on the Web page
 * (playground/web/src/playground/aegis/live/voice/types.ts). Each provider has an adapter; the
 * screen never sees provider messages. Gemini connects with a one-time token from our service;
 * OpenAI's call is opened by our service from this app's WebRTC offer.
 */
enum class VoiceProvider(val wire: String, val label: String) {
    OPENAI("openai", "OpenAI Realtime"),
    GEMINI("gemini", "Gemini Live"),
    DEEPSEEK("deepseek", "DeepSeek"),
    /**
     * The phone's own speech recognition and synthesis, in a [DeepSeekVoice] call: on the phone
     * its desk is [LocalLiveBackend]; with the service, [PhoneSpeechDesk] hears and speaks here and
     * sends `/reply` to the service's DeepSeek desk.
     */
    DEVICE("device", "Phone speech"),
}

enum class VoiceState { IDLE, CONNECTING, LISTENING, SPEAKING, CLOSED, ERROR }

/**
 * What `POST /voice-token` returns. For OpenAI, `token` is a one-time ticket for `endpoint`; for
 * DeepSeek it is the call's ticket and `endpoint` the base of its `/hear`, `/reply` and `/speech`.
 */
data class VoiceToken(
    val provider: String,
    val token: String,
    val model: String,
    val expiresAt: String?,
    /** OpenAI only: where to send the WebRTC offer (a path on our service). */
    val endpoint: String?,
)

data class ToolCall(
    val id: String,
    val name: String,
    val args: JsonObject,
    /**
     * What the user said in the turn that produced this call, when the voice session knows it
     * (DeepSeek, whose calls may come up to a minute after the words were heard). Null for
     * realtime models.
     */
    val transcript: String? = null,
)

enum class Speaker { USER, ASSISTANT }

/** Called on the main thread. */
interface VoiceCallbacks {
    fun onState(state: VoiceState, detail: String? = null)
    /** The model wants a tool. Answer with [VoiceSession.respondTool] at once. */
    fun onToolCall(call: ToolCall)
    /** The user spoke over the model and the provider dropped calls that had no answer yet. */
    fun onToolCallCancelled(ids: List<String>) {}
    /** Running text of what was heard and said. `final` closes the current line. */
    fun onTranscript(role: Speaker, text: String, final: Boolean) {}
}

interface VoiceSession {
    val provider: VoiceProvider
    /** Connects. Call it after the microphone permission is granted. */
    fun start()
    fun stop()
    fun respondTool(id: String, result: JsonObject)
    /**
     * Hands the model a notice to talk about ("[UI] …" or "[Agent] …"). The adapter keeps a
     * queue and delivers a notice only while the model is neither speaking nor answering.
     */
    fun say(text: String)
    fun setMuted(muted: Boolean)
    /** Microphone and model voice loudness right now, each 0..1, for the voice bar. */
    fun levels(): VoiceLevels
}

data class VoiceLevels(val mic: Float, val voice: Float)

/**
 * Called on start and whenever the adapter reconnects. [resume] is Gemini's handle for the
 * conversation so far; it only works when locked into the new token.
 */
fun interface FetchToken {
    suspend fun fetch(provider: VoiceProvider, resume: String?): VoiceToken
}

/**
 * DeepSeek's requests to our service, with the call's ticket: `post` returns the body (throws
 * [LiveError] when refused), `stream` hands the body over chunk by chunk as it arrives.
 */
interface DeskTransport {
    suspend fun post(token: VoiceToken, path: String, body: ByteArray, contentType: String): ByteArray
    suspend fun stream(token: VoiceToken, path: String, body: ByteArray, contentType: String, onChunk: (ByteArray) -> Unit)
}

/** What an adapter needs: tokens from our service, callbacks, and (OpenAI) a way to post the offer. */
class VoiceOptions(
    val fetchToken: FetchToken,
    val callbacks: VoiceCallbacks,
    /** Sends a WebRTC offer to [VoiceToken.endpoint] with the ticket; returns the answer SDP. */
    val postOffer: suspend (token: VoiceToken, offerSdp: String) -> String,
    /** DeepSeek: requests to [VoiceToken.endpoint]. */
    val desk: DeskTransport? = null,
)
