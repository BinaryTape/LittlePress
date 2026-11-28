package ai.littlepress.sdk.aegis

import org.junit.Assert.assertEquals
import org.junit.Test

class AegisFontScaleTest {
    @Test fun androidFontScaleBecomesWebViewTextZoom() {
        assertEquals(100, programTextZoom(1f))
        assertEquals(150, programTextZoom(1.5f))
        assertEquals(200, programTextZoom(2f))
    }

    @Test fun invalidConfigurationUsesReadableDefault() {
        assertEquals(100, programTextZoom(0f))
        assertEquals(100, programTextZoom(Float.NaN))
    }

    @Test fun withAnAppearanceTextZoomStaysAt100() {
        // The appearance's text sizes already include the system font size; zooming would apply it twice.
        assertEquals(100, programTextZoom(1.5f, AegisAppearanceTest.appearance))
        assertEquals(100, programTextZoom(2f, AegisAppearanceTest.appearance))
    }

    @Test fun cssPixelsAreDevicePixelsOverDensity() {
        assertEquals(20f, cssPx(60f, 3f))
        assertEquals(17.5f, cssPx(43.75f, 2.5f))
        assertEquals(15f, cssPx(15f, 0f))
    }
}
