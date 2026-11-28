package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.export.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import kotlin.test.*
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage

class WidgetActionSessionTest {
    private val action = WidgetAction("surface", "button", "ticket.create", JsonObject(emptyMap()))

    private fun completed(outcome: ActionOutcome): CompletionStage<ActionOutcome> = CompletableFuture.completedFuture(outcome)

    private fun host(
        execute: (WidgetActionInvocation) -> CompletionStage<ActionOutcome> = { completed(ActionOutcome.Unknown) },
        query: ((WidgetActionInvocation) -> CompletionStage<ActionOutcome>)? = null,
        accepts: (WidgetAction) -> Boolean = { true },
    ) = object : WidgetActionHandler {
        override fun canHandle(action: WidgetAction) = accepts(action)
        override fun execute(invocation: WidgetActionInvocation) = execute(invocation)
        override fun canQuery(invocation: WidgetActionInvocation) = query != null
        override fun query(invocation: WidgetActionInvocation) = query?.invoke(invocation) ?: completed(ActionOutcome.Unknown)
    }

    @Test fun runningIsOnlyWhileTheActionIsUnderWayWhileBlockedAlsoCoversFinishedOutcomes() = runBlocking {
        val completion = CompletableFuture<ActionOutcome>()
        val session = WidgetActionSession(this) { host(execute = { completion }) }
        session.dispatch("button", action, "button")
        assertTrue(session.running("button", action))
        completion.complete(ActionOutcome.Failed("declined", "Declined.", false)); yield()
        // Finished but not retryable: still blocked, no longer running, so no spinner.
        assertTrue(session.blocked("button", action))
        assertFalse(session.running("button", action))
    }

    @Test fun lostResponseQueriesTheOriginalOperationWithoutRedispatch() = runBlocking {
        val completion = CompletableFuture<ActionOutcome>()
        val query = CompletableFuture<ActionOutcome>()
        var calls = 0
        var queries = 0
        val session = WidgetActionSession(this) { host(
            execute = { completion }, query = { queries++; query }, accepts = { calls++; true }) }
        session.dispatch("button", action, "button")
        session.dispatch("button", action, "button")
        assertEquals(1, calls)
        completion.complete(ActionOutcome.Unknown); yield()
        assertTrue(session.blocked("button", action))
        val key = session.records.keys.single()
        session.recover(key); session.recover(key); yield()
        assertEquals(1, queries)
        query.complete(ActionOutcome.Succeeded("Saved")); yield()
        assertEquals(ActionOutcome.Succeeded("Saved"), session.records[key]?.outcome)
        assertEquals(1, calls)
    }

    @Test fun runningIsPendingOrQueryingButNotAFailureThatBlocks() = runBlocking {
        val completion = CompletableFuture<ActionOutcome>()
        val query = CompletableFuture<ActionOutcome>()
        val session = WidgetActionSession(this) { host(execute = { completion }, query = { query }) }
        assertFalse(session.running("button", action))
        session.dispatch("button", action, "button")
        assertTrue(session.running("button", action) && session.blocked("button", action))
        completion.complete(ActionOutcome.Unknown); yield()
        assertFalse(session.running("button", action))
        session.recover(session.records.keys.single())
        assertTrue(session.running("button", action))
        query.complete(ActionOutcome.Failed("sold_out", "Sold out.", false)); yield()
        // Blocked, but no longer running: a row keeps its chevron and full opacity.
        assertFalse(session.running("button", action))
        assertTrue(session.blocked("button", action))
    }

    @Test fun thrownOrMalformedCompletionsStayUnknownAndQueryCanRecoverAfterError() = runBlocking {
        var queryCalls = 0
        val session = WidgetActionSession(this) { host(
            execute = { error("response lost after commit") },
            query = { if (++queryCalls == 1) error("offline") else completed(ActionOutcome.Succeeded("Saved")) }) }
        session.dispatch("button", action, "button"); yield()
        val key = session.records.keys.single()
        assertEquals(ActionOutcome.Unknown, session.records[key]?.outcome)
        session.recover(key); yield()
        assertEquals(ActionOutcome.Unknown, session.records[key]?.outcome)
        session.recover(key); yield()
        assertEquals(ActionOutcome.Succeeded("Saved"), session.records[key]?.outcome)
        val invalid = WidgetActionSession(this) { host(execute = { completed(ActionOutcome.Succeeded("")) }) }
        invalid.dispatch("button", action, "button"); yield()
        assertEquals(ActionOutcome.Unknown, invalid.records.values.single().outcome)
    }

    @Test fun lateCompletionCannotUpdateDisposedOrReplacementSession() = runBlocking {
        val completion = CompletableFuture<ActionOutcome>()
        val session = WidgetActionSession(this) { host(execute = { completion }) }
        session.dispatch("button", action, "button")
        session.dispose()
        val replacement = WidgetActionSession(this) { null }
        completion.complete(ActionOutcome.Succeeded("Old object")); yield()
        assertTrue(replacement.records.isEmpty())
        assertNull(session.records.values.single().outcome)
    }

    @Test fun declinedAndDefiniteNonretryableFailuresNeverFallThrough() = runBlocking {
        var calls = 0
        val session = WidgetActionSession(this) { host(accepts = { calls++; false }) }
        session.dispatch("button", action, "button"); session.dispatch("button", action, "button")
        assertEquals(1, calls)
        assertEquals("action_unavailable", (session.records.values.single().outcome as ActionOutcome.Failed).code)
        val other = action.copy(name = "ticket.open")
        session.dispatch("row", other, "row")
        assertEquals(2, calls)
    }

    @Test fun queriesKeepOriginalInvocationAndHostWhileRetryCreatesANewId() = runBlocking {
        var original: WidgetActionInvocation? = null
        var queried: WidgetActionInvocation? = null
        var current: WidgetActionHandler = host(execute = { original = it; completed(ActionOutcome.Unknown) },
            query = { queried = it; completed(ActionOutcome.Succeeded("Original")) })
        val session = WidgetActionSession(this) { current }
        session.dispatch("button", action, "button"); yield()
        current = host(query = { fail("Replacement Host must not query the original operation") })
        session.recover(session.records.keys.single()); yield()
        assertSame(original, queried)
        assertEquals(action, queried?.action)
        session.dispatch("button", action, "button"); yield()
        assertNotEquals(original?.id, session.records.values.single().invocation.id)
    }

    @Test fun queryRequiresExplicitCapability() = runBlocking {
        var queries = 0
        val handler = object : WidgetActionHandler {
            override fun canHandle(action: WidgetAction) = true
            override fun execute(invocation: WidgetActionInvocation) = completed(ActionOutcome.Unknown)
            override fun query(invocation: WidgetActionInvocation): CompletionStage<ActionOutcome> { queries++; return completed(ActionOutcome.Unknown) }
        }
        val session = WidgetActionSession(this) { handler }
        session.dispatch("button", action, "button"); yield()
        session.recover(session.records.keys.single()); yield()
        assertFalse(session.records.values.single().queryable)
        assertEquals(0, queries)
    }

    @Test fun exceptionalAndNullStagesBecomeUnknownAndBackgroundCompletionCanRecover() = runBlocking {
        val completion = CompletableFuture<ActionOutcome>()
        val query = CompletableFuture<ActionOutcome>()
        val session = WidgetActionSession(this) { host(execute = { completion }, query = { query }) }
        session.dispatch("button", action, "button"); yield()
        assertTrue(session.records.values.single().pending)
        completion.completeExceptionally(IllegalStateException("response lost")); yield()
        assertEquals(ActionOutcome.Unknown, session.records.values.single().outcome)
        val key = session.records.keys.single()
        session.recover(key); yield()
        Thread { query.complete(ActionOutcome.Succeeded("Confirmed off-thread")) }.apply { start(); join() }
        yield()
        assertEquals(ActionOutcome.Succeeded("Confirmed off-thread"), session.records[key]?.outcome)
        val nullStage = CompletableFuture<ActionOutcome>()
        val malformed = WidgetActionSession(this) { host(execute = { nullStage }) }
        malformed.dispatch("button", action, "button"); yield()
        nullStage.complete(null); yield()
        assertEquals(ActionOutcome.Unknown, malformed.records.values.single().outcome)
    }

    @Test fun cancellingRendererWaitDoesNotCancelTheHostFuture() = runBlocking {
        val completion = CompletableFuture<ActionOutcome>()
        val rendererScope = CoroutineScope(coroutineContext + Job())
        val session = WidgetActionSession(rendererScope) { host(execute = { completion }) }
        session.dispatch("button", action, "button"); yield()
        session.dispose()
        rendererScope.cancel()
        assertFalse(completion.isCancelled)
        assertTrue(completion.complete(ActionOutcome.Succeeded("Host committed")))
        yield()
        assertNull(session.records.values.single().outcome)
    }

    @Test fun canonicalOutcomesRejectExtraFieldsAndUseUnicodeCodepoints() {
        fun read(raw: String) = ActionOutcome.fromJson(Json.parseToJsonElement(raw))
        assertEquals(ActionOutcome.Unknown, read("""{"status":"unknown"}"""))
        assertNull(read("""{"status":"unknown","message":"x"}"""))
        assertNull(read("""{"status":"succeeded","message":""}"""))
        assertNull(read("""{"status":"failed","code":"x","message":"x","retryable":"false"}"""))
        assertEquals(ActionOutcome.Succeeded("😀".repeat(1000)), ActionOutcome.Succeeded("😀".repeat(1000)).validated())
        assertEquals(ActionOutcome.Unknown, ActionOutcome.Succeeded("😀".repeat(1001)).validated())
    }
}
