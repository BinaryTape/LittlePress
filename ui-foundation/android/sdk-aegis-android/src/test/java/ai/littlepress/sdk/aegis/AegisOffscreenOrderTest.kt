package ai.littlepress.sdk.aegis

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisOffscreenOrderTest {
    @Test fun keepsTheLatestAndReleasesTheEarliestFirst() {
        val order = OffscreenOrder<String>()
        listOf("a", "b", "c").forEachIndexed { index, item -> order.left(item, index.toLong()) }
        assertEquals(emptyList<String>(), order.due(keep = 3, keepMs = 1000, now = 10))
        order.left("d", 11)
        order.left("e", 12)
        assertEquals(listOf("a", "b"), order.due(keep = 3, keepMs = 1000, now = 12))
        assertEquals(3, order.size)
    }

    @Test fun oneThatComesBackLeavesTheCountAndCountsFromItsNextLeaving() {
        val order = OffscreenOrder<String>()
        order.left("a", 0); order.left("b", 1); order.left("c", 2)
        assertTrue(order.returned("a"))
        assertFalse(order.returned("a"))
        order.left("d", 3)
        assertEquals(emptyList<String>(), order.due(keep = 3, keepMs = 1000, now = 3))
        // "b" leaves again: it is now the latest, so "c" is the earliest.
        order.left("b", 4)
        order.left("a", 5)
        assertEquals(listOf("c"), order.due(keep = 3, keepMs = 1000, now = 5))
    }

    @Test fun releasesThoseAwayTooLongEvenUnderTheCount() {
        val order = OffscreenOrder<String>()
        order.left("a", 0); order.left("b", 400)
        assertEquals(1000L, order.nextDue(1000))
        assertEquals(emptyList<String>(), order.due(keep = 3, keepMs = 1000, now = 999))
        assertEquals(listOf("a"), order.due(keep = 3, keepMs = 1000, now = 1000))
        assertEquals(1400L, order.nextDue(1000))
        assertEquals(listOf("b"), order.due(keep = 3, keepMs = 1000, now = 5000))
        assertNull(order.nextDue(1000))
    }

    @Test fun keepZeroReleasesEveryOneThatLeaves() {
        val order = OffscreenOrder<String>()
        order.left("a", 0)
        assertEquals(listOf("a"), order.due(keep = 0, keepMs = Long.MAX_VALUE, now = 0))
    }

    @Test fun noTimeLimitNeverBecomesDueByTime() {
        val order = OffscreenOrder<String>()
        order.left("a", 5)
        assertNull(order.nextDue(Long.MAX_VALUE))
        assertEquals(emptyList<String>(), order.due(keep = 3, keepMs = Long.MAX_VALUE, now = Long.MAX_VALUE))
    }

    @Test fun removeAllAndDrainEmptyIt() {
        val order = OffscreenOrder<String>()
        order.left("a1", 0); order.left("b1", 1); order.left("a2", 2)
        assertEquals(listOf("a1", "a2"), order.removeAll { it.startsWith("a") })
        assertEquals(listOf("b1"), order.drain())
        assertEquals(0, order.size)
    }
}
