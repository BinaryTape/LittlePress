package ai.littlepress.demo

import androidx.compose.ui.graphics.Color
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SystemBarsTest {
    @Test
    fun barIconsTakeWhicheverOfBlackAndWhiteContrastsMore() {
        // Mid tones: black on #9A9A9A is about 7.5:1, white about 2.8:1.
        assertTrue(wantsDarkBarIcons(Color(0xFF9A9A9A)))
        assertTrue(wantsDarkBarIcons(Color(0xFF808080)))
        assertTrue(wantsDarkBarIcons(Color.White))
        assertTrue(wantsDarkBarIcons(Color(0xFFF5F1EA)))
        // Below the crossover (luminance about 0.18, near #767676) white contrasts more.
        assertFalse(wantsDarkBarIcons(Color(0xFF6E6E6E)))
        assertFalse(wantsDarkBarIcons(Color(0xFF12181A)))
        assertFalse(wantsDarkBarIcons(Color.Black))
    }
}
