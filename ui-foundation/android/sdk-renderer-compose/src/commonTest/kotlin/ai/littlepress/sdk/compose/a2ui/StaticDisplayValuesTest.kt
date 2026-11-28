package ai.littlepress.sdk.compose.a2ui

import ai.littlepress.sdk.compose.LittlePressColors
import ai.littlepress.sdk.compose.foundation.LittlePressLucideIcons
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class StaticDisplayValuesTest {
    private val colors = LittlePressColors(
        background = Color.White,
        surface = Color(0xFFFFFFFF),
        mutedSurface = Color(0xFFF4F4F5),
        primaryText = Color(0xFF171717),
        secondaryText = Color(0xFF444444),
        accent = Color(0xFF171717),
        border = Color(0xFFE4E4E4),
        actionBackground = Color(0xFF171717),
        actionText = Color.White,
    )

    @Test
    fun imageRatiosMatchWeb() {
        // Web CoreMedia: wide 16 / 9, feature 3 / 2, square 1 / 1, portrait 4 / 5.
        assertEquals(16f / 9f, staticImageAspectRatio("wide"))
        assertEquals(1.5f, staticImageAspectRatio("feature"))
        assertEquals(1f, staticImageAspectRatio("square"))
        assertEquals(0.8f, staticImageAspectRatio("portrait"))
        assertEquals(1.5f, staticImageAspectRatio(null))
    }

    @Test
    fun progressFallsBackToProgress() {
        assertEquals("Progress", staticProgressLabel(null))
        assertEquals("Setup", staticProgressLabel("Setup"))
    }

    @Test
    fun aStatUnitGetsOneSpaceUnlessItStartsWithASignWrittenAgainstTheNumber() {
        listOf("USD", "g", "nights", "kWh", "/ night", "$").forEach { assertEquals(" ", staticStatUnitSeparator(it), it) }
        listOf("%", "‰", "°", "°C", "×", "′", "″").forEach { assertEquals("", staticStatUnitSeparator(it), it) }
        // Only the first character counts.
        assertEquals(" ", staticStatUnitSeparator("pp %"))
        assertEquals(" ", staticStatUnitSeparator(""))
    }

    @Test
    fun progressPercentRoundsDownLikeWeb() {
        // The same table as Web's display-components.test.mjs and SwiftUI's StaticDisplayValuesTests.
        listOf(
            Triple(3.0, 5.0, 60), Triple(2.0, 3.0, 66), Triple(29.0, 100.0, 29), Triple(199.0, 200.0, 99),
            Triple(7.0, 5.0, 100), Triple(-1.0, 5.0, 0), Triple(0.29, 1.0, 29), Triple(1.0, 0.5, 100),
        ).forEach { (value, total, expected) ->
            assertEquals(expected, staticProgressPercent(value, total), "$value of $total")
        }
    }

    @Test
    fun iconTonesFollowTheVisualContract() {
        for (dark in listOf(false, true)) {
            assertEquals(colors.primaryText, staticIconToneColor("default", colors, dark))
            assertEquals(colors.primaryText, staticIconToneColor(null, colors, dark))
            assertEquals(colors.secondaryText, staticIconToneColor("muted", colors, dark))
            assertEquals(colors.accent, staticIconToneColor("accent", colors, dark))
            for (tone in listOf("info", "positive", "warning", "danger")) {
                assertEquals(staticToneTextColor(tone, dark), staticIconToneColor(tone, colors, dark), "$tone, dark $dark")
            }
        }
    }

    @Test
    fun toneWordsAndIconsLightenOnADarkTheme() {
        // The same table as Web's --tone-*-text and SwiftUI's staticToneTextHex.
        assertEquals(Color(0xFF174A91), staticToneTextColor("info", dark = false))
        assertEquals(Color(0xFF175B37), staticToneTextColor("positive", dark = false))
        assertEquals(Color(0xFF754006), staticToneTextColor("warning", dark = false))
        assertEquals(Color(0xFF8F1B13), staticToneTextColor("danger", dark = false))
        assertEquals(Color(0xFFA8C7FA), staticToneTextColor("info", dark = true))
        assertEquals(Color(0xFF8FD6B0), staticToneTextColor("positive", dark = true))
        assertEquals(Color(0xFFF6BD72), staticToneTextColor("warning", dark = true))
        assertEquals(Color(0xFFFFB4AB), staticToneTextColor("danger", dark = true))
    }

    @Test
    fun extensionsCannotReRegisterALucideName() {
        val lucideName = object : StaticRendererExtension {
            override val components: Map<String, StaticComponentRenderer> = emptyMap()
            override val icons: Map<String, ImageVector> = mapOf("hospital" to LittlePressLucideIcons.ArrowRight)
        }
        assertFailsWith<IllegalArgumentException> { mergeStaticExtensions(listOf(lucideName)) }
        val ownName = object : StaticRendererExtension {
            override val components: Map<String, StaticComponentRenderer> = emptyMap()
            override val icons: Map<String, ImageVector> = mapOf("brand-mark" to LittlePressLucideIcons.ArrowRight)
        }
        assertEquals(setOf("brand-mark"), mergeStaticExtensions(listOf(ownName)).icons.keys)
    }
}
