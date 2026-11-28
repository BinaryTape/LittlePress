package ai.littlepress.sdk.aegis

import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

class AegisLinkConfirmationTest {
    private class Links(expiryMs: Long = confirmationExpiryMs) : AutoCloseable {
        val timer: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()
        var now = 0L
        val shown = CopyOnWriteArrayList<AegisConfirmationPrompt>()
        val confirmations = AegisConfirmations(timer, { it() }, { prompt -> shown.add(prompt); { shown.remove(prompt) } }, { now }, expiryMs)
        val links = AegisLinkConfirmation(confirmations)
        val opened = mutableListOf<String>()
        fun request(url: String, open: ((String) -> Boolean)? = { opened.add(it); true }): CompletableFuture<Pair<Boolean, String?>> {
            val response = CompletableFuture<Pair<Boolean, String?>>()
            links.request(url, open) { ok, code -> response.complete(ok to code) }
            return response
        }
        fun armed() { now += TimeUnit.MILLISECONDS.toNanos(confirmationArmMs) }
        override fun close() { timer.shutdownNow() }
    }

    @Test fun theSdkAsksFirstAndTheHostOpensOnlyAfterConfirm() {
        Links().use { gate ->
            val response = gate.request("https://example.com/detail?x=1")
            val prompt = gate.shown.single()
            assertTrue(prompt.content.link)
            assertEquals("the bar shows the full normalized URL", "https://example.com/detail?x=1", prompt.content.title)
            assertTrue("nothing opens before the user decides", gate.opened.isEmpty())
            prompt.confirm()
            assertTrue("a click within the arming delay is ignored", gate.opened.isEmpty())
            gate.armed()
            prompt.confirm()
            assertEquals(listOf("https://example.com/detail?x=1"), gate.opened)
            assertEquals(true to null, response.get(1, TimeUnit.SECONDS))
            assertTrue(gate.shown.isEmpty())
            prompt.confirm()
            assertEquals("a removed bar cannot open again", 1, gate.opened.size)
            assertEquals(JsonPrimitive("link_activated"), linkActivatedValue()["status"])
        }
    }

    @Test fun cancelPauseAndRetryNeverOpen() {
        Links().use { gate ->
            val cancelled = gate.request("https://example.com/")
            gate.shown.single().cancel()
            assertEquals(false to "effect_cancelled", cancelled.get(1, TimeUnit.SECONDS))

            val paused = gate.request("https://example.com/")
            val pausedPrompt = gate.shown.single()
            gate.confirmations.suspend()
            assertEquals(false to "effect_cancelled", paused.get(1, TimeUnit.SECONDS))
            assertTrue(gate.shown.isEmpty())
            gate.armed(); pausedPrompt.confirm()
            assertEquals("while paused no bar is shown", false to "effect_cancelled", gate.request("https://example.com/").get(1, TimeUnit.SECONDS))
            gate.confirmations.resume()

            val retired = gate.request("https://example.com/")
            val retiredPrompt = gate.shown.single()
            gate.confirmations.revoke(report = false)
            assertTrue(gate.shown.isEmpty())
            gate.armed(); retiredPrompt.confirm()
            assertFalse("a retired attempt gets no answer", retired.isDone)
            assertTrue(gate.opened.isEmpty())
        }
    }

    @Test fun secondPendingConfirmationIsRejectedWithoutShowingIt() {
        Links().use { gate ->
            gate.request("https://example.com/first")
            assertEquals(false to "effect_pending", gate.request("https://example.com/second").get(1, TimeUnit.SECONDS))
            assertEquals(1, gate.shown.size)
            assertTrue(gate.opened.isEmpty())
        }
    }

    @Test fun confirmationExpiresAfterTwentyFiveSeconds() {
        assertEquals(25_000L, confirmationExpiryMs)
        Links(expiryMs = 20).use { gate ->
            val response = gate.request("https://example.com/")
            val prompt = gate.shown.single()
            assertEquals(false to "effect_expired", response.get(2, TimeUnit.SECONDS))
            assertTrue(gate.shown.isEmpty())
            gate.armed(); prompt.confirm()
            assertTrue(gate.opened.isEmpty())
        }
    }

    @Test fun openingAfterTheDeadlineIsExpiredEvenBeforeTheTimerRuns() {
        Links().use { gate ->
            val response = gate.request("https://example.com/")
            gate.now += TimeUnit.MILLISECONDS.toNanos(confirmationExpiryMs)
            gate.shown.single().confirm()
            assertEquals(false to "effect_expired", response.get(1, TimeUnit.SECONDS))
            assertTrue(gate.opened.isEmpty())
            assertTrue(gate.shown.isEmpty())
        }
    }

    @Test fun refusedOrMissingPlatformActivationDoesNotSucceed() {
        Links().use { gate ->
            assertEquals("no opener, no bar", false to "effect_rejected", gate.request("https://example.com/", open = null).get(1, TimeUnit.SECONDS))
            assertTrue(gate.shown.isEmpty())
            for (open in listOf<(String) -> Boolean>({ false }, { error("no browser") })) {
                val response = gate.request("https://example.com/detail", open)
                gate.armed(); gate.shown.single().confirm()
                assertEquals(false to "effect_rejected", response.get(1, TimeUnit.SECONDS))
            }
        }
    }

    @Test fun openUrlRequiresBothDeclarationsAndTheExactEffectName() {
        val payload = kotlinx.serialization.json.buildJsonObject {
            put("name", JsonPrimitive("openUrl")); put("url", JsonPrimitive("https://example.com/"))
        }
        val origins = setOf("https://example.com")
        assertTrue(allowedOpenUrl(payload, listOf("openUrl"), setOf("openUrl"), origins))
        assertFalse(allowedOpenUrl(payload, emptyList(), setOf("openUrl"), origins))
        assertFalse(allowedOpenUrl(payload, listOf("openUrl"), emptySet(), origins))
        assertFalse(allowedOpenUrl(kotlinx.serialization.json.JsonObject(payload + ("name" to JsonPrimitive("other"))), listOf("openUrl"), setOf("openUrl"), origins))
    }

    @Test fun initialOriginMustMatchHostAllowlistExactly() {
        val origins = setOf("https://example.com")
        assertTrue(allowedInitialUrl("https://example.com/detail?x=1", origins))
        assertTrue(allowedInitialUrl("https://example.com/", origins))
        assertFalse(allowedInitialUrl("https://example.com", origins))
        assertFalse(allowedInitialUrl("https://example.com?x=1", origins))
        assertFalse(allowedInitialUrl("https://example.com#section", origins))
        assertFalse(allowedInitialUrl("https://example.com.evil/detail", origins))
        assertFalse(allowedInitialUrl("https://example.com@evil.test/detail", origins))
        assertFalse(allowedInitialUrl("HTTPS://example.com/detail", origins))
        assertFalse(allowedInitialUrl("https://example.com:443/detail", origins))
        assertFalse(allowedInitialUrl("https://example.com\\@evil.test/detail", origins))
    }
}
