package ai.littlepress.sdk.compose.appearance

import ai.littlepress.sdk.compose.littlePressColors
import ai.littlepress.sdk.compose.minTouchFor
import ai.littlepress.sdk.compose.textSizeFor
import ai.littlepress.sdk.compose.weightFor
import ai.littlepress.sdk.compose.TypeRole
import ai.littlepress.sdk.compose.ThemeRadius
import ai.littlepress.sdk.compose.roleSizeFor
import ai.littlepress.sdk.compose.roleWeightFor
import ai.littlepress.sdk.compose.roleLineHeightFor
import ai.littlepress.sdk.compose.radiusFor
import ai.littlepress.sdk.compose.chipRadiusFor
import ai.littlepress.sdk.compose.sectionGapFor
import ai.littlepress.sdk.compose.seriesColorFor
import ai.littlepress.sdk.compose.hexColor
import ai.littlepress.sdk.compose.onAccentFor
import ai.littlepress.sdk.compose.nestedSettings
import ai.littlepress.sdk.compose.ownProblems
import ai.littlepress.sdk.compose.a2ui.themedTabWeight
import ai.littlepress.sdk.compose.foundation.statFontSizes
import androidx.compose.ui.graphics.Color
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/** How a resolved appearance reaches Compose components: colours, text sizes, weights and touch targets. */
class ComposeAppearanceTest {
    private fun resolved(appearance: Appearance) = resolveAppearance(appearance).resolved

    @Test
    fun withoutAnAppearanceTheRendererKeepsItsOwnSizes() {
        assertEquals(15.0, textSizeFor(15.0, null))
        assertEquals(500, weightFor(500, null))
        assertEquals(48f, minTouchFor(48f, null))
    }

    @Test
    fun fixedSizesGrowOnlyWithTheTextScale() {
        // Web keeps display 24, captions 13 and field labels 14 fixed in chat widgets: a theme's body
        // size does not move them, only `--lp-text-zoom` (how much body text grows) does.
        val companion = resolved(Appearance(theme = ThemePresets.companion))
        assertEquals(13.0, textSizeFor(13.0, companion))
        val large = resolved(Appearance(theme = ThemePresets.companion, textScale = 2f))
        val zoom = TextScaleCurve.scale(18.0, 2.0) / 18.0
        assertEquals(13.0 * zoom, textSizeFor(13.0, large), 1e-9)
    }

    @Test
    fun themeRolesUseTheirOwnSizeWeightAndLineHeight() {
        assertEquals(18.0, roleSizeFor(TypeRole.TitleSmall, 18.0, null), "without an appearance the renderer's size stays")
        assertEquals(500, roleWeightFor(TypeRole.TitleSmall, 500, null))
        val companion = resolved(Appearance(theme = ThemePresets.companion))
        val body = companion.type.getValue("bodyMedium")
        assertEquals(body.size, roleSizeFor(TypeRole.BodyMedium, 15.0, companion))
        assertEquals(body.lineHeight, roleLineHeightFor(TypeRole.BodyMedium, 1.34, companion))
        val large = resolved(Appearance(theme = ThemePresets.companion, textScale = 2f))
        assertEquals(TextScaleCurve.scale(body.size, 2.0), roleSizeFor(TypeRole.BodyMedium, 15.0, large))
        val neutral = resolved(Appearance(theme = ThemePresets.neutral))
        assertEquals(18.0, roleSizeFor(TypeRole.TitleSmall, 0.0, neutral), "neutral's heading is the 18 Compose draws")
        assertEquals(15.0, roleSizeFor(TypeRole.BodyMedium, 0.0, neutral))
    }

    @Test
    fun boldTextIsAppliedOnceToARole() {
        val plain = resolved(Appearance(theme = ThemePresets.neutral)).type.getValue("bodyMedium").weight
        val bold = resolved(Appearance(theme = ThemePresets.neutral, boldText = true))
        assertEquals(minOf(800, plain + 300), roleWeightFor(TypeRole.BodyMedium, 400, bold))
    }

    @Test
    fun radiiSectionGapAndChartColoursComeFromTheTheme() {
        assertEquals(8f, radiusFor(ThemeRadius.SurfaceLarge, 8f, null))
        val companion = resolved(Appearance(theme = ThemePresets.companion))
        assertEquals(24f, radiusFor(ThemeRadius.SurfaceLarge, 8f, companion))
        assertEquals(12f, radiusFor(ThemeRadius.Surface, 8f, companion))
        // A chip's corner is capped at half its line plus padding, so a pill of 999 stays a capsule end.
        assertEquals(14f, chipRadiusFor(14f, null))
        val chip = chipRadiusFor(14f, companion)
        val label = companion.type.getValue("labelSmall")
        assertEquals((label.size * label.lineHeight / 2 + 6).toFloat(), chip, 1e-4f)

        assertEquals(36, sectionGapFor(36, null))
        val neutral = resolved(Appearance(theme = ThemePresets.neutral))
        assertEquals(36, sectionGapFor(0, neutral), "neutral's blockGap 28 + xs 8 is the 36 Compose draws")

        assertEquals(null, seriesColorFor(0, null))
        assertEquals(Color(0xFF171717), seriesColorFor(0, neutral), "neutral's series 1 is its accent")
        assertEquals(seriesColorFor(0, companion), seriesColorFor(4, companion), "a fifth series repeats the first")
    }

    @Test
    fun boldTextAndTouchTargets() {
        val bold = resolved(Appearance(boldText = true))
        assertEquals(800, weightFor(600, bold))
        assertEquals(700, weightFor(400, bold))
        assertEquals(64f, minTouchFor(48f, resolved(Appearance(minTouchTarget = 64f))))
        assertEquals(48f, minTouchFor(48f, resolved(Appearance(minTouchTarget = 30f))))
    }

    @Test
    fun coloursComeFromTheThemeKeepingTheirAlpha() {
        val companion = resolved(Appearance(theme = ThemePresets.companion)).littlePressColors()
        assertEquals(Color(0xFFA94C2A), companion.accent)
        assertEquals(Color(0xFFF4F1EC), companion.surface)
        assertEquals(Color(0xFFECE7DF), companion.mutedSurface)
        assertEquals(Color(0xFF2A2522), companion.actionBackground)
        val dark = resolved(Appearance(theme = ThemePresets.companion, colorMode = ColorMode.Dark)).littlePressColors()
        assertEquals(Color(0xFF211E1B), dark.surface)
        // Neutral's secondary text is translucent black (#000000BB): Compose draws it with that alpha, as Web does.
        val neutral = resolved(Appearance(theme = ThemePresets.neutral)).littlePressColors()
        assertEquals(Color(0xBB000000), neutral.secondaryText)
    }

    /** A theme with [patch] merged into the top level of [base]. */
    private fun themed(base: Theme, patch: String): Theme =
        Theme(JsonObject(base.json + Json.parseToJsonElement(patch).jsonObject))

    @Test
    fun anAccentFillCarriesTheThemesOnAccent() {
        // Web's `.lp-btn.accent` is `--accent-ink`, the theme's onAccent, which the check holds to
        // 4.5:1 against the accent. Companion's light page colour is not its onAccent.
        val companion = resolved(Appearance(theme = ThemePresets.companion, colorMode = ColorMode.Light))
        val colors = companion.littlePressColors()
        assertEquals(Color(0xFFFFFFFF), onAccentFor(colors, companion))
        assertNotEquals(colors.actionText, onAccentFor(colors, companion), "the default button's text is not the accent button's")
        // High contrast may change onAccent; the accent fill follows the resolved one.
        val high = resolved(Appearance(theme = ThemePresets.companion, contrast = Contrast.High))
        assertEquals(hexColor(high.color.getValue("onAccent")), onAccentFor(high.littlePressColors(), high))
        // Without an appearance the built-in palette's button text stays.
        assertEquals(colors.actionText, onAccentFor(colors, null))
    }

    @Test
    fun tabWeightsFollowWeb() {
        // Segmented tabs read the theme's weights; full-width underline tabs are 500 whatever the theme says.
        val companion = resolved(Appearance(theme = ThemePresets.companion))
        assertEquals("segmented", companion.controls.tabs)
        assertEquals(companion.controls.tabWeight, themedTabWeight(companion, selected = false))
        assertEquals(companion.controls.tabActiveWeight, themedTabWeight(companion, selected = true))
        val underline = resolved(Appearance(theme = themed(ThemePresets.m3,
            """{"controls":{"tabs":"underline","tabsFullWidth":true,"tabWeight":300,"tabActiveWeight":800}}""")))
        assertEquals(500, themedTabWeight(underline, selected = false))
        assertEquals(500, themedTabWeight(underline, selected = true))
        // Bold text does not add to tab weights on Web.
        val bold = resolved(Appearance(theme = ThemePresets.companion, boldText = true))
        assertEquals(companion.controls.tabActiveWeight, themedTabWeight(bold, selected = true))
    }

    @Test
    fun aStatNeverGrowsPastItsDisplaySize() {
        assertEquals(18f to 32f, statFontSizes(null))
        val companion = resolved(Appearance(theme = ThemePresets.companion))
        val (min, max) = statFontSizes(companion)
        assertTrue(min < max, "a large display size still shrinks: $min..$max")
        // A display size under the 18 a stat shrinks to: the stat keeps that size and never grows.
        val small = resolved(Appearance(theme = themed(ThemePresets.neutral,
            """{"type":{"display":{"size":16,"lineHeight":1.2,"weight":500}}}"""), textScale = 2f))
        val (smallMin, smallMax) = statFontSizes(small)
        assertEquals(smallMax, smallMin)
        assertEquals(TextScaleCurve.scale(16.0, 2.0).toFloat(), smallMax)
    }

    /** Companion with light text the same colour as the light page: fails the contrast check. */
    private val unreadable = ThemePresets.companion.withColours(light = mapOf("text" to "#F4F1EC"))

    @Test
    fun anInnerProviderDrawsWithTheThemeTheOuterOneKept() {
        // The outer provider drew companion, then the Host switched it to a theme the check refuses.
        val outerOwn = Appearance(theme = unreadable, textScale = 5f)
        val outerSettings = nestedSettings(outerOwn, null, null)
        val outer = resolveAppearance(outerSettings, fallbackTheme = ThemePresets.companion)
        assertEquals("companion", outer.resolved.themeId)
        val outerReport = ownProblems(outer.problems, outerOwn)
        assertTrue(outerReport.any { it.code == "contrast" && it.path.startsWith("theme.light.color.text") }, "$outerReport")
        assertTrue(outerReport.any { it.path == "textScale" }, "$outerReport")

        // An inner provider that only changes the colour mode, composed for the first time now: it has
        // kept no theme of its own, and still draws with the outer one's and reports nothing.
        val innerOwn = Appearance(colorMode = ColorMode.Dark)
        val innerSettings = nestedSettings(innerOwn, outerSettings, outer.theme)
        val inner = resolveAppearance(innerSettings)
        assertEquals("companion", inner.resolved.themeId)
        assertTrue(inner.resolved.dark)
        assertEquals(3.0, inner.resolved.textScale, "the outer text scale, clamped")
        assertEquals(emptyList(), ownProblems(inner.problems, innerOwn))

        // An inner provider that sets a refused theme itself reports it; the first time it draws with
        // the default theme (host-appearance.md §7), as a Web surface does.
        val ownTheme = Appearance(theme = unreadable)
        val refused = resolveAppearance(nestedSettings(ownTheme, outerSettings, outer.theme))
        assertTrue(ownProblems(refused.problems, ownTheme).any { it.code == "contrast" })
        assertEquals("neutral", refused.resolved.themeId)
        // Taking the outer theme away takes it away inside too.
        assertEquals(null, nestedSettings(innerOwn, Appearance(textScale = 2f), ThemePresets.neutral).theme)
    }
}
