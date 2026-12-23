package ai.littlepress.demo.live

import ai.littlepress.sdk.export.aegis.AegisRuntimeReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Aegis on the phone: the front desk, writing and checking a screen, and speech, with stub models. */
class LocalLiveBackendTest {
    private val servers = mutableListOf<LiveClientTest.Server>()

    @After
    fun stop() = servers.forEach { it.close() }

    private val answer = """
        Here it is.
        ```json
        {"title": "Pendulum", "usage": "Drag the slider.", "inputs": {"length_m": {"type": "number", "value": 1, "min": 0.1, "max": 5, "description": "Length"}, "bad name": {"type": "number", "value": 1}, "mode": {"type": "string", "value": "slow", "options": ["slow", "fast"]}, "on": {"type": "boolean", "value": "yes"}}}
        ```
        ```jsx
        export default function App() { return null }
        ```
    """.trimIndent()

    @Test
    fun anAnswerIsReadAsTheServiceReadsIt() {
        val (spec, source) = LocalProgramWriter.parse(answer)
        assertEquals("export default function App() { return null }", source)
        val inputs = LocalProgramWriter.cleanInputs(spec)
        // Sorted, a bad name and a value of the wrong type dropped, options make an enum.
        assertEquals(listOf("length_m", "mode"), inputs.map { it["name"]!!.jsonPrimitive.content })
        assertEquals("enum", inputs[1]["type"]!!.jsonPrimitive.content)
        assertEquals("5", inputs[0]["max"]!!.jsonPrimitive.content)
        val meta = LocalProgramWriter.hostMeta(inputs)
        assertEquals("string", meta["inputs"]!!.jsonObject["mode"]!!.jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("slow", meta["state"]!!.jsonObject["inputs"]!!.jsonObject["mode"]!!.jsonPrimitive.content)
        try {
            LocalProgramWriter.parse("no program here")
            fail("an answer without a program is refused")
        } catch (_: LocalBuildError) {
        }
    }

    @Test
    fun theDeskCallsAToolAndSpeaksAfterItsResult() = runBlocking {
        val model = StubModel(
            replies = mutableListOf(
                toolCall("call-1", "ask_agent", """{"request":"Show a pendulum"}""", say = "Sure, one moment"),
                buildJsonObject { put("role", "assistant"); put("content", "**Here** it is.") },
            ),
        )
        val backend = backend(model)
        val session = backend.startSession(null, false, false, "en", null).id
        val token = backend.voiceToken(session, VoiceProvider.DEVICE, null)

        val first = reply(backend, token, buildJsonObject { put("user", "show me a pendulum") })
        assertEquals("Sure, one moment", first["say"]!!.jsonPrimitive.content)
        val call = first["calls"]!!.jsonArray.single().jsonObject
        assertEquals("ask_agent", call["name"]!!.jsonPrimitive.content)
        assertEquals("Show a pendulum", call["args"]!!.jsonObject["request"]!!.jsonPrimitive.content)
        assertTrue(model.tools.single() != null)

        val second = reply(backend, token, buildJsonObject {
            put("results", buildJsonArray { add(buildJsonObject { put("id", "call-1"); put("output", buildJsonObject { put("status", "started") }) }) })
        })
        assertEquals("Here it is.", second["say"]!!.jsonPrimitive.content)
        // The model saw its call answered by a tool message with the same id.
        val sent = model.messages.last()
        val tool = sent.map { it.jsonObject }.single { it["role"]!!.jsonPrimitive.content == "tool" }
        assertEquals("call-1", tool["tool_call_id"]!!.jsonPrimitive.content)
    }

    @Test
    fun aTurnBuildsACheckedScreenAfterOneRepair() = runBlocking {
        val model = StubModel(texts = mutableListOf("```jsx\nbroken(\n```", answer))
        val checks = mutableListOf<String>()
        val checker = LocalProgramChecker { source, state, _ ->
            checks += source
            assertEquals(0, state["revision"]!!.jsonPrimitive.content.toInt())
            if (source.startsWith("broken")) LocalProgramCheck("invalid", "PARSE", listOf("line 1: unexpected end"))
            else LocalProgramCheck("ok", "", compiled = "compiled program")
        }
        val backend = backend(model, checker)
        val session = backend.startSession(null, false, false, "en", null).id
        val events = async(Dispatchers.IO) { withTimeout(5000) { backend.events(session).take(4).toList() } }
        Thread.sleep(100)
        val jobId = backend.turn(session, "call-1", "Show a pendulum", "pendulum please")

        val seen = events.await()
        assertEquals(listOf("started", "ready"), seen.filter { it.str("type") == "ui" }.map { it.str("status") })
        assertEquals("Pendulum", seen[1].str("title"))
        assertTrue(seen.last().str("text")!!.startsWith("[UI] \"Pendulum\" is on screen."))
        assertEquals(2, checks.size)
        assertTrue("the repair carries the checker's problems", model.prompts[1].contains("- line 1: unexpected end"))
        assertTrue(model.prompts[0].contains("Their own words: \"pendulum please\""))
        assertEquals("compiled program", backend.artifact(session, jobId).program)
        assertEquals(listOf("GUIDE\n\nRULES", "GUIDE\n\nRULES"), model.systems)
        assertFalse(backend.artifact(session, jobId).sceneScripts)
    }

    @Test
    fun aThreeJsScreenIsAskedForCheckedAndMountedAsOneAndStaysOne() = runBlocking {
        val model = StubModel(texts = mutableListOf(answer, answer))
        val asked = mutableListOf<Boolean>()
        val pin = AegisRuntimeReference("aegis-quickjs-ui", "2.3.0", "a".repeat(64))
        val backend = backend(model, LocalProgramChecker { _, _, scenes ->
            asked += scenes
            LocalProgramCheck("ok", "", compiled = "x", runtime = pin, sceneScripts = scenes)
        })
        val session = backend.startSession(null, false, false, "en", null).id
        suspend fun build(call: String, sceneScripts: Boolean): LiveArtifact {
            val events = CoroutineScope(Dispatchers.IO).async { withTimeout(5000) { backend.events(session).take(4).toList() } }
            Thread.sleep(100)
            val job = backend.turn(session, call, "Show a pump station", null, sceneScripts)
            events.await()
            // The builder is free again a moment after its last event.
            Thread.sleep(50)
            return backend.artifact(session, job)
        }
        val first = build("c1", sceneScripts = true)
        assertTrue(first.sceneScripts)
        assertEquals(pin, first.runtime)
        // Turned off since, but the screen being changed draws with three.js.
        assertTrue(build("c2", sceneScripts = false).sceneScripts)
        assertEquals(listOf(true, true), asked)
        assertEquals(listOf("SCENE GUIDE\n\nRULES", "SCENE GUIDE\n\nRULES"), model.systems)
        // Said for a new screen only: a changed one keeps what it draws.
        assertEquals(listOf(true, false), model.prompts.map { "\n\nSCENE RULE\n\n" in it })
    }

    @Test
    fun aNewConversationDoesNotWaitForOrInheritTheLastOnesScreen() = runBlocking {
        val gate = CompletableDeferred<String>()
        val model = StubModel(texts = mutableListOf(), slow = gate)
        val backend = backend(model, LocalProgramChecker { _, _, _ -> LocalProgramCheck("ok", "", compiled = "x") })
        val first = backend.startSession(null, false, false, "en", null).id
        backend.turn(first, "c1", "Make a timer", null)
        try {
            backend.turn(first, "c2", "Make another", null)
            fail("one screen is built at a time")
        } catch (error: LiveError) {
            assertTrue(error.message!!.contains("Still building"))
        }
        // The first build has to be at the slow model: one that gets there later would take the next answer.
        withTimeout(5000) { while (model.prompts.isEmpty()) delay(5) }
        val second = backend.startSession(null, false, false, "en", null).id
        assertFalse(first == second)
        // The last conversation's screen is cancelled: this one may start its own at once.
        withTimeout(5000) { model.cancelled.await() }
        model.slow = null
        model.texts += answer
        val events = async(Dispatchers.IO) { withTimeout(5000) { backend.events(second).take(4).toList() } }
        Thread.sleep(100)
        backend.turn(second, "c3", "Show a pendulum", null)
        gate.complete(answer)
        assertEquals("ready", events.await()[1].str("status"))
        assertFalse("the new prompt does not carry the last screen", model.prompts.last().contains("The program on screen now"))
    }

    @Test
    fun deepSeekVoiceOnThePhoneHearsWithTheSavedKey() = runBlocking {
        val service = LiveClientTest.Server(200, """{"text":" 你好 "}""").also { servers += it }
        val backend = backend(StubModel(), deepseek = DeepSeekSpeech(service.origin + "/v1"), key = "sk-test")
        val session = backend.startSession(null, false, false, "zh", null).id
        val token = backend.voiceToken(session, VoiceProvider.DEEPSEEK, null)
        val heard = Json.parseToJsonElement(backend.post(token, "/hear", "RIFF".toByteArray(), "audio/wav").toString(Charsets.UTF_8)).jsonObject
        assertEquals("你好", heard.str("text"))
        assertEquals("/v1/tools/asr", service.requests.single()[":target"])
        assertEquals("Bearer sk-test", service.requests.single()["authorization"])
    }

    @Test
    fun deepSeekVoiceWithoutAKeySaysWhereToAddOne() = runBlocking {
        val backend = backend(StubModel(), key = "")
        val session = backend.startSession(null, false, false, "en", null).id
        try {
            backend.voiceToken(session, VoiceProvider.DEEPSEEK, null)
            fail("no key, no DeepSeek voice")
        } catch (error: LiveError) {
            assertEquals("no_voice_key", error.code)
        }
        // The phone's own speech needs no key.
        assertEquals("device", backend.voiceToken(session, VoiceProvider.DEVICE, null).provider)
    }

    @Test
    fun thePhonesVoiceWithTheServiceSendsOnlyTheReplyThere() = runBlocking {
        val inner = RecordingDesk()
        val speech = StubSpeech()
        val desk = PhoneSpeechDesk(inner, speech, chinese = true)
        val token = VoiceToken("deepseek", "ticket", "", null, "/desk")
        assertEquals("""{"text":"heard"}""", desk.post(token, "/hear", ByteArray(4), "audio/wav").toString(Charsets.UTF_8))
        val chunks = mutableListOf<ByteArray>()
        desk.stream(token, "/speech", """{"text":"你好"}""".toByteArray(), "application/json") { chunks += it }
        desk.post(token, "/reply", """{"user":"hi"}""".toByteArray(), "application/json")
        assertEquals(listOf("/reply"), inner.paths)
        assertEquals(listOf("你好"), speech.spoken)
        assertEquals(1, chunks.size)
    }

    @Test
    fun oneVoiceChoiceServesBothPlacesAndFallsBackWhereItCannotRun() {
        val saved = mutableListOf<Any>()
        val voices = VoiceProvider.entries.associateWith { { _: VoiceOptions -> error("not started") as VoiceSession } }
        val controller = AegisLiveController(
            isChinese = { false },
            voiceFactories = voices,
            clientFactory = { _, token -> LiveClient("http://127.0.0.1:1", token) },
            localBackend = { backend(StubModel()) },
            onLocalSaved = { saved += it },
            onProviderSaved = { saved += it },
            scope = CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.Unconfined),
        )
        assertEquals(listOf(VoiceProvider.DEVICE, VoiceProvider.DEEPSEEK, VoiceProvider.OPENAI, VoiceProvider.GEMINI), controller.ui.value.availableProviders)
        controller.selectProvider(VoiceProvider.OPENAI)
        controller.useLocal()
        assertTrue(controller.ui.value.local)
        assertEquals(listOf(VoiceProvider.DEVICE, VoiceProvider.DEEPSEEK), controller.ui.value.availableProviders)
        assertEquals(VoiceProvider.DEVICE, controller.ui.value.provider)
        controller.useService("http://127.0.0.1:1", "")
        assertFalse(controller.ui.value.local)
        assertEquals("the choice is kept for the service", VoiceProvider.OPENAI, controller.ui.value.provider)
        assertEquals(listOf<Any>(VoiceProvider.OPENAI, true, false), saved)
        controller.dispose()
    }

    @Test
    fun wavFromTheSynthesizerIsReadAndResampled() {
        val samples = ShortArray(160) { (it * 100).toShort() }
        val stereo = ByteBuffer.allocate(44 + samples.size * 4).order(ByteOrder.LITTLE_ENDIAN).apply {
            put("RIFF".toByteArray()); putInt(36 + samples.size * 4); put("WAVE".toByteArray())
            put("fmt ".toByteArray()); putInt(16); putShort(1); putShort(2); putInt(16000); putInt(64000); putShort(4); putShort(16)
            put("data".toByteArray()); putInt(-1)
            samples.forEach { putShort(it); putShort(it) }
        }.array()
        val audio = readWav(stereo)!!
        assertEquals(16000, audio.rate)
        assertEquals(samples.toList(), audio.samples.toList())
        val up = resample(audio.samples, 16000, 24000)
        assertEquals(240, up.size)
        assertEquals(200, up[3].toInt())
        assertEquals(66, up[1].toInt())
        assertEquals(null, readWav("not a wav".toByteArray()))
    }

    // ---- Helpers ----------------------------------------------------------------------------------

    private fun backend(
        model: StubModel,
        checker: LocalProgramChecker = LocalProgramChecker { _, _, _ -> LocalProgramCheck("ok", "", compiled = "x") },
        deepseek: DeepSeekSpeech = DeepSeekSpeech("http://127.0.0.1:1/v1"),
        key: String = "",
    ) = LocalLiveBackend(
        model = { model },
        writer = LocalProgramWriter(checker, guide = { scenes -> if (scenes) "SCENE GUIDE" else "GUIDE" }, rules = { "RULES\n" }, sceneRule = { "SCENE RULE\n" }),
        speech = StubSpeech(),
        deepseek = deepseek,
        deepseekKey = { key },
    )

    private suspend fun reply(backend: LocalLiveBackend, token: VoiceToken, body: JsonObject): JsonObject =
        Json.parseToJsonElement(backend.post(token, "/reply", body.toString().toByteArray(), "application/json").toString(Charsets.UTF_8)).jsonObject

    private fun toolCall(id: String, name: String, args: String, say: String) = buildJsonObject {
        put("role", "assistant"); put("content", say)
        put("tool_calls", buildJsonArray {
            add(buildJsonObject {
                put("id", id); put("type", "function")
                put("function", buildJsonObject { put("name", name); put("arguments", args) })
            })
        })
    }

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.content

    private class StubModel(
        val replies: MutableList<JsonObject> = mutableListOf(),
        val texts: MutableList<String> = mutableListOf(),
        @Volatile var slow: CompletableDeferred<String>? = null,
    ) : LocalModel {
        /** Completed when a build waiting on [slow] is cancelled. */
        val cancelled = CompletableDeferred<Unit>()
        val systems: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())
        val prompts: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())
        val messages = mutableListOf<JsonArray>()
        val tools = mutableListOf<JsonArray?>()

        override suspend fun text(system: String, prompt: String): String {
            systems += system
            // Read before the prompt is recorded: a test that saw the prompt may clear `slow` at once.
            val gate = slow
            prompts += prompt
            if (gate == null) return synchronized(texts) { texts.removeAt(0) }
            try {
                return gate.await()
            } catch (error: CancellationException) {
                cancelled.complete(Unit)
                throw error
            }
        }

        override suspend fun complete(messages: JsonArray, tools: JsonArray?): JsonObject {
            this.messages += messages
            this.tools += tools
            return replies.removeAt(0)
        }
    }

    private class StubSpeech : PhoneSpeech {
        val spoken = mutableListOf<String>()
        override suspend fun transcribe(wav: ByteArray, chinese: Boolean) = "heard"
        override suspend fun speak(text: String, chinese: Boolean, onChunk: (ByteArray) -> Unit) {
            spoken += text
            onChunk(ByteArray(4800))
        }
    }

    private class RecordingDesk : DeskTransport {
        val paths = mutableListOf<String>()
        override suspend fun post(token: VoiceToken, path: String, body: ByteArray, contentType: String): ByteArray {
            paths += path
            return """{"say":"","calls":[]}""".toByteArray()
        }

        override suspend fun stream(token: VoiceToken, path: String, body: ByteArray, contentType: String, onChunk: (ByteArray) -> Unit) {
            paths += path
        }
    }
}
