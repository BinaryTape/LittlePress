package ai.littlepress.answers.aegis

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** How [WebAegisScriptChecker.prepare] shares the checker's load, with the WebView left out. */
class SharedLoadTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val loads = AtomicInteger()

    @After
    fun tearDown() = scope.cancel()

    @Test
    fun aCallerCancelledDuringTheLoadDoesNotStrandTheNextOne() = runBlocking {
        val shared = SharedLoad(scope) {
            loads.incrementAndGet()
            delay(500)
            true
        }
        val first = launch(Dispatchers.Default) { shared.await() }
        delay(100)
        first.cancelAndJoin()
        assertTrue(withTimeout(5_000) { shared.await() })
        assertEquals("the cancelled caller's load went on", 1, loads.get())
    }

    @Test
    fun callersWaitingTogetherShareOneLoad() = runBlocking {
        val shared = SharedLoad(scope) {
            loads.incrementAndGet()
            delay(200)
            true
        }
        val results = List(5) { async(Dispatchers.Default) { shared.await() } }.awaitAll()
        assertEquals(List(5) { true }, results)
        assertTrue(shared.await())
        assertEquals(1, loads.get())
    }

    @Test
    fun aLoadThatThrowsIsTriedAgain() = runBlocking {
        val shared = SharedLoad(scope) {
            if (loads.incrementAndGet() == 1) error("no WebView")
            true
        }
        assertFalse(shared.await())
        assertTrue(shared.await())
        assertEquals(2, loads.get())
        assertTrue("a load that throws leaves the scope running", scope.isActive)
    }

    @Test
    fun aLoadThatFailsIsTriedAgain() = runBlocking {
        val shared = SharedLoad(scope) { loads.incrementAndGet() > 1 }
        assertFalse(shared.await())
        assertTrue(shared.await())
        assertEquals(2, loads.get())
    }

    @Test
    fun aResetCancelsTheRunningLoadAndTheNextCallLoadsAgain() = runBlocking {
        val cleanedUp = CompletableDeferred<Unit>()
        val shared = SharedLoad(scope) {
            if (loads.incrementAndGet() > 1) return@SharedLoad true
            try {
                awaitCancellation()
            } finally {
                cleanedUp.complete(Unit)
            }
        }
        val waiting = async(Dispatchers.Default) { shared.await() }
        delay(100)
        shared.reset()
        assertFalse(withTimeout(5_000) { waiting.await() })
        withTimeout(5_000) { cleanedUp.await() }
        assertTrue(withTimeout(5_000) { shared.await() })
        assertEquals(2, loads.get())
    }

    @Test
    fun aResetAfterALoadMakesTheNextCallLoadAgain() = runBlocking {
        val shared = SharedLoad(scope) {
            loads.incrementAndGet()
            true
        }
        assertTrue(shared.await())
        shared.reset()
        assertTrue(shared.await())
        assertEquals(2, loads.get())
    }
}
