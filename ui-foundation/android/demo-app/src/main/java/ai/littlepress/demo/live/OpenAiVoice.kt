package ai.littlepress.demo.live

import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RTCStatsReport
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.audio.JavaAudioDeviceModule
import java.nio.ByteBuffer
import java.util.ArrayDeque
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.sqrt

/**
 * OpenAI Realtime over WebRTC, as the Web page does it (playground/web/src/playground/aegis/live/voice/openai.ts).
 * The app never holds an OpenAI credential: it asks our service for a one-time ticket, sends its offer
 * to our service, which opens the call with its own key and the session's setup and watches it.
 * Tool calls, transcripts and notices ride on the `oai-events` data channel.
 *
 * WebRTC brings echo cancellation, so a tablet playing the voice out loud does not interrupt itself.
 * All [VoiceCallbacks] run on the main thread.
 */
class OpenAiVoice(
    context: Context,
    private val options: VoiceOptions,
    private val micKeepAlive: MicKeepAlive = NoOpMicKeepAlive,
) : VoiceSession {
    override val provider = VoiceProvider.OPENAI

    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val callbacks get() = options.callbacks

    // WebRTC objects; touched on the main thread only.
    private var factory: PeerConnectionFactory? = null
    private var audioModule: JavaAudioDeviceModule? = null
    private var peer: PeerConnection? = null
    private var channel: DataChannel? = null
    private var micSource: org.webrtc.AudioSource? = null
    private var micTrack: AudioTrack? = null
    private var audioManager: AudioManager? = null
    private var previousAudioMode = AudioManager.MODE_NORMAL

    @Volatile private var stopped = true
    private var ready = false
    private var muted = false
    private var generating = false
    private var audioPlaying = false
    private var userSpeaking = false
    private var state = VoiceState.IDLE

    private val notices = ArrayDeque<String>()
    private val tools = OpenAiToolExchange(::send) { callbacks.onToolCall(it) }
    private val heardUser = StringBuilder()
    private val heardAssistant = StringBuilder()

    private val micHandoffLock = Any()
    private var micStarted = false
    @Volatile private var micLevel = 0f
    @Volatile private var voiceLevel = 0f
    private val pollLevels = object : Runnable {
        override fun run() {
            val pc = peer ?: return
            pc.getStats { report -> voiceLevel = inboundAudioLevel(report) }
            main.postDelayed(this, 100)
        }
    }

    override fun start() {
        if (!stopped) return
        stopped = false
        setState(VoiceState.CONNECTING)
        scope.launch {
            try {
                val token = options.fetchToken.fetch(VoiceProvider.OPENAI, null)
                if (stopped) return@launch
                val pc = openPeer() ?: return@launch
                val offer = pc.createOfferAwait()
                if (stopped || peer !== pc) return@launch
                pc.setLocalAwait(offer)
                if (stopped || peer !== pc) return@launch
                val answer = options.postOffer(token, offer.description)
                if (stopped || peer !== pc) return@launch
                pc.setRemoteAwait(SessionDescription(SessionDescription.Type.ANSWER, answer))
            } catch (error: Throwable) {
                if (!stopped) fail(error.message ?: error.javaClass.simpleName)
            }
        }
    }

    override fun stop() {
        if (stopped) return
        Log.i(TAG, "call ended: stopped by the app")
        stopped = true
        release()
        setState(VoiceState.CLOSED)
    }

    override fun respondTool(id: String, result: JsonObject) {
        if (tools.respond(id, result)) settle()
    }

    override fun say(text: String) {
        notices.addLast(text)
        settle()
    }

    override fun setMuted(muted: Boolean) {
        this.muted = muted
        micTrack?.setEnabled(!muted)
    }

    override fun levels() = VoiceLevels(if (muted) 0f else micLevel, voiceLevel)

    // ---- Connection ------------------------------------------------------------------------

    private fun openPeer(): PeerConnection? {
        ensureFactory()
        val factory = factory ?: return null
        val manager = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audioManager = manager
        previousAudioMode = manager.mode
        manager.mode = AudioManager.MODE_IN_COMMUNICATION
        @Suppress("DEPRECATION")
        manager.isSpeakerphoneOn = true

        val config = PeerConnection.RTCConfiguration(emptyList()).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
        val pc = factory.createPeerConnection(config, PeerObserver()) ?: run {
            fail("WebRTC could not start"); return null
        }
        peer = pc
        val constraints = MediaConstraints().apply {
            mandatory.add(MediaConstraints.KeyValuePair("googEchoCancellation", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googNoiseSuppression", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googAutoGainControl", "true"))
            mandatory.add(MediaConstraints.KeyValuePair("googHighpassFilter", "true"))
        }
        val source = factory.createAudioSource(constraints)
        micSource = source
        val track = factory.createAudioTrack("mic", source)
        track.setEnabled(!muted)
        micTrack = track
        pc.addTrack(track, listOf("mic"))

        val dc = pc.createDataChannel(DATA_CHANNEL, DataChannel.Init())
        channel = dc
        dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previousAmount: Long) = Unit
            override fun onStateChange() {
                val now = dc.state()
                main.post {
                    if (channel !== dc || stopped) return@post
                    when (now) {
                        DataChannel.State.OPEN -> { ready = true; settle() }
                        DataChannel.State.CLOSED -> { Log.i(TAG, "call ended: data channel closed by the other side"); stopped = true; release(); setState(VoiceState.CLOSED) }
                        else -> Unit
                    }
                }
            }
            override fun onMessage(buffer: DataChannel.Buffer) {
                val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
                val text = bytes.decodeToString()
                main.post {
                    if (channel !== dc || stopped) return@post
                    runCatching { Json.parseToJsonElement(text).jsonObject }
                        .onSuccess { handleEvent(it) }
                        .onFailure { Log.w(TAG, "unreadable event: ${it.javaClass.simpleName}") }
                }
            }
        })
        main.postDelayed(pollLevels, 100)
        return pc
    }

    private fun ensureFactory() {
        if (factory != null) return
        initialize(app)
        val module = JavaAudioDeviceModule.builder(app)
            .setUseHardwareAcousticEchoCanceler(true)
            .setUseHardwareNoiseSuppressor(true)
            .setAudioRecordStateCallback(object : JavaAudioDeviceModule.AudioRecordStateCallback {
                override fun onWebRtcAudioRecordStart() {
                    synchronized(micHandoffLock) {
                        if (stopped) return
                        micStarted = true
                        micKeepAlive.onCallMicActive()
                    }
                }
                override fun onWebRtcAudioRecordStop() = Unit
            })
            .setSamplesReadyCallback { samples -> micLevel = rms16(samples.data) }
            .createAudioDeviceModule()
        audioModule = module
        factory = PeerConnectionFactory.builder()
            .setAudioDeviceModule(module)
            .createPeerConnectionFactory()
    }

    private inner class PeerObserver : PeerConnection.Observer {
        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
            main.post {
                if (stopped) return@post
                when (newState) {
                    PeerConnection.PeerConnectionState.FAILED -> { Log.i(TAG, "call ended: WebRTC connection failed"); fail("WebRTC connection failed") }
                    PeerConnection.PeerConnectionState.CLOSED -> { Log.i(TAG, "call ended: peer connection closed"); stopped = true; release(); setState(VoiceState.CLOSED) }
                    else -> Unit
                }
            }
        }
        override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) = Unit
        override fun onIceCandidate(candidate: IceCandidate) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
        override fun onAddStream(stream: MediaStream) = Unit
        override fun onRemoveStream(stream: MediaStream) = Unit
        override fun onDataChannel(channel: DataChannel) = Unit
        override fun onRenegotiationNeeded() = Unit
        // The model's voice: WebRTC plays a remote audio track by itself.
        override fun onAddTrack(receiver: RtpReceiver, streams: Array<out MediaStream>) = Unit
    }

    // ---- The conversation, as on the Web page ----------------------------------------------

    private fun setState(next: VoiceState, detail: String? = null) {
        if (next != state || detail != null) {
            state = next
            callbacks.onState(next, detail)
        }
    }

    private fun send(payload: JsonObject): Boolean {
        val dc = channel ?: return false
        if (dc.state() != DataChannel.State.OPEN) return false
        return dc.send(DataChannel.Buffer(ByteBuffer.wrap(payload.toString().encodeToByteArray()), false))
    }

    private fun closeLine(role: Speaker, finalText: String? = null) {
        val heard = if (role == Speaker.USER) heardUser else heardAssistant
        val text = (finalText ?: heard.toString()).trim()
        heard.setLength(0)
        if (text.isNotEmpty()) callbacks.onTranscript(role, text, true)
    }

    private fun settle() {
        if (stopped || !ready) return
        // 1. Acknowledge the tool output without starting more work for the same utterance.
        val acknowledgement = tools.takeAcknowledgement(generating)
        if (acknowledgement != null) {
            generating = true
            send(acknowledgement)
            setState(VoiceState.SPEAKING)
            return
        }
        if (generating || audioPlaying) { setState(VoiceState.SPEAKING); return }
        setState(VoiceState.LISTENING)
        // 2. Queued "[UI]" / "[Agent]" notices go in as system items, answered without tools,
        //    only while everything is quiet, so they never start a tool call by themselves.
        if (userSpeaking) return
        val notice = notices.pollFirst() ?: return
        val delivered = send(buildJsonObject {
            put("type", "conversation.item.create")
            put("item", buildJsonObject {
                put("type", "message")
                put("role", "system")
                put("content", buildJsonArray { add(buildJsonObject { put("type", "input_text"); put("text", notice) }) })
            })
        })
        if (!delivered) { notices.addFirst(notice); return }
        generating = true
        send(spokenOpenAiResponse())
        setState(VoiceState.SPEAKING)
    }

    private fun handleEvent(event: JsonObject) {
        when (event["type"].text()) {
            "response.created" -> { generating = true; settle() }
            "response.done" -> {
                generating = false
                tools.receive(event)
                if (heardAssistant.isNotEmpty()) closeLine(Speaker.ASSISTANT)
                settle()
            }
            "output_audio_buffer.started" -> { audioPlaying = true; settle() }
            "output_audio_buffer.stopped" -> { audioPlaying = false; settle() }
            "output_audio_buffer.cleared" -> {
                audioPlaying = false
                if (heardAssistant.isNotEmpty()) closeLine(Speaker.ASSISTANT)
                settle()
            }
            "input_audio_buffer.speech_started" -> {
                userSpeaking = true
                audioPlaying = false // the service cuts playback off when the user speaks over it
                if (heardAssistant.isNotEmpty()) closeLine(Speaker.ASSISTANT)
                setState(VoiceState.LISTENING)
            }
            "input_audio_buffer.speech_stopped" -> { userSpeaking = false; settle() }
            "response.function_call_arguments.done", "response.output_item.done" -> tools.receive(event)
            "conversation.item.input_audio_transcription.delta" -> {
                val delta = event["delta"].text()
                if (!delta.isNullOrEmpty()) { heardUser.append(delta); callbacks.onTranscript(Speaker.USER, heardUser.toString(), false) }
            }
            "conversation.item.input_audio_transcription.completed" -> closeLine(Speaker.USER, event["transcript"].text())
            "response.output_audio_transcript.delta", "response.audio_transcript.delta" -> {
                val delta = event["delta"].text()
                if (!delta.isNullOrEmpty()) {
                    closeLine(Speaker.USER)
                    heardAssistant.append(delta)
                    callbacks.onTranscript(Speaker.ASSISTANT, heardAssistant.toString(), false)
                }
            }
            "response.output_audio_transcript.done", "response.audio_transcript.done" -> {
                closeLine(Speaker.USER)
                closeLine(Speaker.ASSISTANT, event["transcript"].text())
            }
            "error" -> {
                val error = event["error"] as? JsonObject
                val code = error?.get("code").text() ?: ""
                val message = error?.get("message").text() ?: "OpenAI Realtime error"
                when (code) {
                    "conversation_already_has_active_response" -> generating = true
                    "session_expired", "invalid_api_key", "authentication_error" -> fail(message)
                    else -> Log.w(TAG, "realtime error $code")
                }
            }
        }
    }

    private fun release() {
        synchronized(micHandoffLock) {
            val hadMic = micStarted
            micStarted = false
            if (hadMic) micKeepAlive.holdBetweenCalls()
        }
        ready = false; generating = false; audioPlaying = false; userSpeaking = false
        tools.clear()
        notices.clear(); heardUser.setLength(0); heardAssistant.setLength(0)
        main.removeCallbacks(pollLevels)
        micLevel = 0f; voiceLevel = 0f
        channel?.let { runCatching { it.unregisterObserver(); it.close(); it.dispose() } }
        channel = null
        peer?.let { runCatching { it.close(); it.dispose() } }
        peer = null
        micTrack?.let { runCatching { it.dispose() } }
        micTrack = null
        micSource?.let { runCatching { it.dispose() } }
        micSource = null
        // A new factory per call: the audio module owns the microphone while it lives.
        factory?.let { runCatching { it.dispose() } }
        factory = null
        audioModule?.let { runCatching { it.release() } }
        audioModule = null
        audioManager?.let {
            @Suppress("DEPRECATION")
            it.isSpeakerphoneOn = false
            it.mode = previousAudioMode
        }
        audioManager = null
    }

    private fun fail(detail: String) {
        Log.i(TAG, "call failed: $detail")
        stopped = true
        release()
        setState(VoiceState.ERROR, detail)
    }

    /** Ends everything this adapter started, including its coroutines. */
    fun close() {
        stop()
        scope.cancel()
    }

    companion object {
        private const val TAG = "AegisLiveOpenAI"
        private const val DATA_CHANNEL = "oai-events"
        @Volatile private var initialized = false

        private fun initialize(context: Context) {
            if (initialized) return
            synchronized(this) {
                if (initialized) return
                PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
                initialized = true
            }
        }

        /** Loudness of 16-bit PCM, 0..1, a little lifted so speech reads clearly on the bar. */
        private fun rms16(bytes: ByteArray): Float {
            if (bytes.size < 2) return 0f
            var sum = 0.0
            var count = 0
            var i = 0
            while (i + 1 < bytes.size) {
                val sample = ((bytes[i + 1].toInt() shl 8) or (bytes[i].toInt() and 0xff)).toShort() / 32768.0
                sum += sample * sample
                count++
                i += 2
            }
            return (sqrt(sum / count) * 3.0).coerceIn(0.0, 1.0).toFloat()
        }

        /** The model's voice level from WebRTC's statistics (inbound audio, 0..1). */
        private fun inboundAudioLevel(report: RTCStatsReport): Float {
            for (stats in report.statsMap.values) {
                if (stats.type != "inbound-rtp") continue
                if (stats.members["kind"] != "audio") continue
                val level = (stats.members["audioLevel"] as? Number)?.toFloat() ?: continue
                return (level * 2f).coerceIn(0f, 1f)
            }
            return 0f
        }
    }
}

/** Tracks tool calls and their acknowledgements independently of WebRTC audio playback. */
internal class OpenAiToolExchange(
    private val send: (JsonObject) -> Boolean,
    private val onToolCall: (ToolCall) -> Unit,
) {
    private val openCalls = HashSet<String>()
    private val seenCalls = HashSet<String>()
    private var pendingAcknowledgement = false

    fun receive(event: JsonObject) {
        when (event["type"].text()) {
            "response.function_call_arguments.done" -> emit(event)
            "response.output_item.done" -> emitFunction(event["item"])
            "response.done" -> {
                val outputs = (event["response"] as? JsonObject)?.get("output") as? JsonArray
                outputs?.forEach(::emitFunction)
            }
        }
    }

    private fun emitFunction(item: JsonElement?) {
        val output = item as? JsonObject ?: return
        if (output["type"].text() == "function_call") emit(output)
    }

    private fun emit(item: JsonObject) {
        val id = item["call_id"].text() ?: return
        val name = item["name"].text() ?: return
        if (id.isEmpty() || name.isEmpty() || !seenCalls.add(id)) return
        openCalls.add(id)
        val args = when (val raw = item["arguments"]) {
            is JsonObject -> raw
            is JsonPrimitive -> runCatching { Json.parseToJsonElement(raw.content) as? JsonObject }.getOrNull()
            else -> null
        } ?: JsonObject(emptyMap())
        onToolCall(ToolCall(id, name, args))
    }

    fun respond(id: String, result: JsonObject): Boolean {
        if (!openCalls.remove(id)) return false
        val delivered = send(buildJsonObject {
            put("type", "conversation.item.create")
            put("item", buildJsonObject {
                put("type", "function_call_output")
                put("call_id", id)
                put("output", result.toString())
            })
        })
        if (delivered) pendingAcknowledgement = true
        return delivered
    }

    fun takeAcknowledgement(generating: Boolean): JsonObject? {
        if (!pendingAcknowledgement || generating) return null
        pendingAcknowledgement = false
        return spokenOpenAiResponse()
    }

    fun clear() {
        openCalls.clear()
        seenCalls.clear()
        pendingAcknowledgement = false
    }
}

private fun spokenOpenAiResponse() = buildJsonObject {
    put("type", "response.create")
    put("response", buildJsonObject { put("tool_choice", "none") })
}

private fun JsonElement?.text(): String? = (this as? JsonPrimitive)?.contentOrNull

// ---- WebRTC callbacks as suspending calls --------------------------------------------------

private suspend fun PeerConnection.createOfferAwait(): SessionDescription = suspendCancellableCoroutine { continuation ->
    createOffer(object : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) { continuation.resume(description) }
        override fun onCreateFailure(error: String?) { continuation.resumeWithException(IllegalStateException("offer: $error")) }
        override fun onSetSuccess() = Unit
        override fun onSetFailure(error: String?) = Unit
    }, MediaConstraints())
}

private suspend fun PeerConnection.setLocalAwait(description: SessionDescription) = suspendCancellableCoroutine<Unit> { continuation ->
    setLocalDescription(object : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) = Unit
        override fun onCreateFailure(error: String?) = Unit
        override fun onSetSuccess() { continuation.resume(Unit) }
        override fun onSetFailure(error: String?) { continuation.resumeWithException(IllegalStateException("local description: $error")) }
    }, description)
}

private suspend fun PeerConnection.setRemoteAwait(description: SessionDescription) = suspendCancellableCoroutine<Unit> { continuation ->
    setRemoteDescription(object : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) = Unit
        override fun onCreateFailure(error: String?) = Unit
        override fun onSetSuccess() { continuation.resume(Unit) }
        override fun onSetFailure(error: String?) { continuation.resumeWithException(IllegalStateException("remote description: $error")) }
    }, description)
}
