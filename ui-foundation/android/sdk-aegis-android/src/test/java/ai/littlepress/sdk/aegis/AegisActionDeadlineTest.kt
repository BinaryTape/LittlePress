package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisRuntimeDecoder
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

class AegisActionDeadlineTest {
    @Test fun registrationRequiresOneThroughSixtyThousandMilliseconds() {
        assertNull(AegisActionDeadline.start(0))
        assertNull(AegisActionDeadline.start(-1))
        assertNull(AegisActionDeadline.start(60_001))
        assertTrue(AegisActionDeadline.start(1) != null)
        assertTrue(AegisActionDeadline.start(60_000) != null)
        assertTrue(AegisRuntimeDecoder.validOutcome(kotlinx.serialization.json.buildJsonObject {
            put("status", JsonPrimitive("rejected"))
            put("code", JsonPrimitive("invalid_registration"))
        }))
    }

    @Test fun decodeAndAuthorizationConsumeTheSameDeadline() {
        var now = 0L
        val action = action(
            decode = { now = TimeUnit.MILLISECONDS.toNanos(7); it },
            authorize = { now = TimeUnit.MILLISECONDS.toNanos(10); true },
        )
        val deadline = requireNotNull(AegisActionDeadline.start(10) { now })
        assertEquals(AegisActionDeadline.Authorization.Expired, deadline.authorize(action, JsonPrimitive("device-A")))
        assertEquals(0L, deadline.remainingNanos())
    }

    @Test fun handlerNeverStartsAfterAuthorizationExpires() {
        var now = 0L
        var calls = 0
        val action = action(handle = { calls++; CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) })
        val deadline = requireNotNull(AegisActionDeadline.start(20) { now })
        val authorized = deadline.authorize(action, JsonPrimitive("device-A")) as AegisActionDeadline.Authorization.Allowed
        now = TimeUnit.MILLISECONDS.toNanos(20)
        assertEquals(AegisActionDeadline.Start.Expired, deadline.startHandler(action, authorized.arguments))
        assertEquals(0, calls)
    }

    @Test fun timeSpentConfirmingIsGivenBackButTheRestOfTheBudgetIsNotRefilled() {
        var now = 0L
        val action = action(authorize = { now += TimeUnit.MILLISECONDS.toNanos(4); true })
        val deadline = requireNotNull(AegisActionDeadline.start(10) { now })
        val first = deadline.authorize(action, JsonPrimitive("device-A")) as AegisActionDeadline.Authorization.Allowed
        now += TimeUnit.SECONDS.toNanos(20)
        deadline.extend(TimeUnit.SECONDS.toNanos(20))
        assertEquals(TimeUnit.MILLISECONDS.toNanos(6), deadline.remainingNanos())
        assertEquals(first, deadline.authorizeDecoded(action, first.arguments))
        assertEquals(AegisActionDeadline.Authorization.Expired, deadline.authorizeDecoded(action, first.arguments))
    }

    @Test fun handlerGetsOnlyRemainingTimeAndLateSettlementIsUnknown() {
        var now = 0L
        val action = action(authorize = { now = TimeUnit.MILLISECONDS.toNanos(9); true })
        val deadline = requireNotNull(AegisActionDeadline.start(10) { now })
        val authorized = deadline.authorize(action, JsonPrimitive("device-A")) as AegisActionDeadline.Authorization.Allowed
        assertEquals(TimeUnit.MILLISECONDS.toNanos(1), deadline.remainingNanos())
        assertTrue(deadline.startHandler(action, authorized.arguments) is AegisActionDeadline.Start.Running)
        now = TimeUnit.MILLISECONDS.toNanos(11)
        assertEquals(AegisActionOutcome.Unknown("action_timeout"), deadline.completed(AegisActionOutcome.Succeeded(JsonPrimitive("late"))))
    }

    private fun action(
        decode: (kotlinx.serialization.json.JsonElement) -> kotlinx.serialization.json.JsonElement? = { it },
        authorize: (kotlinx.serialization.json.JsonElement) -> Boolean = { true },
        handle: (kotlinx.serialization.json.JsonElement) -> java.util.concurrent.CompletionStage<AegisActionOutcome> = {
            CompletableFuture.completedFuture(AegisActionOutcome.Cancelled)
        },
    ) = AegisAction(AegisConsequence.None, decode, authorize, handle = handle)
}
