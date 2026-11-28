package ai.littlepress.sdk.aegis

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private fun device(id: String) = buildJsonObject { put("deviceId", id) }

/** Out-of-frame confirmation of consequential actions (docs/architecture/surface-pipeline.md). */
class AegisActionConfirmationTest {
    private class Harness(
        expiryMs: Long = confirmationExpiryMs,
        confirmAction: ((AegisConfirmationRequest, AegisCancellation) -> java.util.concurrent.CompletionStage<Boolean>)? = null,
    ) : AutoCloseable {
        val timer = Executors.newSingleThreadScheduledExecutor()
        @Volatile var now = 0L
        val shown = CopyOnWriteArrayList<AegisConfirmationPrompt>()
        private val replies = ConcurrentHashMap<String, CompletableFuture<JsonElement>>()
        val confirmations = AegisConfirmations(timer, { it() }, { prompt -> shown.add(prompt); { shown.remove(prompt) } }, { now }, expiryMs)
        val calls = AegisActionInvocations(timer, { it() }, { request, _, value, _ -> reply(request).complete(value) }, confirmations, { now }, confirmAction)
        val links = AegisLinkConfirmation(confirmations)

        fun reply(request: String): CompletableFuture<JsonElement> = replies.computeIfAbsent(request) { CompletableFuture() }
        fun outcome(request: String): JsonElement = reply(request).get(2, TimeUnit.SECONDS)
        fun answered(request: String) = reply(request).isDone
        fun advance(ms: Long) { now += TimeUnit.MILLISECONDS.toNanos(ms) }
        fun bar() = shown.single()
        fun armedConfirm() { advance(confirmationArmMs); bar().confirm() }
        fun invoke(request: String, id: String, action: AegisAction, args: JsonElement = device("A")) =
            calls.invoke(request, "device.unlock", args, id, action, true)
        override fun close() { timer.shutdownNow() }
    }

    private class Calls {
        var authorize = 0
        var describe = 0
        var handle = 0
        var described: JsonElement? = null
        var handled: JsonElement? = null
    }

    private fun outcome(value: AegisActionOutcome) = outcomeJson(value)
    private fun rejected(code: String) = outcomeJson(AegisActionOutcome.Rejected(code))
    private val unlocked = AegisActionOutcome.Succeeded(buildJsonObject { put("unlocked", true) })

    private fun confirmAction(
        calls: Calls,
        decode: (JsonElement) -> JsonElement? = { args -> buildJsonObject {
            put("deviceId", args.jsonObject.getValue("deviceId").jsonPrimitive.content)
            put("name", "Device ${args.jsonObject.getValue("deviceId").jsonPrimitive.content}")
        } },
        authorize: (JsonElement) -> Boolean = { true },
        describe: (JsonElement) -> AegisConfirmation = { decoded ->
            AegisConfirmation("Unlock the door", listOf(AegisConfirmation.Field("deviceId", "Device", decoded.jsonObject.getValue("name").jsonPrimitive.content)))
        },
        handle: (JsonElement) -> AegisActionOutcome = { unlocked },
        timeoutMs: Long = 1000,
    ) = AegisAction(
        consequence = AegisConsequence.Confirm,
        decode = decode,
        authorize = { calls.authorize++; authorize(it) },
        describe = { calls.describe++; calls.described = it; describe(it) },
        handle = { calls.handle++; calls.handled = it; CompletableFuture.completedFuture(handle(it)) },
        timeoutMs = timeoutMs,
    )

    @Test fun confirmWithoutDescribeIsAnInvalidRegistration() {
        val none = AegisAction(AegisConsequence.None, { it }, { true }, handle = { CompletableFuture.completedFuture(AegisActionOutcome.Cancelled) })
        assertTrue(registrationsValid(emptyMap()))
        assertTrue(registrationsValid(mapOf("device.open" to none)))
        assertTrue(registrationsValid(mapOf("device.unlock" to confirmAction(Calls()))))
        assertFalse(registrationsValid(mapOf("device.open" to none, "device.unlock" to none.copy(consequence = AegisConsequence.Confirm))))
    }

    @Test fun zeroClickInvocationShowsTheBarAndRunsOnlyAfterAnArmedConfirm() {
        Harness().use { app ->
            val calls = Calls()
            val action = confirmAction(calls)
            app.invoke("call-1", "inv-1", action)
            val bar = app.bar()
            assertEquals("Unlock the door", bar.content.title)
            assertEquals(listOf(AegisConfirmationContent.Line("Device", "Device A")), bar.content.fields)
            assertEquals("nothing runs before the user decides", 0, calls.handle)
            assertEquals(1, calls.authorize)
            assertFalse(app.answered("call-1"))
            bar.confirm()
            app.advance(confirmationArmMs - 1)
            bar.confirm()
            assertEquals("clicks within 500 ms are ignored", 0, calls.handle)
            app.advance(1)
            bar.confirm()
            assertEquals(outcome(unlocked), app.outcome("call-1"))
            assertEquals(1, calls.handle)
            assertEquals("authorized again after the user confirmed", 2, calls.authorize)
            assertSame("handle gets exactly the value that was shown", calls.described, calls.handled)
            assertEquals(buildJsonObject { put("deviceId", "A"); put("name", "Device A") }, calls.handled)
            assertTrue(app.shown.isEmpty())
            // The same invocation id is answered from the recorded result: no second prompt, no second run.
            app.invoke("call-1-again", "inv-1", action)
            assertEquals(app.outcome("call-1"), app.outcome("call-1-again"))
            assertTrue(app.shown.isEmpty())
            assertEquals(1, calls.handle)
        }
    }

    @Test fun rearmingRestartsTheDelayWhenTheBarMoves() {
        Harness().use { app ->
            val calls = Calls()
            app.invoke("moved", "inv-moved", confirmAction(calls))
            app.advance(400)
            app.bar().rearm()
            app.advance(400)
            app.bar().confirm()
            assertEquals("800 ms after showing but only 400 ms after moving", 0, calls.handle)
            // Until the bar is on screen nothing is accepted, however long it takes to get there.
            app.bar().holdUntilShown()
            app.advance(5_000)
            app.bar().confirm()
            assertEquals(0, calls.handle)
            app.bar().rearm()
            app.advance(400)
            app.bar().confirm()
            assertEquals(0, calls.handle)
            app.advance(100)
            app.bar().confirm()
            assertEquals(outcome(unlocked), app.outcome("moved"))
            assertEquals(1, calls.handle)
        }
    }

    @Test fun aConfirmAfterTheDeadlineIsExpiredEvenBeforeTheTimerRuns() {
        // The real expiry task is 25 s away in wall time; only the injected clock moves.
        Harness().use { app ->
            val calls = Calls()
            repeat(3) {
                app.invoke("late-$it", "inv-late-$it", confirmAction(calls))
                app.advance(confirmationExpiryMs)
                app.bar().confirm()
                assertEquals(rejected("confirmation_expired"), app.outcome("late-$it"))
                assertTrue(app.shown.isEmpty())
            }
            app.invoke("blocked", "inv-blocked", confirmAction(calls))
            assertEquals("late confirms count as expiries", rejected("confirmation_blocked"), app.outcome("blocked"))
            assertEquals(0, calls.handle)
        }
    }

    @Test fun duplicateWhileShownSharesTheOneAnswer() {
        Harness().use { app ->
            val calls = Calls()
            val action = confirmAction(calls)
            app.invoke("first", "inv", action)
            app.invoke("again", "inv", action)
            assertEquals(1, app.shown.size)
            app.armedConfirm()
            assertEquals(outcome(unlocked), app.outcome("first"))
            assertEquals(outcome(unlocked), app.outcome("again"))
            assertEquals(1, calls.handle)
        }
    }

    @Test fun cancelIsCancelledAndExpiryIsRejected() {
        Harness(expiryMs = 300).use { app ->
            val calls = Calls()
            app.invoke("cancel", "inv-cancel", confirmAction(calls))
            app.bar().cancel()
            assertEquals(outcome(AegisActionOutcome.Cancelled), app.outcome("cancel"))
            app.invoke("expire", "inv-expire", confirmAction(calls))
            val bar = app.bar()
            assertEquals(rejected("confirmation_expired"), app.outcome("expire"))
            assertTrue(app.shown.isEmpty())
            app.advance(confirmationArmMs)
            bar.confirm()
            assertEquals("a late click on an expired bar does nothing", 0, calls.handle)
        }
    }

    @Test fun threeRefusalsInARowBlockUntilRetryAndAConfirmResetsTheCount() {
        // Longer than the arming delay, so an armed confirm is still in time.
        Harness(expiryMs = 600).use { app ->
            val calls = Calls()
            val action = confirmAction(calls)
            // Cancel, cancel, confirm, then cancel twice: never three in a row.
            for ((index, answer) in listOf("cancel", "cancel", "confirm", "cancel", "cancel").withIndex()) {
                app.invoke("r$index", "inv-r$index", action)
                if (answer == "cancel") app.bar().cancel() else app.armedConfirm()
                app.outcome("r$index")
            }
            assertEquals(1, calls.handle)
            app.invoke("expire", "inv-expire", action)
            assertEquals(rejected("confirmation_expired"), app.outcome("expire"))
            app.invoke("blocked", "inv-blocked", action)
            assertEquals(rejected("confirmation_blocked"), app.outcome("blocked"))
            assertTrue(app.shown.isEmpty())
            assertEquals("a blocked call is not even described", 6, calls.describe)
            // Retry starts a new execution attempt, and the user can be asked again.
            app.calls.retire()
            app.invoke("after-retry", "inv-after-retry", action)
            assertEquals(1, app.shown.size)
            assertEquals(1, calls.handle)
        }
    }

    @Test fun oneConfirmationAtATimeIncludingLinks() {
        Harness().use { app ->
            val calls = Calls()
            app.invoke("first", "inv-first", confirmAction(calls))
            app.invoke("second", "inv-second", confirmAction(calls), device("B"))
            assertEquals(rejected("confirmation_pending"), app.outcome("second"))
            val link = CompletableFuture<Pair<Boolean, String?>>()
            app.links.request("https://example.com/", { true }) { ok, code -> link.complete(ok to code) }
            assertEquals(false to "effect_pending", link.get(1, TimeUnit.SECONDS))
            assertEquals(1, app.shown.size)
            app.bar().cancel()
            app.outcome("first")

            app.links.request("https://example.com/", { true }) { _, _ -> }
            app.invoke("while-link", "inv-while-link", confirmAction(calls))
            assertEquals(rejected("confirmation_pending"), app.outcome("while-link"))
            assertTrue(app.bar().content.link)
            assertEquals(0, calls.handle)
        }
    }

    @Test fun pauseRevokesWithoutCountingAndRetryRemovesTheBar() {
        Harness().use { app ->
            val calls = Calls()
            val action = confirmAction(calls)
            repeat(4) { round ->
                app.invoke("paused-$round", "inv-paused-$round", action)
                val bar = app.bar()
                app.confirmations.suspend()
                assertEquals(rejected("confirmation_revoked"), app.outcome("paused-$round"))
                assertTrue(app.shown.isEmpty())
                app.advance(confirmationArmMs)
                bar.confirm()
                app.confirmations.resume()
            }
            // Four revocations later the attempt is still not blocked.
            app.invoke("after", "inv-after", action)
            assertEquals(1, app.shown.size)
            // Retry or disposal: the bar goes away and the retired attempt gets no answer.
            app.confirmations.revoke(report = false)
            app.calls.retire()
            assertTrue(app.shown.isEmpty())
            assertFalse(app.answered("after"))
            app.invoke("replay", "inv-after", action)
            assertEquals(rejected("interrupted"), app.outcome("replay"))
            assertEquals(0, calls.handle)
        }
    }

    @Test fun descriptionsThatMissInventOrOverrunAnArgumentAreRefusedBeforeAnyPrompt() {
        fun field(arg: String, value: String = "A") = AegisConfirmation.Field(arg, "Label", value)
        val message = buildJsonObject { put("deviceId", "A"); put("body", "Hello") }
        val cases = listOf<Triple<(JsonElement) -> AegisConfirmation, JsonElement, String>>(
            Triple({ AegisConfirmation("Send", emptyList()) }, device("A"), "confirmation_incomplete"),
            Triple({ AegisConfirmation("Send", listOf(field("deviceId"), field("ghost"))) }, device("A"), "confirmation_incomplete"),
            Triple({ AegisConfirmation("Send", listOf(field("deviceId")), notShown = listOf(AegisConfirmation.NotShown("deviceId", "x"))) }, device("A"), "confirmation_incomplete"),
            Triple({ AegisConfirmation("Send", listOf(field("deviceId")), notShown = listOf(AegisConfirmation.NotShown("body", " "))) }, message, "confirmation_incomplete"),
            Triple({ AegisConfirmation(" 　", listOf(field("deviceId"))) }, device("A"), "confirmation_incomplete"),
            Triple({ AegisConfirmation("Send", listOf(AegisConfirmation.Field("deviceId", "", "A"))) }, device("A"), "confirmation_incomplete"),
            Triple({ error("host bug") }, device("A"), "confirmation_incomplete"),
            Triple({ AegisConfirmation("Send", listOf(field("deviceId", "x".repeat(2001)))) }, device("A"), "confirmation_too_long"),
            Triple({ AegisConfirmation("Send", listOf(field("deviceId")), listOf(AegisConfirmation.ProgramText("body", "Message", "x".repeat(2001)))) }, message, "confirmation_too_long"),
            Triple({ AegisConfirmation("Send", List(5) { field("deviceId", "x".repeat(1700)) }) }, device("A"), "confirmation_too_long"),
            Triple({ AegisConfirmation("Send", listOf(field("deviceId"))) }, buildJsonArray { }, "invalid_args"),
        )
        for ((describe, args, code) in cases) {
            Harness().use { app ->
                val calls = Calls()
                app.invoke("bad", "inv-bad", confirmAction(calls, decode = { it }, describe = describe), args)
                assertEquals(code, rejected(code), app.outcome("bad"))
                assertTrue(code, app.shown.isEmpty())
                assertEquals(code, 0, calls.handle)
            }
        }
    }

    @Test fun completeDescriptionsAreShownAsGivenWithProgramTextApart() {
        val args = buildJsonObject { put("deviceId", "A"); put("body", "<b>Free</b> today"); put("requestId", "r-1"); put("label", "Confirm") }
        val content = (checkConfirmation(AegisConfirmation(
            "Send a message",
            listOf(AegisConfirmation.Field("deviceId", "To", "Front desk"), AegisConfirmation.Field("deviceId", "Building", "North")),
            listOf(AegisConfirmation.ProgramText("body", "Message", "<b>Free</b> today")),
            listOf(AegisConfirmation.NotShown("requestId", "Internal duplicate check"), AegisConfirmation.NotShown("label", "Program button text")),
        ), (args as JsonObject).keys) as AegisConfirmationCheck.Show).content
        assertEquals(listOf(AegisConfirmationContent.Line("To", "Front desk"), AegisConfirmationContent.Line("Building", "North")), content.fields)
        assertEquals("program text is kept verbatim, as text", listOf(AegisConfirmationContent.Line("Message", "<b>Free</b> today")), content.programText)
        val everything = listOf(content.title) + (content.fields + content.programText).flatMap { listOf(it.label, it.text) }
        assertFalse("the program's own label never reaches the bar", everything.any { it == "Confirm" })
        assertFalse(content.link)
        // Exactly at the limits is allowed: 2,000 characters per text and 8,000 in total.
        val fields = List(3) { AegisConfirmation.Field("deviceId", "L", "x".repeat(2000)) } + AegisConfirmation.Field("deviceId", "L", "x".repeat(1995))
        assertTrue(checkConfirmation(AegisConfirmation("T", fields), setOf("deviceId")) is AegisConfirmationCheck.Show)
        assertEquals(AegisConfirmationCheck.Refuse("confirmation_too_long"), checkConfirmation(AegisConfirmation("TT", fields), setOf("deviceId")))
    }

    @Test fun oneArgumentShownOnSeveralLinesIsComplete() {
        Harness().use { app ->
            val calls = Calls()
            val args = buildJsonObject { put("amount", 1250); put("currency", "EUR"); put("requestId", "r-1") }
            app.invoke("pay", "inv-pay", confirmAction(calls, decode = { it }, describe = {
                AegisConfirmation("Pay", listOf(
                    AegisConfirmation.Field("amount", "Amount", "12.50"),
                    AegisConfirmation.Field("currency", "Currency", "Euro"),
                    AegisConfirmation.Field("amount", "Charged today", "Yes"),
                ), notShown = listOf(AegisConfirmation.NotShown("requestId", "Internal duplicate check")))
            }), args)
            assertEquals(3, app.bar().content.fields.size)
            app.armedConfirm()
            assertEquals(outcome(unlocked), app.outcome("pay"))
            assertEquals(1, calls.handle)
        }
    }

    @Test fun refusedSecondAuthorizationDoesNotRunTheAction() {
        Harness().use { app ->
            val calls = Calls()
            var allow = true
            app.invoke("stale", "inv-stale", confirmAction(calls, authorize = { allow.also { allow = false } }))
            app.armedConfirm()
            assertEquals(rejected("not_authorized"), app.outcome("stale"))
            assertEquals(2, calls.authorize)
            assertEquals(0, calls.handle)
        }
    }

    @Test fun firstAuthorizationRefusalNeverPrompts() {
        Harness().use { app ->
            val calls = Calls()
            app.invoke("denied", "inv-denied", confirmAction(calls, authorize = { false }))
            assertEquals(rejected("not_authorized"), app.outcome("denied"))
            assertEquals(0, calls.describe)
            assertTrue(app.shown.isEmpty())
        }
    }

    @Test fun staleBusinessDataIsTheHandlersOwnAnswer() {
        Harness().use { app ->
            val calls = Calls()
            app.invoke("order", "inv-order", confirmAction(calls, handle = { AegisActionOutcome.Rejected("confirmation_stale") }))
            app.armedConfirm()
            assertEquals(rejected("confirmation_stale"), app.outcome("order"))
            assertEquals(1, calls.handle)
        }
    }

    @Test fun timeTheUserTakesToDecideDoesNotUseUpTheBudget() {
        Harness().use { app ->
            val calls = Calls()
            app.invoke("slow", "inv-slow", confirmAction(calls, timeoutMs = 1000))
            app.advance(20_000)
            app.bar().confirm()
            assertEquals(outcome(unlocked), app.outcome("slow"))
            assertEquals(1, calls.handle)
        }
        // What was used before and after the bar still counts: 300 + 800 ms exceeds a 1000 ms budget.
        Harness().use { app ->
            val calls = Calls()
            var second = false
            val action = confirmAction(calls, timeoutMs = 1000, authorize = {
                app.advance(if (second) 800 else 300)
                second = true
                true
            })
            app.invoke("spent", "inv-spent", action)
            app.advance(20_000)
            app.bar().confirm()
            assertEquals(rejected("authorization_timeout"), app.outcome("spent"))
            assertEquals(0, calls.handle)
        }
        // Describing is Host work and counts too: no bar is shown once the budget is gone.
        Harness().use { app ->
            val calls = Calls()
            app.invoke("described", "inv-described", confirmAction(calls, timeoutMs = 1000, describe = { decoded ->
                app.advance(1200)
                AegisConfirmation("Unlock", listOf(AegisConfirmation.Field("deviceId", "Device", decoded.jsonObject.getValue("name").jsonPrimitive.content)))
            }))
            assertEquals(rejected("authorization_timeout"), app.outcome("described"))
            assertTrue(app.shown.isEmpty())
            assertEquals(0, calls.handle)
        }
    }

    @Test fun noneActionsNeverAsk() {
        Harness().use { app ->
            var handled = 0
            val action = AegisAction(AegisConsequence.None, { it }, { true }, handle = { handled++; CompletableFuture.completedFuture(AegisActionOutcome.Succeeded(JsonPrimitive("opened"))) })
            app.invoke("open", "inv-open", action, JsonPrimitive("not an object"))
            assertEquals(outcome(AegisActionOutcome.Succeeded(JsonPrimitive("opened"))), app.outcome("open"))
            assertTrue(app.shown.isEmpty())
            assertEquals(1, handled)
        }
    }

    @Test fun aBarThatCannotBeDrawnIsRevoked() {
        val timer = Executors.newSingleThreadScheduledExecutor()
        try {
            val answers = mutableListOf<AegisConfirmations.Answer>()
            val gate = AegisConfirmations(timer, { it() }, { error("detached") })
            assertTrue(gate.request(AegisConfirmationContent("Unlock")) { answers += it })
            assertEquals(listOf(AegisConfirmations.Answer.Revoked), answers)
            assertFalse(gate.isPending)
        } finally { timer.shutdownNow() }
    }
    // --- A Host that draws its own action confirmation

    private class HostAsks {
        val requests = CopyOnWriteArrayList<AegisConfirmationRequest>()
        val signals = CopyOnWriteArrayList<AegisCancellation>()
        val answers = CopyOnWriteArrayList<CompletableFuture<Boolean>>()
        var fail: Boolean = false
        val hook: (AegisConfirmationRequest, AegisCancellation) -> CompletableFuture<Boolean> = { request, signal ->
            if (fail) error("host dialog crashed")
            requests += request; signals += signal
            CompletableFuture<Boolean>().also { answers += it }
        }
    }

    @Test fun aHostYesAfterTheDeadlineIsExpiredAndCancelsTheSignal() {
        val host = HostAsks()
        Harness(confirmAction = host.hook).use { app ->
            val calls = Calls()
            app.invoke("late", "inv-late", confirmAction(calls))
            app.advance(confirmationExpiryMs)
            host.answers.single().complete(true)
            assertEquals(rejected("confirmation_expired"), app.outcome("late"))
            assertTrue("the Host is told to close its UI", host.signals.single().isCancelled)
            assertEquals(0, calls.handle)
        }
    }

    @Test fun theHostIsAskedWithTheCheckedDescriptionAndNothingIsDrawn() {
        val host = HostAsks()
        Harness(confirmAction = host.hook).use { app ->
            val calls = Calls()
            val args = buildJsonObject { put("deviceId", "A"); put("body", "<b>Free</b>") }
            app.invoke("ask", "inv-ask", confirmAction(calls, decode = { it }, describe = {
                AegisConfirmation("Send", listOf(AegisConfirmation.Field("deviceId", "To", "Front desk")),
                    listOf(AegisConfirmation.ProgramText("body", "Message", "<b>Free</b>")))
            }), args)
            assertTrue("the SDK draws nothing", app.shown.isEmpty())
            assertEquals(AegisConfirmationRequest("device.unlock", "Send",
                listOf(AegisConfirmationRequest.Field("To", "Front desk")),
                listOf(AegisConfirmationRequest.ProgramText("Message", "<b>Free</b>"))), host.requests.single())
            assertEquals(0, calls.handle)
            app.advance(20_000)
            host.answers.single().complete(true)
            assertEquals(outcome(unlocked), app.outcome("ask"))
            assertEquals("authorized again after the Host said yes", 2, calls.authorize)
            assertSame(calls.described, calls.handled)
            assertFalse("the Host's own answer does not fire the signal", host.signals.single().isCancelled)
        }
    }

    @Test fun anIncompleteDescriptionNeverReachesTheHost() {
        val host = HostAsks()
        Harness(confirmAction = host.hook).use { app ->
            app.invoke("bad", "inv-bad", confirmAction(Calls(), describe = { AegisConfirmation("Send", emptyList()) }))
            assertEquals(rejected("confirmation_incomplete"), app.outcome("bad"))
            assertTrue(host.requests.isEmpty())
        }
    }

    @Test fun theHostSayingNoIsCancelledAndCountsTowardTheBlock() {
        val host = HostAsks()
        Harness(confirmAction = host.hook).use { app ->
            val calls = Calls()
            repeat(3) {
                app.invoke("no-$it", "inv-no-$it", confirmAction(calls))
                host.answers.last().complete(false)
                assertEquals(outcome(AegisActionOutcome.Cancelled), app.outcome("no-$it"))
            }
            app.invoke("blocked", "inv-blocked", confirmAction(calls))
            assertEquals(rejected("confirmation_blocked"), app.outcome("blocked"))
            assertEquals(3, host.requests.size)
            assertEquals(0, calls.handle)
        }
    }

    @Test fun aFailingHostConfirmationIsRejectedAndNotCounted() {
        val host = HostAsks()
        Harness(confirmAction = host.hook).use { app ->
            val calls = Calls()
            repeat(2) {
                app.invoke("failed-$it", "inv-failed-$it", confirmAction(calls))
                host.answers.last().completeExceptionally(IllegalStateException("dialog"))
                assertEquals(rejected("confirmation_failed"), app.outcome("failed-$it"))
                assertTrue("a failure tells the Host to close its UI", host.signals.last().isCancelled)
            }
            host.fail = true
            app.invoke("threw", "inv-threw", confirmAction(calls))
            assertEquals(rejected("confirmation_failed"), app.outcome("threw"))
            host.fail = false
            app.invoke("still-asks", "inv-still-asks", confirmAction(calls))
            assertEquals("three failures do not block", 3, host.requests.size)
            assertFalse(app.answered("still-asks"))
            assertEquals(0, calls.handle)
        }
    }

    @Test fun expiryCancelsTheHostsSignalAndALateYesIsIgnored() {
        val host = HostAsks()
        Harness(expiryMs = 50, confirmAction = host.hook).use { app ->
            val calls = Calls()
            app.invoke("slow", "inv-slow", confirmAction(calls))
            assertEquals(rejected("confirmation_expired"), app.outcome("slow"))
            assertTrue(host.signals.single().isCancelled)
            host.answers.single().complete(true)
            assertEquals(0, calls.handle)
            // Expiry counts as a refusal: two more and the attempt is blocked.
            repeat(2) {
                app.invoke("slow-$it", "inv-slow-$it", confirmAction(calls))
                assertEquals(rejected("confirmation_expired"), app.outcome("slow-$it"))
            }
            app.invoke("blocked", "inv-blocked", confirmAction(calls))
            assertEquals(rejected("confirmation_blocked"), app.outcome("blocked"))
        }
    }

    @Test fun pauseAndRetryCancelTheHostsSignalWithoutCounting() {
        val host = HostAsks()
        Harness(confirmAction = host.hook).use { app ->
            val calls = Calls()
            repeat(4) {
                app.invoke("paused-$it", "inv-paused-$it", confirmAction(calls))
                app.confirmations.suspend()
                assertEquals(rejected("confirmation_revoked"), app.outcome("paused-$it"))
                assertTrue(host.signals.last().isCancelled)
                host.answers.last().complete(true)
                app.confirmations.resume()
            }
            app.invoke("retried", "inv-retried", confirmAction(calls))
            assertEquals("four revocations do not block", 5, host.requests.size)
            app.confirmations.revoke(report = false)
            app.calls.retire()
            assertTrue(host.signals.last().isCancelled)
            host.answers.last().complete(true)
            assertFalse(app.answered("retried"))
            app.invoke("replay", "inv-retried", confirmAction(calls))
            assertEquals(rejected("interrupted"), app.outcome("replay"))
            assertEquals(0, calls.handle)
        }
    }

    @Test fun theHostsConfirmationSharesTheOnePendingSlotAndLinksStayWithTheSdk() {
        val host = HostAsks()
        Harness(confirmAction = host.hook).use { app ->
            val calls = Calls()
            app.invoke("first", "inv-first", confirmAction(calls))
            app.invoke("second", "inv-second", confirmAction(calls), device("B"))
            assertEquals(rejected("confirmation_pending"), app.outcome("second"))
            val link = CompletableFuture<Pair<Boolean, String?>>()
            app.links.request("https://example.com/", { true }) { ok, code -> link.complete(ok to code) }
            assertEquals(false to "effect_pending", link.get(1, TimeUnit.SECONDS))
            host.answers.single().complete(false)
            app.outcome("first")
            app.links.request("https://example.com/", { true }) { _, _ -> }
            assertTrue("links use the SDK's own bar", app.bar().content.link)
            assertEquals(1, host.requests.size)
        }
    }
}
