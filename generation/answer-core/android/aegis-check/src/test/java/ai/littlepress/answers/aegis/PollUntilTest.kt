package ai.littlepress.answers.aegis

import java.util.concurrent.atomic.AtomicInteger
import kotlin.system.measureTimeMillis
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.suspendCancellableCoroutine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** How the checker's load waits for the page, with the WebView left out. */
class PollUntilTest {
    @Test
    fun aProbeThatNeverAnswersGivesUpAtTheLimit() = runBlocking {
        var result = true
        val elapsed = measureTimeMillis {
            // Never resumed, like an evaluateJavascript callback that never fires.
            result = pollUntil(limitMillis = 200, everyMillis = 10) { suspendCancellableCoroutine<Boolean> { } }
        }
        assertFalse(result)
        assertTrue("took $elapsed ms", elapsed < 2_000)
    }

    @Test
    fun itStopsAtTheFirstYes() = runBlocking {
        val probes = AtomicInteger()
        assertTrue(pollUntil(limitMillis = 5_000, everyMillis = 10) { probes.incrementAndGet() == 3 })
        assertEquals(3, probes.get())
    }

    @Test
    fun aProbeThatKeepsSayingNoGivesUpAtTheLimit() = runBlocking {
        var result = true
        val elapsed = measureTimeMillis { result = pollUntil(limitMillis = 200, everyMillis = 10) { false } }
        assertFalse(result)
        assertTrue("took $elapsed ms", elapsed < 2_000)
    }
}
