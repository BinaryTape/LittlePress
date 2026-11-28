package ai.littlepress.demo.live

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Handler
import android.os.Looper
import android.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Gemini Live over one OkHttp WebSocket with a one-time token from our service, mirroring
 * `playground/web/src/playground/aegis/live/voice/gemini.ts`:
 * - 16 kHz mono PCM16 microphone capture with Android AEC / NoiseSuppressor;
 * - 24 kHz mono PCM16 streaming AudioTrack playback, flushed immediately on interruption;
 * - queued `[UI]` / `[Agent]` notices delivered only while the model is quiet;
 * - seamless session-resumption reconnect on `goAway` or transient socket drops.
 */
class GeminiVoice(
    private val options: VoiceOptions,
    httpClient: OkHttpClient? = null,
    private val micKeepAlive: MicKeepAlive = NoOpMicKeepAlive,
) : VoiceSession {
    override val provider: VoiceProvider = VoiceProvider.GEMINI

    private val main = Handler(Looper.getMainLooper())
    private val client: OkHttpClient = (httpClient ?: OkHttpClient.Builder().build())
        .newBuilder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val lock = Any()
    private var scope: CoroutineScope? = null
    private var socket: WebSocket? = null
    private var token: VoiceToken? = null
    private var handle: String? = null
    private var ready = false
    private var generating = false
    private var stopped = true
    @Volatile private var muted = false
    private var state = VoiceState.IDLE
    private var attempts = 0
    private var leaveJob: Job? = null
    private var reconnectJob: Job? = null
    private val notices = ArrayDeque<String>()
    private val calls = LinkedHashMap<String, String>()
    private val heardUser = StringBuilder()
    private val heardAssistant = StringBuilder()

    private var mic: MicCapture? = null
    private var player: PcmPlayer? = null

    override fun start() {
        val activeScope: CoroutineScope
        synchronized(lock) {
            if (!stopped) return
            stopped = false
            attempts = 0
            handle = null
            token = null
            ready = false
            generating = false
            notices.clear()
            calls.clear()
            heardUser.clear()
            heardAssistant.clear()
            activeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            scope = activeScope
        }
        setState(VoiceState.CONNECTING)

        val pcmPlayer = try {
            PcmPlayer(OUTPUT_RATE) {
                synchronized(lock) { settleLocked() }
            }.also { it.start() }
        } catch (error: Throwable) {
            fail("audio output failed: ${error.message ?: error.javaClass.simpleName}")
            return
        }

        val micCapture = try {
            MicCapture(INPUT_RATE, micKeepAlive) { pcm ->
                if (!muted) sendAudioChunk(pcm)
            }.also { it.start() }
        } catch (error: Throwable) {
            pcmPlayer.close()
            fail("microphone failed: ${error.message ?: error.javaClass.simpleName}")
            return
        }

        synchronized(lock) {
            if (stopped) {
                micCapture.close()
                pcmPlayer.close()
                return
            }
            mic = micCapture
            player = pcmPlayer
        }

        activeScope.launch { connect() }
    }

    override fun stop() {
        val shouldNotify: Boolean
        synchronized(lock) {
            if (stopped) return
            stopped = true
            shouldNotify = true
            releaseLocked()
        }
        if (shouldNotify) setState(VoiceState.CLOSED)
    }

    override fun respondTool(id: String, result: JsonObject) {
        val payload: String
        synchronized(lock) {
            val name = calls.remove(id) ?: return
            val extendedThinking = token?.model?.contains("extended-thinking") == true
            payload = buildJsonObject {
                put("toolResponse", buildJsonObject {
                    put("functionResponses", buildJsonArray {
                        add(buildJsonObject {
                            put("id", id)
                            put("name", name)
                            put("response", result)
                            if (!extendedThinking) put("scheduling", "WHEN_IDLE")
                        })
                    })
                })
            }.toString()
            socket?.send(payload)
        }
    }

    override fun say(text: String) {
        synchronized(lock) {
            if (stopped) return
            notices.addLast(text)
            settleLocked()
        }
    }

    override fun setMuted(muted: Boolean) {
        synchronized(lock) {
            if (this.muted == muted) return
            this.muted = muted
            if (muted && ready) {
                sendLocked(buildJsonObject {
                    put("realtimeInput", buildJsonObject { put("audioStreamEnd", true) })
                })
            }
        }
    }

    override fun levels(): VoiceLevels = VoiceLevels(
        mic = if (muted) 0f else mic?.level ?: 0f,
        voice = player?.level ?: 0f,
    )

    // ---- Connection & protocol ---------------------------------------------------------------

    private suspend fun connect() {
        val currentHandle: String?
        synchronized(lock) {
            if (stopped) return
            ready = false
            generating = false
            currentHandle = handle
        }
        setState(VoiceState.CONNECTING)

        val fetched = try {
            options.fetchToken.fetch(VoiceProvider.GEMINI, currentHandle)
        } catch (error: Throwable) {
            if (!isStopped()) fail(error.message ?: error.javaClass.simpleName)
            return
        }

        val url = "$HOST.$METHOD?access_token=${URLEncoder.encode(fetched.token, "UTF-8")}"
        val request = Request.Builder().url(url).build()

        synchronized(lock) {
            if (stopped) return
            token = fetched
            lateinit var ws: WebSocket
            ws = client.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    synchronized(lock) {
                        if (socket !== webSocket || stopped) {
                            webSocket.close(1000, null)
                            return
                        }
                        val model = geminiModelPath(fetched.model)
                        sendLocked(buildJsonObject {
                            put("setup", buildJsonObject { put("model", model) })
                        })
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    onRawMessage(webSocket, text)
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    onRawMessage(webSocket, bytes.utf8())
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    handleClose(webSocket, code, reason)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val code = response?.code ?: 1006
                    val detail = t.message ?: t.javaClass.simpleName
                    handleClose(webSocket, code, detail)
                }
            })
            socket = ws
        }
    }

    private fun onRawMessage(webSocket: WebSocket, text: String) {
        val message = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
        synchronized(lock) {
            if (socket !== webSocket || stopped) return
            handleMessageLocked(message)
        }
    }

    private fun handleMessageLocked(message: JsonObject) {
        if (message.containsKey("setupComplete")) {
            ready = true
            attempts = 0
            settleLocked()
            return
        }

        message["sessionResumptionUpdate"]?.let { element ->
            val update = element as? JsonObject
            val resumable = update?.get("resumable")?.jsonPrimitive?.booleanOrNull == true
            val newHandle = update?.get("newHandle")?.jsonPrimitive?.contentOrNull
            if (resumable && !newHandle.isNullOrBlank()) handle = newHandle
        }

        message["goAway"]?.let { element ->
            val goAway = element as? JsonObject
            val seconds = geminiDurationSeconds(goAway?.get("timeLeft")?.jsonPrimitive?.contentOrNull)
            val deadline = System.currentTimeMillis() + maxOf(0L, ((seconds - 5.0) * 1000.0).toLong())
            leaveJob?.cancel()
            leaveJob = scope?.launch {
                while (!isStopped()) {
                    val shouldLeave = synchronized(lock) {
                        !busyLocked() || System.currentTimeMillis() >= deadline
                    }
                    if (shouldLeave) {
                        reconnect()
                        return@launch
                    }
                    delay(250)
                }
            }
        }

        val functionCalls = (message["toolCall"] as? JsonObject)?.get("functionCalls") as? JsonArray
        if (functionCalls != null) {
            for (item in functionCalls) {
                val obj = item as? JsonObject ?: continue
                val name = obj["name"]?.jsonPrimitive?.contentOrNull ?: continue
                val id = obj["id"]?.jsonPrimitive?.contentOrNull ?: "$name-${System.currentTimeMillis()}"
                val args = obj["args"] as? JsonObject ?: JsonObject(emptyMap())
                calls[id] = name
                main.post { options.callbacks.onToolCall(ToolCall(id, name, args)) }
            }
        }

        val cancelledIds = (message["toolCallCancellation"] as? JsonObject)?.get("ids") as? JsonArray
        if (cancelledIds != null) {
            val ids = cancelledIds.mapNotNull { it.jsonPrimitive.contentOrNull }
            for (id in ids) calls.remove(id)
            if (ids.isNotEmpty()) main.post { options.callbacks.onToolCallCancelled(ids) }
        }

        val content = message["serverContent"] as? JsonObject ?: return

        val inputText = (content["inputTranscription"] as? JsonObject)?.get("text")?.jsonPrimitive?.contentOrNull
        if (!inputText.isNullOrEmpty()) {
            heardUser.append(inputText)
            val line = heardUser.toString()
            main.post { options.callbacks.onTranscript(Speaker.USER, line, false) }
        }

        val outputText = (content["outputTranscription"] as? JsonObject)?.get("text")?.jsonPrimitive?.contentOrNull
        if (!outputText.isNullOrEmpty()) {
            closeLineLocked(Speaker.USER)
            heardAssistant.append(outputText)
            val line = heardAssistant.toString()
            main.post { options.callbacks.onTranscript(Speaker.ASSISTANT, line, false) }
        }

        if (content["interrupted"]?.jsonPrimitive?.booleanOrNull == true) {
            player?.flush()
            generating = false
            closeLineLocked(Speaker.ASSISTANT)
        }

        val parts = (content["modelTurn"] as? JsonObject)?.get("parts") as? JsonArray
        if (parts != null) {
            for (part in parts) {
                val inline = (part as? JsonObject)?.get("inlineData") as? JsonObject ?: continue
                val mime = inline["mimeType"]?.jsonPrimitive?.contentOrNull ?: ""
                val data = inline["data"]?.jsonPrimitive?.contentOrNull ?: continue
                if (!mime.startsWith("audio/pcm")) continue
                closeLineLocked(Speaker.USER)
                generating = true
                val pcm = runCatching { Base64.decode(data, Base64.DEFAULT) }.getOrNull() ?: continue
                player?.enqueue(pcm)
            }
        }

        val turnComplete = content["turnComplete"]?.jsonPrimitive?.booleanOrNull == true
        val generationComplete = content["generationComplete"]?.jsonPrimitive?.booleanOrNull == true
        if (turnComplete || generationComplete) {
            generating = false
            if (turnComplete) closeLineLocked(Speaker.ASSISTANT)
        }

        settleLocked()
    }

    private fun handleClose(webSocket: WebSocket, code: Int, reason: String) {
        val nextDelay: Long?
        synchronized(lock) {
            if (socket !== webSocket) return
            socket = null
            ready = false
            if (stopped) return
            attempts += 1
            if (attempts > RECONNECT_LIMIT) {
                val suffix = if (reason.isBlank()) "" else " $reason"
                stopped = true
                releaseLocked()
                setStateLocked(VoiceState.ERROR, "connection closed ($code$suffix)")
                return
            }
            nextDelay = min(4000L, 300L shl (attempts - 1))
        }
        reconnectJob?.cancel()
        reconnectJob = scope?.launch {
            delay(nextDelay!!)
            connect()
        }
    }

    private fun reconnect() {
        val old: WebSocket?
        val activeScope: CoroutineScope?
        synchronized(lock) {
            if (stopped) return
            old = socket
            socket = null
            ready = false
            activeScope = scope
        }
        old?.close(1000, "goAway")
        activeScope?.launch { connect() }
    }

    private fun sendAudioChunk(pcm: ByteArray) {
        val encoded = Base64.encodeToString(pcm, Base64.NO_WRAP)
        synchronized(lock) {
            if (stopped || !ready || muted) return
            sendLocked(buildJsonObject {
                put("realtimeInput", buildJsonObject {
                    put("audio", buildJsonObject {
                        put("data", encoded)
                        put("mimeType", "audio/pcm;rate=$INPUT_RATE")
                    })
                })
            })
        }
    }

    private fun sendLocked(payload: JsonObject) {
        socket?.send(payload.toString())
    }

    private fun busyLocked(): Boolean = generating || (player?.playing == true)

    private fun settleLocked() {
        if (stopped || !ready) return
        if (busyLocked()) {
            setStateLocked(VoiceState.SPEAKING)
            return
        }
        setStateLocked(VoiceState.LISTENING)
        val notice = notices.removeFirstOrNull() ?: return
        generating = true
        sendLocked(buildJsonObject {
            put("realtimeInput", buildJsonObject { put("text", notice) })
        })
        setStateLocked(VoiceState.SPEAKING)
    }

    private fun closeLineLocked(role: Speaker) {
        val buffer = if (role == Speaker.USER) heardUser else heardAssistant
        if (buffer.isEmpty()) return
        val text = buffer.toString()
        buffer.clear()
        main.post { options.callbacks.onTranscript(role, text, true) }
    }

    private fun fail(detail: String) {
        synchronized(lock) {
            if (stopped && state == VoiceState.ERROR) return
            stopped = true
            releaseLocked()
            setStateLocked(VoiceState.ERROR, detail)
        }
    }

    private fun releaseLocked() {
        leaveJob?.cancel()
        leaveJob = null
        reconnectJob?.cancel()
        reconnectJob = null
        scope?.cancel()
        scope = null
        val oldSocket = socket
        socket = null
        oldSocket?.close(1000, "stopped")
        mic?.close()
        mic = null
        player?.close()
        player = null
        ready = false
        generating = false
        notices.clear()
        calls.clear()
    }

    private fun isStopped(): Boolean = synchronized(lock) { stopped }

    private fun setState(next: VoiceState, detail: String? = null) {
        synchronized(lock) { setStateLocked(next, detail) }
    }

    private fun setStateLocked(next: VoiceState, detail: String? = null) {
        if (next != state || detail != null) {
            state = next
            main.post { options.callbacks.onState(next, detail) }
        }
    }

    companion object {
        private const val HOST = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage"
        private const val METHOD = "v1alpha.GenerativeService.BidiGenerateContentConstrained"
        private const val INPUT_RATE = 16000
        private const val OUTPUT_RATE = 24000
        private const val RECONNECT_LIMIT = 4
    }
}

internal fun geminiModelPath(model: String): String =
    if (model.startsWith("models/")) model else "models/$model"

/** A protobuf Duration on the wire: "57s" or "57.5s". */
internal fun geminiDurationSeconds(duration: String?): Double {
    val cleaned = duration?.trim()?.removeSuffix("s") ?: return 30.0
    return cleaned.toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0.0 } ?: 30.0
}

/**
 * Root mean square of the samples in the first [length] bytes of little-endian signed 16-bit PCM,
 * each taken as a fraction of full scale. Reads the bytes in place: it runs for every microphone
 * and speaker chunk.
 */
internal fun pcm16Rms(pcm: ByteArray, length: Int = pcm.size): Double {
    val samples = length / 2
    if (samples == 0) return 0.0
    var sum = 0.0
    for (index in 0 until samples) {
        val sample = ((pcm[2 * index].toInt() and 0xff) or (pcm[2 * index + 1].toInt() shl 8)).toShort()
        val value = sample / 32768.0
        sum += value * value
    }
    return sqrt(sum / samples)
}

/** Normalized RMS loudness in 0..1 for little-endian signed 16-bit PCM. */
internal fun pcm16Level(pcm: ByteArray, length: Int = pcm.size): Float =
    (pcm16Rms(pcm, length) * 3.2).toFloat().coerceIn(0f, 1f)

/** 16 kHz mono PCM16 capture with platform AEC and noise suppression when available. */
internal class MicCapture(
    private val sampleRate: Int,
    private val micKeepAlive: MicKeepAlive = NoOpMicKeepAlive,
    private val onChunk: (ByteArray) -> Unit,
) : DeskMicrophone {
    @Volatile override var level: Float = 0f
        private set
    @Volatile private var running = false
    private var recorder: AudioRecord? = null
    private var aec: AcousticEchoCanceler? = null
    private var ns: NoiseSuppressor? = null
    private var thread: Thread? = null

    @SuppressLint("MissingPermission")
    override fun start() {
        val minBuf = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val chunkBytes = (sampleRate / 25) * 2 // 40 ms -> 1280 bytes at 16 kHz
        val bufferSize = maxOf(minBuf * 2, chunkBytes * 4)
        val record = AudioRecord(
            MediaRecorder.AudioSource.VOICE_COMMUNICATION,
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize,
        )
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { record.release() }
            error("AudioRecord failed to initialize")
        }
        val sessionId = record.audioSessionId
        if (AcousticEchoCanceler.isAvailable()) {
            aec = runCatching { AcousticEchoCanceler.create(sessionId)?.apply { enabled = true } }.getOrNull()
        }
        if (NoiseSuppressor.isAvailable()) {
            ns = runCatching { NoiseSuppressor.create(sessionId)?.apply { enabled = true } }.getOrNull()
        }
        recorder = record
        running = true
        try {
            record.startRecording()
        } catch (error: Throwable) {
            running = false
            recorder = null
            runCatching { aec?.release() }; aec = null
            runCatching { ns?.release() }; ns = null
            runCatching { record.release() }
            throw error
        }
        micKeepAlive.onCallMicActive()
        thread = Thread({
            val buf = ByteArray(chunkBytes)
            while (running) {
                val read = record.read(buf, 0, buf.size)
                if (read < 0) break
                if (read > 0) {
                    val slice = if (read == buf.size) buf.copyOf() else buf.copyOf(read)
                    level = pcm16Level(slice, read)
                    onChunk(slice)
                }
            }
            level = 0f
        }, "aegis-voice-mic").apply {
            isDaemon = true
            start()
        }
    }

    override fun close() {
        val wasRunning = running
        running = false
        level = 0f
        if (wasRunning) micKeepAlive.holdBetweenCalls()
        runCatching { recorder?.stop() }
        runCatching { thread?.join(300) }
        thread = null
        runCatching { aec?.release() }
        aec = null
        runCatching { ns?.release() }
        ns = null
        runCatching { recorder?.release() }
        recorder = null
    }
}

/** 24 kHz mono PCM16 streaming player with instant flush on user barge-in. */
internal class PcmPlayer(
    private val sampleRate: Int,
    private val onIdle: () -> Unit,
) : DeskPlayer {
    @Volatile override var playing: Boolean = false
        private set
    @Volatile override var level: Float = 0f
        private set
    @Volatile private var closed = false

    private val queue = LinkedBlockingQueue<ByteArray>()
    private val track: AudioTrack
    private var thread: Thread? = null

    init {
        val minBuf = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val bufferSize = maxOf(minBuf * 2, sampleRate / 5 * 2)
        track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(sampleRate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(bufferSize)
            .build()
    }

    override fun start() {
        track.play()
        thread = Thread({
            while (!closed) {
                val chunk = try {
                    queue.poll(180, TimeUnit.MILLISECONDS)
                } catch (_: InterruptedException) {
                    break
                }
                if (chunk == null) {
                    if (playing) {
                        playing = false
                        level = 0f
                        onIdle()
                    }
                    continue
                }
                playing = true
                level = pcm16Level(chunk)
                runCatching { track.write(chunk, 0, chunk.size) }
            }
            playing = false
            level = 0f
        }, "aegis-voice-player").apply {
            isDaemon = true
            start()
        }
    }

    override fun enqueue(pcm: ByteArray) {
        if (closed || pcm.isEmpty()) return
        playing = true
        queue.offer(pcm)
    }

    fun flush() {
        queue.clear()
        playing = false
        level = 0f
        runCatching {
            track.pause()
            track.flush()
            if (!closed) track.play()
        }
    }

    override fun close() {
        closed = true
        queue.clear()
        playing = false
        level = 0f
        thread?.interrupt()
        runCatching { thread?.join(300) }
        thread = null
        runCatching { track.pause() }
        runCatching { track.flush() }
        runCatching { track.release() }
    }
}
