package ai.littlepress.sdk.compose.a2ui

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A horizontal stack wraps at large text, counting the system font size `sp` applies as well as the Host's scale. */
class LargeTextWrapTest {
    @Test
    fun theSystemFontSizeAloneMakesTextLarge() {
        assertTrue(isLargeText(hostScale = 1.0, fontScale = 2f), "system 200%, Host default")
        assertTrue(isLargeText(hostScale = 2.0, fontScale = 1f), "Host 2, system default")
        assertTrue(isLargeText(hostScale = 1.2, fontScale = 1.3f), "both moderately larger")
        assertFalse(isLargeText(hostScale = 1.0, fontScale = 1.3f), "system 130% only")
        assertFalse(isLargeText(hostScale = 1.0, fontScale = 1f), "nothing set")
    }
}
