package ai.littlepress.sdk.aegis

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.Executors

/** Host-side rules the `aegis-quickjs-ui` view relies on: option checks and "still working" state. */
class AegisUiRuntimeHostTest {
    private val state = object : AegisStateBinding {
        override fun current() = AegisStateSnapshot(0, JsonObject(emptyMap()))
        override fun subscribe(listener: (AegisStateSnapshot) -> Unit) = AutoCloseable {}
        override fun commit(name: String, value: JsonElement, expectedRevision: Long): CompletionStage<AegisStateSnapshot> =
            CompletableFuture.completedFuture(current())
    }

    private val rules = AegisPageMessages(listOf("openUrl"), setOf("openUrl"), setOf("https://docs.example"), true, 4000)
    private val link = JsonObject(mapOf("name" to JsonPrimitive("openUrl"), "url" to JsonPrimitive("https://docs.example/guide")))

    private fun options(maxContentHeightDp: Int) = AegisViewOptions(
        rawArtifact = ByteArray(0),
        policy = AegisPolicy(true, emptyList(), emptySet(), emptySet(), emptySet(), "unavailable"),
        sourceReader = AegisSourceReader { _, _, _ -> CompletableFuture.completedFuture(ByteArray(0)) },
        runtimeReader = AegisRuntimeReader { _, _, _ -> CompletableFuture.completedFuture(ByteArray(0)) },
        state = state,
        actions = emptyMap(),
        maxContentHeightDp = maxContentHeightDp,
    )

    /** A program's first `content_size` used to crash the app's main thread when this was 0. */
    @Test fun maxContentHeightMustBeAtLeastOne() {
        for (bad in listOf(0, -1, Int.MIN_VALUE)) assertThrows("$bad", IllegalArgumentException::class.java) { options(bad) }
        assertEquals(1, options(1).maxContentHeightDp)
        assertEquals(4000, options(4000).maxContentHeightDp)
    }

    /** iOS uses the same default (`AegisConfiguration.defaultMaxContentHeight`); both platforms assert the number. */
    @Test fun theDefaultHeightLimitIsTheSameNumberAsOnIos() {
        val defaults = AegisViewOptions(
            rawArtifact = ByteArray(0),
            policy = AegisPolicy(true, emptyList(), emptySet(), emptySet(), emptySet(), "unavailable"),
            sourceReader = AegisSourceReader { _, _, _ -> CompletableFuture.completedFuture(ByteArray(0)) },
            runtimeReader = AegisRuntimeReader { _, _, _ -> CompletableFuture.completedFuture(ByteArray(0)) },
            state = state,
            actions = emptyMap(),
        )
        assertEquals(4000, defaults.maxContentHeightDp)
        assertFalse("a Host has to turn three.js scene scripts on", defaults.sceneScripts)
    }

    /**
     * A new request while paused starts nothing and is answered with the code the Web and iOS
     * Hosts use. Android answered `execution_suspended` before 2026-11-22.
     */
    @Test fun aRequestWhilePausedIsAnsweredPausedAsOnWebAndIos() {
        val history = AegisRequestHistory()
        val output = JsonObject(mapOf("name" to JsonPrimitive("selected"), "value" to JsonPrimitive("B"), "expected_revision" to JsonPrimitive(0)))
        assertEquals(AegisPageMessages.Step.Refuse("paused"), rules.route("set_output", "output", output, paused = true, drawn = true, history))
        assertEquals(AegisPageMessages.Step.Refuse("paused"), rules.route("client_effect", "link", link, paused = true, drawn = true, history))
        // An action goes on to answer from its cached result, or with the outcome rejected/paused.
        assertEquals(AegisPageMessages.Step.Handle, rules.route("invoke", "action", JsonObject(emptyMap()), paused = true, drawn = true, history))
        // The same link after resume is a new request with a used ID.
        assertEquals(AegisPageMessages.Step.Fail("request_conflict"), rules.route("client_effect", "link", link, paused = false, drawn = true, history))
    }

    /**
     * A report over 2048 bytes fails the program with `invalid_message`, as on Web. Android dropped
     * it and kept the program running before 2026-11-22.
     */
    @Test fun aReportOverTheByteLimitFailsTheProgramAsOnWeb() {
        val history = AegisRequestHistory()
        fun report(data: String) = JsonObject(mapOf("name" to JsonPrimitive("big"), "data" to JsonPrimitive(data)))
        // 2046 characters and the two quotes: exactly the limit.
        assertEquals(AegisPageMessages.Step.Report("big", JsonPrimitive("x".repeat(2046))),
            rules.route("report", "note", report("x".repeat(2046)), paused = false, drawn = true, history))
        // Under the limit in characters, over it in UTF-8 bytes.
        assertEquals(AegisPageMessages.Step.Fail("invalid_message"),
            rules.route("report", "note", report("界".repeat(683)), paused = false, drawn = true, history))
    }

    /**
     * Only the Host sends these kinds; a page that sends one fails with `unexpected_message`, as on
     * Web. Android ignored them before 2026-11-22.
     */
    @Test fun aKindOnlyTheHostSendsFailsTheProgramAsOnWeb() {
        val history = AegisRequestHistory()
        for (kind in listOf("environment", "state", "result", "pause", "resume", "dispose")) {
            assertEquals(kind, AegisPageMessages.Step.Fail("unexpected_message"),
                rules.route(kind, "host-only", JsonObject(emptyMap()), paused = false, drawn = true, history))
        }
    }

    /**
     * A link waits for the first frame, as on Web: after the runner's `ready` but before anything is
     * drawn it is refused. Android showed its confirmation from `ready` on before 2026-11-22.
     */
    @Test fun aLinkBeforeTheFirstFrameIsRefusedAsOnWeb() {
        val history = AegisRequestHistory()
        assertEquals(AegisPageMessages.Step.Refuse("effect_rejected"), rules.route("client_effect", "early", link, paused = false, drawn = false, history))
        assertEquals(AegisPageMessages.Step.Handle, rules.route("client_effect", "drawn", link, paused = false, drawn = true, history))
    }

    /** The view waits to release a program while one of its actions is still with the Host. */
    @Test fun anInvocationIsBusyUntilTheHostAnswers() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val replies = mutableListOf<String>()
            val calls = AegisActionInvocations(timer, { it() }, { request, _, _, _ -> replies.add(request) },
                AegisConfirmations(timer, { it() }, { { } }))
            val running = CompletableFuture<AegisActionOutcome>()
            val action = AegisAction(AegisConsequence.None, { it }, { true }, handle = { running })
            assertFalse(calls.busy)
            calls.invoke("r1", "budget.apply", JsonPrimitive(1), "call-1", action, true)
            assertTrue("the handler is still running", calls.busy)
            running.complete(AegisActionOutcome.Succeeded(JsonNull))
            assertFalse(calls.busy)
            assertEquals(listOf("r1"), replies)
        } finally { timer.shutdownNow() }
    }

    @Test fun anOutputCommitIsBusyUntilItSettles() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val queue = AegisOutputCommitQueue(timer, { it() })
            val write = CompletableFuture<AegisStateSnapshot>()
            assertFalse(queue.busy)
            assertTrue(queue.enqueue(commit = { write }, settle = { _, _, _ -> }))
            assertTrue(queue.busy)
            write.complete(state.current())
            assertFalse(queue.busy)
        } finally { timer.shutdownNow() }
    }

    @Test fun contentSizeMarksOverflowOnlyAboveHostCap() {
        val capped = AegisPageMessages(emptyList(), emptySet(), emptySet(), autoHeight = true, maxContentHeightDp = 600)
        val history = AegisRequestHistory()
        val below = JsonObject(mapOf("width" to JsonPrimitive(360), "height" to JsonPrimitive(420)))
        val atCap = JsonObject(mapOf("width" to JsonPrimitive(360), "height" to JsonPrimitive(600)))
        val above = JsonObject(mapOf("width" to JsonPrimitive(360), "height" to JsonPrimitive(601)))
        assertEquals(AegisPageMessages.Step.ContentHeight(420, overflows = false), capped.route("content_size", "s1", below, paused = false, drawn = true, history))
        assertEquals(AegisPageMessages.Step.ContentHeight(600, overflows = false), capped.route("content_size", "s2", atCap, paused = false, drawn = true, history))
        assertEquals(AegisPageMessages.Step.ContentHeight(600, overflows = true), capped.route("content_size", "s3", above, paused = false, drawn = true, history))
    }
}
