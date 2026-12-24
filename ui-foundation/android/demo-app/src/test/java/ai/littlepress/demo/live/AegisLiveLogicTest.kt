package ai.littlepress.demo.live

import ai.littlepress.demo.isBareNewlineInsertion
import kotlinx.serialization.json.jsonObject
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.runBlocking
import ai.littlepress.sdk.aegis.AegisStateSnapshot
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class AegisLiveLogicTest {
    @Test
    fun findUiInputMatchesExactNormalizedDescriptionAndUniquePartial() {
        val inputs = listOf(
            UiInput(name = "length_m", type = "number", description = "摆长（米）", min = 0.2, max = 5.0),
            UiInput(name = "gravity", type = "number", description = "重力加速度", min = 1.0, max = 25.0),
            UiInput(name = "show_trail", type = "boolean", description = "显示轨迹"),
        )
        assertEquals("length_m", findUiInput(inputs, "length_m")?.name)
        assertEquals("length_m", findUiInput(inputs, "lengthM")?.name)
        assertEquals("length_m", findUiInput(inputs, "length")?.name)
        assertEquals("length_m", findUiInput(inputs, "摆长")?.name)
        assertEquals("show_trail", findUiInput(inputs, "轨迹")?.name)
        assertNull(findUiInput(inputs, ""))

        val ambiguous = listOf(
            UiInput(name = "speed_x", type = "number", description = "水平速度"),
            UiInput(name = "speed_y", type = "number", description = "垂直速度"),
        )
        assertNull(findUiInput(ambiguous, "speed"))
        assertNull(findUiInput(ambiguous, "速度"))
    }

    @Test
    fun parseUiInputValueValidatesNumberBooleanAndEnum() {
        val length = UiInput(name = "length_m", type = "number", min = 0.5, max = 3.0)
        val okNum = parseUiInputValue(length, JsonPrimitive("2.0"))
        assertNull(okNum.error)
        assertEquals(2.0, okNum.value!!.jsonPrimitive.double, 1e-6)

        val badNum = parseUiInputValue(length, JsonPrimitive(10.0))
        assertNotNull(badNum.error)
        assertEquals("out of range", badNum.error!!["reason"]?.jsonPrimitive?.content)

        val flag = UiInput(name = "paused", type = "boolean")
        assertTrue(parseUiInputValue(flag, JsonPrimitive("开")).value!!.jsonPrimitive.boolean)
        assertFalse(parseUiInputValue(flag, JsonPrimitive("关")).value!!.jsonPrimitive.boolean)
        assertNotNull(parseUiInputValue(flag, JsonPrimitive("maybe")).error)

        val mode = UiInput(name = "mode", type = "enum", options = listOf(JsonPrimitive("earth"), JsonPrimitive("moon")))
        assertEquals("moon", parseUiInputValue(mode, JsonPrimitive("moon")).value!!.jsonPrimitive.content)
        assertNotNull(parseUiInputValue(mode, JsonPrimitive("mars")).error)
    }

    @Test
    fun liveStateBindingPushesSetInputAndCommitsOutputs() {
        val observedOutputs = mutableListOf<Pair<String, JsonElement>>()
        val snapshots = mutableListOf<AegisStateSnapshot>()
        val binding = LiveStateBinding(
            declaredInputs = setOf("length_m"),
            initial = AegisStateSnapshot(0L, JsonObject(mapOf("length_m" to JsonPrimitive(1.0)))),
            onOutput = { name, value -> observedOutputs += name to value },
        )
        val sub = binding.subscribe { snapshots += it }
        try {
            assertFalse(binding.setInput("unknown", JsonPrimitive(2.0)))
            assertTrue(binding.setInput("length_m", JsonPrimitive(2.0)))
            assertEquals(1L, binding.current().revision)
            assertEquals(2.0, binding.current().inputs["length_m"]!!.jsonPrimitive.double, 1e-6)
            assertEquals(1, snapshots.size)

            val committed = binding.commit("length_m", JsonPrimitive(2.5), expectedRevision = 1L).get()
            assertEquals(2L, committed.revision)
            assertEquals(1, observedOutputs.size)
            assertEquals("length_m", observedOutputs[0].first)
        } finally {
            sub.close()
        }
    }

    @Test
    fun geminiHelpersNormalizeModelDurationAndPcmLevel() {
        assertEquals("models/gemini-2.5-flash", geminiModelPath("gemini-2.5-flash"))
        assertEquals("models/gemini-2.5-flash", geminiModelPath("models/gemini-2.5-flash"))
        assertEquals(57.5, geminiDurationSeconds("57.5s"), 1e-6)
        assertEquals(30.0, geminiDurationSeconds(null), 1e-6)

        val silence = ByteArray(640)
        assertEquals(0f, pcm16Level(silence), 1e-6f)

        val loud = ByteArray(640)
        val buf = ByteBuffer.wrap(loud).order(ByteOrder.LITTLE_ENDIAN)
        repeat(320) { buf.putShort(12000) }
        assertTrue(pcm16Level(loud) > 0.8f)
    }

    @Test
    fun bareNewlineInsertionDetectsSingleEnterButAllowsPasteAndNormalTyping() {
        assertTrue(isBareNewlineInsertion("Make a 3D model", "Make a 3D model\n"))
        assertTrue(isBareNewlineInsertion("hello world", "hello\n world"))
        assertFalse(isBareNewlineInsertion("hello", "hello!"))
        assertFalse(isBareNewlineInsertion("hello", "hello\nline 2"))
        assertFalse(isBareNewlineInsertion("hello\n", "hello"))
    }

    @Test
    fun usableOriginAcceptsOnlyHttpAddressesWithAHost() {
        assertEquals("https://studio.example.com", usableOrigin(" https://studio.example.com/ "))
        assertEquals("http://10.0.2.2:8200", usableOrigin("http://10.0.2.2:8200"))
        assertNull(usableOrigin("10.0.2.2:8200"))
        assertNull(usableOrigin("studio.example.com"))
        assertNull(usableOrigin("ftp://example.com"))
        assertNull(usableOrigin("https://"))
        assertNull(usableOrigin(""))
    }

    @Test
    fun aTokenIsKeptPerSchemeHostAndPort() {
        assertEquals("https://studio.example.com:443", tokenKey("https://studio.example.com"))
        assertEquals("https://studio.example.com:443", tokenKey(" https://Studio.Example.com:443/ "))
        assertEquals("http://10.0.2.2:8200", tokenKey("http://10.0.2.2:8200"))
        assertEquals("http://10.0.2.2:80", tokenKey("http://10.0.2.2"))
        assertEquals("http://[::1]:8200", tokenKey("http://[::1]:8200"))
        // Another scheme or port is another service.
        assertFalse(tokenKey("http://studio.example.com") == tokenKey("https://studio.example.com"))
        assertFalse(tokenKey("http://10.0.2.2:8201") == tokenKey("http://10.0.2.2:8200"))
        assertNull(tokenKey("studio.example.com"))
        assertNull(tokenKey(""))
    }

    @Test
    fun usableTokenKeepsOnlyWhatAHeaderCanCarry() {
        assertEquals("abc-DEF_123.~", LiveClient.usableToken("  abc-DEF_123.~\n"))
        assertEquals("", LiveClient.usableToken("   "))
        assertNull(LiveClient.usableToken("two words"))
        assertNull(LiveClient.usableToken("口令"))
        assertEquals("", LiveClient("http://10.0.2.2:8200", "口令").token)
    }

    @Test
    fun isAndroidEmulatorDistinguishesEmulatorsFromPhysicalAndUnknownDevices() {
        assertTrue(
            isAndroidEmulator(
                fingerprint = "google/sdk_gphone64_arm64/emu64a:15/AE3A/123:userdebug/dev-keys",
                hardware = "ranchu",
                model = "sdk_gphone64_arm64",
                product = "sdk_gphone64_arm64",
                manufacturer = "Google",
            )
        )
        assertTrue(
            isAndroidEmulator(
                fingerprint = "generic/aosp/generic:14/UP1A/1:eng/test-keys",
                hardware = "goldfish",
                model = "Android SDK built for arm64",
                product = "emulator",
                manufacturer = "unknown",
            )
        )
        assertFalse(
            isAndroidEmulator(
                fingerprint = "google/caiman/caiman:15/AP3A.241005.015/12366759:user/release-keys",
                hardware = "caiman",
                model = "Pixel 9 Pro",
                product = "caiman",
                manufacturer = "Google",
            )
        )
        // Unknown or placeholder Build fields must fail closed so physical devices never hold the mic.
        assertFalse(
            isAndroidEmulator(
                fingerprint = "unknown",
                hardware = "caiman",
                model = "Pixel 9 Pro",
                product = "caiman",
                manufacturer = "Google",
            )
        )
        assertFalse(
            isAndroidEmulator(
                fingerprint = "unknown",
                hardware = "unknown",
                model = "unknown",
                product = "unknown",
                manufacturer = "unknown",
            )
        )
        assertFalse(
            isAndroidEmulator(
                fingerprint = "generic/custom_device/custom:15/AP3A/1:user/release-keys",
                hardware = "qcom",
                model = "Custom Phone",
                product = "custom_device",
                manufacturer = "OEM",
            )
        )
    }

    @Test
    fun controllerBackgroundBlocksStandbyUntilForegroundAndDisposeClosesBeforeStoppingVoice() {
        val events = mutableListOf<String>()
        val keepAlive = object : MicKeepAlive {
            var closed = false
            var inForeground = true
            var holding = false
            override fun onCallMicActive() {
                holding = false
                events += "call_active"
            }
            override fun holdBetweenCalls() {
                if (!closed && inForeground && !holding) {
                    holding = true
                    events += "hold_between_calls"
                }
            }
            override fun setForeground(foreground: Boolean) {
                inForeground = foreground
                events += if (foreground) "foreground" else "background"
                if (!foreground) releaseStandby()
            }
            override fun releaseStandby() {
                if (holding) {
                    holding = false
                    events += "release_standby"
                }
            }
            override fun close() {
                closed = true
                events += "keepalive_close"
                releaseStandby()
            }
        }
        val fakeVoice = object : VoiceSession {
            override val provider = VoiceProvider.GEMINI
            override fun start() {
                events += "voice_start"
                keepAlive.onCallMicActive()
            }
            override fun stop() {
                keepAlive.holdBetweenCalls()
                events += "voice_stop"
            }
            override fun respondTool(id: String, result: JsonObject) = Unit
            override fun say(text: String) = Unit
            override fun setMuted(muted: Boolean) = Unit
            override fun levels() = VoiceLevels(0f, 0f)
        }
        val controller = AegisLiveController(
            isChinese = { false },
            voiceFactories = mapOf(VoiceProvider.GEMINI to { fakeVoice }),
            micKeepAlive = keepAlive,
            scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined),
        )
        val voiceField = AegisLiveController::class.java.getDeclaredField("voice").apply { isAccessible = true }

        // 1. Call 1 ends in foreground -> standby holds. Call 2 is still connecting (voice != null)
        //    when the user backgrounds the app -> standby MUST release immediately.
        keepAlive.holdBetweenCalls()
        assertTrue(keepAlive.holding)
        events.clear()
        voiceField.set(controller, fakeVoice)
        controller.onHostBackgrounded()
        assertFalse(keepAlive.holding)
        assertEquals(listOf("background", "release_standby"), events)

        // 2. While backgrounded, the active call ends (e.g., remote hangup) -> MUST NOT re-open standby.
        events.clear()
        fakeVoice.stop()
        assertFalse(keepAlive.holding)
        assertEquals(listOf("voice_stop"), events)

        // 3. Returning to foreground re-enables standby for future call hangups.
        events.clear()
        controller.onHostForegrounded()
        fakeVoice.stop()
        assertTrue(keepAlive.holding)
        assertEquals(listOf("foreground", "hold_between_calls", "voice_stop"), events)

        // 4. Screen disposal closes keep-alive BEFORE stopping the voice session so hangup during
        //    exit releases any standby and never opens a new one.
        events.clear()
        keepAlive.onCallMicActive()
        controller.dispose()
        assertFalse(keepAlive.holding)
        assertEquals(listOf("call_active", "keepalive_close", "voice_stop"), events)
    }

    @Test
    fun aFailedProgramShowsAShortBannerAndLogsTheReason() {
        val logged = mutableListOf<String>()
        val controller = AegisLiveController(
            isChinese = { false },
            voiceFactories = emptyMap(),
            logWarning = { logged += it },
            scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined),
        )

        controller.onSurfaceStatus("job-1", "failed:runtime_digest_mismatch")

        val banner = controller.ui.value.banner
        assertNotNull(banner)
        assertTrue(banner!!.bad)
        assertFalse("runtime_digest_mismatch" in banner.text)
        assertEquals(listOf("program job-1: failed:runtime_digest_mismatch"), logged)

        // Its own Retry button may still start it.
        controller.onSurfaceStatus("job-1", "ready")
        assertEquals(null, controller.ui.value.banner)
    }

    @Test
    fun aValueSetInWordsReachesOnlyTheProgramOnScreen() = runBlocking {
        val service = LiveClientTest.Server(200, """{"program": "x", "sha256": ""}""")
        val applied = mutableMapOf<String, kotlinx.serialization.json.JsonElement>()
        val surface = object : LiveProgramSurface {
            override var jobId: String? = null
            override fun show(artifact: LiveArtifact) { jobId = artifact.jobId }
            override fun setInput(name: String, value: kotlinx.serialization.json.JsonElement): Boolean { applied[name] = value; return true }
            override fun clear() { jobId = null }
        }
        val controller = AegisLiveController(
            initialOrigin = service.origin,
            isChinese = { false },
            voiceFactories = emptyMap(),
            scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined),
        )
        try {
            controller.attachSurface(surface)
            fun set(job: String, value: Double) = controller.handleServerEvent(kotlinx.serialization.json.Json.parseToJsonElement(
                """{"type": "set", "job_id": "$job", "name": "length_m", "value": $value}""",
            ).jsonObject)
            controller.handleServerEvent(kotlinx.serialization.json.Json.parseToJsonElement(
                """{"type": "ui", "job_id": "job-1", "status": "ready",
                   "inputs": [{"name": "length_m", "type": "number", "min": 0.5, "max": 5, "value": 1}]}""",
            ).jsonObject)
            // The surface has received the program but has not reported that it is ready.
            withTimeout(5_000) { while (!controller.ui.value.hasProgram) kotlinx.coroutines.delay(20) }
            set("job-1", 4.0)
            assertTrue(applied.isEmpty())
            controller.onSurfaceStatus("job-1", "ready")
            withTimeout(5_000) { while (applied["length_m"] == null) kotlinx.coroutines.delay(20) }
            assertEquals(4.0, applied.remove("length_m")?.jsonPrimitive?.double ?: -1.0, 1e-9)

            set("job-2", 3.0)  // another program: not this one's value
            set("job-1", 9.0)  // out of range
            assertTrue(applied.isEmpty())
            assertTrue(controller.ui.value.lines.any { it.role == ChatRole.NOTE && "length_m" in it.text })
            set("job-1", 2.0)
            assertEquals(2.0, applied["length_m"]?.jsonPrimitive?.double ?: -1.0, 1e-9)
        } finally {
            controller.dispose()
            service.close()
        }
    }

    @Test
    fun threeJsIsOffUntilChosenAndTheChoiceIsKept() {
        val saved = mutableListOf<Boolean>()
        fun controller(before: Boolean?) = AegisLiveController(
            isChinese = { false },
            voiceFactories = emptyMap(),
            savedSceneScripts = { before ?: false },
            onSceneScriptsSaved = { saved += it },
            scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined),
        )
        val first = controller(null)
        try {
            assertFalse(first.ui.value.sceneScripts)
            first.chooseSceneScripts(false)
            first.chooseSceneScripts(true)
            assertTrue(first.ui.value.sceneScripts)
            assertEquals(listOf(true), saved)
        } finally {
            first.dispose()
        }
        val next = controller(true)
        try {
            assertTrue(next.ui.value.sceneScripts)
        } finally {
            next.dispose()
        }
    }

    /** Every program of this service claims a three.js scene. Only one the person asked for may draw it. */
    @Test
    fun aServiceCannotBringInThreeJsThatWasNotAskedFor() = runBlocking {
        val asked = mutableListOf<Boolean>()
        val backend = object : LiveBackend by LiveClient("http://127.0.0.1:1") {
            override suspend fun profiles(language: String?) = LiveProfiles("p", listOf(LiveProfile("p", "Lab", null, emptyList(), false)))
            override suspend fun startSession(profile: String?, local: Boolean, web: Boolean, language: String?, thinking: String?) = LiveSession("s", "p")
            override suspend fun readKnowledge(session: String) = ""
            override suspend fun turn(session: String, callId: String, request: String, transcript: String?, sceneScripts: Boolean): String {
                asked += sceneScripts
                return "job"
            }
            override suspend fun artifact(session: String, jobId: String) = LiveArtifact(jobId, "x", "", null, sceneScripts = true)
            override fun events(session: String, onOpen: () -> Unit) = kotlinx.coroutines.flow.flow<JsonObject> { onOpen(); kotlinx.coroutines.awaitCancellation() }
        }
        val shown = mutableMapOf<String, Boolean>()
        val controller = AegisLiveController(
            isChinese = { false },
            voiceFactories = emptyMap(),
            clientFactory = { _, _ -> backend },
            scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined),
        )
        try {
            controller.attachSurface(object : LiveProgramSurface {
                override var jobId: String? = null
                override fun show(artifact: LiveArtifact) { shown[artifact.jobId] = artifact.sceneScripts }
                override fun setInput(name: String, value: JsonElement) = true
                override fun clear() = Unit
            })
            controller.start()
            withTimeout(5_000) { while (controller.ui.value.session != "s") kotlinx.coroutines.delay(20) }
            suspend fun ask(words: String) {
                val before = asked.size
                controller.updateText(words)
                controller.sendTyped()
                withTimeout(5_000) { while (asked.size == before) kotlinx.coroutines.delay(20) }
            }
            suspend fun ready(job: String): Boolean {
                controller.handleServerEvent(kotlinx.serialization.json.Json.parseToJsonElement("""{"type": "ui", "job_id": "$job", "status": "ready"}""").jsonObject)
                return withTimeout(5_000) { while (job !in shown) kotlinx.coroutines.delay(20); shown.getValue(job) }
            }
            ask("A pump station")
            assertFalse(ready("job-1"))
            controller.chooseSceneScripts(true)
            ask("A pump station in 3D")
            assertTrue(ready("job-2"))
            // An edit made with the setting off again keeps the screen's three.js scene.
            controller.chooseSceneScripts(false)
            ask("Make it blue")
            assertTrue(ready("job-3"))
            assertEquals(listOf(false, true, false), asked)
        } finally {
            controller.dispose()
        }
    }

    @Test
    fun theThinkingChosenIsKeptAndOnlyLevelsTheServiceTakesAreUsed() {
        val saved = mutableListOf<String?>()
        val controller = AegisLiveController(
            isChinese = { false },
            voiceFactories = emptyMap(),
            savedThinking = { "none" },
            onThinkingSaved = { saved += it },
            scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined),
        )
        try {
            assertEquals("none", controller.ui.value.thinking)  // the choice from an earlier visit
            controller.chooseThinking("low")
            controller.chooseThinking("max")  // not a level the service takes: the endpoint's own setting
            assertEquals(listOf("low", null), saved)
            assertNull(controller.ui.value.thinking)
        } finally {
            controller.dispose()
        }
    }

    @Test
    fun aThinkingChoiceReachesTheSessionAndARefusedOneIsUndone() = runBlocking {
        val refuse = java.util.concurrent.atomic.AtomicBoolean(false)
        val service = LiveClientTest.Server(200, "{}") { target ->
            when {
                target.startsWith("/api/aegis/live/profiles") -> 200 to """{"default": "p1", "profiles": [{"id": "p1", "name": "Lab"}]}"""
                target == "/api/aegis/live/session" -> {
                    Thread.sleep(300)  // the conversation is still starting while a choice is made
                    200 to """{"session": "s1", "profile": "p1"}"""
                }
                target == "/api/aegis/live/session/thinking" -> if (refuse.get()) 500 to """{"detail": "down"}""" else 200 to "{}"
                target.startsWith("/api/aegis/live/session/knowledge") -> 200 to """{"text": ""}"""
                else -> null
            }
        }
        val saved = java.util.Collections.synchronizedList(mutableListOf<String?>())
        val controller = AegisLiveController(
            initialOrigin = service.origin,
            isChinese = { false },
            voiceFactories = emptyMap(),
            onThinkingSaved = { saved += it },
            scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined),
        )
        fun sent() = service.requests.filter { it[":target"] == "/api/aegis/live/session/thinking" }.map { it[":body"].orEmpty() }
        try {
            controller.start()
            // Asked for the session already (without a choice), and still waiting for it.
            withTimeout(5_000) { while (service.requests.none { it[":target"] == "/api/aegis/live/session" }) kotlinx.coroutines.delay(5) }
            assertTrue(service.requests.first { it[":target"] == "/api/aegis/live/session" }[":body"].orEmpty().let { "thinking" !in it })
            controller.chooseThinking("low")
            withTimeout(5_000) { while (sent().isEmpty()) kotlinx.coroutines.delay(20) }
            assertTrue(sent().single().contains(""""session":"s1""""))
            assertTrue(sent().single().contains(""""thinking":"low""""))

            controller.chooseThinking("none")
            withTimeout(5_000) { while (sent().size < 2) kotlinx.coroutines.delay(20) }
            assertTrue(sent()[1].contains(""""thinking":"none""""))

            refuse.set(true)
            controller.chooseThinking("high")
            withTimeout(5_000) { while (controller.ui.value.thinking != "none") kotlinx.coroutines.delay(20) }
            assertTrue(controller.ui.value.lines.any { it.role == ChatRole.ERROR && "Thinking" in it.text })
            assertEquals(listOf("low", "none", "high", "none"), saved.toList())
        } finally {
            controller.dispose()
            service.close()
        }
    }
}
