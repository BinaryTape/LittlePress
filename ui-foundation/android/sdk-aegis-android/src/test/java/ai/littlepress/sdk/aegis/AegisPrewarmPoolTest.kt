package ai.littlepress.sdk.aegis

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisPrewarmPoolTest {
    private class FakePage(val id: String) {
        var destroyed = false
    }

    @Test fun addPreparedWhenLimitIsZeroDestroysPageAndRecoversWhenRestored() {
        val pool = AegisSparePool<FakePage> { it.destroyed = true }
        pool.limit = 0
        val discarded = FakePage("discarded")
        assertFalse(pool.addPrepared(discarded))
        assertTrue(discarded.destroyed)
        assertEquals(0, pool.size)

        pool.limit = 2
        val kept = FakePage("kept")
        assertTrue(pool.addPrepared(kept))
        assertFalse(kept.destroyed)
        assertEquals(1, pool.size)
        assertSame(kept, pool.take { it.id == "kept" })
        assertEquals(0, pool.size)
    }

    @Test fun addPreparedTrimsOldestToFitLimit() {
        val pool = AegisSparePool<FakePage> { it.destroyed = true }
        pool.limit = 1
        val first = FakePage("first")
        val second = FakePage("second")
        assertTrue(pool.addPrepared(first))
        assertTrue(pool.addPrepared(second))
        assertTrue(first.destroyed)
        assertFalse(second.destroyed)
        assertEquals(1, pool.size)
        assertSame(second, pool.take { true })

        pool.limit = 2
        val a = FakePage("a")
        val b = FakePage("b")
        val c = FakePage("c")
        assertTrue(pool.addPrepared(a))
        assertTrue(pool.addPrepared(b))
        assertTrue(pool.addPrepared(c))
        assertTrue(a.destroyed)
        assertFalse(b.destroyed)
        assertFalse(c.destroyed)
        assertEquals(2, pool.size)
    }

    @Test fun loweringLimitDrainsExcessAndRejectsNegative() {
        val pool = AegisSparePool<FakePage> { it.destroyed = true }
        val a = FakePage("a")
        val b = FakePage("b")
        pool.addPrepared(a)
        pool.addPrepared(b)
        pool.limit = 1
        assertTrue(a.destroyed)
        assertFalse(b.destroyed)
        assertEquals(1, pool.size)
        pool.limit = 0
        assertTrue(b.destroyed)
        assertEquals(0, pool.size)
        val rejected = runCatching { pool.limit = -1 }.exceptionOrNull()
        assertTrue(rejected is IllegalArgumentException)
        assertNull(pool.take { true })
    }

    @Test fun recycleChecksLimitAndResetCallback() {
        val pool = AegisSparePool<FakePage> { it.destroyed = true }
        pool.limit = 0
        val whenZero = FakePage("zero")
        assertFalse(pool.recycle(whenZero) { true })
        assertTrue(whenZero.destroyed)

        pool.limit = 1
        val failedReset = FakePage("failed")
        assertFalse(pool.recycle(failedReset) { false })
        assertTrue(failedReset.destroyed)

        val pooled = FakePage("pooled")
        assertTrue(pool.recycle(pooled) { true })
        assertFalse(pooled.destroyed)
        assertEquals(1, pool.size)

        val overflow = FakePage("overflow")
        assertFalse(pool.recycle(overflow) { true })
        assertTrue(overflow.destroyed)
        assertEquals(1, pool.size)
    }
}
