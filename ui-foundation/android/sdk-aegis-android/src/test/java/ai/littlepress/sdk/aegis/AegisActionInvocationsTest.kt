package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeLimits
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

class AegisActionInvocationsTest {
    private data class Reply(val request: String, val ok: Boolean, val value: JsonElement, val error: String)

    private fun invocations(timer: ScheduledExecutorService, replies: MutableList<Reply>, clock: () -> Long = System::nanoTime) =
        AegisActionInvocations(timer, { it() }, { request, ok, value, error -> replies.add(Reply(request, ok, value, error)) },
            AegisConfirmations(timer, { it() }, { { } }), clock)

    private fun noneAction(
        decode: (JsonElement) -> JsonElement?,
        authorize: (JsonElement) -> Boolean,
        handle: (JsonElement) -> CompletionStage<AegisActionOutcome>,
        timeoutMs: Long = 10000,
    ) = AegisAction(AegisConsequence.None, decode, authorize, handle = handle, timeoutMs = timeoutMs)

    @Test fun rejectedAuthorizationIsAValueAndKeepsIdentityAcrossRetries() {
        for (reason in listOf("decode_null", "decode_throw", "denied", "authorize_throw", "decode_timeout", "authorize_timeout", "invalid_registration")) {
            val timer = Executors.newSingleThreadScheduledExecutor()
            try {
                var now = 0L
                var decoded = 0
                var authorized = 0
                var handled = 0
                val replies = mutableListOf<Reply>()
                val calls = invocations(timer, replies) { now }
                val action = noneAction(
                    decode = {
                        decoded++
                        when (reason) {
                            "decode_null" -> null
                            "decode_throw" -> error("bad arguments")
                            "decode_timeout" -> { now += TimeUnit.SECONDS.toNanos(1); it }
                            else -> it
                        }
                    },
                    authorize = {
                        authorized++
                        when (reason) {
                            "authorize_throw" -> error("denied")
                            "authorize_timeout" -> { now += TimeUnit.SECONDS.toNanos(1); true }
                            else -> false
                        }
                    },
                    handle = { handled++; CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) },
                    timeoutMs = if (reason == "invalid_registration") 0 else 1000,
                )
                fun invoke(request: String, name: String = "place.plan", args: String = "coffee") =
                    calls.invoke(request, name, JsonPrimitive(args), "same-id", action, true)
                invoke("first")
                val code = when (reason) {
                    "decode_null", "decode_throw" -> "invalid_args"
                    "denied", "authorize_throw" -> "not_authorized"
                    "invalid_registration" -> "invalid_registration"
                    else -> "authorization_timeout"
                }
                assertEquals(reason, Reply("first", true, outcomeJson(AegisActionOutcome.Rejected(code)), "failed"), replies.single())
                val decodedBeforeRetry = decoded
                val authorizedBeforeRetry = authorized
                calls.retire()
                invoke("retry")
                assertEquals(reason, replies[0].copy(request = "retry"), replies[1])
                invoke("different-args", args = "garden")
                invoke("different-action", name = "place.book")
                assertEquals(reason, listOf("different-args", "different-action").map {
                    Reply(it, true, outcomeJson(AegisActionOutcome.Rejected("invocation_conflict")), "failed")
                }, replies.takeLast(2))
                assertEquals(reason, decodedBeforeRetry, decoded)
                assertEquals(reason, authorizedBeforeRetry, authorized)
                assertEquals(reason, 0, handled)
            } finally { timer.shutdownNow() }
        }
    }

    @Test fun unavailableActionsAndCapacityRejectionsAreTypedValues() {
        for (reason in listOf("missing", "forbidden", "pending_limit", "record_limit")) {
            val timer = Executors.newSingleThreadScheduledExecutor()
            try {
                val replies = mutableListOf<Reply>()
                val calls = invocations(timer, replies)
                var handled = 0
                val completion = CompletableFuture<AegisActionOutcome>()
                val action = noneAction({ it }, { true }, { handled++; completion })
                if (reason == "pending_limit") repeat(AegisRuntimeLimits.actionPending) {
                    calls.invoke("pending-$it", "place.plan", JsonPrimitive(it), "pending-id-$it", action, true)
                }
                if (reason == "record_limit") repeat(AegisRuntimeLimits.invocationRecords) {
                    calls.invoke("denied-$it", "place.plan", JsonPrimitive(it), "denied-id-$it", action.copy(authorize = { false }), true)
                }
                val before = handled
                calls.invoke("refused", "place.plan", JsonPrimitive("coffee"), "refused-id", if (reason == "missing") null else action, reason != "forbidden")
                val code = if (reason.endsWith("limit")) "invocation_limit" else "action_unavailable"
                assertEquals(reason, Reply("refused", true, outcomeJson(AegisActionOutcome.Rejected(code)), "failed"), replies.last())
                assertEquals(reason, before, handled)
            } finally { timer.shutdownNow() }
        }
    }

    @Test fun pausedInvocationReturnsTypedRejectionWithoutStartingOrCachingAction() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val replies = mutableListOf<Reply>()
            val calls = invocations(timer, replies)
            var decoded = 0
            var handled = 0
            val action = noneAction({ decoded++; it }, { true }, { handled++; CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) })
            calls.invoke("paused", "place.plan", JsonPrimitive("coffee"), "same-id", action, true, paused = true)
            assertEquals(Reply("paused", true, outcomeJson(AegisActionOutcome.Rejected("paused")), "failed"), replies.single())
            assertEquals(0, decoded)
            assertEquals(0, handled)
            calls.invoke("resumed", "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
            assertEquals(outcomeJson(AegisActionOutcome.Cancelled), replies.last().value)
            assertEquals(1, handled)
            calls.invoke("paused-cached", "place.plan", JsonPrimitive("coffee"), "same-id", action, true, paused = true)
            assertEquals(outcomeJson(AegisActionOutcome.Cancelled), replies.last().value)
        } finally { timer.shutdownNow() }
    }

    @Test fun rejectedCallsReleasePendingCapacity() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val replies = mutableListOf<Reply>()
            val calls = invocations(timer, replies)
            var handled = 0
            val denied = noneAction({ it }, { false }, { error("must not execute") })
            repeat(AegisRuntimeLimits.actionPending + 1) { calls.invoke("denied-$it", "place.plan", JsonPrimitive(it), "id-$it", denied, true) }
            val allowed = noneAction({ it }, { true }, { handled++; CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) })
            calls.invoke("allowed", "place.plan", JsonPrimitive("coffee"), "allowed-id", allowed, true)
            assertTrue(replies.all { it.ok })
            assertEquals(1, handled)
            assertEquals(outcomeJson(AegisActionOutcome.Cancelled), replies.last().value)
        } finally { timer.shutdownNow() }
    }

    @Test fun pendingDuplicatesShareResultAndRetirementIgnoresLateCompletion() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val replies = mutableListOf<Reply>()
            val calls = invocations(timer, replies)
            val completion = CompletableFuture<AegisActionOutcome>()
            var handled = 0
            val action = noneAction({ it }, { true }, { handled++; completion })
            fun invoke(request: String) = calls.invoke(request, "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
            invoke("first"); invoke("second")
            assertTrue(replies.isEmpty())
            completion.complete(AegisActionOutcome.Cancelled)
            assertEquals(listOf("first", "second"), replies.map { it.request })
            assertTrue(replies.all { it.ok && it.value == outcomeJson(AegisActionOutcome.Cancelled) })
            assertEquals(1, handled)
            val late = CompletableFuture<AegisActionOutcome>()
            calls.invoke("retired", "place.plan", JsonPrimitive("garden"), "retired-id", action.copy(handle = { late }), true)
            calls.retire()
            late.complete(AegisActionOutcome.Succeeded(JsonPrimitive("late")))
            assertEquals(2, replies.size)
            calls.invoke("retry", "place.plan", JsonPrimitive("garden"), "retired-id", action, true)
            assertEquals(outcomeJson(AegisActionOutcome.Unknown("interrupted")), replies.last().value)
            assertEquals(1, handled)
            invoke("successful-replay")
            assertEquals(outcomeJson(AegisActionOutcome.Cancelled), replies.last().value)
            assertEquals(1, handled)
        } finally { timer.shutdownNow() }
    }
    @Test fun retirementDuringDecodeDoesNotAuthorizeOrRunHandler() = assertRetiredCallback("decode")

    @Test fun retirementDuringAuthorizationDoesNotRunHandler() = assertRetiredCallback("authorize")

    private fun assertRetiredCallback(stage: String) {
        for (clear in listOf(false, true)) {
            val timer = Executors.newSingleThreadScheduledExecutor()
            try {
                val replies = mutableListOf<Reply>()
                lateinit var calls: AegisActionInvocations
                var authorized = 0
                var handled = 0
                calls = invocations(timer, replies)
                fun retire() { if (clear) calls.clear() else calls.retire() }
                val action = noneAction(
                    decode = { if (stage == "decode") retire(); it },
                    authorize = { authorized++; if (stage == "authorize") retire(); true },
                    handle = { handled++; CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) },
                )
                calls.invoke("old", "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
                assertEquals("handler after $stage, clear=$clear", 0, handled)
                assertEquals("authorization after decode retired", if (stage == "decode") 0 else 1, authorized)
                assertTrue("retired execution received a reply", replies.isEmpty())
                if (!clear) {
                    calls.invoke("retry", "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
                    assertEquals(outcomeJson(AegisActionOutcome.Rejected("interrupted")), replies.single().value)
                    assertEquals(0, handled)
                }
            } finally { timer.shutdownNow() }
        }
    }

    @Test fun synchronousRetirementInsideHandlerKeepsUnknownAndDoesNotReplayHandler() {
        for (throws in listOf(false, true)) {
            val timer = Executors.newSingleThreadScheduledExecutor()
            try {
                val replies = mutableListOf<Reply>()
                val calls = invocations(timer, replies)
                var handled = 0
                val action = noneAction({ it }, { true }, {
                    handled++
                    calls.retire()
                    if (throws) error("Host stopped the execution")
                    CompletableFuture.completedFuture(AegisActionOutcome.Cancelled)
                })
                calls.invoke("old", "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
                assertTrue(replies.isEmpty())
                calls.invoke("retry", "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
                assertEquals(Reply("retry", true, outcomeJson(AegisActionOutcome.Unknown("interrupted")), "failed"), replies.single())
                assertEquals(1, handled)
            } finally { timer.shutdownNow() }
        }
    }

    @Test fun deadlineImmediatelyBeforeHandlerKeepsRejectedOutcomeAcrossRetry() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val replies = mutableListOf<Reply>()
            var now = 0L
            val calls = invocations(timer, replies) { TimeUnit.MILLISECONDS.toNanos(now++) }
            var handled = 0
            val action = noneAction({ it }, { true }, { handled++; CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) }, timeoutMs = 4)
            calls.invoke("old", "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
            assertEquals(Reply("old", true, outcomeJson(AegisActionOutcome.Rejected("authorization_timeout")), "failed"), replies.single())
            calls.retire()
            calls.invoke("retry", "place.plan", JsonPrimitive("coffee"), "same-id", action, true)
            assertEquals(replies.first().copy(request = "retry"), replies.last())
            assertEquals(0, handled)
        } finally { timer.shutdownNow() }
    }

}
