package ai.littlepress.sdk.aegis

import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AegisOffscreenRuntimeTest {
    @Test fun bothRuntimesAreKeptAndReleasedOffTheScreen() {
        assertTrue(aegisOffscreenRuntime(AegisUiRuntimeDecoder.runtimeId))
        assertTrue(aegisOffscreenRuntime("aegis-quickjs-2d"))
        assertFalse(aegisOffscreenRuntime("aegis-quickjs-3d"))
        assertFalse(aegisOffscreenRuntime(null))
    }

    /** A 2D program goes through the same order as a UI one: kept while within keep, then released. */
    @Test fun a2dProgramIsKeptThenReleasedLikeAUiProgram() {
        val order = OffscreenOrder<String>()
        val runtimes = mapOf("walk" to "aegis-quickjs-2d", "card" to AegisUiRuntimeDecoder.runtimeId)
        listOf("walk", "card").filter { aegisOffscreenRuntime(runtimes[it]) }.forEachIndexed { at, item -> order.left(item, at.toLong()) }
        // keep = 1: the 2D program left first, so it is the one released.
        assertEquals(listOf("walk"), order.due(keep = 1, keepMs = 1000, now = 1))
        // Within keep, a 2D program stays kept until keepMs passes.
        order.left("walk", 2)
        assertEquals(listOf("card"), order.due(keep = 1, keepMs = 1000, now = 2))
        assertEquals(emptyList<String>(), order.due(keep = 1, keepMs = 1000, now = 1001))
        assertEquals(listOf("walk"), order.due(keep = 1, keepMs = 1000, now = 1002))
    }

    @Test fun aProgramStartsOnlyOnceItsViewIsPlacedAndShown() {
        assertTrue(aegisShouldStart(attached = true, width = 320, height = 240, shown = true))
        // Measured ahead by a lazy list but not attached, not laid out, or scrolled out of the window.
        assertFalse(aegisShouldStart(attached = false, width = 320, height = 240, shown = true))
        assertFalse(aegisShouldStart(attached = true, width = 0, height = 240, shown = true))
        assertFalse(aegisShouldStart(attached = true, width = 320, height = 0, shown = true))
        assertFalse(aegisShouldStart(attached = true, width = 320, height = 240, shown = false))
    }
}
