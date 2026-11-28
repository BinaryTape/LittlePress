package ai.littlepress.demo.live

import android.Manifest
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Collections

/**
 * Against this Mac's development service (10.0.2.2:8200, real model keys): run on demand with
 * `-e class ai.littlepress.demo.live.LiveServiceTest -e liveService 1 -e liveToken <LITTLEPRESS_TOKEN>`;
 * skipped otherwise.
 */
@RunWith(AndroidJUnit4::class)
class LiveServiceTest {
    private val arguments = InstrumentationRegistry.getArguments()
    private val enabled = arguments.getString("liveService") == "1"
    private val token = arguments.getString("liveToken").orEmpty()

    @Test
    fun aTypedRequestBuildsAProgramThatCanBeRead() = runBlocking {
        assumeTrue(enabled)
        val client = LiveClient(LiveClient.EMULATOR_DEV_ORIGIN, token)
        val session = client.startSession(null, local = true, web = false)
        val open = CompletableDeferred<Unit>()
        val ready = CompletableDeferred<JsonObject>()
        val job = launch {
            client.events(session.id) { open.complete(Unit) }
                .filter { it["type"]?.jsonPrimitive?.content == "ui" && it["status"]?.jsonPrimitive?.content != "started" }
                .first().let { ready.complete(it) }
        }
        withTimeout(10_000) { open.await() }
        assertTrue(client.turn(session.id, "c1", "Show me a pendulum with an adjustable length").isNotEmpty())
        val event = withTimeout(90_000) { ready.await() }
        job.cancel()
        assertEquals("ready", event["status"]?.jsonPrimitive?.content)
        val artifact = client.artifact(session.id, event["job_id"]!!.jsonPrimitive.content)
        assertTrue(artifact.program.isNotEmpty())
        assertTrue(artifact.hostMeta != null)
    }

    @Test
    fun anOpenAiCallConnectsThroughTheServiceAndSpeaksANotice() = runBlocking {
        assumeTrue(enabled)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val client = LiveClient(LiveClient.EMULATOR_DEV_ORIGIN, token)
        val session = client.startSession(null, local = true, web = false)
        val states = Collections.synchronizedList(mutableListOf<VoiceState>())
        val said = CompletableDeferred<String>()
        val listening = CompletableDeferred<Unit>()
        val callbacks = object : VoiceCallbacks {
            override fun onState(state: VoiceState, detail: String?) {
                states.add(state)
                if (state == VoiceState.LISTENING) listening.complete(Unit)
                if (state == VoiceState.ERROR) listening.completeExceptionally(IllegalStateException(detail))
            }
            override fun onToolCall(call: ToolCall) = Unit
            override fun onTranscript(role: Speaker, text: String, final: Boolean) {
                if (role == Speaker.ASSISTANT && final) said.complete(text)
            }
        }
        val voice = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
            OpenAiVoice(context, VoiceOptions({ provider, resume -> client.voiceToken(session.id, provider, resume) }, callbacks, client::postOffer))
                .also { it.start() }
        }
        try {
            withTimeout(20_000) { listening.await() }
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                voice.say("[UI] \"Pendulum\" is on screen. Tell the user in one short English sentence that it is ready.")
            }
            val text = withTimeout(30_000) { said.await() }
            assertTrue("the model said something: $text", text.isNotBlank())
            assertTrue(states.contains(VoiceState.SPEAKING))
        } finally {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { voice.close() }
        }
    }

    @Test
    fun aGeminiCallConnectsThroughTheServiceAndSpeaksANotice() = runBlocking {
        assumeTrue(enabled)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.RECORD_AUDIO)
        val client = LiveClient(LiveClient.EMULATOR_DEV_ORIGIN, token)
        val session = client.startSession(null, local = true, web = false)
        val states = Collections.synchronizedList(mutableListOf<VoiceState>())
        val said = CompletableDeferred<String>()
        val listening = CompletableDeferred<Unit>()
        val callbacks = object : VoiceCallbacks {
            override fun onState(state: VoiceState, detail: String?) {
                states.add(state)
                if (state == VoiceState.LISTENING) listening.complete(Unit)
                if (state == VoiceState.ERROR) {
                    val failure = IllegalStateException(detail ?: "gemini voice error")
                    listening.completeExceptionally(failure)
                    said.completeExceptionally(failure)
                }
            }
            override fun onToolCall(call: ToolCall) = Unit
            override fun onTranscript(role: Speaker, text: String, final: Boolean) {
                if (role == Speaker.ASSISTANT && final && text.isNotBlank()) said.complete(text)
            }
        }
        val voice = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
            GeminiVoice(VoiceOptions({ provider, resume -> client.voiceToken(session.id, provider, resume) }, callbacks, client::postOffer))
                .also { it.start() }
        }
        try {
            withTimeout(20_000) { listening.await() }
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                voice.say("[UI] \"Pendulum\" is on screen. Tell the user in one short English sentence that it is ready.")
            }
            val text = withTimeout(30_000) { said.await() }
            assertTrue("the model said something: $text", text.isNotBlank())
            assertTrue(states.contains(VoiceState.SPEAKING))
        } finally {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { voice.stop() }
        }
    }
}
