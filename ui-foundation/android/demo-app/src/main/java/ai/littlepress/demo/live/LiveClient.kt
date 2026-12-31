package ai.littlepress.demo.live

import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * What [AegisLiveController] asks of an Aegis Live service: the Playground service ([LiveClient]),
 * or the same calls answered on the phone ([LocalLiveBackend]).
 */
interface LiveBackend : DeskTransport {
    val origin: String
    val token: String
    suspend fun profiles(language: String? = null): LiveProfiles
    suspend fun startSession(profile: String?, local: Boolean, web: Boolean, language: String? = null, thinking: String? = null): LiveSession
    suspend fun setThinking(session: String, thinking: String?)
    suspend fun setSources(session: String, local: Boolean, web: Boolean)
    suspend fun readKnowledge(session: String): String
    suspend fun saveKnowledge(session: String, text: String)
    suspend fun turn(session: String, callId: String, request: String, transcript: String? = null, sceneScripts: Boolean = false): String
    suspend fun uiEvent(session: String, jobId: String, kind: String, name: String, data: JsonElement?)
    suspend fun voiceToken(session: String, provider: VoiceProvider, resume: String? = null): VoiceToken
    suspend fun postOffer(token: VoiceToken, offerSdp: String): String
    suspend fun artifact(session: String, jobId: String): LiveArtifact
    fun events(session: String, onOpen: () -> Unit = {}): Flow<JsonObject>
}

/**
 * The Aegis Live service, as the Web page uses it (playground/web/src/playground/aegis/live/liveApi.ts):
 * sessions, turns, page events, voice tokens, programs and the event stream of one conversation.
 *
 * [origin] is where the studio's Playground service is: `http://10.0.2.2:8200` is this Mac's
 * development service as the emulator sees it. Every call to it carries the studio [token]
 * (`LITTLEPRESS_TOKEN` on the computer) as `Authorization: Bearer`; the token goes to no other address.
 */
class LiveClient(origin: String, token: String = "") : LiveBackend {
    override val origin: String = origin.trimEnd('/')
    /** Blank when [token] cannot go in a header (see [usableToken]): the service then answers 401. */
    override val token: String = usableToken(token) ?: ""
    private val base: HttpUrl = "${this.origin}$LIVE_BASE".toHttpUrl()
    private val http: OkHttpClient = OkHttpClient.Builder()
        .addInterceptor { chain ->
            val request = chain.request()
            chain.proceed(if (sameService(request.url)) withToken(request) else request)
        }
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()
    /** The event stream stays open: no read timeout, the service pings every 15 s. */
    private val streaming: OkHttpClient = http.newBuilder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    /** DeepSeek voice requests: `/reply` may try two chat models in turn, see [DESK_READ_SECONDS]. */
    internal val desk: OkHttpClient = http.newBuilder().readTimeout(DESK_READ_SECONDS, TimeUnit.SECONDS).build()

    private fun sameService(url: HttpUrl): Boolean =
        url.scheme == base.scheme && url.host == base.host && url.port == base.port

    /** The studio token as `Authorization: Bearer`. */
    private fun withToken(request: Request): Request =
        if (token.isEmpty()) request else request.newBuilder().header("Authorization", "Bearer $token").build()

    override suspend fun profiles(language: String?): LiveProfiles {
        val body = if (language != null) get("profiles", "lang" to language) else get("profiles")
        val list = body["profiles"]?.jsonArray?.map { item ->
            val profile = item.jsonObject
            LiveProfile(
                id = profile.string("id") ?: "",
                name = profile.string("name") ?: "",
                description = profile.string("description"),
                starters = profile["starters"]?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty(),
                hasLocal = profile["has_local"]?.jsonPrimitive?.contentOrNull == "true",
            )
        }.orEmpty()
        return LiveProfiles(body.string("default"), list)
    }

    override suspend fun startSession(profile: String?, local: Boolean, web: Boolean, language: String?, thinking: String?): LiveSession {
        val body = post("session", buildJsonObject {
            if (profile != null) put("profile", profile)
            put("local", local); put("search", web)
            if (language != null) put("language", language)
            if (thinking != null) put("thinking", thinking)
        })
        return LiveSession(body.string("session") ?: throw LiveError(0, "no session in the answer"), body.string("profile"))
    }

    /** How much the model thinks before writing a screen (`none`, `low`, `high`); null: the endpoint's own setting. */
    override suspend fun setThinking(session: String, thinking: String?) {
        post("session/thinking", buildJsonObject { put("session", session); put("thinking", thinking) })
    }

    override suspend fun setSources(session: String, local: Boolean, web: Boolean) {
        post("session/sources", buildJsonObject { put("session", session); put("local", local); put("web", web) })
    }

    override suspend fun readKnowledge(session: String): String = get("session/knowledge", "session" to session).string("text") ?: ""

    override suspend fun saveKnowledge(session: String, text: String) {
        post("session/knowledge", buildJsonObject { put("session", session); put("text", text) })
    }

    /**
     * Hands a request to the text agent. It answers at once; results arrive as events.
     * [sceneScripts]: the program may draw its 3D with three.js; [LiveArtifact.sceneScripts] says if it does.
     */
    override suspend fun turn(session: String, callId: String, request: String, transcript: String?, sceneScripts: Boolean): String =
        post("turn", buildJsonObject {
            put("session", session); put("call_id", callId); put("request", request)
            if (!transcript.isNullOrBlank()) put("transcript", transcript)
            put("scene_scripts", sceneScripts)
        }).string("job_id") ?: ""

    /** `kind` is report, output, action or set. */
    override suspend fun uiEvent(session: String, jobId: String, kind: String, name: String, data: JsonElement?) {
        post("ui-event", buildJsonObject {
            put("session", session); put("job_id", jobId); put("kind", kind); put("name", name)
            put("data", data ?: JsonNull)
        })
    }

    override suspend fun voiceToken(session: String, provider: VoiceProvider, resume: String?): VoiceToken {
        val body = post("voice-token", buildJsonObject {
            put("session", session); put("provider", provider.wire)
            if (resume != null) put("resume", resume)
        })
        return VoiceToken(
            provider = body.string("provider") ?: provider.wire,
            token = body.string("token") ?: throw LiveError(0, "no token in the answer"),
            model = body.string("model") ?: "",
            expiresAt = body.string("expires_at"),
            endpoint = body.string("endpoint"),
        )
    }

    /**
     * OpenAI: sends the WebRTC offer to the endpoint our service named, with its one-time ticket:
     * in [CALL_TICKET_HEADER] for the studio's own endpoint (which also gets the studio token), as
     * `Authorization: Bearer` for any other address.
     */
    override suspend fun postOffer(token: VoiceToken, offerSdp: String): String {
        val endpoint = token.endpoint ?: throw LiveError(0, "no endpoint for the offer")
        val url = (if (endpoint.startsWith("http")) endpoint else "$origin$endpoint").toHttpUrl()
        val builder = Request.Builder().url(url).post(offerSdp.toRequestBody(SDP))
        if (sameService(url)) builder.header(CALL_TICKET_HEADER, token.token)
        else builder.header("Authorization", "Bearer ${token.token}")
        val request = builder.build()
        return withContext(Dispatchers.IO) {
            http.newCall(request).await().use { response ->
                val text = response.body?.string().orEmpty()
                if (!response.isSuccessful) throw error(response.code, text)
                text
            }
        }
    }

    /**
     * A DeepSeek voice request. The studio's own service is the only one that runs the call: it
     * reads the ticket from [CALL_TICKET_HEADER] beside the studio token, so an endpoint on any other
     * address is refused here, before the ticket leaves the device.
     */
    private fun deskRequest(token: VoiceToken, path: String, body: ByteArray, contentType: String): Request {
        val endpoint = token.endpoint ?: throw LiveError(0, "no endpoint for the voice call")
        val url = (if (endpoint.startsWith("http")) "$endpoint$path" else "$origin$endpoint$path").toHttpUrl()
        if (!sameService(url)) throw LiveError(0, "the voice call's endpoint is not on the Playground service")
        return Request.Builder().url(url)
            .header(CALL_TICKET_HEADER, token.token)
            .post(body.toRequestBody(contentType.toMediaType()))
            .build()
    }

    /** DeepSeek voice: one request of the call, with its ticket. */
    override suspend fun post(token: VoiceToken, path: String, body: ByteArray, contentType: String): ByteArray =
        withContext(Dispatchers.IO) {
            desk.newCall(deskRequest(token, path, body, contentType)).await().use { response ->
                val bytes = response.body?.bytes() ?: ByteArray(0)
                if (!response.isSuccessful) throw error(response.code, bytes.toString(Charsets.UTF_8))
                bytes
            }
        }

    /**
     * DeepSeek voice: the spoken answer, handed over while it arrives. Cancelling the caller
     * cancels the request at once, even in the middle of a blocking read, so a hung-up call does
     * not keep the service synthesizing speech nobody hears.
     */
    override suspend fun stream(token: VoiceToken, path: String, body: ByteArray, contentType: String, onChunk: (ByteArray) -> Unit) {
        val call = desk.newCall(deskRequest(token, path, body, contentType))
        coroutineScope {
            // The read below blocks a thread and does not see cancellation; this does, and
            // cancelling the call makes the read fail at once.
            val watcher = launch { try { awaitCancellation() } finally { call.cancel() } }
            try {
                withContext(Dispatchers.IO) {
                    call.await().use { response ->
                        if (!response.isSuccessful) throw error(response.code, response.body?.string().orEmpty())
                        val source = response.body?.byteStream() ?: return@use
                        val buffer = ByteArray(4800)
                        while (true) {
                            ensureActive()
                            val read = try {
                                source.read(buffer)
                            } catch (failure: IOException) {
                                ensureActive() // cancelled: report that, not the broken read
                                throw LiveError(0, "network: ${failure.javaClass.simpleName}")
                            }
                            if (read < 0) break
                            if (read > 0) onChunk(buffer.copyOf(read))
                        }
                    }
                }
            } finally {
                watcher.cancel()
            }
        }
    }

    override suspend fun artifact(session: String, jobId: String): LiveArtifact {
        val body = get("artifacts/$jobId", "session" to session)
        return LiveArtifact(
            jobId = jobId,
            program = body.string("program") ?: throw LiveError(0, "no program in the answer"),
            sha256 = body.string("sha256") ?: "",
            hostMeta = body["host_meta"] as? JsonObject,
            runtime = (body["runtime"] as? JsonObject)?.let { pin ->
                AegisRuntimeReference(pin.string("id") ?: "", pin.string("version") ?: "", pin.string("manifest_sha256") ?: "")
            },
            sceneScripts = (body["scene_scripts"] as? kotlinx.serialization.json.JsonPrimitive)?.booleanOrNull == true,
        )
    }

    /**
     * The event stream of one conversation, as raw events ({"type": "say" | "ui" | "transcript", …}).
     * [onOpen] fires once the stream is connected: the service sends an event only to the streams
     * open at that moment, so send a request after it. The flow ends with a [LiveError] when the
     * service refuses the stream (404: the conversation is gone) or the connection drops; collect
     * it again to reconnect.
     */
    override fun events(session: String, onOpen: () -> Unit): Flow<JsonObject> = callbackFlow {
        val url = base.newBuilder().addPathSegment("events").addQueryParameter("session", session).build()
        val call = streaming.newCall(Request.Builder().url(url).header("Accept", "text/event-stream").build())
        val reader = Thread({
            try {
                call.execute().use { response ->
                    if (!response.isSuccessful) throw error(response.code, response.body?.string().orEmpty())
                    onOpen()
                    val source = response.body!!.source()
                    val data = StringBuilder()
                    while (!source.exhausted()) {
                        val line = source.readUtf8Line() ?: break
                        when {
                            line.isEmpty() -> {
                                if (data.isNotEmpty()) {
                                    runCatching { Json.parseToJsonElement(data.toString()).jsonObject }.getOrNull()?.let { trySend(it) }
                                    data.clear()
                                }
                            }
                            line.startsWith("data:") -> {
                                if (data.isNotEmpty()) data.append('\n')
                                data.append(line.removePrefix("data:").trimStart())
                            }
                            else -> Unit // comments (": ping") and other fields
                        }
                    }
                }
                close(LiveError(0, "the event stream ended"))
            } catch (error: LiveError) {
                close(error)
            } catch (error: IOException) {
                close(if (call.isCanceled()) null else LiveError(0, "the event stream dropped: ${error.javaClass.simpleName}"))
            }
        }, "aegis-live-events")
        reader.isDaemon = true
        reader.start()
        awaitClose { call.cancel() }
    }

    // ---- HTTP ---------------------------------------------------------------------------

    private suspend fun get(path: String, vararg query: Pair<String, String>): JsonObject {
        val url = base.newBuilder().addPathSegments(path).apply { query.forEach { (k, v) -> addQueryParameter(k, v) } }.build()
        return send(Request.Builder().url(url).get().build())
    }

    private suspend fun post(path: String, body: JsonObject): JsonObject {
        val url = base.newBuilder().addPathSegments(path).build()
        return send(Request.Builder().url(url).post(body.toString().toRequestBody(JSON)).build())
    }

    private suspend fun send(request: Request): JsonObject = withContext(Dispatchers.IO) {
        http.newCall(request).await().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw error(response.code, text)
            if (response.code == 204 || text.isBlank()) JsonObject(emptyMap())
            else runCatching { Json.parseToJsonElement(text).jsonObject }.getOrElse { JsonObject(emptyMap()) }
        }
    }

    /**
     * A refused call, read as the Web page reads it: `detail` text, and `code` in `detail` or at the
     * top; or the service's error object (`{"error": {"code", "message"}}`).
     */
    private fun error(status: Int, text: String): LiveError {
        val body = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull()
        val detail = body?.get("detail")
        val failure = body?.get("error") as? JsonObject
        val message = (detail as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull
            ?: (detail as? JsonObject)?.string("message")
            ?: failure?.string("message")
            ?: "HTTP $status"
        val code = (detail as? JsonObject)?.string("code") ?: failure?.string("code") ?: body?.string("code")
        return LiveError(status, message, code)
    }

    companion object {
        const val LIVE_BASE = "/api/aegis/live"
        /** This Mac's development service as the Android emulator sees it. */
        const val EMULATOR_DEV_ORIGIN = "http://10.0.2.2:8200"
        /**
         * How long a DeepSeek voice request may wait for its answer: the service's `/reply` tries the
         * primary chat model, then the fallback, 30 s each (`CHAT_SECONDS` in the service's
         * `aegis_live/config.py`), plus room for the request itself.
         */
        const val DESK_READ_SECONDS = 75L
        /** Where the studio's `openai/call` and DeepSeek voice endpoints read the one-time voice ticket. */
        const val CALL_TICKET_HEADER = "X-Aegis-Call-Ticket"

        /** [raw] without surrounding spaces, or null when it has characters a header cannot carry. */
        fun usableToken(raw: String): String? = raw.trim().takeIf { token -> token.all { it in '!'..'~' } }
        private val JSON = "application/json".toMediaType()
        private val SDP = "application/sdp".toMediaType()
    }
}

/**
 * A refused call. 401 means the service did not accept the studio token (missing or wrong). 429 with
 * [code] "busy" means the conversation still has requests waiting. 404 on a session means the
 * conversation is gone (the service restarted or forgot it): start a new one. `status` 0 is a
 * network failure.
 */
class LiveError(val status: Int, message: String, val code: String? = null) : Exception(message) {
    val expired: Boolean get() = status == 404
    val busy: Boolean get() = status == 429 && code == "busy"
    val tokenRejected: Boolean get() = status == 401
}

data class LiveProfile(val id: String, val name: String, val description: String?, val starters: List<String>, val hasLocal: Boolean)
data class LiveProfiles(val default: String?, val profiles: List<LiveProfile>)
data class LiveSession(val id: String, val profile: String?)

/** A ready program: compiled source and the Host side (inputs, outputs, actions, starting state). */
data class LiveArtifact(
    val jobId: String, val program: String, val sha256: String, val hostMeta: JsonObject?,
    /** The runtime files the program was checked on; null from a service that does not say. */
    val runtime: AegisRuntimeReference? = null,
    /** The program draws a scene with three.js. The controller lets it, in a conversation that asked for it. */
    val sceneScripts: Boolean = false,
)

private fun JsonObject.string(key: String): String? = (this[key] as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull

/**
 * Sends the call and waits for its response. A response that arrives after the waiting coroutine
 * was cancelled is closed, since no one else will close it (its connection would stay taken).
 */
internal suspend fun Call.await(): Response = suspendCancellableCoroutine { continuation ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) { continuation.resume(response) { _, late, _ -> late.close() } }
        override fun onFailure(call: Call, e: IOException) {
            if (!continuation.isCancelled) continuation.resumeWithException(LiveError(0, "network: ${e.javaClass.simpleName}"))
        }
    })
    continuation.invokeOnCancellation { runCatching { cancel() } }
}
