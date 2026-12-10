package ai.littlepress.demo.live

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class DeepSeekVoiceTest {
    private fun chunk(amplitude: Int) = pcm(ShortArray(640) { amplitude.toShort() })

    @Test
    fun anUtteranceKeepsTheLeadInAndEndsAfterTheQuiet() {
        val detector = UtteranceDetector(startChunks = 2, endChunks = 3, preRollChunks = 2, minSpeechChunks = 2)
        repeat(5) { assertNull(detector.push(chunk(10))) }
        repeat(3) { assertNull(detector.push(chunk(8000))) }
        assertNull(detector.push(chunk(10)))
        assertNull(detector.push(chunk(10)))
        val utterance = detector.push(chunk(10))!!
        // Two quiet chunks of lead-in, three of voice, three of trailing quiet: as on the Web page.
        assertEquals(640 * 8, utterance.size)
        assertEquals(10, utterance[1279].toInt())
        assertEquals(8000, utterance[1280].toInt())
    }

    @Test
    fun aShortNoiseIsNotAnUtterance() {
        val detector = UtteranceDetector(startChunks = 2, endChunks = 3, minSpeechChunks = 4)
        detector.push(chunk(8000))
        detector.push(chunk(8000))
        repeat(3) { assertNull(detector.push(chunk(10))) }
    }

    @Test
    fun theWavHeaderDescribes16kMono16Bit() {
        val wav = wavFromPcm(shortArrayOf(1, -1), 16000)
        val view = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals("RIFF", String(wav, 0, 4))
        assertEquals("WAVE", String(wav, 8, 4))
        assertEquals(1, view.getShort(22).toInt())
        assertEquals(16000, view.getInt(24))
        assertEquals(16, view.getShort(34).toInt())
        assertEquals(4, view.getInt(40))
        assertEquals(48, wav.size)
        assertEquals(-1, view.getShort(46).toInt())
    }

    @Test
    fun samplesAreReadLittleEndian() {
        // 0x8000 little-endian is full scale; read big-endian it would be almost silence.
        assertEquals(1.0, pcm16Rms(byteArrayOf(0, -128, 0, -128)), 1e-9)
        val utterance = UtteranceDetector(startChunks = 1, endChunks = 1, preRollChunks = 0, minSpeechChunks = 1)
            .let { detector -> detector.push(pcm(shortArrayOf(8000, -2))); detector.push(pcm(shortArrayOf(1, 0))) }!!
        assertEquals(listOf<Short>(8000, -2, 1, 0), utterance.toList())
    }

    @Test
    fun replyCallsKeepTheirIdNameAndArguments() {
        val array = Json.parseToJsonElement(
            """[{"id":"c1","name":"ask_agent","args":{"request":"画一个单摆"}},{"name":"no id"},{"id":"c2","name":"set_ui_value"}]"""
        ) as JsonArray
        val calls = deskCalls(array)
        assertEquals(listOf("c1", "c2"), calls.map { it.id })
        assertEquals("画一个单摆", calls[0].args["request"]!!.jsonPrimitive.content)
        assertEquals(0, calls[1].args.size)
    }

    @Test
    fun quietSpeechCountsAndSteadyHissDoesNot() {
        val detector = UtteranceDetector()
        val hiss = pcm(ShortArray(640) { if (it % 2 == 0) 60 else -60 })
        repeat(200) { assertNull(detector.push(hiss)) }
        // About 0.01 RMS: where a laptop microphone puts quiet speech.
        repeat(20) { assertNull(detector.push(chunk(330))) }
        var utterance: ShortArray? = null
        repeat(20) { if (utterance == null) utterance = detector.push(hiss) }
        assertNotNull(utterance)
    }

    @Test
    fun afterAStepUpInSteadyNoiseTheFloorFollowsAndSpeechStillCounts() {
        val detector = UtteranceDetector()
        fun noise(amplitude: Int) = pcm(ShortArray(640) { if (it % 2 == 0) amplitude.toShort() else (-amplitude).toShort() })
        repeat(100) { assertNull(detector.push(noise(30))) }
        // A fan turns on: about 0.05 RMS, far over the old floor, so it starts an utterance.
        val found = mutableListOf<Int>()
        repeat(750) { detector.push(noise(1640))?.let { found += it.size / 640 } }
        // It ends once the floor has caught up (a few seconds), not at 30 s, and starts no other.
        assertEquals(1, found.size)
        assertTrue("the noise utterance was ${found[0]} chunks", found[0] < 150)
        // Speech over the fan, with the pauses between words, is still found.
        repeat(6) {
            repeat(10) { assertNull(detector.push(noise(12000))) }
            repeat(3) { assertNull(detector.push(noise(1640))) }
        }
        var utterance: ShortArray? = null
        repeat(25) { if (utterance == null) utterance = detector.push(noise(1640)) }
        assertNotNull(utterance)
        assertTrue(utterance!!.size / 640 < 120)
    }

    @Test
    fun theSharedLevelMathReadsFullScaleAsOne() {
        assertEquals(1.0, pcm16Rms(pcm(ShortArray(4) { Short.MIN_VALUE })), 1e-9)
        assertEquals(0.0, pcm16Rms(ByteArray(0)), 0.0)
        // Only the first [length] bytes count.
        assertEquals(1.0, pcm16Rms(pcm(shortArrayOf(Short.MIN_VALUE, 0)), 2), 1e-9)
    }

    @Test
    fun aNoticeWhileConnectingWaitsAndUsesThisCallsTicket() {
        val call = Call()
        call.voice.start()
        call.ticket("old")
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        call.voice.stop()

        call.voice.start()
        call.voice.say("[UI] Pendulum ready")
        Thread.sleep(100)
        // Still connecting: nothing sent, and not listening before the microphone is open.
        assertTrue(call.requests.isEmpty())
        assertEquals(VoiceState.CONNECTING, call.states.last())
        call.ticket("new")
        call.until { call.requests.isNotEmpty() && call.states.last() == VoiceState.LISTENING }
        assertEquals(listOf(Triple("new", "/reply", """{"notice":"[UI] Pendulum ready"}""")), call.requests.toList())
        call.voice.stop()
    }

    @Test
    fun hangingUpDoesNotHoldTheCallWhileTheAudioThreadsFinish() {
        val call = Call()
        call.voice.start()
        call.ticket("t")
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        call.voice.stop()
        // The microphone's thread, delivering one last chunk while it is closed, was not kept
        // waiting for the call's lock.
        assertEquals(true, call.microphone.finishedCleanly)
    }

    @Test
    fun aConversationTheServiceForgotEndsTheCall() {
        val call = Call(refuse = LiveError(404, "unknown session"))
        call.voice.start()
        call.ticket("t")
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        call.voice.say("[UI] ready")
        call.until { call.states.lastOrNull() == VoiceState.ERROR }
        assertEquals(DeepSeekVoice.SESSION_GONE, call.details.last())
    }

    @Test
    fun everyRoundOfCallsTheServiceHandsOutIsRunWithTheTurnsWords() {
        // The service limits the rounds; the app runs whatever it is given.
        val rounds = 6
        val replies = ArrayDeque((0 until rounds).map { index ->
            """{"say": "", "calls": [{"id": "c$index", "name": "set_ui_value", "args": {"name": "n", "value": "$index"}}]}"""
        })
        val call = Call(replies = replies)
        call.voice.start()
        call.ticket("t")
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        repeat(10) { call.microphone.onChunk(chunk(8000)) }
        repeat(20) { call.microphone.onChunk(chunk(0)) }
        for (index in 0 until rounds) {
            call.until { call.toolCalls.size > index }
            call.voice.respondTool("c$index", JsonObject(emptyMap()))
        }
        call.until { call.states.lastOrNull() == VoiceState.LISTENING && call.requests.size == rounds + 2 }
        assertEquals((0 until rounds).map { "c$it" }, call.toolCalls.map { it.id })
        assertTrue(call.toolCalls.all { it.transcript == "画一个单摆" })
        call.voice.stop()
    }

    @Test
    fun aToolCallTheAppNeverAnswersIsAnsweredAsFailedAndTheCallListensAgain() {
        val replies = ArrayDeque(listOf("""{"say": "", "calls": [{"id": "c1", "name": "ask_agent", "args": {"request": "x"}}]}"""))
        val call = Call(replies = replies, toolTimeoutMillis = 50)
        call.voice.start()
        call.ticket("t")
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        repeat(10) { call.microphone.onChunk(chunk(8000)) }
        repeat(20) { call.microphone.onChunk(chunk(0)) }
        // The handler is stuck (a /turn request that never returns): nobody answers c1.
        call.until { call.toolCalls.size == 1 }
        call.until { call.requests.size == 3 && call.states.lastOrNull() == VoiceState.LISTENING }
        assertEquals(
            """{"results":[{"id":"c1","output":{"status":"failed","reason":"no answer within 0.05 s"}}]}""",
            call.requests.last().third,
        )
        // A late answer from the stuck handler is not sent again.
        call.voice.respondTool("c1", JsonObject(emptyMap()))
        Thread.sleep(50)
        assertEquals(3, call.requests.size)
        call.voice.stop()
    }

    @Test
    fun aSpeechRecognitionThatTimesOutDoesNotStopTheCallHearingTheNextUtterance() {
        val heard = AtomicInteger()
        val speech = object : PhoneSpeech {
            override suspend fun transcribe(wav: ByteArray, chinese: Boolean): String {
                if (heard.incrementAndGet() == 1) {
                    // What the phone does on a timeout: a LiveError, not a CancellationException.
                    try { withTimeout(50) { delay(1000) } } catch (timeout: kotlinx.coroutines.TimeoutCancellationException) {
                        throw LiveError(0, "Speech recognition timed out.")
                    }
                }
                return "画一个单摆"
            }
            override suspend fun speak(text: String, chinese: Boolean, onChunk: (ByteArray) -> Unit) = Unit
        }
        val call = Call(wrapDesk = { PhoneSpeechDesk(it, speech, chinese = false) })
        call.voice.start()
        call.ticket("t")
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        repeat(2) {
            repeat(10) { call.microphone.onChunk(chunk(8000)) }
            repeat(20) { call.microphone.onChunk(chunk(0)) }
            call.until { heard.get() > it && call.states.lastOrNull() == VoiceState.LISTENING }
        }
        // The second utterance was heard and answered: the first timeout did not end the worker.
        call.until { call.requests.any { it.second == "/reply" } }
        call.voice.stop()
    }

    @Test
    fun aPlayerOpenedBeforeAMicrophoneThatFailsIsClosed() {
        val call = Call(failMicrophone = true)
        call.voice.start()
        call.ticket("t")
        call.until { call.states.lastOrNull() == VoiceState.ERROR }
        assertEquals("no microphone", call.details.last())
        assertEquals(1, call.playersClosed.get())
    }

    @Test
    fun aNoticeTakenOffTheQueueKeepsTheCallBusyUntilItIsAnswered() {
        // A reply is under way when a notice comes; when it ends, the notice goes next. The player
        // reporting "done" from its own thread meanwhile must never see the call idle in between.
        val release = CountDownLatch(1)
        val noticeSent = CountDownLatch(1)
        val noticeHeld = CountDownLatch(1)
        val call = Call(beforeReply = { body ->
            if (body.contains("user")) release.await(3, TimeUnit.SECONDS)
            if (body.contains("notice")) { noticeSent.countDown(); noticeHeld.await(3, TimeUnit.SECONDS) }
        })
        call.voice.start()
        call.ticket("t")
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        repeat(10) { call.microphone.onChunk(chunk(8000)) }
        repeat(20) { call.microphone.onChunk(chunk(0)) }
        call.until { call.requests.size == 2 }
        call.voice.say("[UI] ready")
        val from = call.states.size
        val running = AtomicBoolean(true)
        val hammer = thread { while (running.get()) call.idle() }
        release.countDown()
        assertTrue(noticeSent.await(3, TimeUnit.SECONDS))
        val between = call.states.toList().drop(from)
        running.set(false)
        hammer.join()
        noticeHeld.countDown()
        assertTrue("the call was idle between the reply and the notice: $between", VoiceState.LISTENING !in between)
        call.until { call.states.lastOrNull() == VoiceState.LISTENING }
        call.voice.stop()
    }

    /** A DeepSeek call with fake audio, a fake service, and tickets handed over by the test. */
    private class Call(
        refuse: LiveError? = null,
        replies: ArrayDeque<String> = ArrayDeque(),
        toolTimeoutMillis: Long = 20_000,
        /** Runs before the service answers a `/reply`, with its body. */
        beforeReply: (String) -> Unit = {},
        failMicrophone: Boolean = false,
        wrapDesk: (DeskTransport) -> DeskTransport = { it },
    ) {
        val toolCalls: MutableList<ToolCall> = Collections.synchronizedList(mutableListOf())
        val states: MutableList<VoiceState> = Collections.synchronizedList(mutableListOf())
        val details: MutableList<String?> = Collections.synchronizedList(mutableListOf())
        val requests: MutableList<Triple<String, String, String>> = Collections.synchronizedList(mutableListOf())
        private val tickets = LinkedBlockingQueue<CompletableDeferred<VoiceToken>>()
        val microphone = FakeMicrophone()

        val voice = DeepSeekVoice(
            VoiceOptions(
                fetchToken = { _, _ -> CompletableDeferred<VoiceToken>().also { tickets.put(it) }.await() },
                callbacks = object : VoiceCallbacks {
                    override fun onState(state: VoiceState, detail: String?) { states += state; details += detail }
                    override fun onToolCall(call: ToolCall) { toolCalls += call }
                },
                postOffer = { _, _ -> "" },
                desk = wrapDesk(object : DeskTransport {
                    override suspend fun post(token: VoiceToken, path: String, body: ByteArray, contentType: String): ByteArray {
                        requests += Triple(token.token, path, body.toString(Charsets.UTF_8))
                        if (refuse != null) throw refuse
                        if (path == "/hear") return """{"text": "画一个单摆"}""".toByteArray()
                        beforeReply(body.toString(Charsets.UTF_8))
                        return (synchronized(replies) { replies.removeFirstOrNull() } ?: """{"say": "", "calls": []}""").toByteArray()
                    }
                    override suspend fun stream(token: VoiceToken, path: String, body: ByteArray, contentType: String, onChunk: (ByteArray) -> Unit) = Unit
                }),
            ),
            object : DeskAudio {
                override fun player(rate: Int, onIdle: () -> Unit): DeskPlayer = object : DeskPlayer {
                    override val playing = false
                    override val level = 0f
                    override fun start() = Unit
                    override fun enqueue(pcm: ByteArray) = Unit
                    override fun close() { playersClosed.incrementAndGet() }
                }.also { idle = onIdle }
                override fun microphone(rate: Int, onChunk: (ByteArray) -> Unit): DeskMicrophone {
                    if (failMicrophone) throw IllegalStateException("no microphone")
                    return microphone.also { it.onChunk = onChunk }
                }
            },
            post = { work -> work() },
            toolTimeoutMillis = toolTimeoutMillis,
        )
        val playersClosed = AtomicInteger()
        /** The player's "done playing", as its thread reports it. */
        @Volatile var idle: () -> Unit = {}

        /** Hands the call waiting for its ticket this one. */
        fun ticket(token: String) {
            tickets.take().complete(VoiceToken("deepseek", token, "stella", null, "/api/aegis/live/deepseek"))
        }

        fun until(condition: () -> Boolean) {
            val deadline = System.currentTimeMillis() + 3000
            while (!condition()) {
                if (System.currentTimeMillis() > deadline) throw AssertionError("timed out; states $states, requests $requests")
                Thread.sleep(5)
            }
        }
    }

    /** Like the device microphone, closing waits for its thread, which may be handing over a chunk. */
    private class FakeMicrophone : DeskMicrophone {
        var onChunk: (ByteArray) -> Unit = {}
        @Volatile var finishedCleanly: Boolean? = null
        override val level = 0f
        override fun start() = Unit
        override fun close() {
            val last = thread { onChunk(ByteArray(1280)) }
            last.join(1000)
            finishedCleanly = !last.isAlive
        }
    }
}

/** Little-endian 16-bit PCM bytes of [samples], as the microphone hands them over. */
private fun pcm(samples: ShortArray): ByteArray {
    val buffer = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
    samples.forEach { buffer.putShort(it) }
    return buffer.array()
}
