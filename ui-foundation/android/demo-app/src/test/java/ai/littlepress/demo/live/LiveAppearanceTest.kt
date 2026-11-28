package ai.littlepress.demo.live

import ai.littlepress.sdk.aegis.AegisAppearance
import ai.littlepress.sdk.compose.appearance.SystemAppearance
import ai.littlepress.sdk.compose.appearance.ThemePresets
import ai.littlepress.sdk.compose.appearance.checkTheme
import ai.littlepress.sdk.export.aegis.AegisUiRuntimeDecoder
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

class LiveAppearanceTest {
    private val sameSize: (Double) -> Double = { it }

    /** Standard contrast and the system's high contrast. */
    private val SYSTEMS = listOf(SystemAppearance(), SystemAppearance(highContrast = true))

    @Test
    fun theDefaultGivesTheProgramTheScreensOwnBackground() {
        assertEquals("#F5F1EA", program(null, 1f, false, sameSize).colors.bg)
        assertEquals("#12181A", program(null, 1f, true, sameSize).colors.bg)
    }

    @Test
    fun theDefaultColoursPassTheRuntimesContrastCheck() {
        // Below 4.5:1 the runtime ignores the colours and draws its own white look instead.
        for (dark in listOf(false, true)) {
            val c = program(null, 1f, dark, sameSize).colors
            for ((fg, bg) in listOf(c.text to c.bg, c.text to c.surface, c.muted to c.bg, c.accentText to c.accent)) {
                assertTrue("$fg on $bg (dark=$dark)", contrast(fg, bg) >= 4.5)
            }
        }
    }

    @Test
    fun everyOfferedChoiceIsAnEnvironmentTheRuntimeAccepts() {
        // AegisView.updateEnvironment refuses (invalid_environment) what the runtime's schema rejects.
        // From the system's default font size up to its largest (200 %), every theme and text size.
        for (systemScale in listOf(1.0, 2.0)) {
            for (id in listOf<String?>(null) + LIVE_THEME_IDS) {
                if (id != null) assertNotNull("$id is a preset", ThemePresets.all[id])
                for (dark in listOf(false, true)) {
                    for (scale in LIVE_TEXT_SCALES) {
                        val appearance = program(id, scale, dark) { it * systemScale }
                        val environment = environmentBytes(appearance, dark)
                        val accepted = runCatching { AegisUiRuntimeDecoder.decodeEnvironment(environment) }
                        assertTrue(
                            "theme=$id dark=$dark scale=$scale system=$systemScale: ${accepted.exceptionOrNull()?.message}",
                            accepted.isSuccess,
                        )
                    }
                }
            }
        }
    }

    @Test
    fun theRuntimeRefusesATextSizeOutOfRange() {
        // Keeps the check above meaningful: the decoder does check the appearance's ranges.
        val normal = program(null, 1f, false, sameSize)
        val tooLarge = normal.copy(text = normal.text.copy(body = 200f))
        assertTrue(runCatching { AegisUiRuntimeDecoder.decodeEnvironment(environmentBytes(normal, false)) }.isSuccess)
        assertTrue(runCatching { AegisUiRuntimeDecoder.decodeEnvironment(environmentBytes(tooLarge, false)) }.isFailure)
    }

    @Test
    fun theDefaultPaletteIsAThemeTheSdkAccepts() {
        // A refused theme would fall back to the SDK's neutral one on the screen but not in this test.
        assertEquals(emptyList<Any>(), checkTheme(LiveDefaultTheme))
        assertSame(LiveDefaultTheme, liveTheme(null))
        assertSame(ThemePresets.system, liveTheme("system"))
    }

    @Test
    fun theDefaultProgramTonesBordersAndTrackStandOutFromItsBackground() {
        for (dark in listOf(false, true)) {
            val c = program(null, 1f, dark, sameSize).colors
            for ((name, tone) in listOf("positive" to c.positive, "warning" to c.warning, "danger" to c.danger)) {
                assertTrue("$name on bg (dark=$dark)", contrast(tone, c.bg) >= 4.5)
                assertTrue("$name on surface (dark=$dark)", contrast(tone, c.surface) >= 4.5)
            }
            // Non-text contrast (WCAG 1.4.11): card borders, dividers and the switch track.
            for ((name, mark) in listOf("border" to c.border, "track" to c.track)) {
                assertTrue("$name on bg (dark=$dark)", contrast(mark, c.bg) >= 3.0)
                assertTrue("$name on surface (dark=$dark)", contrast(mark, c.surface) >= 3.0)
            }
        }
    }

    @Test
    fun thePageIsTheBackgroundTheProgramIsGiven() {
        for (id in listOf<String?>(null) + LIVE_THEME_IDS) {
            for (dark in listOf(false, true)) {
                for (system in SYSTEMS) {
                    val look = look(id, dark, system = system)
                    assertEquals("theme=$id dark=$dark $system", cssColour(look.program.colors.bg), look.colorScheme.background)
                }
            }
        }
    }

    @Test
    fun theSystemsBoldTextContrastAndMotionReachTheProgram() {
        val plain = look(null, false)
        assertFalse(plain.program.boldText)
        assertFalse(plain.reducedMotion)
        for (id in listOf<String?>(null) + LIVE_THEME_IDS) {
            assertTrue("theme=$id", look(id, false, system = SystemAppearance(boldText = true)).program.boldText)
        }
        assertTrue(look(null, false, system = SystemAppearance(reducedMotion = true)).reducedMotion)
        // High contrast: the SDK's stronger colours reach the program and the screen alike.
        for (id in listOf<String?>(null) + LIVE_THEME_IDS) {
            for (dark in listOf(false, true)) {
                val standard = look(id, dark)
                val high = look(id, dark, system = SystemAppearance(highContrast = true))
                val expected = liveResolvedAppearance(id, dark, SystemAppearance(highContrast = true)).color.getValue("textVariant")
                assertEquals("theme=$id dark=$dark", expected, high.program.colors.muted)
                if (standard.program.colors.muted != high.program.colors.muted) {
                    assertNotEquals("theme=$id dark=$dark", standard.colorScheme.onSurfaceVariant, high.colorScheme.onSurfaceVariant)
                }
            }
        }
    }

    @Test
    fun theRuntimeAcceptsTheProgramWithBoldText() {
        val bold = look(null, false, system = SystemAppearance(boldText = true)).program
        val environment = AegisUiRuntimeDecoder.decodeEnvironment(environmentBytes(bold, false))
        assertTrue(environment.getValue("appearance").jsonObject.getValue("boldText").jsonPrimitive.boolean)
    }

    @Test
    fun aMalformedColourFallsBackInsteadOfStoppingTheScreen() {
        val resolved = liveResolvedAppearance(null, false)
        val broken = resolved.copy(color = resolved.color + mapOf("text" to "#FFF", "accent" to "rgba(0, 0, 0, 1)") - "outline")
        val s = liveColorScheme(broken, pageHex = "garbage")
        val base = lightColorScheme()
        assertEquals(base.background, s.background)
        assertEquals(base.onSurface, s.onSurface)
        assertEquals(base.primary, s.primary)
        assertEquals(base.outline, s.outline)
    }

    @Test
    fun everyScreenColourIsOpaque() {
        // Menus and the settings sheet must not show the screen through them (neutral's surfaceVariant
        // is #0000000B, editorial's light surface #FFFFFFB3).
        for (id in listOf<String?>(null) + LIVE_THEME_IDS) {
            for (dark in listOf(false, true)) {
                val s = scheme(id, dark)
                val roles = mapOf(
                    "background" to s.background, "surface" to s.surface, "surfaceContainerLow (sheet)" to s.surfaceContainerLow,
                    "surfaceContainer (menus)" to s.surfaceContainer, "surfaceContainerHigh" to s.surfaceContainerHigh,
                    "surfaceContainerHighest" to s.surfaceContainerHighest, "surfaceContainerLowest" to s.surfaceContainerLowest,
                    "surfaceVariant" to s.surfaceVariant, "surfaceBright" to s.surfaceBright, "surfaceDim" to s.surfaceDim,
                    "primary" to s.primary, "primaryContainer" to s.primaryContainer, "onSurface" to s.onSurface,
                    "onSurfaceVariant" to s.onSurfaceVariant, "onPrimary" to s.onPrimary,
                )
                for ((name, colour) in roles) assertEquals("$name (theme=$id dark=$dark)", 1f, colour.alpha)
            }
        }
    }

    @Test
    fun screenTextMeetsAaOnEveryBackgroundItIsDrawnOnInEveryTheme() {
        for (id in listOf<String?>(null) + LIVE_THEME_IDS) {
            for (dark in listOf(false, true)) for (system in SYSTEMS) {
                val s = scheme(id, dark, system)
                val pairs = mapOf(
                    "onSurface on background (page, top bar)" to (s.onSurface to s.background),
                    "onSurfaceVariant on background (notes, hints, Spoken label)" to (s.onSurfaceVariant to s.background),
                    "onSurface on surface (composer)" to (s.onSurface to s.surface),
                    "onSurfaceVariant on surface (placeholder)" to (s.onSurfaceVariant to s.surface),
                    "onSurface on surfaceContainerLow (settings sheet)" to (s.onSurface to s.surfaceContainerLow),
                    "onSurfaceVariant on surfaceContainerLow (settings sheet)" to (s.onSurfaceVariant to s.surfaceContainerLow),
                    "primary on surfaceContainerLow (focused field labels)" to (s.primary to s.surfaceContainerLow),
                    "error on surfaceContainerLow (settings errors)" to (s.error to s.surfaceContainerLow),
                    "error on background (problem lines)" to (s.error to s.background),
                    "onSurface on surfaceContainer (menus)" to (s.onSurface to s.surfaceContainer),
                    "onSurface on surfaceContainerHigh (dark voice bar)" to (s.onSurface to s.surfaceContainerHigh),
                    "onPrimary on primary (light voice bar, send)" to (s.onPrimary to s.primary),
                    "onPrimaryContainer on primaryContainer (your messages, banner)" to (s.onPrimaryContainer to s.primaryContainer),
                    "onErrorContainer on errorContainer (problem banner)" to (s.onErrorContainer to s.errorContainer),
                    "white on HangUpRed (hang-up button)" to (Color.White to HangUpRed),
                )
                for ((name, pair) in pairs) {
                    val ratio = contrast(pair.first, pair.second)
                    assertTrue("$name is $ratio:1 (theme=$id dark=$dark $system)", ratio >= 4.5)
                }
            }
        }
    }

    @Test
    fun theDefaultScreenBordersMeetNonTextContrast() {
        for (dark in listOf(false, true)) {
            val s = scheme(null, dark)
            assertTrue(contrast(s.outline, s.background) >= 3.0)
            assertTrue(contrast(s.outlineVariant, s.surface) >= 3.0)
        }
    }

    @Test
    fun hexColoursKeepTheirAlphaAndAnythingElseIsRefused() {
        assertEquals(Color(0xFF2E5A45), cssColour("#2E5A45"))
        assertEquals(Color(0x0B000000), cssColour("#0000000B"))
        assertEquals(Color(0xB3FFFFFF), cssColour("#ffffffb3"))
        for (bad in listOf("#FFF", "#FFFF", "#FFFFF", "#FFFFFFF", "#FFFFFFFFF", "FFFFFF", "#GGGGGG", "rgba(0, 0, 0, 0.5)", "red", "", "#")) {
            assertNull(bad, cssColour(bad))
        }
    }

    @Test
    fun aTranslucentColourHasNoContrastRatioHere() {
        // Keeps the contrast checks honest: a program colour like neutral's #000000E8 text is not read as opaque.
        assertThrows(AssertionError::class.java) { contrast("#000000E8", "#FFFFFF") }
        assertThrows(AssertionError::class.java) { contrast("#FFFFFF", "#0000000B") }
        assertEquals(21.0, contrast("#000000", "#FFFFFF"), 0.01)
    }

    @Test
    fun theTopBarTakesBackOnlyTheInAppSize() {
        // Fits: unchanged.
        assertEquals(1f, topBarTextScale(titleLineDp = 28f, systemLineDp = 28f, maxLineDp = 44f), 0.001f)
        // 200 % system font (about 40dp) with the in-app size on top (64dp): cut back to 44dp.
        assertEquals(44f / 64f, topBarTextScale(titleLineDp = 64f, systemLineDp = 40f, maxLineDp = 44f), 0.001f)
        // The system size alone is never undone: at most the in-app growth goes.
        assertEquals(54f / 70f, topBarTextScale(titleLineDp = 70f, systemLineDp = 54f, maxLineDp = 44f), 0.001f)
        // Too tall from the system alone, with no in-app size: left as it is.
        assertEquals(1f, topBarTextScale(titleLineDp = 50f, systemLineDp = 50f, maxLineDp = 44f), 0.001f)
    }

    @Test
    fun oneTimesIsTheSystemsOwnDensity() {
        val system = Density(2f, 1.3f)
        assertSame(system, textScaledDensity(system, 1f))
        assertTrue(textScaledDensity(system, 2f) is CurvedTextDensity)
    }

    @Test
    fun aLargerTextSizeMakesLargerProgramText() {
        val normal = program("editorial", 1f, false, sameSize)
        val larger = program("editorial", 1.6f, false, sameSize)
        assertTrue(larger.text.body > normal.text.body)
        // Without a theme the text size still reaches the program.
        val plain = program(null, 1f, false, sameSize)
        assertTrue(program(null, 1.3f, false, sameSize).text.body > plain.text.body)
    }

    @Test
    fun darkPicksTheThemesDarkColours() {
        val light = program("editorial", 1f, false, sameSize)
        val dark = program("editorial", 1f, true, sameSize)
        assertNotEquals(light.colors.bg, dark.colors.bg)
    }

    @Test
    fun fontSizesGoThroughTheScreensConversion() {
        val single = program("neutral", 1f, false, sameSize)
        val doubled = program("neutral", 1f, false, { it * 2 })
        assertEquals(single.text.body * 2, doubled.text.body, 0.01f)
    }

    @Test
    fun theInAppTextSizeKeepsTheSystemsNonLinearCurve() {
        val doubled = CurvedTextDensity(nonLinearSystem, 2f)
        with(doubled) {
            assertEquals(2f, density)
            // 14sp is 26sp on the 2x curve, then the system's flatter curve above 14: 21 + 12.
            assertEquals(33f, 14.sp.toDp().value, 0.001f)
            // 30sp is 38sp on the 2x curve: 21 + 24, not 30 * 2 * 1.5.
            assertEquals(45f, 30.sp.toDp().value, 0.001f)
            // Back again, to within the curve's 0.01sp rounding (a 0.01 step is about 0.03sp at 30sp).
            assertEquals(30f, 45.dp.toSp().value, 0.03f)
            assertEquals(14f, 33.dp.toSp().value, 0.03f)
        }
    }

    @Test
    fun aSizeGrowsTheSameOnTheScreenAndInTheProgram() {
        // The program's text sizes and the screen's sp both go through the SDK's curve, then the
        // system's conversion: with the same system, the same size comes out the same on both sides.
        for (system in listOf(Density(1f, 1f), nonLinearSystem)) {
            val cssPx: (Double) -> Double = { sp -> with(system) { sp.toFloat().sp.toDp().value.toDouble() } }
            for (id in listOf<String?>(null) + LIVE_THEME_IDS) {
                val type = liveResolvedAppearance(id, false).type
                for (scale in LIVE_TEXT_SCALES) {
                    val program = program(id, scale, false, cssPx).text
                    val screen = textScaledDensity(system, scale)
                    for ((role, size) in listOf("titleLarge" to program.title, "bodyMedium" to program.body, "titleSmall" to program.heading, "labelSmall" to program.caption)) {
                        val onScreen = with(screen) { type.getValue(role).size.toFloat().sp.toDp().value }
                        assertEquals("$role theme=$id scale=$scale", size, onScreen, 0.011f)
                    }
                }
            }
        }
        // At 2x a 24sp title grows 1.5x and 14sp body text about 1.86x, on both sides alike.
        with(textScaledDensity(Density(1f, 1f), 2f)) {
            assertEquals(36f, 24.sp.toDp().value, 0.001f)
            assertEquals(26f, 14.sp.toDp().value, 0.001f)
        }
    }

    /** A system density whose large text grows less than its small text, as on Android 14. */
    private val nonLinearSystem = object : Density {
        override val density = 2f
        override val fontScale = 1.5f
        override fun TextUnit.toDp(): Dp = if (value <= 14f) (value * 1.5f).dp else (21f + (value - 14f)).dp
        override fun Dp.toSp(): TextUnit = if (value <= 21f) (value / 1.5f).sp else (14f + (value - 21f)).sp
    }

    private fun look(id: String?, dark: Boolean, scale: Float = 1f, system: SystemAppearance = SystemAppearance(), cssPx: (Double) -> Double = sameSize): LiveLook =
        liveLook(liveResolvedAppearance(id, dark, system), scale, cssPx)

    private fun program(id: String?, scale: Float, dark: Boolean, cssPx: (Double) -> Double = sameSize): AegisAppearance =
        look(id, dark, scale, cssPx = cssPx).program

    private fun scheme(id: String?, dark: Boolean, system: SystemAppearance = SystemAppearance()): ColorScheme =
        look(id, dark, system = system).colorScheme

    private fun contrast(a: String, b: String): Double = contrast(parse(a), parse(b))

    /** Keeps the alpha, so a translucent colour fails the opacity check below instead of passing as opaque. */
    private fun parse(hex: String): Color = cssColour(hex) ?: throw AssertionError("not a hex colour: $hex")

    private fun contrast(a: Color, b: Color): Double {
        assertEquals("only opaque colours have a contrast ratio", 1f, a.alpha * b.alpha)
        val (x, y) = a.luminance().toDouble() to b.luminance().toDouble()
        return (maxOf(x, y) + 0.05) / (minOf(x, y) + 0.05)
    }

    /** The environment as AegisView sends it, with every appearance field the schema checks. */
    private fun environmentBytes(a: AegisAppearance, dark: Boolean): ByteArray = buildJsonObject {
        put("theme", if (dark) "dark" else "light")
        put("locale", "en")
        put("reducedMotion", false)
        put("appearance", buildJsonObject {
            val c = a.colors
            put("color", buildJsonObject {
                put("bg", c.bg); put("surface", c.surface); put("border", c.border); put("text", c.text); put("muted", c.muted)
                put("accent", c.accent); put("accentText", c.accentText); put("positive", c.positive); put("danger", c.danger)
                put("warning", c.warning); put("track", c.track)
            })
            put("text", buildJsonObject {
                put("body", a.text.body); put("title", a.text.title); put("heading", a.text.heading); put("caption", a.text.caption)
            })
            put("boldText", a.boldText)
            put("minTouchTarget", a.minTouchTarget)
            put("controlHeight", a.controlHeight)
            put("radius", buildJsonObject { put("control", a.radius.control); put("card", a.radius.card); put("pill", a.radius.pill) })
            put("space", buildJsonObject { put("gap", a.space.gap); put("cardPadding", a.space.cardPadding); put("cardGap", a.space.cardGap) })
        })
    }.toString().toByteArray(Charsets.UTF_8)
}
