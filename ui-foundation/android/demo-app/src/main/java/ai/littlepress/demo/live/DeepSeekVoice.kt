package ai.littlepress.demo.live

import android.os.Handler
import android.os.Looper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.max

/**
 * DeepSeek voice, mirroring `playground/web/src/playground/aegis/live/voice/deepseek.ts`. DeepSeek
 * has no realtime voice model, so a call is three requests to our service, which holds the key:
 * when the user stops talking (about 0.8 s of quiet) the utterance goes to `/hear` as WAV, the
 * text to `/reply` (a chat model with the realtime models' instructions and tools), and the words
 * come back from `/speech` as 24 kHz PCM, played while they arrive.
 *
 * While the desk thinks or talks the microphone is not listened to, so it cannot hear itself; the
 * user cannot cut in. Notices wait until it is quiet, as with the other providers; one that comes
 * while the call is still connecting waits until the microphone is open.
 *
 * The service limits how many rounds of tool calls one thing the user says may take, so every call
 * it hands out is run here. Each call carries the words of the turn that produced it. A call the
 * app has not answered within [TOOL_SECONDS] is answered as failed, so a stuck handler cannot keep
 * the microphone ignored.
 */
class DeepSeekVoice internal constructor(
    private val options: VoiceOptions,
    private val audio: DeskAudio,
    /** Runs a callback on the main thread. */
    private val post: (() -> Unit) -> Unit,
    private val toolTimeoutMillis: Long = TOOL_SECONDS * 1000,
    /** [VoiceProvider.DEEPSEEK], or [VoiceProvider.DEVICE] for the phone's own speech in front of the desk. */
    override val provider: VoiceProvider = VoiceProvider.DEEPSEEK,
) : VoiceSession {
    constructor(options: VoiceOptions, micKeepAlive: MicKeepAlive = NoOpMicKeepAlive, provider: VoiceProvider = VoiceProvider.DEEPSEEK) :
        this(options, DeviceAudio(micKeepAlive), mainThread(), provider = provider)

    private val desk: DeskTransport = requireNotNull(options.desk) { "DeepSeek voice needs a desk transport" }
    private val lock = Any()
    private val detector = UtteranceDetector()
    private var scope: CoroutineScope? = null
    private var steps: Channel<suspend () -> Unit>? = null
    private var token: VoiceToken? = null
    private var mic: DeskMicrophone? = null
    private var player: DeskPlayer? = null
    private var stopped = true
    /** This call's ticket, player and microphone are all in place; until then notices wait. */
    private var live = false
    /** Which call this is: work begun for an earlier call checks it before touching this one. */
    private var call = 0
    @Volatile private var muted = false
    private var thinking = false
    private var downloading = false
    private var queued = 0
    /** What the user said in the turn under way. */
    private var turnWords = ""
    private var state = VoiceState.IDLE
    private val notices = ArrayDeque<String>()
    private val open = LinkedHashSet<String>()
    private val results = mutableListOf<Pair<String, JsonObject>>()

    override fun start() {
        val activeScope: CoroutineScope
        val queue = Channel<suspend () -> Unit>(Channel.UNLIMITED)
        val mine: Int
        synchronized(lock) {
            if (!stopped) return
            stopped = false
            mine = ++call
            activeScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            scope = activeScope
            steps = queue
        }
        setState(VoiceState.CONNECTING)
        // One step at a time, in order: a tool answer must not start a new reply while the last
        // one is still being spoken.
        activeScope.launch { for (step in queue) step() }
        activeScope.launch {
            try {
                val fetched = options.fetchToken.fetch(provider, null)
                val playback = audio.player(OUTPUT_RATE) { settle() }
                val capture = try {
                    audio.microphone(INPUT_RATE) { pcm -> onMicChunk(pcm) }
                } catch (error: Throwable) {
                    // The player is not handed over yet, so nothing else would close it.
                    playback.close()
                    throw error
                }
                val kept = synchronized(lock) {
                    if (stopped || call != mine) false
                    else {
                        token = fetched
                        player = playback.also { it.start() }
                        mic = capture
                        true
                    }
                }
                if (!kept) {
                    // Hung up while the audio was opening: this player and microphone were never
                    // handed over.
                    playback.close()
                    capture.close()
                    return@launch
                }
                capture.start()
                // Hung up while the microphone was opening: release has already passed it by.
                val opened = synchronized(lock) {
                    (!stopped && call == mine && mic === capture).also { if (it) live = true }
                }
                if (!opened) {
                    capture.close()
                    return@launch
                }
                // Listens, or first answers the notices that came while connecting, with this
                // call's ticket.
                settle()
            } catch (error: Throwable) {
                if (error is CancellationException && !currentCoroutineContext().isActive) throw error
                fail(error.message ?: error.javaClass.simpleName, mine)
            }
        }
    }

    override fun stop() {
        val close = synchronized(lock) {
            if (stopped) return
            stopped = true
            releaseLocked()
        }
        close()
        setState(VoiceState.CLOSED)
    }

    override fun respondTool(id: String, result: JsonObject) {
        val answered: List<Pair<String, JsonObject>>
        synchronized(lock) {
            if (!open.remove(id)) return
            results += id to result
            if (open.isNotEmpty()) return
            answered = results.toList()
            results.clear()
        }
        enqueue {
            reply(buildJsonObject {
                put("results", buildJsonArray {
                    answered.forEach { (callId, output) -> add(buildJsonObject { put("id", callId); put("output", output) }) }
                })
            })
        }
    }

    override fun say(text: String) {
        synchronized(lock) {
            if (stopped) return
            notices.addLast(text)
        }
        settle()
    }

    override fun setMuted(muted: Boolean) {
        this.muted = muted
        if (muted) synchronized(detector) { detector.reset() }
    }

    override fun levels(): VoiceLevels = VoiceLevels(
        mic = if (muted || busy()) 0f else mic?.level ?: 0f,
        voice = player?.level ?: 0f,
    )

    // ---- Steps -------------------------------------------------------------------------------

    private fun onMicChunk(pcm: ByteArray) {
        if (muted || busy() || synchronized(lock) { stopped || !live }) return
        val utterance = synchronized(detector) { detector.push(pcm) } ?: return
        enqueue { heard(utterance) }
    }

    private suspend fun heard(samples: ShortArray) {
        val ticket = synchronized(lock) { token } ?: return
        val body = desk.post(ticket, "/hear", wavFromPcm(samples, INPUT_RATE), "audio/wav")
        val text = (Json.parseToJsonElement(body.toString(Charsets.UTF_8)).jsonObject["text"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
        if (text.isEmpty()) return
        synchronized(lock) {
            if (stopped) return
            turnWords = text
        }
        post { options.callbacks.onTranscript(Speaker.USER, text, true) }
        reply(buildJsonObject { put("user", text) })
    }

    private suspend fun reply(body: JsonObject) {
        val ticket = synchronized(lock) { token } ?: return
        val answer = Json.parseToJsonElement(desk.post(ticket, "/reply", body.toString().toByteArray(), JSON).toString(Charsets.UTF_8)).jsonObject
        val calls = deskCalls(answer["calls"] as? JsonArray)
        val say = (answer["say"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
        val handed = synchronized(lock) {
            if (stopped) return
            // Calls first, so the agent starts while the desk is still talking.
            if (calls.isNotEmpty()) {
                results.clear()
                calls.forEach { open += it.id }
                // On this call's scope: a hang-up cancels the timeouts with it.
                scope?.launch {
                    delay(toolTimeoutMillis)
                    val failed = buildJsonObject { put("status", "failed"); put("reason", "no answer within ${toolTimeoutMillis / 1000.0} s") }
                    calls.forEach { respondTool(it.id, failed) }
                }
            }
            calls.map { it.copy(transcript = turnWords) }
        }
        if (handed.isNotEmpty()) post { handed.forEach(options.callbacks::onToolCall) }
        if (say.isNotEmpty()) {
            post { options.callbacks.onTranscript(Speaker.ASSISTANT, say, true) }
            speak(ticket, say)
        }
    }

    private suspend fun speak(ticket: VoiceToken, text: String) {
        // This call's player, taken once: a stream still arriving after a hang-up and a new call
        // must not play into the new call's player or clear its flag.
        val (mine, target) = synchronized(lock) {
            if (stopped) return
            downloading = true
            call to player
        }
        try {
            var spare: Byte? = null
            desk.stream(ticket, "/speech", buildJsonObject { put("text", text) }.toString().toByteArray(), JSON) { chunk ->
                // A chunk may end in the middle of a sample.
                var bytes = chunk
                spare?.let { bytes = byteArrayOf(it) + bytes; spare = null }
                if (bytes.size % 2 == 1) { spare = bytes.last(); bytes = bytes.copyOf(bytes.size - 1) }
                if (bytes.isNotEmpty()) target?.enqueue(bytes)
            }
        } finally {
            synchronized(lock) { if (call == mine) downloading = false }
        }
    }

    private fun enqueue(step: suspend () -> Unit) {
        synchronized(lock) { enqueueLocked(step) }
    }

    /**
     * Queues [step] for this call. Under [lock], so a caller that has just taken work off the call
     * (a notice) hands it over before anyone else can see the call idle; sending to the unlimited
     * queue never waits.
     */
    private fun enqueueLocked(step: suspend () -> Unit) {
        if (stopped) return
        val queue = steps ?: return
        queued++
        val mine = call
        setStateLocked(VoiceState.SPEAKING)
        queue.trySend {
            val run = synchronized(lock) {
                if (stopped || call != mine) false
                else { queued = max(0, queued - 1); thinking = true; true }
            }
            if (run) {
                try {
                    step()
                } catch (error: Throwable) {
                    if (error is CancellationException && !currentCoroutineContext().isActive) throw error
                    // A refused call (ticket gone, past its time) ends it; anything else is logged
                    // and the desk listens again.
                    // After a hang-up the error belongs to a call that is over: nothing to report.
                    if (synchronized(lock) { stopped || call != mine }) return@trySend
                    if (error is LiveError && (error.status == 403 || error.status == 429)) fail(error.message ?: "refused", mine)
                    // The service no longer knows the conversation (restarted or forgot it): no retry helps.
                    else if (error is LiveError && error.expired) fail(SESSION_GONE, mine)
                    else android.util.Log.w("DeepSeekVoice", "step failed: ${error.javaClass.simpleName} ${error.message}")
                } finally {
                    synchronized(lock) { if (call == mine) thinking = false }
                }
                settle()
            }
        }
    }

    private fun busy(): Boolean = synchronized(lock) { busyLocked() }

    private fun busyLocked(): Boolean = thinking || queued > 0 || downloading || open.isNotEmpty() || player?.playing == true

    private fun settle() {
        synchronized(lock) {
            // Until the call is live, notices wait for it and the state stays CONNECTING.
            if (stopped || !live) return
            if (busyLocked()) {
                setStateLocked(VoiceState.SPEAKING)
                return
            }
            val notice = notices.removeFirstOrNull()
            if (notice != null) {
                // Queued before the lock is let go: the call is busy from the moment the notice
                // leaves the queue, so no microphone chunk or other settle sees it idle.
                enqueueLocked { reply(buildJsonObject { put("notice", notice) }) }
                return
            }
            turnWords = ""
            setStateLocked(VoiceState.LISTENING)
        }
        synchronized(detector) { detector.reset() }
    }

    /** Ends call [which] with an error; nothing when that call is already over (hung up or failed). */
    private fun fail(detail: String, which: Int) {
        val close = synchronized(lock) {
            if (stopped || call != which) return
            stopped = true
            setStateLocked(VoiceState.ERROR, detail)
            releaseLocked()
        }
        close()
    }

    /**
     * Ends the call's state and hands back what closes its microphone and player. Call that
     * outside [lock]: closing waits for their threads, which may be waiting for [lock] themselves
     * (a microphone chunk, the player going idle).
     */
    private fun releaseLocked(): () -> Unit {
        steps?.close()
        steps = null
        scope?.cancel()
        scope = null
        val closingMic = mic
        val closingPlayer = player
        mic = null
        player = null
        live = false
        token = null
        notices.clear()
        open.clear()
        results.clear()
        turnWords = ""
        thinking = false
        downloading = false
        queued = 0
        synchronized(detector) { detector.reset() }
        return {
            closingMic?.close()
            closingPlayer?.close()
        }
    }

    private fun setState(next: VoiceState, detail: String? = null) {
        synchronized(lock) { setStateLocked(next, detail) }
    }

    private fun setStateLocked(next: VoiceState, detail: String? = null) {
        if (next != state || detail != null) {
            state = next
            post { options.callbacks.onState(next, detail) }
        }
    }

    companion object {
        private const val INPUT_RATE = 16000
        private const val OUTPUT_RATE = 24000
        private const val JSON = "application/json"
        /** How long a tool call may stay unanswered (an `ask_agent` call waits for /turn to accept it). */
        internal const val TOOL_SECONDS = 20L
        internal const val SESSION_GONE = "This conversation has ended on the service; start a new one."

        private fun mainThread(): (() -> Unit) -> Unit {
            val main = Handler(Looper.getMainLooper())
            return { work -> main.post(work) }
        }
    }
}

/** What a DeepSeek call plays and records with: the device's own, or a test's. */
internal interface DeskAudio {
    fun player(rate: Int, onIdle: () -> Unit): DeskPlayer
    fun microphone(rate: Int, onChunk: (ByteArray) -> Unit): DeskMicrophone
}

internal interface DeskPlayer {
    val playing: Boolean
    val level: Float
    fun start()
    fun enqueue(pcm: ByteArray)
    fun close()
}

internal interface DeskMicrophone {
    val level: Float
    fun start()
    fun close()
}

private class DeviceAudio(private val micKeepAlive: MicKeepAlive) : DeskAudio {
    override fun player(rate: Int, onIdle: () -> Unit): DeskPlayer = PcmPlayer(rate, onIdle)
    override fun microphone(rate: Int, onChunk: (ByteArray) -> Unit): DeskMicrophone = MicCapture(rate, micKeepAlive, onChunk)
}

/** The tool calls in a `/reply` answer. */
internal fun deskCalls(array: JsonArray?): List<ToolCall> = array.orEmpty().mapNotNull { item ->
    val call = item as? JsonObject ?: return@mapNotNull null
    val id = (call["id"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
    val name = (call["name"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
    ToolCall(id, name, call["args"] as? JsonObject ?: JsonObject(emptyMap()))
}

/** 16-bit mono PCM in a WAV file, as DeepSeek speech recognition takes it. */
internal fun wavFromPcm(samples: ShortArray, rate: Int): ByteArray {
    val data = samples.size * 2
    val buffer = ByteBuffer.allocate(44 + data).order(ByteOrder.LITTLE_ENDIAN)
    buffer.put("RIFF".toByteArray()).putInt(36 + data).put("WAVE".toByteArray())
    buffer.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1).putInt(rate).putInt(rate * 2).putShort(2).putShort(16)
    buffer.put("data".toByteArray()).putInt(data)
    samples.forEach { buffer.putShort(it) }
    return buffer.array()
}

/**
 * Finds utterances in 40 ms chunks by loudness against the room's own noise floor, as the Web
 * page does: speech starts after [startChunks] of voice and ends after [endChunks] of quiet; the
 * [preRollChunks] before it are kept so the first syllable is not cut, and fewer than
 * [minSpeechChunks] of voice (a cough) is dropped.
 *
 * The floor follows quiet chunks, and rises to the quietest chunk of the last
 * [floorWindowChunks] (3 s) when that is louder: after a sudden rise in steady noise no chunk is
 * quiet any more, but speech has quieter moments between words within that time and steady noise
 * does not, so the floor settles on the noise and the utterance it started ends after
 * [endChunks] instead of running to [maxChunks] and sending noise to recognition.
 */
internal class UtteranceDetector(
    private val startChunks: Int = 3,
    private val endChunks: Int = 20,
    private val preRollChunks: Int = 8,
    private val minSpeechChunks: Int = 8,
    private val maxChunks: Int = 750,
    private val floorWindowChunks: Int = 75,
) {
    private var floor = 0.002
    /** The levels of the latest chunks, kept across utterances (a ring of [floorWindowChunks]). */
    private val recent = DoubleArray(floorWindowChunks)
    private var seen = 0
    private var run = 0
    private var quiet = 0
    private var voiced = 0
    private var speaking = false
    private var before = ArrayDeque<ByteArray>()
    private var chunks = mutableListOf<ByteArray>()

    /**
     * Takes the next chunk of little-endian 16-bit PCM (kept, not copied); returns a whole
     * utterance when the user has just stopped talking.
     */
    fun push(pcm: ByteArray): ShortArray? {
        val level = pcm16Rms(pcm)
        recent[seen % floorWindowChunks] = level
        seen++
        if (seen >= floorWindowChunks) floor = max(floor, recent.min())
        // Quiet speech through a noise-suppressed microphone is near 0.01 RMS; see the Web detector.
        val voice = level > max(0.006, floor * 3)
        if (!speaking) {
            before.addLast(pcm)
            if (before.size > preRollChunks + startChunks) before.removeFirst()
            if (!voice) {
                run = 0
                floor = floor * 0.95 + level * 0.05
                return null
            }
            if (++run < startChunks) return null
            speaking = true
            chunks = before.toMutableList()
            before = ArrayDeque()
            voiced = run
            quiet = 0
            return null
        }
        chunks += pcm
        if (voice) { voiced++; quiet = 0 } else quiet++
        if (quiet < endChunks && chunks.size < maxChunks) return null
        val done = if (voiced >= minSpeechChunks) concat(chunks) else null
        reset()
        return done
    }

    fun reset() {
        run = 0; quiet = 0; voiced = 0; speaking = false
        before = ArrayDeque()
        chunks = mutableListOf()
    }

    private fun concat(parts: List<ByteArray>): ShortArray {
        val out = ShortArray(parts.sumOf { it.size / 2 })
        var at = 0
        for (part in parts) {
            val samples = part.size / 2
            ByteBuffer.wrap(part, 0, samples * 2).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(out, at, samples)
            at += samples
        }
        return out
    }
}
